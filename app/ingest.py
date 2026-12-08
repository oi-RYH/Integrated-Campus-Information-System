"""수신 메시지 처리 (asyncio 쪽). 무전기 스레드가 queue에 넣은 것을 꺼내 처리."""
import logging

import db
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
        except Exception:
            # 이 쪽지만 포기하고 다음으로. 처리 작업 전체가 죽지 않게
            log.exception("처리 실패, 다음 메시지로: %s/%s", item["type"], item["device_id"])


# 쪽지 한 장 처리
def handle(item):
    if item["tail"] != "data":
        payload = item["payload"].decode("utf-8", errors="replace")
        log.info("[%s] %s/%s %s", item["tail"], item["type"], item["device_id"], payload[:80])
        return

    msg, reason = validate.check(item["type"], item["payload"])
    if msg is None:
        stats["bad"] += 1
        log.warning("거부 %s/%s: %s (거부 누적 %d)", item["type"], item["device_id"], reason, stats["bad"])
        return

    if db.insert_reading(item["device_id"], msg, item["received_at"]):
        stats["ok"] += 1
        if stats["ok"] % 100 == 0:
            log.info("저장 누적 %d · 중복 %d · 거부 %d", stats["ok"], stats["dup"], stats["bad"])
    else:
        stats["dup"] += 1