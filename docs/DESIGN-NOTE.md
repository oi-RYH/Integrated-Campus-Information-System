# Design Note

---

## I. Architecture

### 1. Storage Struct

| 표 | 한 줄의 의미 | 쌓이는 방식 | 주요 칸 |
| :-: | ---- | ---- | -- |
| readings | 측정 메시지 1개 | 추가만 (기록) | device_id · seq · ts · received_at · data |
| devices | 기기 1대 | 덮어쓰기 (현재 상태) | device_id · type · room · last_status · last_seen · status |
| alerts | 경보 구간 1개 | 추가 | alert_id · type · device_id · room · started_at · created_at · message |
| commands | 환기 명령 1건 | 추가 (10분간 재사용) | cmd_id · device_id · action · idem_key · result · state · created_at |

### 2. Network Segments

| # | 구간 | 거는 쪽 | 프로토콜 | 포트 | 상대를 찾는 이름 | 인증 | 고장 시 증상 |
|---|---|---|---|---|---|---|---|
| 1 | sim ↔ mosquitto | sim | MQTT | 1883 | mosquitto (내부 DNS) | sim 계정 · ACL: 측정값 · status · ack 쓰기, cmd 받기 | 갑자기 끊김 → LWT로 offline / 데이터만 멈춤 → 30초 뒤 stale / 인증 실패 → 기기가 목록에 없음 |
| 2 | app ↔ mosquitto | app | MQTT | 1883 | mosquitto (내부 DNS) | bridge 계정 · ACL: 전부 읽기, cmd만 쓰기 | 기기는 정상인데 30초 뒤 모든 기기 동시에 stale, 명령 failed. 재접속 뒤 데이터 수신으로 회복 (쌓여 있던 QoS 1 메시지는 즉시, 그 밖은 기기 보고 주기 안) |
| 3 | 브라우저 → app (REST) | 브라우저 | HTTP | 8000 (호스트 공개) | localhost | 로그인 → JWT Bearer 헤더 (1시간) · viewer 조회, manager 조회 + 명령 | 페이지 안 열림 · Connection refused / 토큰 만료 시 401 |
| 4 | 브라우저 → app (SSE) | 브라우저 | HTTP (SSE) | 8000 (호스트 공개) | localhost | JWT를 ?token= 쿼리로 | 숫자가 멈추지만 새로고침하면 최신값. 자동 재접속, 토큰 만료면 401 반복 |
| 5 | 채점기 → mosquitto | 채점기 | docker exec → MQTT | 1883 (컨테이너 안) | 127.0.0.1 | Docker 권한 + grader 계정 · ACL: 전부 읽기만 | 채점기가 원본을 못 받음 → 데이터 품질 · 경보 0점 |
| 6 | 채점기 → app | 채점기 | HTTP | 8000 (호스트 공개) | localhost | 3번과 같음 (grading.json 계정) | API 채점 전부 0점 |
| 7 | 채점기 → sim | 채점기 | docker exec | 없음 | sim (서비스 이름) | Docker 권한만 | 고장 주입 실패 → 고장 대응 항목 확인 불가 |


---

## II. Reliability Design

### 1. Device State Assessment

- 방식: 사실 두 개를 따로 저장, 상태는 계약 3절 순서대로 계산해서 devices 표에 저장
    - last_status: status 토픽으로만 갱신 (online·offline·없음)
    - last_seen: 데이터 수신으로만 갱신
- 계산 순서 (계약 3절 그대로, 위에서부터):
    1. if last_status == offline
    offline
    2. else if door 아님 && 지금 - max(last_seen, app 시작 시간, online 복귀 시각) > 30s (vent는 90s)
    stale
    3. else 
    online (status를 아직 못 받았어도 데이터가 오면 online)
