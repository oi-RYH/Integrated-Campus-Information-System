"""SQLite 저장. MainThread(asyncio)에서만 쓴다 — DESIGN-NOTE III-1."""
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