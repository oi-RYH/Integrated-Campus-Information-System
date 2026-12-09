"""경보 판정 — 계약 5절, DESIGN-NOTE II-8(구간 규칙) · II-2(재시작 복구).

경보 1건 = 구간(episode) 1개.
  구간 시작: 조건을 만족하는 메시지가 옴
  구간 끝  : 조건을 만족하지 않는 메시지가 옴
  끝난 뒤 60초 안에 다시 만족하면 같은 구간 (새 경보를 내지 않음)
door는 메시지가 아니라 시간으로 시작: open 뒤 closed 없이 120초가 지난 시점.
모든 시각은 서버 수신 시각(received_at, ms).
"""
import asyncio
import logging
import math
import time

import db
import devices
import events

log = logging.getLogger("alerts")

MERGE_GAP_MS = 60_000        # 끝난 뒤 이 시간 안에 다시 만족하면 같은 구간
DOOR_OPEN_MS = 120_000       # 문이 열린 채 이 시간이 지나면 구간 시작
TICK_S = 0.5                 # door 시간 점검 주기

# 기기 종류 -> 경보 종류 (door는 따로 처리)
ALERT_TYPE = {"env": "overheat", "co2": "co2_high", "power": "overload",
              "occupancy": "over_capacity", "imu": "fall"}

episodes = {}   # device_id -> {"active": 구간 진행 중인가, "last_end": 마지막으로 구간이 끝난 시각}
doors = {}      # device_id -> {"open_since": 열린 시각(None이면 닫힘), "alerted": 이번 열림에 경보를 냈는가}


def check(kind, data):
    """메시지 하나가 조건을 만족하면 경보 문구, 아니면 None. 필요한 값이 없으면 만족하지 않은 것으로 봄."""
    try:
        if kind == "env" and data["temperature"] >= 30.0:
            return f"온도 {data['temperature']}°C"
        if kind == "co2" and data["co2"] >= 2500:
            return f"CO2 {data['co2']}ppm"
        if kind == "power" and data["power"] >= 600:
            return f"전력 {data['power']}W"
        if kind == "occupancy" and data["count"] > data["capacity"]:
            return f"인원 {data['count']}명 (정원 {data['capacity']}명)"
        if kind == "imu":
            peak = max(math.sqrt(r[0] ** 2 + r[1] ** 2 + r[2] ** 2) for r in data["samples"])
            if peak >= 2.5:
                return f"낙상 감지 (가속도 {peak:.2f}g)"
    except (KeyError, TypeError, IndexError, ValueError):
        pass
    return None


def _emit(kind, device_id, started_at, message):
    """경보 1건 저장. commit은 부르는 쪽이 함 (측정값 저장과 같은 트랜잭션)."""
    d = devices.devices.get(device_id)
    room = d["room"] if d else ""
    created_at = int(time.time() * 1000)
    alert_id = db.insert_alert(kind, device_id, room, started_at, created_at, message)
    # /alerts 항목과 같은 모양
    events.publish("alert", {"alert_id": f"a-{alert_id}", "type": kind, "device_id": device_id, "room": room,
                             "started_at": started_at, "created_at": created_at, "message": message})
    log.warning("경보 a-%d %s %s (%s) %s", alert_id, kind, device_id, room, message)


def on_reading(device_id, kind, data, t, emit=True):
    """새로 저장된 측정값 하나를 구간 규칙에 적용. emit=False는 재시작 재생(상태만 복구, 경보는 안 냄)."""
    if kind == "door":
        st = doors.setdefault(device_id, {"open_since": None, "alerted": False})
        if data.get("state") == "open":
            if st["open_since"] is None:        # 이미 열려 있으면 열린 시각을 바꾸지 않음
                st["open_since"], st["alerted"] = t, False
        else:
            # 120초를 넘겨 닫혔는데 점검(0.5초 주기)이 아직 못 본 경우: 닫히는 메시지에서 바로 경보
            if emit and st["open_since"] is not None and not st["alerted"] and t - st["open_since"] >= DOOR_OPEN_MS:
                _emit("door_open_long", device_id, st["open_since"] + DOOR_OPEN_MS, "문 열림 120초 경과")
            st["open_since"] = None             # 닫히면 구간 끝. 보통의 경보는 on_tick이 시간으로 냄
        return

    if kind not in ALERT_TYPE:
        return
    message = check(kind, data)
    ep = episodes.setdefault(device_id, {"active": False, "last_end": None})
    if message is not None:
        if not ep["active"]:
            merged = ep["last_end"] is not None and t - ep["last_end"] <= MERGE_GAP_MS
            if emit and not merged:
                _emit(ALERT_TYPE[kind], device_id, t, message)
            ep["active"] = True         # 경보 저장이 성공한 뒤에 표시 (실패하면 다음 메시지에서 다시 시도)
    elif ep["active"]:
        ep["active"] = False
        ep["last_end"] = t


def on_tick(now):
    """문이 열린 채 120초가 지났는지 확인. 경보를 냈으면 True."""
    emitted = False
    for device_id, st in doors.items():
        if st["open_since"] is not None and not st["alerted"] and now - st["open_since"] >= DOOR_OPEN_MS:
            _emit("door_open_long", device_id, st["open_since"] + DOOR_OPEN_MS, "문 열림 120초 경과")
            st["alerted"] = True        # 저장이 성공한 뒤에 표시
            emitted = True
    return emitted


def load():
    """앱 시작 때 한 번. DB의 최근 측정값을 같은 판정 함수에 다시 흘려 구간 진행 상태를 복구 (경보는 내지 않음)."""
    now = int(time.time() * 1000)
    for d in devices.devices.values():
        device_id, kind = d["device_id"], d["type"]
        if kind == "door":
            for t, data in db.door_readings_since_closed(device_id):
                on_reading(device_id, kind, data, t, emit=False)
            st = doors.get(device_id)
            if st and st["open_since"] is not None:
                # 이 열림에 이미 경보를 냈는지는 alerts 표로 확인
                st["alerted"] = db.alert_exists("door_open_long", device_id, st["open_since"] + DOOR_OPEN_MS)
        elif kind in ALERT_TYPE:
            # 60초보다 오래된 구간 끝은 다음 판정에 영향이 없으므로, 그 이전 1건 + 최근 60초만 재생
            for t, data in db.readings_since(device_id, now - MERGE_GAP_MS):
                on_reading(device_id, kind, data, t, emit=False)
    active = [k for k, v in episodes.items() if v["active"]]
    opened = [k for k, v in doors.items() if v["open_since"] is not None]
    log.info("경보 상태 복구: 진행 중 구간 %s, 열린 문 %s", active, opened)


async def run_ticker():
    while True:
        await asyncio.sleep(TICK_S)
        try:
            with db.conn:
                on_tick(int(time.time() * 1000))
            events.flush()
        except Exception:
            events.discard()
            log.exception("door 점검 실패, 다음 주기에 다시")