- 계산 시점: status 수신, 데이터 수신, 0.5초 점검. status · 데이터 수신 때는 매번 DB 갱신(last_status · last_seen 기록), 0.5초 점검은 상태가 바뀐 기기만 DB 갱신. SSE status 전송은 상태가 바뀔 때만
- 이유:
    - 계약 표와 1:1 일치시키기 위함.
    - 데이터가 offline 뒤에 도착(QoS 1 재전송, clash 고장)해도 offline 풀리지 않음. 복귀는 status online으로만
- stale 기준 시각 = max(last_seen, 앱 시작 시각, online 복귀 시각):
    - 원칙: "online인데 조용한 시간"만 잼. 앱이 꺼져 있던 시간과 기기가 offline이던 시간은 빼고 계산
    - online 복귀 시각 = last_status가 online이 아니다가(offline · 없음) online으로 바뀐 순간. 이미 online인데 retain status가 다시 온 경우(재구독)는 복귀로 보지 않음 → silent 중인 기기의 stale 판정이 늦어지지 않음
    - 이유: 계약의 stale은 "online인데 30초 넘게 데이터 없음". 복귀 직후 기기는 online이 된 지 0초라 해당하지 않음. 복귀 시각을 빼면 drop 30초 뒤 복귀한 기기가 첫 데이터까지(co2 최대 10초, vent 최대 30초) stale로 표시됨 (실측: 복귀 후 7.8초간 stale)
    - 복귀 시각은 메모리에만 둠 (재시작하면 앱 시작 시각이 그 역할을 대신함)
    - last_seen이 없으면(첫 기동, DB 비어 있음) 앱 시작 시각을 사용
    - 이유: 앱이 꺼져 있어 못 들은 시간을 기기 탓으로 돌리지 않기 위함. 재시작 · 첫 기동 직후 정상 기기가 한꺼번에 stale로 표시되는 것 방지 (3초 넘는 오표시 2건 이상이면 0점)
    - 대가: 앱 시작 직후 진짜로 stale 기기는 감지가 최대 30초(vent 90초) 늦음
- 버린 대안: 데이터 수신이 오면 상태를 online으로. (계약 3절과 어긋나서 변경)
- offline 중 도착한 데이터: 버리지 않음. 저장·경보 판정·last_seen 갱신은 하고 상태는 offline 유지
- 구현 (devices.py):
    - last_seen은 입력 검증(II-6)을 통과한 데이터로만 갱신. 중복(dup)도 기기가 살아 있다는 증거라 갱신
    - 시간 점검 주기 0.5초 → stale은 기준 초과 후 0.5초 안에 표시
    - 방: status 토픽의 방으로 덮어씀, 데이터 토픽의 방은 처음 본 기기일 때만 (II-5)
    - 측정값 저장과 기기 갱신을 메시지 하나당 한 트랜잭션으로 묶음 (둘 중 하나만 남지 않음)
    - devices 표는 재시작 때 메모리로 다시 불러옴 → 재시작 직후 상태 유지
- 실측 (2026-12-09):
    - drop: 고장 명령 → 브로커 LWT 0.16초, LWT 수신 → 상태 offline 1ms 미만. 복귀는 status online 수신 즉시 online (co2 30초 · vent 40초 drop, stale 거치지 않음)
    - silent: 마지막 데이터 후 30.35초에 stale (vent 90.0초), 데이터 다시 오면 즉시 online. door는 silent 130초에도 online
    - 앱 재시작: 12대 불러옴, 40초 동안 상태 변화 없음 (잘못된 stale 없음)
    - 브로커 재시작: 2대가 1.14초 offline 후 복귀 (오표시 기준 3초 미만)
    - clash: status가 1초 간격으로 offline · online을 번갈아 옴 → 마지막 status를 그대로 따름
    - topic-typo: 방 이름 그대로(r405), 대문자 방의 유령 기기 없음, 데이터는 빠짐없이 저장

### 2. State on Memory

