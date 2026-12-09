"""REST API — 계약 1 · 2절. 모든 경로는 /api/v1 아래, 시각은 epoch 밀리초 정수.

DB를 읽는 엔드포인트는 모두 async def: sqlite 연결을 만든 MainThread에서 실행되게 하려고.
(FastAPI의 일반 def 엔드포인트는 다른 스레드에서 돌아 같은 연결을 쓸 수 없음)
"""
import asyncio
import json
import logging
import time
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

import auth
import commands
import config
import db
import devices
import events

router = APIRouter(prefix="/api/v1")
log = logging.getLogger("api")

LIMIT_DEFAULT = 1000
LIMIT_MAX = 10000
INT_MAX = 2 ** 63 - 1     # SQLite 정수 한계. 이보다 큰 값은 DB 오류(500) 대신 422로 거절


class LoginBody(BaseModel):
    username: str
    password: str


class CommandBody(BaseModel):
    action: Literal["on", "off"]      # 그 밖의 값은 422


@router.get("/health")
async def health():
    return {"status": "ok"}


@router.post("/auth/login")
async def login(body: LoginBody):
    result = auth.login(body.username, body.password)
    if result is None:
        raise HTTPException(status_code=401, detail="아이디 또는 비밀번호가 틀렸습니다")
    token, role = result
    return {"access_token": token, "token_type": "bearer", "role": role}


@router.get("/devices")
async def list_devices(user: dict = Depends(auth.current_user)):
    # 상태는 응답하는 순간 다시 계산 (0.5초 점검 주기를 기다리지 않음)
    now = int(time.time() * 1000)
    return [
        {"device_id": d["device_id"], "type": d["type"], "room": d["room"],
         "status": devices.compute(d, now), "last_seen": d["last_seen"]}
        for d in sorted(devices.devices.values(), key=lambda d: d["device_id"])
    ]


def _parse_cursor(cursor):
    """커서 = 앞 페이지의 마지막 seq. 숫자가 아니거나 범위를 벗어나면 422."""
    try:
        v = int(cursor)
    except ValueError:
        try:
            v = float(cursor)
        except ValueError:
            v = None
    if v is None or v != v or abs(v) > INT_MAX:       # v != v 는 NaN
        raise HTTPException(status_code=422, detail="cursor 형식이 잘못되었습니다")
    return v


@router.get("/meta")
async def meta(user: dict = Depends(auth.current_user)):
    # 계약에 없는 추가 경로: 화면이 MQTT 토픽 prefix를 보여 주려고 씀 (브라우저는 학번을 모름)
    return {"prefix": config.PREFIX}


@router.get("/readings")
async def list_readings(
    device_id: str,
    from_: int | None = Query(default=None, alias="from", ge=-INT_MAX, le=INT_MAX),      # from은 파이썬 예약어라 이름을 바꿔 받음
    to: int | None = Query(default=None, ge=-INT_MAX, le=INT_MAX),
    limit: int = Query(default=LIMIT_DEFAULT, ge=1, le=LIMIT_MAX),
    cursor: str | None = None,
    user: dict = Depends(auth.current_user),
):
    if device_id not in devices.devices:
        raise HTTPException(status_code=404, detail="없는 기기입니다")
    after = _parse_cursor(cursor) if cursor else None
    # 한 건 더 읽어서 다음 페이지가 있는지 확인
    rows = db.select_readings(device_id, from_, to, after, limit + 1)
    more = len(rows) > limit
    rows = rows[:limit]
    # data는 저장해 둔 JSON 글자를 그대로 끼워 넣음: 받은 그대로 돌려주고, 큰 응답(imu)에서 다시 풀고 묶는 시간을 아낌
    did = json.dumps(device_id)
    items = ",".join(
        f'{{"device_id":{did},"seq":{json.dumps(seq)},"ts":{json.dumps(ts)},"received_at":{received_at},"data":{data}}}'
        for seq, ts, received_at, data in rows
    )
    nxt = json.dumps(str(rows[-1][0])) if more else "null"
    return Response(content=f'{{"items":[{items}],"next":{nxt}}}', media_type="application/json")


@router.get("/alerts")
async def list_alerts(
    from_: int | None = Query(default=None, alias="from", ge=-INT_MAX, le=INT_MAX),
    to: int | None = Query(default=None, ge=-INT_MAX, le=INT_MAX),
    user: dict = Depends(auth.current_user),
):
    return {"items": [
        {"alert_id": f"a-{i}", "type": kind, "device_id": device_id, "room": room,
         "started_at": started_at, "created_at": created_at, "message": message}
        for i, kind, device_id, room, started_at, created_at, message in db.select_alerts(from_, to)
    ]}


@router.post("/devices/{device_id}/commands")
async def send_command(
    device_id: str,
    body: CommandBody,
    idempotency_key: str | None = Header(default=None),     # 헤더 Idempotency-Key (선택)
    user: dict = Depends(auth.manager_only),                 # viewer → 403
):
    d = devices.devices.get(device_id)
    if d is None:
        raise HTTPException(status_code=404, detail="없는 기기입니다")
    if d["type"] != "vent":
        raise HTTPException(status_code=422, detail="명령을 받을 수 없는 기기입니다")
    # 최대 10초 기다리는 동안에도 다른 요청 · 메시지 처리는 계속 돌아감 (await)
    return await commands.execute(d, body.action, idempotency_key)


class SSEResponse(StreamingResponse):
    """SSE 응답. 접속이 어떻게 끝나든(정상 종료 · 브라우저 끊김 · 느린 접속 차단) 등록을 해제함."""

    def __init__(self, sub, exp):
        # no-cache: 중간에서 모아 두지 말 것. X-Accel-Buffering: 프록시(nginx)를 앞에 둘 때 버퍼링 끄기
        super().__init__(events.stream(sub, exp), media_type="text/event-stream",
                         headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
        self.sub = sub

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        except asyncio.CancelledError:
            if not self.sub.dropped:
                raise                              # 앱 종료 같은 바깥의 취소는 그대로 전달
            asyncio.current_task().uncancel()      # 우리가 끊은 느린 접속: 여기서 조용히 끝냄 (서버가 연결을 닫음)
        finally:
            events.unsubscribe(self.sub)
            log.info("SSE 접속 종료 (접속 %d)", len(events.subscribers))


@router.get("/events")
async def sse(user: dict = Depends(auth.user_from_query)):     # ?token=<JWT> 으로만 인증
    sub = events.subscribe()
    if sub is None:
        raise HTTPException(status_code=503, detail="실시간 접속이 너무 많습니다")
    log.info("SSE 접속 %s (접속 %d)", user["username"], len(events.subscribers))
    return SSEResponse(sub, user["exp"])
