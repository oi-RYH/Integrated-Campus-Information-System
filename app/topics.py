"""토픽 잘라 읽기 (DESIGN-NOTE II-5)."""
import config

# 꼬리로 허용하는 세 가지. 집합이라 in 검사가 빠름
TAILS = {"status", "ack", "cmd"}


def parse_topic(topic):
    """<prefix>/<방>/<종류>/<기기ID>[/꼬리] → dict. 모양이 다르면 None."""
    head = config.PREFIX + "/"

    if not topic.startswith(head):
        return None

    # 앞의 prefix 길이만큼 자름
    # / 로 나눠 리스트로 만듬
    parts = topic[len(head):].split("/")
    
    if len(parts) == 3:
        # 길이가 3이면 측정값
        tail = "data"
    elif len(parts) == 4 and parts[3] in TAILS:
        # 길이가 4고 끝이 status, ack, cmd 중 하나면 그 꼬리
        tail = parts[3]
    else:
        # 그 밖은 모르는 토픽
        return None

    room, kind, device_id = parts[:3]

    # 빈칸이 있으면 false로 취급
    if not (room and kind and device_id):
        return None

    # 결과를 딕셔너리로 리턴
    return {"room": room, "type": kind, "device_id": device_id, "tail": tail}