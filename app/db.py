"""SQLite 저장. MainThread(asyncio)에서만 쓴다 — DESIGN-NOTE III-1(DB 선택) · III-9(스레드)."""
import json
import logging
import sqlite3

import config

log = logging.getLogger("db")
conn = None

# 처음이면 표를 만들고 재시작이면 이미 있는 표 그대로 사용
SCHEMA = """
CREATE TABLE IF NOT EXISTS readings (
    device_id   TEXT    NOT NULL,
    seq         INTEGER NOT NULL,
    ts          INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    data        TEXT    NOT NULL,
    UNIQUE (device_id, seq)
);

-- 기기 1대 = 1줄, 덮어쓰기 (DESIGN-NOTE I-1 · II-1)
CREATE TABLE IF NOT EXISTS devices (
    device_id   TEXT PRIMARY KEY,
    type        TEXT NOT NULL,
    room        TEXT NOT NULL,
    last_status TEXT,
    last_seen   INTEGER,
    status      TEXT NOT NULL
);

-- 경보 구간 1개 = 1줄, 추가만. alert_id는 "a-<id>" (DESIGN-NOTE I-1 · II-8)
CREATE TABLE IF NOT EXISTS alerts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    type       TEXT    NOT NULL,
    device_id  TEXT    NOT NULL,
    room       TEXT    NOT NULL,
    started_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    message    TEXT    NOT NULL
);

-- 명령 1건 = 1줄. result: pending(처리 중) → acked · state_confirmed · failed (DESIGN-NOTE II-4)
CREATE TABLE IF NOT EXISTS commands (
    cmd_id     TEXT PRIMARY KEY,
    idem_key   TEXT,
    device_id  TEXT    NOT NULL,
    action     TEXT    NOT NULL,
    result     TEXT    NOT NULL,
    state      TEXT,
    created_at INTEGER NOT NULL,
    done_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_commands_key ON commands (idem_key, device_id, created_at);

-- 기기별 수신 시각 순서로 찾기 (재시작 재생, readings 조회의 from · to)
CREATE INDEX IF NOT EXISTS idx_readings_device_received ON readings (device_id, received_at);
"""

DEVICE_COLS = ("device_id", "type", "room", "last_status", "last_seen", "status")


def open_db():
    global conn
    conn = sqlite3.connect(config.DB_PATH)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.executescript(SCHEMA)
    n = conn.execute("SELECT COUNT(*) FROM readings").fetchone()[0]
    log.info("DB 열림 %s (readings %d건)", config.DB_PATH, n)


def close_db():
    if conn is not None:
        conn.close()


# 토픽의 device_id를 받음.
def insert_reading(device_id, msg, received_at):
    """새로 저장했으면 True, 같은 (device_id, seq)가 이미 있으면 False."""
    cur = conn.execute(
        "INSERT OR IGNORE INTO readings (device_id, seq, ts, received_at, data) VALUES (?, ?, ?, ?, ?)",
        (device_id, msg["seq"], msg["ts"], received_at, json.dumps(msg["data"], ensure_ascii=False)),
    )
    # commit은 부르는 쪽(ingest)이 메시지 하나 단위로 한 번에 함

    # 실제로 들어갔으면 1, UNIQUE에 막혔으면 0. 중복 개수 셀 수 있음
    return cur.rowcount == 1


def load_devices():
    """앱 시작 때 devices 표 전체를 dict 목록으로."""
    rows = conn.execute(f"SELECT {', '.join(DEVICE_COLS)} FROM devices").fetchall()
    return [dict(zip(DEVICE_COLS, r)) for r in rows]


def save_device(d):
    """기기 한 줄을 넣거나 덮어씀. commit은 부르는 쪽이 함."""
    conn.execute(
        "INSERT INTO devices (device_id, type, room, last_status, last_seen, status) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(device_id) DO UPDATE SET type=excluded.type, room=excluded.room, "
        "last_status=excluded.last_status, last_seen=excluded.last_seen, status=excluded.status",
        tuple(d[c] for c in DEVICE_COLS),
    )


def insert_alert(kind, device_id, room, started_at, created_at, message):
    """경보 한 줄 추가하고 번호(id)를 돌려줌. commit은 부르는 쪽이 함."""
    cur = conn.execute(
        "INSERT INTO alerts (type, device_id, room, started_at, created_at, message) VALUES (?, ?, ?, ?, ?, ?)",
        (kind, device_id, room, started_at, created_at, message),
    )
    return cur.lastrowid


def alert_exists(kind, device_id, started_at):
    row = conn.execute(
        "SELECT 1 FROM alerts WHERE type=? AND device_id=? AND started_at=? LIMIT 1", (kind, device_id, started_at)
    ).fetchone()
    return row is not None


