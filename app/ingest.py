"""수신 메시지 처리 (asyncio 쪽). 무전기 스레드가 queue에 넣은 것을 꺼내 처리."""
import logging

log = logging.getLogger("ingest")


# 앱이 켜져 있는 동안 계속 돌고 있음
async def run(queue):
    while True:
        # 쪽지가 올 때까지 기다림. await 동안 HTTP 요청 같은 다른 일을 함
        item = await queue.get()
        if item["tail"] == "data" and item["type"] == "imu":
            continue

        payload = item["payload"].decode("utf-8", errors="replace")
        
        log.info("[%s] %s/%s room=%s %s", item["tail"], item["type"], item["device_id"], item["room"], payload[:80])