- 대상: 버린 메시지 수, 경보 구간 진행 여부, 마지막 조건 해제 시각, door가 열린 시각
- 선택: 앱 메모리를 작업용 사본으로 사용, 원본은 DB
- 이유: 메시지마다 DB를 읽지 않아 판정이 빠르고 구현이 간단
- 재시작 복구 (재생):
    - 앱 기동 시 DB의 최근 readings를 received_at 순서로 경보 판정 함수에 다시 흘려 진행 상태를 복구
    - 재생 중에는 경보를 내지 않음. alerts 표에 이미 있는 구간은  "경보 냄"으로 표시
    - 이유: 계약상 같은 구간의 두 번째 경보는 중복이라 감점 위험. 재시작해도 구간 정의를 그대로 지킴
    - 판정 규칙이 한 함수에만 있어 정상 판정과 복구 판정이 어긋나지 않음
    - 재생 범위: 기기마다 "60초 이전의 마지막 1건 + 최근 60초 전부". 60초보다 오래된 구간 끝은 다음 판정에 영향이 없기 때문 (II-8의 60초 규칙)
    - door: 마지막 closed 뒤의 메시지를 재생해 열린 시각을 복구. 그 열림의 경보를 이미 냈는지는 alerts 표의 (기기, started_at)으로 확인
    - 측정값 저장과 경보 저장은 한 트랜잭션 → 저장된 구간은 경보도 저장된 것으로 보고 재생함
- 한계:
    - 앱이 꺼져 있을 때의 메시지: QoS 1은 브로커가 보관 후 전달, QoS 0은 처음 몇 초분만 보관될 수 있음 (II-7)
    - 버린 메시지는 복구하지 않음

### 3. Deduplication

- 키: (device_id, seq)
- 방식: readings 표에 UNIQUE(device_id, seq) 제약, INSERT OR IGNORE로 저장
- 이유:
    - DB가 최종 보증. 앱이 재시작해도 이미 저장된 메시지는 다시 들어가지 않음
    - 저장 결과로 새 메시지인지 판단 -> 새 메시지일 때만 경보 판정·SSE 전송
- 막는 대상: dup 고장(같은 seq 두 번 발행), QoS 1 재전송
- 한계: 시뮬레이터가 재시작하면 seq 다시 0부터 -> 예전 seq와 겹친 새 메시지를 중복으로 오인

### 4. Command Confirmation (vent)

- 응답 제한: 15초 안
- 흐름:
    - 0초: 명령 발송 전에 cmd_id용 대기함을 만들고, 이때부터 ack와 측정값을 모두 모음
    - 0-2초: cmd_id가 같은 ack가 오면 즉시 "acked"
    - 2초: ack가 없으면 대기함 확인
        -> state == 요청한 action && last_cmd == cmd_id인 측정값이 이미 있으면 즉시 "state_confirmed"
    - 2-10초: 위 조건의 측정값이 오는 순간 "state_confirmed"
    - 10초: 둘 다 없으면 "failed"
- 0초부터 듣는 이유: vent는 명령을 받으면 주기와 상관없이 즉시 측정값을 한 번 보냄(0.05초 안으로), 다음 보고는 30초 뒤.
- 대기함을 발송 전에 만드는 이유: 발송 뒤에 만들면 0.05초 만에 온 측정값이 대기함보다 먼저 지나갈 수 있음
- 숫자 근거:
    - ack 2초: 시뮬레이터는 0.05초 주기로 명령 처리하고 ack 보냄. 여유를 둬서 2초
    - 마감 10초: 15초 제한까지 5초 여유 두기