def readings_since(device_id, since_ms):
    """재시작 재생용: since_ms 이전의 마지막 1건 + 그 뒤 전부, 받은 순서대로 [(received_at, data dict)]."""
    prev = conn.execute(
        "SELECT received_at, data FROM readings WHERE device_id=? AND received_at<=? "
        "ORDER BY received_at DESC, rowid DESC LIMIT 1", (device_id, since_ms),
    ).fetchall()
    rows = conn.execute(
        "SELECT received_at, data FROM readings WHERE device_id=? AND received_at>? ORDER BY received_at, rowid",
        (device_id, since_ms),
    ).fetchall()
    return [(t, json.loads(d)) for t, d in prev + rows]


def door_readings_since_closed(device_id):
    """재시작 재생용: 마지막 closed 뒤에 온 door 메시지 전부 (없으면 빈 목록)."""
    last_closed = conn.execute(
        "SELECT MAX(rowid) FROM readings WHERE device_id=? AND json_extract(data, '$.state')='closed'", (device_id,)
    ).fetchone()[0] or 0
    rows = conn.execute(
        "SELECT received_at, data FROM readings WHERE device_id=? AND rowid>? ORDER BY rowid", (device_id, last_closed)
    ).fetchall()
    return [(t, json.loads(d)) for t, d in rows]


def select_readings(device_id, frm, to, after_seq, limit):
    """조회 API용: seq 오름차순 [(seq, ts, received_at, data 글자)]. frm · to는 received_at 기준(양 끝 포함)."""
    sql = "SELECT seq, ts, received_at, data FROM readings WHERE device_id=?"
    args = [device_id]
    if after_seq is not None:
        sql += " AND seq>?"
        args.append(after_seq)
    if frm is not None:
        sql += " AND received_at>=?"
        args.append(frm)
    if to is not None:
        sql += " AND received_at<=?"
        args.append(to)
    # INDEXED BY: seq 순서로 읽는 색인을 쓰게 고정 (정렬 없이 limit개만 읽고 멈춤)
    sql = sql.replace("FROM readings", "FROM readings INDEXED BY sqlite_autoindex_readings_1")
    return conn.execute(sql + " ORDER BY seq LIMIT ?", args + [limit]).fetchall()


def select_alerts(frm, to):
    """조회 API용: 만든 순서대로 [(id, type, device_id, room, started_at, created_at, message)]. frm · to는 created_at 기준."""
    sql = "SELECT id, type, device_id, room, started_at, created_at, message FROM alerts WHERE 1=1"
    args = []
    if frm is not None:
        sql += " AND created_at>=?"
        args.append(frm)
    if to is not None:
        sql += " AND created_at<=?"
        args.append(to)
    return conn.execute(sql + " ORDER BY id", args).fetchall()


def insert_command(cmd_id, key, device_id, action, created_at):
    """명령 한 줄을 pending으로 추가. commit은 부르는 쪽이 함."""
    conn.execute(
        "INSERT INTO commands (cmd_id, idem_key, device_id, action, result, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
        (cmd_id, key, device_id, action, created_at),
    )


def finish_command(cmd_id, result, state, done_at):
    conn.execute("UPDATE commands SET result=?, state=?, done_at=? WHERE cmd_id=?", (result, state, done_at, cmd_id))


def find_command(device_id, key, since_ms):
    """같은 기기 · 같은 Idempotency-Key로 since_ms 뒤에 만든 명령의 cmd_id (없으면 None)."""
    row = conn.execute(
        "SELECT cmd_id FROM commands WHERE idem_key=? AND device_id=? AND created_at>=? ORDER BY created_at DESC LIMIT 1",
        (key, device_id, since_ms),
    ).fetchone()
    return row[0] if row else None


def get_command(cmd_id):
    row = conn.execute("SELECT cmd_id, device_id, result, state FROM commands WHERE cmd_id=?", (cmd_id,)).fetchone()
    return {"cmd_id": row[0], "device_id": row[1], "result": row[2], "state": row[3]}


def fail_pending_commands(done_at):
    """앱 시작 때: 처리 중으로 남은 명령을 failed로. 바꾼 줄 수를 돌려줌."""
    return conn.execute("UPDATE commands SET result='failed', done_at=? WHERE result='pending'", (done_at,)).rowcount


def last_state(device_id):
    """기기가 마지막으로 보고한 state (없으면 None)."""
    row = conn.execute(
        "SELECT json_extract(data, '$.state') FROM readings WHERE device_id=? ORDER BY received_at DESC, rowid DESC LIMIT 1",
        (device_id,),
    ).fetchone()
    return row[0] if row else None
