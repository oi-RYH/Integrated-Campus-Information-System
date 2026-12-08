"""계약 4절 입력 검증. 판정 기준과 근거는 DESIGN-NOTE '입력 검증 기준' 참고."""
import json
import math

# 계약 4절의 표를 그대로 옮긴 것.
RANGES = {
    "temperature": (-40, 85), "humidity": (0, 100), "co2": (0, 10000),
    "count": (0, 1000), "capacity": (0, 1000), "power": (0, 20000), "energy": (0, math.inf),
}
REQUIRED = ("device_id", "seq", "ts", "data")


# 진짜 숫자인지 확인하는 함수
def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def check(kind, payload):
    """kind는 토픽의 type (D4). 통과면 (메시지, None), 거부면 (None, 이유)."""
    try:
        # 잘린 JSON이나 꺠진 UFP-8이면 ValueError
        m = json.loads(payload)
    except (ValueError, TypeError):
        return None, "JSON 아님"
    
    if not isinstance(m, dict):
        return None, "JSON 객체 아님"
    
    # 필수 4개 중 빠진 것을 모아 이유에 적음 - 로그에 바로 보이게
    missing = [k for k in REQUIRED if k not in m]

    if missing:
        return None, f"필드 누락 {missing}"
    
    if not isinstance(m["data"], dict):
        return None, "data가 객체 아님"
    
    if not _num(m["seq"]) or not _num(m["ts"]):
        return None, "seq·ts가 숫자 아님"
    
    reason = _check_data(kind, m["data"])

    if reason:
        return None, reason
    
    return m, None


def _check_data(kind, data):
    if kind == "door":
        return None if data.get("state") in ("open", "closed") else f"door state {data.get('state')!r}"
    
    if kind == "vent":
        return None if data.get("state") in ("on", "off") else f"vent state {data.get('state')!r}"
    
    if kind == "imu":
        s = data.get("samples")
        
        if not isinstance(s, list) or not s:
            return "imu samples 없음"
        
        for r in s:
            # 샘플은 ≥ 6개, 모든 값이 숫자. 앞 3개는 ≤ 16, 그다음 3개는 ≤ 2000
            if not (isinstance(r, list) and len(r) >= 6 and all(_num(x) for x in r)):
                return "imu 샘플 형식"
            
            if not (all(abs(x) <= 16 for x in r[:3]) and all(abs(x) <= 2000 for x in r[3:6])):
                return "imu 범위 밖"
            
        return None
    
    if not data:
        return "data 비어 있음"
    
    for k, v in data.items():
        if k in RANGES:
            if not _num(v):
                return f"{k} 숫자 아님 {v!r}"
            lo, hi = RANGES[k]
            
            if not lo <= v <= hi:
                return f"{k} 범위 밖 {v}"
            
    return None