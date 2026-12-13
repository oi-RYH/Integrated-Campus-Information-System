# 교육기관 통합 정보 시스템

> Integrated Campus Information System

네트워크구조및설계 기말 프로젝트 — 스마트 캠퍼스 센서 데이터 수집·저장·제어 서비스

---

## 실행 방법

필요한 것은 Docker(Compose 포함)뿐이다. `.env` 없이도 뜬다.

```bash
git clone https://github.com/oi-RYH/Integrated-Campus-Information-System.git
cd Integrated-Campus-Information-System
docker compose up -d --build
```

- 웹 화면: <http://localhost:8000> — 계정 `viewer`(조회) · `manager`(조회 + 환기장치 제어)
- API: `http://localhost:8000/api/v1` — 기동 확인은 `curl http://localhost:8000/api/v1/health`
- 비밀번호 기본값은 `compose.yaml`에 있고 `grading.json`의 `accounts`와 같다. 바꾸려면 `cp .env.example .env` 후 값을 고친다.
- 호스트에 여는 포트는 8000 하나다. 브로커(mosquitto)와 시뮬레이터는 내부 네트워크에만 있다.

```bash
docker compose logs -f app    # 앱 로그
docker compose down           # 종료 (데이터 유지)
docker compose down -v        # 종료 + 저장 데이터 삭제
```

---

## 프로젝트 진행 로드맵

```text
상태  ✅ 완료   ▶ 진행 중   ⬜ 예정

    ●  ✅  0   도구 준비
    │		> 2026-11-30
    ●  ✅  1   키트 맛보기 — 시뮬레이터 · 브로커만 띄우기
    │		> 2026-12-01
    ●  ✅  2   저장소 뼈대
    │		> 2026-12-02
    ●  ✅  3   브로커 보안 — 계정 3개 + ACL, 익명 금지
    │		> 2026-12-03
    ●  ✅  4   설계 결정 메모
    │		> 2026-12-06
    ●  ✅  5   앱 최소 기동 — health 하나
    │		> 2026-12-06
    ●  ✅  6   MQTT 수신
    │		> 2026-12-08
    ●  ✅  7   검증 · 저장
    │		> 2026-12-09
    ●  ✅  8   기기 상태 판정       ┐ 
    │		> 2026-12-09			서로 독립
    ●  ✅  9   경보               ┘
    │		> 2026-12-09
    ●  ✅  10  로그인 · 조회 API
    │		> 2026-12-09
    ●  ✅  11  환기장치 제어        ┐ 
    │		> 2026-12-09			서로 독립
    ●  ✅  12  실시간 SSE         ┘
    │		> 2026-12-09
    ●  ✅  13  웹 화면
    │		> 2026-12-09
    ◆ ── ◆ 중간 점검 — 공개 채점 리포트 1회 제출
    │
    ●  ✅  14  자가 채점 · 고치기 반복
    │		> 2026-12-11
    ◆ ── ◆ W15 브로커 제출용 전환 기한
    │
    ●  ✅  15  제출물 정리
    │		> 2026-12-12
    │
    ◆ ── ◆ W16 제출
```

---

### 세부 로드맵

#### 0. 도구 준비 ✅

```text
├─ ✅ 0a  Docker · Compose · git · Python 3.10+ · 메모리 8GB+ 확인
│		> 2026-11-30
├─ ✅ 0b  작업 폴더 (iCloud 동기화 폴더 밖, 영문 경로)
│		> 2026-11-30
└─ ✅ 0c  키트 clone — 내 저장소와 분리
		> 2026-12-01
```

#### 1. 키트 맛보기 ✅

```text
├─ ✅ 1a  sim.yaml · compose.example.yaml에 학번
│		> 2026-12-01
├─ ✅ 1b  기동 · mosquitto_sub로 메시지 관찰 · vent 명령 · 멱등성 실험
│		> 2026-12-01
├─ ✅ 1c  prefix · 방 · 기기 · QoS 확인, 종류별 측정값 JSON 샘플 저장
│		> 2026-12-01
└─ ✅ 1d  고장 체험 — silent(시간으로만 감지) · dup(seq로 중복 제거)
		> 2026-12-01
```

#### 2. 저장소 뼈대 ✅

```text
├─ ✅ 2a  git init, .gitattributes · .gitignore 먼저
│		> 2026-12-02
├─ ✅ 2b  키트 파일 복사 (sensor-sim · compose · grading · env), 내용 확인
│		> 2026-12-02
├─ ✅ 2c  학번 4곳 통일 · 기기 구성 결정 (예시 12대 그대로)
│		> 2026-12-02
└─ ✅ 2d  AI_LOG.md · README.md, 첫 커밋, GitHub 저장소 push
		> 2026-12-02
```

#### 3. 브로커 보안 ✅

```text
├─ ✅ 3a  secure/ 파일 → mosquitto/, acl의 prefix 치환
│		> 2026-12-02
├─ ✅ 3b  mosquitto · sim만 기동
│		> 2026-12-02
└─ ✅ 3c  확인 4가지 — 익명 거부 · bridge 구독 · bridge 발행 거부 · grader 3건 수신
		> 2026-12-03
```

#### 4. 설계 결정 메모 ✅

```text
├─ ✅ 4a  DB 종류 · 저장 표 구성 · 중복 판정 키
│		> 2026-12-04
├─ ✅ 4b  시간 기준 · prefix 아는 방법 · ack 대기 시간
│		> 2026-12-04
├─ ✅ 4c  실시간 방식 · SSE 인증 · 리버스 프록시 · 운영 환경 차이 · 보관 기간
│		> 2026-12-04
└─ ✅ 4d  구간표 초안 (구간 · 프로토콜 · 포트 · 상대 · 인증 · 고장 증상)
		> 2026-12-06
```

