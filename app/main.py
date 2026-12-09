import asyncio
import logging
import re
import signal
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

import alerts
import api
import auth
import commands
import config
import db
import devices
import events
import ingest
import mqtt_client

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(threadName)s] %(name)s: %(message)s")
log = logging.getLogger("app")


class HideToken(logging.Filter):
    """접속 로그의 주소에서 ?token=<JWT> 값을 가림. SSE는 토큰을 주소에 싣기 때문에 그대로 두면 로그에 남음."""

    def filter(self, record):
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and "token=" in str(args[2]):
            record.args = args[:2] + (re.sub(r"token=[^&\s]*", "token=***", str(args[2])),) + args[3:]
        return True


logging.getLogger("uvicorn.access").addFilter(HideToken())


def _close_sse_on_signal(loop):
    """종료 신호(SIGTERM · SIGINT)를 받으면 SSE 접속부터 끝내고, 원래 처리기(uvicorn)에 넘김.

    uvicorn은 열린 요청이 끝나기를 기다린 뒤에야 아래 lifespan의 종료 부분을 실행하므로,
    거기서 SSE를 닫으면 이미 늦음 (대기 시간을 다 채움).
    """
    for sig in (signal.SIGTERM, signal.SIGINT):
        previous = signal.getsignal(sig)

        def handler(signum, frame, previous=previous):
            loop.call_soon_threadsafe(events.close_all)
            if callable(previous):
                previous(signum, frame)

        signal.signal(sig, handler)


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("prefix=%s broker=%s:%s user=%s", config.PREFIX, config.MQTT_HOST, config.MQTT_PORT, config.MQTT_USER)
    auth.load_secret()                 #    JWT 서명 키 (환경 변수 → 파일 → 새로 생성)
    db.open_db()                       # ① 장부부터 펼치고
    devices.load()                     #    기기 명부 + 앱 시작 시각 (stale 기준)
    alerts.load()                      #    경보 구간 진행 상태를 DB에서 복구 (II-2)
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue()
    tasks = [
        asyncio.create_task(ingest.run(queue)),          # 받은 메시지 처리
        asyncio.create_task(devices.run_ticker()),       # 0.5초마다 stale 점검
        asyncio.create_task(alerts.run_ticker()),        # 0.5초마다 문 열림 120초 점검
    ]
    client = mqtt_client.start(loop, queue)   # ② 그다음 무전기
    commands.init(client)              #    명령 발송용 무전기 등록 + 남은 pending 정리 (II-4)
    _close_sse_on_signal(loop)
    yield
    mqtt_client.stop(client)           # 닫을 때는 반대 순서
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)   # 하던 일이 끝난 것을 확인하고
    db.close_db()                      # 장부를 덮음


app = FastAPI(title="Integrated Campus Information System", lifespan=lifespan)
app.include_router(api.router)       # /api/v1 아래의 모든 경로 (api.py)
# 웹 화면(정적 파일). API 경로를 먼저 등록하고 마지막에 붙임: "/"는 남은 모든 주소를 받기 때문
app.mount("/", StaticFiles(directory="static", html=True), name="static")
