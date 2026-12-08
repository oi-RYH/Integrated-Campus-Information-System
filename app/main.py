import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

import config
import ingest
import mqtt_client
import db


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("prefix=%s broker=%s:%s user=%s", config.PREFIX, config.MQTT_HOST, config.MQTT_PORT, config.MQTT_USER)
    db.open_db()                       # ① 장부부터 펼치고
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue()
    task = asyncio.create_task(ingest.run(queue))
    client = mqtt_client.start(loop, queue)   # ② 그다음 무전기
    yield
    mqtt_client.stop(client)           # 닫을 때는 반대 순서
    task.cancel()
    db.close_db()

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(threadName)s] %(name)s: %(message)s")
log = logging.getLogger("app")


app = FastAPI(title="Integrated Campus Information System", lifespan=lifespan)


@app.get("/api/v1/health")
def health():
    return {"status": "ok"}