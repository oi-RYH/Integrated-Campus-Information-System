import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

import config
import ingest
import mqtt_client


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("prefix=%s broker=%s:%s user=%s", config.PREFIX, config.MQTT_HOST, config.MQTT_PORT, config.MQTT_USER)

    # 우편함과 처리 담당 준비. 무전기보다 먼저 만들어야 첫 메시지(retain status)부터 받을 수 있음
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue() # 우편함. 크기 제한이 없어서 burst 고장이 와도 버리지 않음
    task = asyncio.create_task(ingest.run(queue))   # 처리 담당을 백그라운드로 시작

    # 개점 준비. 무전기를 켜서 yield 앞에서 기다리지 않고 바로 영업 시작으로 넘어감
    client = mqtt_client.start(loop, queue)
    yield

    # 마감 정리. docker compose down이나 재시작 때 실행 됨
    mqtt_client.stop(client)
    task.cancel()   # 마감 때 처리 담당의 while true 멈춤

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(threadName)s] %(name)s: %(message)s")
log = logging.getLogger("app")


app = FastAPI(title="Integrated Campus Information System", lifespan=lifespan)


@app.get("/api/v1/health")
def health():
    return {"status": "ok"}