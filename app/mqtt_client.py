import logging
import time
import topics

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion

import config

log = logging.getLogger("mqtt")

# version 2 콜백의 정해진 모양. client와 reason_code만 사용
def on_connect(client, userdata, flags, reason_code, properties):
    # reason_code: 접속 결과 코드. 비밀번호 틀리면 Not Authorized
    if reason_code.is_failure:
        log.warning("접속 실패: %s", reason_code)
        return
    topic = f"{config.PREFIX}/#"
    
    # 구독. door와 vent가 QoS 1로 보내기 때문에 최대 QoS를 1까지 받음
    client.subscribe(topic, qos=1)
    log.info("접속 성공, 구독: %s (이전 세션 유지: %s)", topic, flags.session_present)


def on_disconnect(client, userdata, flags, reason_code, properties):
    if reason_code.is_failure:
        log.warning("접속 끊김: %s (자동 재접속 대기)", reason_code)
    else:
        log.info("접속 종료: %s", reason_code)


def on_message(client, userdata, msg):
    # 받자마자 서버 수신 시각 기록 (계약: 모든 판정은 received_at 기준)
    received_at = int(time.time() * 1000)

    # 토픽 함수로 토픽 잘라서 읽음
    t = topics.parse_topic(msg.topic)

    # 모양이 이상하면 경고만 찍고 넘어감. 앱은 죽지 않음
    if t is None:
        log.warning("모르는 토픽 무시: %s", msg.topic)
        return

    # 내가 보낸 명령이 # 구독으로 되돌아온 것(II-5). 자기 명령은 무시.
    if t["tail"] == "cmd":
        return

    # 무전기 스레드 → asyncio로 쪽지 넘기기. queue에 직접 넣지 않고 "손 비면 넣어 줘"라고 부탁
    item = {**t, "payload": msg.payload, "received_at": received_at}
    userdata["loop"].call_soon_threadsafe(userdata["queue"].put_nowait, item)

def start(loop, queue):
    # 고정 이름 + clean_session=False: 앱이 꺼져 있는 동안 온 메시지를 브로커가 보관해 둠 (DESIGN-NOTE)
    client_id = "app-" + config.PREFIX.rsplit("/", 1)[-1]
    client = mqtt.Client(CallbackAPIVersion.VERSION2, client_id=client_id, clean_session=False,
                         userdata={"loop": loop, "queue": queue})

    # 호출부호 bridge와 비밀번호. Connect 패킷의 username/password 칸
    client.username_pw_set(config.MQTT_USER, config.MQTT_PW)

    # 콜백 등록. 콜백: 이 일이 생기면 이 함수를 불러라
    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message

    # 끊기면 1초 뒤 재시도. 계속 실패하면 주기를 2, 4, 8 .. 최대 10초까지 늘림
    client.reconnect_delay_set(min_delay=1, max_delay=10)

    # "접속해줘"라는 부탁만 하고 바로 돌아옴. connect는 브로커가 아직 안 떴으면
    # 그 자리에서 오류로 죽음. depends_on은 시작 순서만 보장해서 브로커 늦을 수 있음
    client.connect_async(config.MQTT_HOST, config.MQTT_PORT, keepalive=30)
    client.loop_start()
    return client


def stop(client):
    # 브로커에게 끊겠다는 메시지를 보냄
    client.disconnect()

    # 무전기 스레드 멈춤
    client.loop_stop()
