import hashlib
import os

STUDENT_ID = os.environ["STUDENT_ID"]
MQTT_HOST = os.environ.get("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.environ.get("MQTT_PORT", "1883"))
MQTT_USER = os.environ["MQTT_USER"]
MQTT_PW = os.environ["MQTT_PW"]

PREFIX = "inu/s" + hashlib.sha256(STUDENT_ID.encode()).hexdigest()[:4]
DB_PATH = os.environ.get("DB_PATH", "/data/app.db")

# 로그인 계정 (계약 2절). 비밀번호는 compose의 환경 변수로 받음
ACCOUNTS = {
    "viewer": {"password": os.environ.get("VIEWER_PW", ""), "role": "viewer"},
    "manager": {"password": os.environ.get("MANAGER_PW", ""), "role": "manager"},
}
JWT_SECRET = os.environ.get("JWT_SECRET", "")          # 비어 있으면 auth.py가 파일에서 읽거나 새로 만듦
JWT_SECRET_FILE = os.environ.get("JWT_SECRET_FILE", "/data/jwt_secret")
TOKEN_TTL_S = 3600                                     # 토큰 수명 1시간 (DESIGN-NOTE III-5)
