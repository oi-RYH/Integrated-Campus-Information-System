"""수신 메시지 처리 (asyncio 쪽). 무전기 스레드가 queue에 넣은 것을 꺼내 처리."""
import logging

import alerts
import commands
import db
import devices
import events
import validate

log = logging.getLogger("ingest")
stats = {"ok": 0, "dup": 0, "bad": 0}  # 저장 · 중복 · 거부 개수 (계약 4절: 버린 개수는 세어 둔다)


# 앱이 켜져 있는 동안 계속 돌고 있음
async def run(queue):
    while True:
        # 쪽지가 올 때까지 기다림. await 동안 HTTP 요청 같은 다른 일을 함
        item = await queue.get()
        try:
            handle(item)
            events.flush()          # commit이 끝난 뒤에 실시간 전송 (III-10)
        except Exception:
            events.discard()        # 저장이 되돌려졌으면 예약한 이벤트도 버림
            devices.unsettle(item["device_id"])   # 메모리의 상태도 다음 메시지에서 다시 맞춤
            # 이 쪽지만 포기하고 다음으로. 처리 작업 전체가 죽지 않게
            log.exception("처리 실패, 다음 메시지로: %s/%s", item["type"], item["device_id"])


# 쪽지 한 장 처리
def handle(item):
    if item["tail"] == "status":
        # with db.conn: 블록 안의 DB 변경을 한 번에 commit (오류 나면 되돌림)
        with db.conn:
            devices.on_status(item)
        return

    if item["tail"] == "ack":
        commands.on_ack(item)      # 기다리는 명령이 있으면 대기함에 넣음 (II-4)
        return

    if item["tail"] != "data":
        return

    msg, reason = validate.check(item["type"], item["payload"])
    if msg is None:
        stats["bad"] += 1
        log.warning("거부 %s/%s: %s (거부 누적 %d)", item["type"], item["device_id"], reason, stats["bad"])
        return

    # 측정값 저장과 기기 상태 갱신을 한 트랜잭션으로 (둘 중 하나만 남는 일 없음)
    with db.conn:
        new = db.insert_reading(item["device_id"], msg, item["received_at"])
        devices.on_data(item)  # 중복(dup)도 기기가 살아 있다는 증거라 last_seen 갱신
        if item["type"] == "vent":
            commands.on_reading(item["device_id"], msg["data"])  # 명령 결과를 state로 확인 (II-4)
        if new:
            # 경보 판정은 새 메시지만 (II-3). 경보가 나면 측정값과 같은 트랜잭션으로 저장됨
            alerts.on_reading(item["device_id"], item["type"], msg["data"], item["received_at"])
            events.publish_reading(item["device_id"], item["type"], msg, item["received_at"])

    if new:
        stats["ok"] += 1
        if stats["ok"] % 100 == 0:
            log.info("저장 누적 %d · 중복 %d · 거부 %d", stats["ok"], stats["dup"], stats["bad"])
    else:
        stats["dup"] += 1
