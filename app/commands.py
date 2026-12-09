"""환기장치 명령 — 계약 2절, DESIGN-NOTE II-4.

흐름: 대기함 만들기 → cmd 발송 → ack(2초) → 측정값의 state(10초까지) → failed.
명령은 한 번만 보낸다 (재전송 없음).
"""
import asyncio
import json
import logging
import time
import uuid

import paho.mqtt.client as mqtt

import config
import db
import devices

log = logging.getLogger("commands")

ACK_WAIT_S = 2.0            # 이 시간까지는 ack를 기다림
DEADLINE_S = 10.0           # 이 시간까지 ack도 상태 확인도 없으면 failed (계약 제한 15초)
IDEM_WINDOW_MS = 600_000    # 같은 Idempotency-Key를 같은 요청으로 보는 시간 (계약: 10분)
POLL_S = 0.2                # 처리 중인 같은 키 요청이 결과를 다시 확인하는 주기

# 대기함: cmd_id → {"device_id", "action", "ack", "confirmed", "event"}. 응답을 기다리는 동안만 존재
boxes = {}
_client = None


def _now():
    return int(time.time() * 1000)


def init(client):
    """앱 시작 때: 무전기를 받아 두고, 지난 실행에서 끝을 못 본 명령을 failed로 정리."""
    global _client
    _client = client
    with db.conn:
        n = db.fail_pending_commands(_now())
    if n:
        log.warning("재시작 전 처리 중이던 명령 %d건 → failed", n)


def on_ack(item):
    """ack 토픽 메시지. 기다리는 대기함이 있으면 넣고 깨움."""
    try:
        ack = json.loads(item["payload"])
    except ValueError:
        ack = None
    if not isinstance(ack, dict):
        log.warning("ack 해석 실패 %s", item["device_id"])
        return
    cmd_id = ack.get("cmd_id")
    box = boxes.get(cmd_id) if isinstance(cmd_id, str) else None
    if box is None or box["device_id"] != item["device_id"]:
        # 이미 응답한 뒤에 온 늦은 ack: 기록만 (결과를 바꾸지 않고 명령도 다시 보내지 않음)
        log.info("늦은 ack %s cmd_id=%s result=%s", item["device_id"], ack.get("cmd_id"), ack.get("result"))
        return
    box["ack"] = ack
    box["event"].set()


def on_reading(device_id, data):
    """vent 측정값. state가 요청한 action이고 last_cmd가 이 명령이면 '상태로 확인됨'."""
    for cmd_id, box in boxes.items():
        if box["device_id"] == device_id and data.get("state") == box["action"] and data.get("last_cmd") == cmd_id:
            box["confirmed"] = True
            box["event"].set()


async def _wait(box, cmd_id):
    """대기함을 지켜보다 (result, state)를 정함."""
    loop = asyncio.get_running_loop()
    start = loop.time()
    while True:
        now = loop.time()
        ack = box["ack"]
        if ack is not None:
            state = ack.get("state") if ack.get("state") in ("on", "off") else None
            if ack.get("result") == "ok":
                return "acked", state or box["action"]
            log.warning("명령 %s 거절됨: %s", cmd_id, ack.get("reason"))
            return "failed", state
        if box["confirmed"] and now - start >= ACK_WAIT_S:
            return "state_confirmed", box["action"]
        if now - start >= DEADLINE_S:
            return "failed", None
        box["event"].clear()
        limit = (ACK_WAIT_S if now - start < ACK_WAIT_S else DEADLINE_S) - (now - start)
        try:
            await asyncio.wait_for(box["event"].wait(), max(limit, 0.01))
        except asyncio.TimeoutError:
            pass


async def _wait_done(cmd_id):
    """같은 키의 앞선 요청이 끝날 때까지 기다렸다가 그 결과를 그대로 돌려줌."""
    while True:
        row = db.get_command(cmd_id)
        if row["result"] != "pending":
            if row["state"] is None:      # 재시작으로 끝을 못 본 명령은 state가 비어 있음
                row["state"] = db.last_state(row["device_id"])
            return {"cmd_id": row["cmd_id"], "result": row["result"], "state": row["state"]}
        await asyncio.sleep(POLL_S)


async def execute(d, action, key):
    """명령 1건 처리. {"cmd_id", "result", "state"}를 돌려줌."""
    device_id = d["device_id"]
    now = _now()
    if key:
        # 찾기 → 저장 사이에 await가 없어서 같은 키 요청 두 개가 동시에 와도 한 줄만 생김
        cmd_id = db.find_command(device_id, key, now - IDEM_WINDOW_MS)
        if cmd_id:
            log.info("같은 Idempotency-Key 재요청 → %s (cmd 발송 안 함)", cmd_id)
            return await _wait_done(cmd_id)

    cmd_id = "c-" + uuid.uuid4().hex[:12]
    with db.conn:
        db.insert_command(cmd_id, key, device_id, action, now)
    # 대기함을 발송보다 먼저 만듦: vent는 명령 직후 0.05초 안에 측정값을 보내므로
    box = {"device_id": device_id, "action": action, "ack": None, "confirmed": False, "event": asyncio.Event()}
    boxes[cmd_id] = box
    result, state = "failed", None
    try:
        if not _client.is_connected():
            # 끊긴 채 publish하면 paho가 쌓아 뒀다가 재접속 때 보냄 → 한참 뒤에 장치가 움직일 수 있어 보내지 않음
            log.warning("명령 %s: 브로커 접속 없음 → 발송하지 않고 failed", cmd_id)
        else:
            topic = f"{config.PREFIX}/{d['room']}/{d['type']}/{device_id}/cmd"
            info = _client.publish(topic, json.dumps({"cmd_id": cmd_id, "action": action}), qos=1)
            if info.rc != mqtt.MQTT_ERR_SUCCESS:
                log.warning("명령 %s 발송 실패 rc=%s", cmd_id, info.rc)
            else:
                t0 = time.monotonic()
                result, state = await _wait(box, cmd_id)
                log.info("명령 %s %s %s → %s (%.2f초)", cmd_id, device_id, action, result, time.monotonic() - t0)
    finally:
        del boxes[cmd_id]
        if state is None:
            state = db.last_state(device_id)      # 확인 못 했을 때는 마지막으로 보고된 상태
        with db.conn:
            db.finish_command(cmd_id, result, state, _now())
    return {"cmd_id": cmd_id, "result": result, "state": state}
