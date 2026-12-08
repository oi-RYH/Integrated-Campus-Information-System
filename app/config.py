import hashlib
import os

STUDENT_ID = os.environ["STUDENT_ID"]
MQTT_HOST = os.environ.get("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.environ.get("MQTT_PORT", "1883"))
MQTT_USER = os.environ["MQTT_USER"]
MQTT_PW = os.environ["MQTT_PW"]

PREFIX = "inu/s" + hashlib.sha256(STUDENT_ID.encode()).hexdigest()[:4]
DB_PATH = os.environ.get("DB_PATH", "/data/app.db")