- 늦은 ack: 채점기의 slow-ack는 9-13초 지연. 2초 대기로는 못 잡지만 측정값으로 확인되므로 결과는 동일. 응답 후 도착한 ack는 로그만 남김
- 재전송 없음: ack가 없어도 명령을 다시 보내지 않음
- last_cmd 확인 이유: 명령 전 보고가 늦게 오거나 원래 켜져 있던 경우의 "on"을 이번 명령의 결과로 오인하지 않기 위함
- 둘 다 없을 때 failed인 이유: 확인할 방법이 없음
- 같은 Idempotency-Key (10분 안):
    - 명부: commands 표 하나. result에 pending(처리 중) 상태 추가
    - 흐름:
        - 표에 키 없음 → pending으로 한 줄 저장 → cmd 발송 → 결과가 나오면 그 줄 갱신 → 응답
        - pending → 0.2초마다 다시 확인, 끝나면 같은 응답 (cmd 발송 안 함)
        - 결과 있음 → 저장된 응답 그대로
    - 이유: 첫 요청이 처리 중(최대 10초)일 때 같은 키가 오면, 완료된 것만 확인하는 방식은 cmd를 두 번 보내고 cmd_id도 달라짐. 응답이 늦어서 다시 누르는 것이 재요청의 흔한 경우
    - 경합 없음: 요청 처리는 asyncio 단일 스레드, "찾기 → 저장" 사이에 await 없음
    - 재시작: 완료된 줄은 DB에 남아 10분 규칙 유지. 시작 시 남은 pending은 failed로 바꿈 (결과를 확인할 방법이 없음)
    - 버린 대안: 메모리의 처리 중 명부 + 표 (명부가 둘이라 복잡, 재시작하면 처리 중 소실)
- 구현 (`app/commands.py`, `commands` 표):
    - cmd_id: `c-` + 무작위 16진수 12자. 명령마다 새로 만듦
    - 대기함: 메모리 dict (cmd_id → 요청한 action, 받은 ack, 상태 확인 여부). 응답을 기다리는 동안만 존재
    - ack는 `ingest`가 ack 토픽에서, 측정값은 검증을 통과한 vent 메시지에서 대기함에 넣음 (중복 메시지도 확인에 사용)
    - 2-10초 사이에 ack가 먼저 오면 "acked" (계약: acked = ack 수신). 측정값이 이미 있으면 2초에 "state_confirmed"로 끝나므로, 이 경우는 측정값이 유실됐을 때만 생김
    - ack의 result가 ok가 아니면(rejected) 즉시 "failed"
    - 응답의 state: acked는 ack의 state, state_confirmed는 요청한 action, failed는 기기가 마지막으로 보고한 state (확인된 적 없으면 null)
    - Idempotency-Key 범위: 같은 기기 + 같은 키 + 10분 안. 키가 없으면 매번 새 명령
    - 기기가 offline · stale이어도 명령은 보냄: 표시된 상태가 실제보다 늦을 수 있고, 못 받았으면 10초 뒤 failed로 드러남
    - 브로커와 끊겨 있으면 보내지 않고 바로 failed: 끊긴 채 발행하면 클라이언트 라이브러리가 쌓아 뒀다가 재접속 때 보내서, 실패로 응답한 명령이 한참 뒤에 실행될 수 있음
- 실측:
    - 정상: acked, 응답 0.04-0.05초
    - no-ack: state_confirmed, 응답 2.01초
    - slow-ack 12초: state_confirmed 2.01초, cmd 1건, 상태 뒤집힘 0. 12초 뒤 온 ack는 "늦은 ack" 로그만
    - slow-ack 1초: acked 1.06초
    - 기기 끊김(drop): failed 10.01초, cmd 1건
    - 처리 중(no-ack)에 같은 키 5개 동시 요청: cmd_id 1개, cmd 1건, 5개 모두 같은 응답
    - 처리 중 앱 재시작: 시작할 때 pending 1건 → failed, 같은 키 재요청은 그 failed를 돌려주고 cmd를 보내지 않음
- 한계:
    - failed는 "확인하지 못함"이지 "실행되지 않음"이 아님. 기기는 명령을 실행했는데 ack와 측정값이 둘 다 유실된 경우에도 failed가 됨. 다음 정기 측정값(30초 주기)으로 화면의 state는 맞춰짐

### 5. Topic Parsing

- 토픽 모양: <prefix>/<방>/<종류>/<기기ID>[/status | /ack | /cmd]
    - /cmd는 무시: app이 보낸 명령이 # 구독으로 되돌아온 것
