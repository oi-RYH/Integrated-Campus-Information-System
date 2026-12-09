import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

import alerts
import api
import auth
import commands
import config
import db
import devices
import ingest
import mqtt_client


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("prefix=%s broker=%s:%s user=%s", config.PREFIX, config.MQTT_HOST, config.MQTT_PORT, config.MQTT_USER)
    auth.load_secret()                 #    JWT 서명 키 (환경 변수 → 파일 → 새로 생성)
    db.open_db()                       # ① 장부부터 펼치고
    devices.load()                     #    기기 명부 + 앱 시작 시각 (stale 기준)
    alerts.load()                      #    경보 구간 진행 상태를 DB에서 복구 (II-2)
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue()
    task = asyncio.create_task(ingest.run(queue))
    ticker = asyncio.create_task(devices.run_ticker())   # 0.5초마다 stale 점검
    door_ticker = asyncio.create_task(alerts.run_ticker())  # 0.5초마다 문 열림 120초 점검
    client = mqtt_client.start(loop, queue)   # ② 그다음 무전기
    commands.init(client)              #    명령 발송용 무전기 등록 + 남은 pending 정리 (II-4)
    yield
    mqtt_client.stop(client)           # 닫을 때는 반대 순서
    door_ticker.cancel()
    ticker.cancel()
    task.cancel()
    db.close_db()

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(threadName)s] %(name)s: %(message)s")
log = logging.getLogger("app")


app = FastAPI(title="Integrated Campus Information System", lifespan=lifespan)
app.include_router(api.router)       # /api/v1 아래의 모든 경로 (api.py)