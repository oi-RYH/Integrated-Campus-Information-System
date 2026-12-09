"""로그인 · JWT 검증 — 계약 1 · 2절, DESIGN-NOTE III-5.

토큰 없음 · 잘못된 토큰 → 401, 권한 부족 → 403.
"""
import hmac
import logging
import os
import secrets
import time

import jwt
from fastapi import Depends, HTTPException, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

import config

log = logging.getLogger("auth")
ALGORITHM = "HS256"
_secret = None

# auto_error=False: 헤더가 없을 때 FastAPI 기본 동작(403)을 쓰지 않고 직접 401을 냄
bearer = HTTPBearer(auto_error=False)


def load_secret():
    """서명 키 우선순위: 환경 변수 → /data 의 파일 → 무작위로 만들어 파일에 저장."""
    global _secret
    if config.JWT_SECRET:
        _secret, source = config.JWT_SECRET, "환경 변수"
    elif os.path.exists(config.JWT_SECRET_FILE) and os.path.getsize(config.JWT_SECRET_FILE) > 0:
        with open(config.JWT_SECRET_FILE) as f:
            _secret, source = f.read().strip(), "파일"
    else:
        _secret, source = secrets.token_hex(32), "새로 생성"
        # 0o600: 소유자만 읽고 쓸 수 있게
        fd = os.open(config.JWT_SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(_secret)
    log.info("JWT 서명 키: %s", source)      # 키 자체는 로그에 남기지 않음


def login(username, password):
    """맞으면 (토큰, 역할), 틀리면 None."""
    account = config.ACCOUNTS.get(username)
    expected = account["password"] if account else ""
    # compare_digest: 걸린 시간으로 비밀번호를 추측하지 못하게 항상 끝까지 비교
    same = hmac.compare_digest(str(password).encode(), expected.encode())
    if not account or not expected or not same:
        return None
    now = int(time.time())
    payload = {"sub": username, "role": account["role"], "iat": now, "exp": now + config.TOKEN_TTL_S}
    return jwt.encode(payload, _secret, algorithm=ALGORITHM), account["role"]


def verify(token):
    """토큰이 유효하면 {"username", "role", "exp"}, 아니면 401."""
    try:
        payload = jwt.decode(token, _secret, algorithms=[ALGORITHM], options={"require": ["exp", "sub", "role"]})
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="토큰이 유효하지 않습니다",
                            headers={"WWW-Authenticate": "Bearer"})
    return {"username": payload["sub"], "role": payload["role"], "exp": payload["exp"]}


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(bearer)):
    """Authorization: Bearer <token> 헤더로 인증. viewer · manager 모두 통과."""
    if cred is None:
        raise HTTPException(status_code=401, detail="로그인이 필요합니다", headers={"WWW-Authenticate": "Bearer"})
    return verify(cred.credentials)


def manager_only(user: dict = Depends(current_user)):
    """manager만 통과, viewer는 403. (명령 API에서 사용)"""
    if user["role"] != "manager":
        raise HTTPException(status_code=403, detail="manager 권한이 필요합니다")
    return user


def user_from_query(token: str | None = Query(default=None)):
    """?token=<JWT> 쿼리로 인증. (SSE에서 사용 — EventSource는 헤더를 못 붙임)"""
    if not token:
        raise HTTPException(status_code=401, detail="로그인이 필요합니다")
    return verify(token)