- 기기 구분: <기기ID>로만 구분 (방은 기기를 구분하는 키가 아님)
- 종류: 토픽의 <종류>
- 방:
    - status 토픽의 <방>으로 정하고, status가 올 때마다 그 값으로 덮어씀
    - 데이터 토픽의 <방>은 방이 아직 없을 때만 사용, 기존 방을 바꾸지 않음
- 이유:
    - topic-typo 고장은 데이터 토픽의 방 이름만 대문자로 바꿈. 내용과 status 토픽은 그대로
    - 토픽을 그대로 믿으면 기기의 방이 바뀌거나 유령 기기가 생김 -> 기기 목록·경보 room 오류
    - status는 retain이라 구독 직후 가장 먼저 도착하므로 대부분 status로 방이 정해짐
- typo 토픽의 메시지: 버리지 않고 정상 저장 (채점기는 토픽의 종류·기기ID만 보고 방은 무시 -> 버리면 저장률 감점)
- 버린 대안:
    - 토픽 그대로 사용
    - 방 이름을 소문자로 변환 (채점 때 방 이름이 바뀌어서 원래 대문자가 섞인 이름이면 망가짐)

### 6. Input Validation

- 위치: 저장·경보·SSE 전에 한 곳(validate.py)에서 판정. 통과한 메시지만 다음 단계로
- 선택: 판정 결과를 키트의 채점 규칙 파일(rules.py)과 똑같이 맞춤
- 이유:
    - rules.py 머리말에 "채점기와 참조 구현이 같은 규칙을 쓴다"고 명시. 교수님이 정한 기준의 실제 구현으로 봄
    - 더 엄격하면 정상 메시지를 버려 저장률 감점, 더 느슨하면 잘못된 값 저장으로 감점. 같게 맞추는 것이 유일한 안전한 선택
- 규칙:
    - 최상위: JSON 객체, device_id · seq · ts · data 존재, data는 객체, seq · ts는 유한한 숫자
    - 숫자: bool · NaN · Infinity는 숫자로 보지 않음 (파이썬은 True를 1로, json은 NaN을 받아들임)
    - door · vent: state 허용값만 검사
    - imu: samples 1개 이상, 샘플마다 6개 이상의 숫자, 앞 3개 |값|≤16, 다음 3개 |값|≤2000
    - 그 밖의 종류: data가 비어 있지 않고, 계약 표에 있는 키만 범위 검사
    - device_id · type은 토픽 값을 씀. 본문 값과 달라도 버리지 않음
    - ts 범위는 검사하지 않음 (III-8)
- 계약 문구와 다른 곳 (교수님께 질의 예정):
    - imu 샘플: 계약 "6개 값" vs 규칙 "6개 이상"
    - vent power: 계약 표는 0~20000 vs 규칙은 state만 검사
    - 시뮬레이터가 실제로 보내는 메시지에서는 두 기준의 결과가 같음
- 버린 메시지: 개수를 세고 이유와 함께 경고 로그
- 검증 (malformed 120초): 거부 856건 = DB의 seq 빠짐 856건, 기기별로 일치. 앱 재시작 없음
- 버린 대안: 계약 문구만으로 판정 (계약에 없는 경우를 임의로 정해야 하고, 규칙 파일과 어긋날 위험)

### 7. MQTT Session

- 선택: 고정 client_id(app-<prefix 뒷칸>) + clean_session=False, 브로커에 queue_qos0_messages true
- 이유:
    - 기본(clean session)이면 앱 재시작 중 온 메시지를 브로커가 버림. 실측: 재시작 1회 0.37초, imu 1~2건 손실
    - 손실 자체보다 드문 메시지가 문제. 재시작 중 door open을 놓치면 문 상태가 틀리고 door_open_long 경보도 사라짐
