# Design Note

---

## I. Architecture

### 1. Storage Struct

| 표 | 한 줄의 의미 | 쌓이는 방식 | 주요 칸 |
| :-: | ---- | ---- | -- |
| readings | 측정 메시지 1개 | 추가만 (기록) | device_id · seq · ts · received_at · data |
| devices | 기기 1대 | 덮어쓰기 (현재 상태) | device_id · type · room · status · last_seen |
| alerts | 경보 구간 1개 | 추가 | alert_id · type · device_id · room · started_at · created_at · message |
| commands | 환기 명령 1건 | 추가 (10분간 재사용) | cmd_id · device_id · action · idempotency_key · result · state · created_at |

### 2. Network Segments

| # | 구간 | 거는 쪽 | 프로토콜 | 포트 | 상대를 찾는 이름 | 인증 | 고장 시 증상 |
|---|---|---|---|---|---|---|---|
| 1 | sim ↔ mosquitto | sim | MQTT | 1883 | mosquitto (내부 DNS) | sim 계정 · ACL: 측정값 · status · ack 쓰기, cmd 받기 | 갑자기 끊김 → LWT로 offline / 데이터만 멈춤 → 30초 뒤 stale / 인증 실패 → 기기가 목록에 없음 |
| 2 | app ↔ mosquitto | app | MQTT | 1883 | mosquitto (내부 DNS) | bridge 계정 · ACL: 전부 읽기, cmd만 쓰기 | 기기는 정상인데 30초 뒤 모든 기기 동시에 stale, 명령 failed. 재접속 시 retain status로 회복 |
| 3 | 브라우저 → app (REST) | 브라우저 | HTTP | 8000 (호스트 공개) | localhost | 로그인 → JWT Bearer 헤더 (1시간) · viewer 조회, manager 조회 + 명령 | 페이지 안 열림 · Connection refused / 토큰 만료 시 401 |
| 4 | 브라우저 → app (SSE) | 브라우저 | HTTP (SSE) | 8000 (호스트 공개) | localhost | JWT를 ?token= 쿼리로 | 숫자가 멈추지만 새로고침하면 최신값. 자동 재접속, 토큰 만료면 401 반복 |
| 5 | 채점기 → mosquitto | 채점기 | docker exec → MQTT | 1883 (컨테이너 안) | 127.0.0.1 | Docker 권한 + grader 계정 · ACL: 전부 읽기만 | 채점기가 원본을 못 받음 → 데이터 품질 · 경보 0점 |
| 6 | 채점기 → app | 채점기 | HTTP | 8000 (호스트 공개) | localhost | 3번과 같음 (grading.json 계정) | API 채점 전부 0점 |
| 7 | 채점기 → sim | 채점기 | docker exec | 없음 | sim (서비스 이름) | Docker 권한만 | 고장 주입 실패 → 고장 대응 항목 확인 불가 |


---

## II. Reliability Design

### 1. Device State Assessment

- 방식: 디바이스 표에 상태를 저장하고 갱신
- 이유: 직관적임. 상태가 바뀌는 순간을 한 곳에서 처리해 DB 갱신과 SSE 상태 알림을 함께 보냄
- 갱신 시점:
  - 데이터 수신 -> online, last_seen 즉시 갱신
  - 상태 토픽 수신 -> 즉시 online / offline
  - 점검 작업이 1초마다 last_seen 확인 -> 30초(vent는 90) 넘으면 stale (door 제외)
  - 점검 간격은 1초

### 2. State on Memory

- 대상: 버린 메시지 수, 경보 구간 진행 여부, 마지막 조건 해제 시각, door가 열린 시각
- 선택: 앱 메모리를 작업용 사본으로 사용, 원본은 DB
- 이유: 메시지마다 DB를 읽지 않아 판정이 빠르고 구현이 간단
- 재시작 복구 (재생):
    - 앱 기동 시 DB의 최근 readings를 received_at 순서로 경보 판정 함수에 다시 흘려 진행 상태를 복구
    - 재생 중에는 경보를 내지 않음. alerts 표에 이미 있는 구간은  "경보 냄"으로 표시
    - 이유: 계약상 같은 구간의 두 번째 경보는 중복이라 감점 위험. 재시작해도 구간 정의를 그대로 지킴
    - 판정 규칙이 한 함수에만 있어 정상 판정과 복구 판정이 어긋나지 않음
- 한계:
    - 앱이 꺼져 있을 때의 메시지는 저장 안 됨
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
    - 0-2초: ack 대기, cmd_id가 같은 ack가 오면 "acked"
    - 2초- : 측정값 확인 -> state == 요청한 action && last_cmd == cmd_id이면 "state_confirmed"
    - 10초: 둘 다 없을 때 "failed"
- 숫자 근거:
    - ack 2초: 시뮬레이터는 0.05초 주기로 명령 처리하고 ack 보냄. 여유를 둬서 2초
    - 마감 10초: 15초 제한까지 5초 여유 두기
- 늦은 ack: 채점기의 slow-ack는 9-13초 지연. 2초 대기로는 못 잡지만 측정값으로 확인되므로 결과는 동일. 응답 후 도착한 ack는 로그만 남김
- 재전송 없음: ack가 없어도 명령을 다시 보내지 않음
- last_cmd 확인 이유: 명령 전 보고가 늦게 오거나 원래 켜져 있던 경우의 "on"을 이번 명령의 결과로 오인하지 않기 위함
- 둘 다 없을 때 failed인 이유: 확인할 방법이 없음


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

### 6. Reverse Proxy

- 선택: 구현 안 함
- 이유: 추가 점수는 없고 SSE 함정만 증가. 네트워크에 집중

### 7. Data Retention

- 선택: 지우지 않기
- 이유:
    - 채점 중 삭제 위험 없음. 계약상 마지막 15초를 뺀 모든 메시지가 조회되어야 함
    - 지금 규모는 SQLite로 충분 함
- commands: 삭제하지 않고, 10분 지난 Idempotency-Key는 재사용 안 함 (조회 시 시간 조건으로 처리)

---

## IV. Report Analysis
