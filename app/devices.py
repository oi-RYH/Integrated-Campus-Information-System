"""기기 상태 판정 — 계약 3절, DESIGN-NOTE II-1(상태 계산) · II-5(방 이름).

사실 두 개만 저장하고, 상태는 매번 그 사실로 계산한다.
  last_status: status 토픽으로만 바뀜 (online · offline · None)
  last_seen  : 검증을 통과한 데이터를 받을 때만 바뀜 (received_at, ms)
"""
import asyncio
import logging
import time

import db
import events

log = logging.getLogger("devices")

STALE_MS = {"vent": 90_000}      # 종류별 stale 기준 (계약 3절)
STALE_DEFAULT_MS = 30_000
NO_STALE = {"door"}              # door는 이벤트가 있을 때만 보내므로 stale 판정 안 함
TICK_S = 0.5                     # 시간 흐름만으로 바뀌는 stale을 잡는 점검 주기

devices = {}                     # device_id -> {device_id, type, room, last_status, last_seen, status}
                                 #   + online_since: offline(또는 처음) → online으로 바뀐 시각. 메모리에만 둠
app_start = 0                    # 앱 시작 시각(ms). stale 기준 = max(last_seen, app_start, online_since)


def now_ms():
    return int(time.time() * 1000)


def load():
    """앱 시작 때 한 번. DB의 기기 목록을 메모리로 올리고 시작 시각을 기록."""
    global app_start
    app_start = now_ms()
    for d in db.load_devices():
        devices[d["device_id"]] = d
    log.info("기기 %d대 불러옴", len(devices))


def compute(d, now):
    """계약 3절 순서 그대로: offline → stale → online."""
    if d["last_status"] == "offline":
        return "offline"
    if d["type"] not in NO_STALE:
        # "online인데 조용한 시간"만 잰다: 앱이 꺼져 있던 시간, 기기가 offline이던 시간은 빼고
        base = max(d["last_seen"] or 0, app_start, d.get("online_since") or 0)
        if now - base > STALE_MS.get(d["type"], STALE_DEFAULT_MS):
            return "stale"
    return "online"


def _refresh(d, now, why):
    """상태를 다시 계산하고, 바뀌었으면 True."""
    new = compute(d, now)
    if new == d["status"]:
        return False
    log.info("상태 %s: %s → %s (%s)", d["device_id"], d["status"], new, why)
    d["status"] = new
    events.publish("status", {"device_id": d["device_id"], "status": new})
    return True


def _get(item):
    """처음 보는 기기면 만든다. 방은 처음 본 토픽의 방으로 임시로 정함."""
    d = devices.get(item["device_id"])
    if d is None:
        d = {"device_id": item["device_id"], "type": item["type"], "room": item["room"],
             "last_status": None, "last_seen": None, "status": None}
        devices[d["device_id"]] = d
    return d


def unsettle(device_id):
    """이 기기의 DB 저장이 실패했을 때: 저장된 상태를 모름으로 돌려, 다음 계산 때 다시 저장하고 알리게 함."""
    d = devices.get(device_id)
    if d is not None:
        d["status"] = None


def on_status(item):
    """…/status 수신. 방은 status 토픽의 방으로 덮어씀 (topic-typo는 데이터 토픽에만 생김)."""
    value = item["payload"].decode("utf-8", errors="replace").strip()
    if value not in ("online", "offline"):
        log.warning("알 수 없는 status 무시: %s %r", item["device_id"], value[:40])
        return
    d = _get(item)
    d["room"] = item["room"]
    # online이 아니던 기기가 online이 된 순간만 기록. 이미 online인데 retain status가
    # 다시 온 경우(재구독)는 복귀가 아니므로 stale 기준을 건드리지 않음
    if value == "online" and d["last_status"] != "online":
        d["online_since"] = item["received_at"]
    d["last_status"] = value
    _refresh(d, now_ms(), f"status {value}")
    db.save_device(d)


def on_data(item):
    """검증을 통과한 데이터 수신. offline이어도 last_seen만 갱신하고 상태는 offline 유지."""
    d = _get(item)
    d["last_seen"] = item["received_at"]
    _refresh(d, now_ms(), "데이터")
    db.save_device(d)


async def run_ticker():
    """메시지가 없어도 시간이 흐르면 stale이 되므로 주기적으로 다시 계산."""
    while True:
        await asyncio.sleep(TICK_S)
        changed = []
        try:
            now = now_ms()
            changed = [d for d in devices.values() if _refresh(d, now, "시간 경과")]
            if changed:
                with db.conn:
                    for d in changed:
                        db.save_device(d)
                events.flush()
        except Exception:
            events.discard()
            for d in changed:
                d["status"] = None      # 저장 못 한 변화는 다음 주기에 다시 계산 · 저장 · 전송
            log.exception("상태 점검 실패, 다음 주기에 다시")
