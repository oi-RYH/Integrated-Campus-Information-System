"""실시간 전송(SSE) — 계약 2절 events, DESIGN-NOTE III-4 · III-10.

방송실 구조: 접속한 브라우저마다 우편함(asyncio.Queue)을 하나씩 두고,
이벤트가 생기면 모든 우편함에 같은 글자를 넣는다. 각 접속은 자기 우편함에서 꺼내 보낸다.
"""
import asyncio
import json
import logging
import time

log = logging.getLogger("events")

QUEUE_MAX = 1000        # 우편함 크기. 가득 차면 그 접속은 너무 느린 것으로 보고 끊음
MAX_CLIENTS = 50        # 동시 접속 한도 (넘으면 503)
PING_S = 5              # 이벤트가 없을 때 연결 유지용 주석 줄을 보내는 주기
IMU_GAP_MS = 1000       # imu reading은 기기당 이 간격에 1건만 (계약: imu는 줄여도 됨). 저장은 전부 함

subscribers = set()     # 지금 열려 있는 접속들
_outbox = []            # 트랜잭션이 끝나기 전의 이벤트를 잠깐 모아 두는 곳
_imu_last = {}          # device_id -> 마지막으로 imu reading을 보낸 시각
_CLOSE = object()       # 우편함에 넣으면 그 접속을 끝내라는 표시
_closing = False        # 앱 종료 중이면 새 접속을 받지 않음


class Subscriber:
    """접속 하나: 우편함 + 그 요청을 처리하는 작업(느린 접속을 끊을 때 취소하려고 기억)."""

    def __init__(self):
        self.queue = asyncio.Queue(maxsize=QUEUE_MAX)
        self.task = asyncio.current_task()
        self.dropped = False        # 우리가 일부러 끊었는가


def subscribe():
    """접속 등록. 한도를 넘었거나 종료 중이면 None. 확인과 등록 사이에 await가 없어 한도를 넘지 않음."""
    if _closing or len(subscribers) >= MAX_CLIENTS:
        return None
    sub = Subscriber()
    subscribers.add(sub)
    return sub


def unsubscribe(sub):
    subscribers.discard(sub)


def publish(event, data):
    """이벤트 예약. 실제 전송은 DB commit 뒤 flush()에서 (저장 안 된 것을 내보내지 않으려고)."""
    if subscribers:      # 듣는 사람이 없으면 글자를 만들지도 않음
        _outbox.append(f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n\n")


def publish_reading(device_id, kind, msg, received_at):
    """새로 저장된 측정값. 계약 예시의 네 필드 그대로."""
    if not subscribers:
        return
    if kind == "imu":
        if received_at - _imu_last.get(device_id, 0) < IMU_GAP_MS:
            return
        _imu_last[device_id] = received_at
    publish("reading", {"device_id": device_id, "seq": msg["seq"], "ts": msg["ts"], "data": msg["data"]})


def flush():
    """commit이 끝난 뒤 호출: 모아 둔 이벤트를 모든 우편함에 넣음."""
    if not _outbox:
        return
    for sub in list(subscribers):
        try:
            for text in _outbox:
                sub.queue.put_nowait(text)
        except asyncio.QueueFull:
            # 읽지 않는 접속은 전송 중에 멈춰 있어 우편함의 종료 표시를 볼 수 없음 → 요청 작업을 취소해서 끊음
            subscribers.discard(sub)
            sub.dropped = True
            sub.task.cancel()
            log.warning("SSE 접속 끊음: 우편함 가득 참(느린 접속) (남은 접속 %d)", len(subscribers))
    _outbox.clear()


def discard():
    """처리가 실패해 DB가 되돌려졌을 때: 모아 둔 이벤트를 버림."""
    _outbox.clear()


def close_all():
    """앱 종료 신호를 받았을 때: 새 접속을 막고, 열려 있는 접속에 종료 표시를 넣음."""
    global _closing
    _closing = True
    for sub in list(subscribers):
        try:
            sub.queue.put_nowait(_CLOSE)
        except asyncio.QueueFull:
            pass                    # 가득 찬 접속은 uvicorn의 종료 대기 시간이 지나면 정리됨
    if subscribers:
        log.info("앱 종료: SSE 접속 %d개에 종료 표시", len(subscribers))


async def stream(sub, exp):
    """접속 하나의 생성기. exp(토큰 만료 시각, epoch 초)가 지나면 끝냄. 등록 해제는 응답 쪽(api.py)이 함."""
    q = sub.queue
    yield "retry: 3000\n\n"            # 끊기면 브라우저가 3초 뒤 다시 접속
    while True:
        left = exp - time.time()
        if left <= 0:
            log.info("SSE 토큰 만료로 종료")
            return
        try:
            text = await asyncio.wait_for(q.get(), min(PING_S, left))
        except asyncio.TimeoutError:
            yield ": ping\n\n"          # 주석 줄: 브라우저는 무시, 연결만 유지
            continue
        if text is _CLOSE:
            return
        # 우편함에 쌓인 것은 한 번에 묶어 보냄 (몰릴 때 전송 횟수를 줄임)
        parts = [text]
        while not q.empty():
            nxt = q.get_nowait()
            if nxt is _CLOSE:
                yield "".join(parts)
                return
            parts.append(nxt)
        yield "".join(parts)