#### 5. 앱 최소 기동 ✅

```text
├─ ✅ 5a  app/ — Dockerfile · 의존성 · main.py
│		> 2026-12-06
├─ ✅ 5b  GET /api/v1/health → {"status": "ok"}
│		> 2026-12-06
└─ ✅ 5c  세 서비스 함께 기동, 호스트 포트는 8000 하나
		> 2026-12-06
```

#### 6. MQTT 수신 ✅

```text
├─ ✅ 6a  bridge 계정으로 접속, on_connect 안에서 구독
│		> 2026-12-06
├─ ✅ 6b  토픽에서 방 · 종류 · 기기 ID 추출, 로그 출력
│		> 2026-12-08
├─ ✅ 6c  브로커 재시작 · 늦은 기동에도 재접속, retain status 수신
│		> 2026-12-08
└─ ✅ 6d  수신 스레드에서 asyncio로 안전하게 넘기기
		> 2026-12-08
```

#### 7. 검증 · 저장 ✅

```text
├─ ✅ 7a  계약 4절 검증 — 필드 누락 · 타입 · 범위, 버린 개수 집계
│		> 2026-12-08
├─ ✅ 7b  (device_id, seq) 중복 제거, received_at 저장
│		> 2026-12-08
└─ ✅ 7c  고장 확인 — dup · malformed · burst · skew, 발행 수 ≈ 저장 수
		> 2026-12-09
```

#### 8. 기기 상태 판정 ✅

```text
├─ ✅ 8a  online · stale(30초, vent 90초) · offline 규칙
│		> 2026-12-09
├─ ✅ 8b  메시지 없이도 시간 흐름으로 stale 판정 (주기 점검)
│		> 2026-12-09
└─ ✅ 8c  고장 확인 — drop → offline, silent → stale, 정상 기기 오표시 없음
		> 2026-12-09
```

#### 9. 경보 ✅

```text
├─ ✅ 9a  6가지 규칙 — overheat · co2_high · overload · over_capacity · door_open_long · fall
│		> 2026-12-09
├─ ✅ 9b  구간당 1건, 끝난 뒤 60초 안 재발은 같은 구간, 30초 안 노출
│		> 2026-12-09
└─ ✅ 9c  고장 확인 — spike 구간마다 1건, 범위 밖 값으로는 경보 없음
		> 2026-12-09
```

#### 10. 로그인 · 조회 API ✅

```text
├─ ✅ 10a  JWT 로그인 (viewer · manager), 서명 키 무작위 생성
│		> 2026-12-09
├─ ✅ 10b  GET /devices · /readings(커서) · /alerts
│		> 2026-12-09
└─ ✅ 10c  오류 코드 401 · 403 · 404 · 422, 필드 이름 계약과 일치
		> 2026-12-09
```

#### 11. 환기장치 제어 ✅

```text
├─ ✅ 11a  POST /devices/{id}/commands — manager만, cmd_id 발행
│		> 2026-12-09
├─ ✅ 11b  acked · state_confirmed · failed, 15초 안 응답
│		> 2026-12-09
└─ ✅ 11c  Idempotency-Key 10분 재사용 · 고장 확인 (no-ack · slow-ack)
		> 2026-12-09
```

#### 12. 실시간 SSE ✅

```text
├─ ✅ 12a  /api/v1/events?token= — reading · alert · status
│		> 2026-12-09
└─ ✅ 12b  연결 후 15초 안 첫 reading, 받는 즉시 전송, 401 처리
		> 2026-12-09
```

#### 13. 웹 화면 ✅

```text
├─ ✅ 13a  로그인 · 토큰 보관 · 로그아웃
│		> 2026-12-09
├─ ✅ 13b  방별 현황 (방 목록은 /devices에서 동적으로) · 상태 · prefix 표시
│		> 2026-12-09
├─ ✅ 13c  실시간 값 · 시각 · 작은 그래프 (EventSource)
│		> 2026-12-09
├─ ✅ 13d  경보 표 · stale/offline 반영
│		> 2026-12-09
├─ ✅ 13e  manager 제어 버튼, viewer는 숨김
│		> 2026-12-09
├─ ✅ 13f  다시 연결 · 토큰 만료 · 값이 몰릴 때
│		> 2026-12-09
├─ ✅ 13g  시스템 구성도에 실제 이벤트
│		> 2026-12-09
└─ ✅ 13h  기기 상세 그래프 화면 (기간 탭 · 십자선 · 실시간 · 경보 기준선)
		> 2026-12-09
```

#### 14. 자가 채점 · 고치기 ✅

```text
├─ ✅ 14a  공개 채점기 완주, 낮은 항목 원인 찾아 수정
│		> 2026-12-11
├─ ✅ 14b  다른 폴더에 clone한 사본으로 채점 완주
│		> 2026-12-11
└─ ✅ 14c  최종 점검 — 익명 거부 · 공개 포트 1개 · .env 미포함 · 비밀값 흔적 없음
		> 2026-12-11
```

#### 15. 제출물 정리 ✅

```text
├─ ✅ 15a  README 실행 방법
│
├─ ✅ 15b  캡처 8장 · 설계 문서 PDF (본문 4쪽 + 부록)
│
└─ ✅ 15c  공개 채점 리포트 · AI_LOG 5건 이상 (유죄 2건 이상)
```