- 보장 범위 (실측):
    - QoS 1 (door·vent·status): MQTT 표준대로 보관. vent만 구독한 세션을 65초 끊어도 보고 2건 모두 보관
    - QoS 0 (env·co2·occupancy·power·imu): 표준상 "최대 한 번"이라 보관 의무 없음. queue_qos0_messages는 mosquitto 고유 기능. 전체 구독(#) 끊김 시험 8회 중 3회는 전부 보관, 5회는 끊긴 뒤 앞 약 2~9초분만 보관하고 나머지는 버림. 원인은 브로커 로그(log_type all)로도 확인 못 함. 같은 설정의 빈 브로커에서는 재현 안 됨
- 대가:
    - 보관됐던 메시지의 received_at은 재접속 시각 (꺼져 있던 시간만큼 늦음)
    - QoS 1 재전송으로 같은 메시지가 다시 올 수 있음 → II-3 UNIQUE로 막음
    - 같은 client_id로 두 번째 앱이 붙으면 앞의 연결이 끊김 (앱은 하나뿐)
- 변하지 않는 것: 브로커 재시작은 persistence false라 세션도 사라짐 (이전과 같음)
- 남는 한계: 종료 순간 이미 받았지만 처리 전(asyncio 큐 안)인 메시지는 사라짐. 평소 0~1건
- 버린 대안:
    - clean session 유지: 단순하지만 재시작 중 door · vent 손실
    - 세션만 켜고 QoS 0 보관 끄기: QoS 0 손실이 늘기만 하고 얻는 것 없음

### 8. Alert Episodes

- 규칙 (계약 5절): 경보 1건 = 구간 1개
    - 시작: 조건을 만족하는 메시지 수신. 그 메시지의 received_at이 started_at
    - 끝: 조건을 만족하지 않는 메시지 수신
    - 끝난 뒤 60초 안에 다시 만족하면 같은 구간으로 보고 경보를 내지 않음
    - door_open_long: open 뒤 closed 없이 120초가 지난 시점이 시작. 열려 있는 동안 open이 또 와도 열린 시각을 바꾸지 않음
- 기기마다 기억하는 것: 구간 진행 중 여부, 마지막으로 구간이 끝난 시각 (door는 열린 시각, 경보 냈는지)
- 경보를 내는 시점:
    - 조건을 만족하는 첫 메시지를 처리하는 즉시 (기다리거나 모으지 않음) → 계약 30초, 수업 목표 28초 대비 수 ms
    - door는 0.5초 주기 점검으로 120초 경과를 확인
    - 120초를 넘긴 직후 점검보다 closed가 먼저 오면, 그 closed 메시지에서 경보를 냄 (점검 주기 0.5초 사이에 닫히는 경우를 놓치지 않기 위함)
- 입력: 입력 검증(II-6)을 통과하고 중복이 아닌(II-3) 메시지만. 범위 밖 값 · 같은 seq 재수신으로는 경보가 나지 않음
- 조건에 필요한 값이 없는 메시지: 조건을 만족하지 않은 것으로 봄 (구간을 끝냄). 키트 규칙 파일과 같은 처리
- room: devices 표의 방(status 토픽 기준, II-5)
- alert_id: "a-" + alerts 표의 자동 증가 번호 (재시작해도 겹치지 않음)
- 검증 (2026-12-09): DB의 측정값에 키트 규칙 파일의 구간 계산 · 대조 함수를 그대로 적용해 우리 alerts 표와 비교
    - 시나리오: spike 6종(env · co2 · power · occupancy · imu · door), 30초 쉬고 재발, 90초 넘게 쉬고 재발, 구간 도중 앱 재시작, 문 열림 도중 앱 재시작, malformed 20초
    - 결과: 정답 구간 7개 = 경보 7건. 탐지 7 · 늦음 0 · 놓침 0 · 오경보 0 · 중복 0. 지연 0.0초 (door 0.2초)
- 한계:
    - 60초 경계: 우리 수신 시각과 채점 쪽 수신 시각이 수 ms 다를 수 있어, 쉰 시간이 정확히 60초 근처면 판단이 갈릴 수 있음
    - 앱이 꺼진 동안 보관됐다가 한꺼번에 온 메시지(II-7)는 수신 시각이 몰려 구간 길이가 실제와 다르게 계산됨
- 버린 대안: 조건을 만족하는 메시지마다 경보 (구간 개념 없음 → 중복 감점), 일정 시간 동안 같은 경보 억제 (계약의 구간 정의와 다름)

---

## III. Design Choices

### 1. DB

- 선택: SQLite (appdata:/data 볼륨의 파일 하나)
- 버린 대안: PostgreSQL (별도 db 컨테이너)
- 이유:
  - 이 프로젝트의 중점은 sim–mosquitto–app 사이의 네트워킹이라고 생각. DB 운영에 드는 노력을 네트워킹에 사용하는게 맞다고 판단함
  - 동시 쓰기: DB에 쓰는 주체는 앱 하나뿐이라 SQLite의 "쓰기는 한 번에 하나" 제약이 문제 되지 않음
  - 저장량: 기기 12대가 수 초 간격으로 보내 초당 수 건 수준이라 파일 DB로 충분함
  - 컨테이너 · 비밀번호 · 포트가 늘지 않아 구성이 단순함

### 2. Measured-Values Data Saving Method

- 선택: JSON 문자열 그대로 한 칸에 저장
- 버린 대안: 값마다 칸 나누기
- 이유:
  - 간단함. 기기마다 데이터 모양이 달라 칸을 나누면 대부분 비게 됨. imu의 samples 배열은 칸으로 표현 어려움
  - 계약에 "데이터를 받은 그대로 돌려주라"고 명시
  - 값 기준 판정은 메시지를 받는 순간 메모리에서 함. DB에서 값으로 검색할 일이 거의 없음

### 3. Topic Prefix

- 선택: 앱이 STUDENT_ID 환경변수로 prefix 직접 계산(sim과 같은 공식)
- 버린 대안: compose에 MQTT_PREFIX 환경변수 따로 두기
- 이유:
    - 학번을 한 곳에서만 관리.
    - prefix를 따로 두면 학번과 prefix를 둘 다 맞춰야 하고, 하나만 바꾸면 아무런 메시지도 받지 못함

### 4. Real-time Delivery

- 선택: SEE
- 이유:
    - 계약과 채점기가 SSE. WebSocket은 채점용 SSE까지 두 개 구현해야 함
    - 대시보드는 서버 -> 브라우저 한 방향이 충분

### 5. SSE Authentication & Token Lifetime

- 방식: 로그인 JWT를 ?token= 쿼리로 전달
- 토큰 수명: 1시간
- 이유: 기능 확인 중 대시보드를 오래 켜둘 예정. 자주 다시 로그인은 불편
- 서명 키 (JWT_SECRET):
    - 우선순위: 환경 변수 JWT_SECRET -> /data/jwt_secret 파일 -> 둘 다 없으면 무작위로 만들어 파일에 저장
    - 이유: 켤 때마다 새 키를 만들면 앱 재시작 시 발급된 토큰이 전부 401. 채점기는 GET만 401 후 재로그인하고 SSE · 명령은 처음 토큰을 계속 씀 -> SSE · 제어 점수 위험
    - 계약 0절 준수: 기본값을 코드 · compose에 적지 않음. 키는 무작위이고 appdata 볼륨에만 있어 저장소에 들어가지 않음
    - 볼륨을 지우면(down -v) 새 키 생성 -> 기존 토큰 무효 (의도된 동작)
- 버린 대안: 켤 때마다 새 무작위 키 (재시작하면 1시간 토큰 수명이 무의미)
- 구현 (auth.py):
    - 라이브러리 PyJWT, 서명 HS256. 토큰 내용: sub(사용자) · role · iat · exp
    - 계정 2개(viewer · manager), 비밀번호는 환경 변수 VIEWER_PW · MANAGER_PW. 비교는 hmac.compare_digest (걸린 시간으로 추측 못 하게). 비밀번호가 비어 있는 계정은 로그인 불가
    - 키 파일 권한 0600. 키 값은 로그에 남기지 않고 출처(환경 변수 · 파일 · 새로 생성)만 남김
    - 헤더 없음도 401로 직접 처리 (FastAPI의 HTTPBearer 기본 동작은 403이라 계약과 다름)
    - 검증: 재시작 전 받은 토큰이 재시작 후에도 200. 위조 · 서명 변조 토큰 401

### 6. Reverse Proxy

- 선택: 구현 안 함
- 이유: 추가 점수는 없고 SSE 함정만 증가. 네트워크에 집중

### 7. Data Retention

- 선택: 지우지 않기
- 이유:
    - 채점 중 삭제 위험 없음. 계약상 마지막 15초를 뺀 모든 메시지가 조회되어야 함
    - 지금 규모는 SQLite로 충분 함
- commands: 삭제하지 않고, 10분 지난 Idempotency-Key는 재사용 안 함 (조회 시 시간 조건으로 처리)

### 8. Time Basis

- 선택: 모든 시각 판단을 received_at(서버가 on_message에서 찍은 시각, epoch ms)으로 함
    - readings 조회의 from·to, stale 판정, 경보 구간, 재시작 재생 순서
- ts(기기 시각)는 저장·응답만 하고 판단에 쓰지 않음, 범위 검사도 안 함
- 이유:
    - 계약이 조회 기준을 서버 수신 시각으로 정함
    - 기기 시계는 틀릴 수 있음. 실측 (skew 30초): ts만 +3600초 틀어지고 received_at은 5초 간격 그대로
    - ts로 걸렀다면 틀어진 메시지가 조회 범위에서 사라져 저장률 감점
- received_at을 찍는 위치: 큐에 넣기 전 on_message 첫 줄. 큐 대기 · DB 쓰기 시간이 섞이지 않음
- 대가: II-7로 보관됐던 메시지는 실제 발생보다 늦은 시각이 찍힘
- 버린 대안: ts 기준 (기기 시계를 믿어야 함), ts와 received_at 차이가 크면 버리기 (계약 근거 없음, 저장률 감점)

### 9. REST API

- 구조: api.py에 /api/v1 경로를 모음. DB를 읽는 엔드포인트는 모두 async def
    - 이유: sqlite 연결은 만든 스레드(MainThread)에서만 쓸 수 있음. 일반 def 엔드포인트는 스레드 풀에서 실행되어 오류
- /devices: 메모리의 기기 명부를 응답. status는 응답하는 순간 다시 계산 (0.5초 점검 주기를 기다리지 않음)
- /readings:
    - 커서 = 앞 페이지의 마지막 seq (문자열). 다음 페이지는 seq > 커서
    - 이유: seq 오름차순이 계약이고 (device_id, seq)에 UNIQUE 색인이 있어 건너뛰기(OFFSET) 없이 이어 읽음. 조회 도중 새 메시지가 저장돼도 빠짐 · 겹침 없음
    - limit + 1건을 읽어 다음 페이지 유무 판단. 없으면 next = null
    - data는 저장해 둔 JSON 글자를 응답에 그대로 끼워 넣음 (받은 그대로 반환, imu 10000건 응답에서 다시 풀고 묶는 시간 절약)
    - from · to: received_at 기준, 양 끝 포함
    - 없는 device_id → 404, device_id 누락 · limit 범위 밖(1~10000) · 숫자 아닌 from · to · cursor → 422
- /alerts: from · to는 created_at 기준, 만든 순서(alert_id 번호순)
- 오류 본문은 모두 JSON ({"detail": ...})
- 실측: imu 10000건 한 페이지 172ms, power 10000건 한도 27ms
- 한계: 큰 조회가 도는 동안(최대 약 0.2초) 같은 스레드의 메시지 처리가 잠깐 밀림. received_at은 무전기 스레드에서 먼저 찍으므로 시각 기록에는 영향 없음

---

## IV. Report Analysis
