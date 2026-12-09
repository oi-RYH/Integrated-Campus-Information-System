/* 교육기관 통합 정보 시스템 — 대시보드 (브라우저에서 실행)
   13a: 로그인 · 토큰 보관 · 로그아웃
   13b: 기기 목록을 받아 방마다 표로 보여 줌 · 위 막대에 토픽 prefix
   13c: 실시간 값(SSE) · 수신 시각 · 작은 그래프
   13d: 경보 표(5건씩) · 경보가 난 기기 줄 표시
   13e: manager만 보이는 환풍기 단추
   13g: 구성도 위로 실제 이벤트가 쪽지로 지나감 (그리기는 scene.js) */

const API = "/api/v1";              // 같은 주소(origin)의 API라서 CORS 설정이 필요 없음
const KEY = "icis.session";         // sessionStorage 이름표

const $ = id => document.getElementById(id);

/* ── 세션: {token, role, username} ──────────────────────────────
   sessionStorage: 새로고침해도 남고, 탭을 닫으면 사라짐 */
let session = null;

function loadSession() {
  try {
    session = JSON.parse(sessionStorage.getItem(KEY));
  } catch {
    session = null;
  }
}

function saveSession(s) {
  session = s;
  if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
  else sessionStorage.removeItem(KEY);
}

/* ── API 호출: 토큰을 헤더에 붙이고, 401이면 로그인 화면으로 ──── */
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (session) headers["Authorization"] = "Bearer " + session.token;
  if (options.body) headers["Content-Type"] = "application/json";
  const res = await fetch(API + path, { ...options, headers });
  if (res.status === 401 && session) {
    // 토큰이 만료됐거나 서버의 서명 키가 바뀜 → 다시 로그인
    logout("로그인이 만료되었습니다. 다시 로그인해 주세요.");
    throw new Error("401");
  }
  return res;
}

/* ── 화면 전환 ─────────────────────────────────────────────── */
function show(view) {
  $("view-login").hidden = view !== "login";
  $("view-dash").hidden = view !== "dash";
  $("who").hidden = view !== "dash";
}

function enterDashboard(list) {
  $("who-name").textContent = `${session.username} (${session.role})`;
  show("dash");
  startScene();
  if (list) renderDevices(list);
  else loadDevices();
  loadPrefix();
  loadAlerts();
  openStream();
  clearInterval(tick);
  tick = setInterval(updateAges, 1000);              // "n초 전"은 1초마다 다시 계산
}

function logout(message = "") {
  closeStream();
  alerts.clear();
  alertPage = 0;
  // 표를 비움: 다음에 다른 계정(역할)으로 들어오면 단추 유무가 달라지므로 처음부터 다시 만듦
  rows.clear();
  shape = "";
  $("rooms").replaceChildren();
  clearInterval(tick);
  saveSession(null);
  $("login-error").textContent = message;
  $("password").value = "";
  show("login");
}

/* ── 방별 현황 ─────────────────────────────────────────────
   서버가 주는 기기 한 대: {device_id, type, room, status, last_seen}
   방 이름과 기기 이름은 전부 서버가 준 목록에서 나옴 (여기에 적어 둔 이름은 없음) */
const STATUS_KO = { online: "정상", stale: "멈춤", offline: "끊김" };
const SPARK_N = 30;                 // 작은 그래프에 쓰는 최근 점 개수
const HISTORY_MS = 5 * 60 * 1000;   // 처음 들어왔을 때 채워 넣는 기간
const HISTORY_IMU_MS = 30 * 1000;   // imu는 1초에 여러 건이라 짧게만
let tick = 0;
const rows = new Map();             // device_id → {device, points, 화면의 칸들}
let shape = "";                     // 지금 그려 둔 표의 구성 (방과 기기 목록). 달라졌을 때만 표를 새로 만듦

const isNum = v => typeof v === "number" && Number.isFinite(v);

/* imu 한 메시지(샘플 여러 개)를 숫자 하나로: 가장 큰 가속도 크기 √(ax²+ay²+az²) */
function imuPeak(data) {
  if (!Array.isArray(data.samples) || !Array.isArray(data.fields)) return undefined;
  const ix = ["ax", "ay", "az"].map(name => data.fields.indexOf(name));
  if (ix.includes(-1)) return undefined;
  let peak;
  for (const s of data.samples) {
    const g = Math.hypot(s[ix[0]], s[ix[1]], s[ix[2]]);
    if (isNum(g) && (peak === undefined || g > peak)) peak = g;
  }
  return peak;
}

/* 기기 종류마다 "data에서 무엇을 대표값으로 보여 줄지". states가 있으면 숫자가 아니라 상태(계단 그래프) */
const KIND = {
  env:       { value: d => d.temperature, unit: "°C", dp: 1, sub: d => (isNum(d.humidity) ? `습도 ${d.humidity.toFixed(0)}%` : "") },
  co2:       { value: d => d.co2, unit: "ppm", dp: 0 },
  occupancy: { value: d => d.count, unit: "명", dp: 0, sub: d => (isNum(d.capacity) ? `정원 ${d.capacity}` : "") },
  power:     { value: d => d.power, unit: "W", dp: 1 },
  imu:       { value: imuPeak, unit: "g", dp: 2, sub: () => "최대 가속도" },
  door:      { value: d => d.state, states: ["closed", "open"] },
  vent:      { value: d => d.state, states: ["off", "on"], command: true },   // 추이 칸은 manager의 단추 자리
};
/* 모르는 종류: data의 첫 번째 숫자를 보여 줌 */
const OTHER = { value: d => Object.values(d).find(isNum), unit: "", dp: 1 };
const kindOf = type => KIND[type] || OTHER;

/* 서버에서 온 글자는 반드시 textContent로 넣음: 기기 이름은 MQTT 토픽에서 온 값이라 태그로 해석되면 안 됨 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const SVG = "http://www.w3.org/2000/svg";

function ago(ms) {
  if (ms == null) return "받은 적 없음";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}초 전`;
  if (s < 3600) return `${Math.floor(s / 60)}분 ${s % 60}초 전`;
  return `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분 전`;
}

function note(text, retry) {
  const box = $("rooms-note");
  box.textContent = text;
  box.hidden = !text;
  if (text && retry) {
    const button = el("button", "btn btn-quiet", "다시 시도");
    button.type = "button";
    button.addEventListener("click", loadDevices);
    box.append(button);
  }
}

/* 위 막대의 prefix: 브라우저는 학번을 모르므로 서버에 물어봄. 못 받아도 나머지 화면은 그대로 씀 */
async function loadPrefix() {
  try {
    const res = await api("/meta");
    if (!res.ok) return;
    const chip = $("prefix");
    chip.textContent = (await res.json()).prefix;
    chip.hidden = false;
  } catch {
    /* 401이면 api()가 이미 로그인 화면으로 보냄 */
  }
}

async function loadDevices() {
  try {
    const res = await api("/devices");
    if (!res.ok) throw new Error(String(res.status));
    renderDevices(await res.json());
  } catch (e) {
    if (session) note("기기 목록을 불러오지 못했습니다.", true);   // 401이면 api()가 이미 로그인 화면으로 보냄
  }
}

function renderDevices(list) {
  note(list.length ? "" : "아직 들어온 기기가 없습니다. 센서가 메시지를 보내면 여기에 나타납니다.");
  // 방 이름순, 방 안에서는 기기 이름순
  list.sort((a, b) => a.room.localeCompare(b.room) || a.device_id.localeCompare(b.device_id));
  const next = list.map(d => `${d.room}/${d.device_id}/${d.type}`).join("|");
  if (next !== shape) {
    shape = next;
    buildRooms(list);
  }
  for (const d of list) {
    const row = rows.get(d.device_id);
    row.device = d;
    row.seen = d.last_seen;
    paintStatus(row);
    if (!row.asked) loadHistory(row);
  }
  updateAges();
}

/* 표의 뼈대는 구성이 바뀔 때만 만듦. 평소에는 칸의 글자만 바꿔서, 누르는 도중에 단추가 사라지는 일이 없게 함 */
function buildRooms(list) {
  const box = $("rooms");
  const old = new Map(rows);          // 구성이 바뀌어도 이미 모은 값은 이어서 씀
  box.replaceChildren();
  rows.clear();
  const byRoom = new Map();
  for (const d of list) {
    if (!byRoom.has(d.room)) byRoom.set(d.room, []);
    byRoom.get(d.room).push(d);
  }
  for (const [room, devices] of byRoom) {
    const table = el("table", "room");
    const caption = el("caption");
    caption.append(el("b", "", room), el("span", "", `기기 ${devices.length}대`));
    const head = el("tr");
    for (const [label, cls] of [["기기", ""], ["값", ""], ["추이", ""], ["수신", "ago"], ["상태", "state"]]) {
      const th = el("th", cls, label);
      th.scope = "col";
      head.append(th);
    }
    const thead = el("thead");
    thead.append(head);
    const tbody = el("tbody");
    for (const d of devices) {
      const tr = el("tr");
      const value = el("b"), unit = el("span", "unit"), sub = el("small");
      const val = el("td", "val");
      val.append(value, unit, sub);
      const trend = el("td");
      let line = null, button = null;
      if (kindOf(d.type).command) {
        // 단추는 manager일 때만 만듦. viewer 화면에는 아예 없음 (서버도 viewer의 명령은 403으로 거절)
        if (session.role === "manager") {
          button = el("button", "btn");
          button.type = "button";
          button.addEventListener("click", () => sendCommand(rows.get(d.device_id)));
          trend.append(button);
        }
      } else {
        const svg = document.createElementNS(SVG, "svg");
        svg.setAttribute("class", "spark");
        svg.setAttribute("viewBox", "0 0 72 22");
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", `${d.device_id} 최근 추이`);
        line = document.createElementNS(SVG, "polyline");
        svg.append(line);
        trend.append(svg);
      }
      const agoCell = el("td", "ago");
      const pill = el("span", "st");
      const state = el("td", "state");
      state.append(pill);
      tr.append(el("td", "id", d.device_id), val, trend, agoCell, state);
      tbody.append(tr);
      const before = old.get(d.device_id);
      const row = { device: d, seen: d.last_seen, points: before ? before.points : [], asked: before ? before.asked : false,
                    busy: before ? before.busy : false, note: before ? before.note : "", hint: before ? before.hint : null,
                    tr, value, unit, sub, line, button, agoCell, pill };
      rows.set(d.device_id, row);
      paintValue(row);
    }
    table.append(caption, thead, tbody);
    box.append(table);
  }
}

function paintStatus(row) {
  const status = row.device.status;
  const known = status in STATUS_KO;
  row.tr.className = (known ? `is-${status}` : "") + (row.alarmUntil > Date.now() ? " is-alarm" : "");
  row.pill.className = known ? `st st-${status}` : "st";
  row.pill.textContent = known ? STATUS_KO[status] : "확인 중";
}

function updateAges() {
  const now = Date.now();
  for (const row of rows.values()) {
    row.agoCell.textContent = ago(row.seen);
    if (row.noteUntil && row.noteUntil <= now && !row.busy) {   // 명령 결과 글자는 잠시 뒤 지움
      row.noteUntil = 0;
      row.note = "";
      paintValue(row);
    }
    if (row.alarmUntil && row.alarmUntil <= now) {     // 경보 표시 시간이 끝난 줄은 원래 색으로
      row.alarmUntil = 0;
      paintStatus(row);
    }
  }
}

/* ── 값과 작은 그래프 ────────────────────────────────────────
   기기마다 최근 점 30개: {seq, ts, v, data}. v는 종류별 대표값(숫자, 또는 상태 글자) */
function addPoints(row, items) {
  const kind = kindOf(row.device.type);
  const seen = new Set(row.points.map(p => p.seq));
  for (const item of items) {
    if (seen.has(item.seq) || !item.data || typeof item.data !== "object") continue;
    const v = kind.value(item.data);
    if (kind.states ? !kind.states.includes(v) : !isNum(v)) continue;
    row.points.push({ seq: item.seq, ts: item.ts, v, data: item.data });
    seen.add(item.seq);
  }
  row.points.sort((a, b) => a.ts - b.ts);
  if (row.points.length > SPARK_N) row.points.splice(0, row.points.length - SPARK_N);
}

function paintValue(row) {
  const kind = kindOf(row.device.type);
  const last = row.points[row.points.length - 1];
  // hint: 명령 응답이 알려 준 상태. 다음 측정값이 올 때까지만 대신 보여 줌
  const shown = row.hint || (last && last.v);
  row.value.textContent = shown == null || shown === false ? "–" : kind.states ? shown : shown.toFixed(kind.dp);
  row.unit.textContent = last && kind.unit ? kind.unit : "";
  row.sub.textContent = row.note || (last && kind.sub ? kind.sub(last.data) : "");
  if (row.line) row.line.setAttribute("points", sparkPoints(row.points, kind));
  if (row.button) {
    row.button.textContent = shown === "on" ? "끄기" : "켜기";
    row.button.disabled = row.busy || !kind.states.includes(shown);     // 상태를 아직 모르면 누를 수 없음
    row.button.setAttribute("aria-busy", String(row.busy));
    row.button.setAttribute("aria-label", `${row.device.device_id} ${row.button.textContent}`);
  }
}

/* 점들을 72×22 칸 안의 선 좌표로. 상태값이면 계단 모양(바뀌는 순간에만 꺾임) */
function sparkPoints(points, kind) {
  if (points.length < 2) return "";
  const ys = points.map(p => (kind.states ? kind.states.indexOf(p.v) : p.v));
  const lo = kind.states ? 0 : Math.min(...ys), hi = kind.states ? kind.states.length - 1 : Math.max(...ys);
  const range = hi - lo || 1;
  const x = i => (i / (points.length - 1) * 70 + 1).toFixed(1);
  const y = v => (20 - (v - lo) / range * 18).toFixed(1);
  const out = [];
  ys.forEach((v, i) => {
    out.push(`${x(i)},${y(v)}`);
    if (kind.states && i + 1 < ys.length) out.push(`${x(i + 1)},${y(v)}`);
  });
  return out.join(" ");
}

/* 처음 한 번: 최근 값을 받아 그래프를 채움. 기준 시각은 서버가 알려 준 last_seen이라 브라우저 시계가 달라도 됨 */
async function loadHistory(row) {
  const d = row.device;
  if (d.last_seen == null) return;      // 받은 적 없는 기기: 나중에 /devices를 다시 받을 때 시도
  row.asked = true;
  const span = d.type === "imu" ? HISTORY_IMU_MS : HISTORY_MS;
  let cursor = null;
  const items = [];
  try {
    // 한 번에 1000건씩. 보통 한 번이면 끝나고, 값이 몰렸을 때만 이어서 읽음 (최대 3번)
    for (let page = 0; page < 3; page++) {
      const query = `device_id=${encodeURIComponent(d.device_id)}&from=${d.last_seen - span}&limit=1000` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res = await api("/readings?" + query);
      if (!res.ok) return;
      const body = await res.json();
      items.push(...body.items);
      cursor = body.next;
      if (!cursor) break;
    }
  } catch {
    return;                             // 못 받아도 실시간 값으로 그래프가 채워짐
  }
  // imu는 실시간에서 1초에 1건만 오므로, 과거 값도 1초에 1건으로 맞춤
  const picked = d.type === "imu" ? thin(items, 1000) : items;
  addPoints(row, picked.slice(-SPARK_N * 2));
  paintValue(row);
}

function thin(items, gapMs) {
  const out = [];
  let lastTs = -Infinity;
  for (const item of items) {
    if (item.ts - lastTs >= gapMs) {
      out.push(item);
      lastTs = item.ts;
    }
  }
  return out;
}

/* ── 실시간 수신 (SSE) ───────────────────────────────────────
   EventSource는 헤더를 붙일 수 없어 토큰을 주소에 넣음. 끊기면 브라우저가 알아서 다시 접속 */
let stream = null;
const dirty = new Set();              // 값이 바뀐 줄. 화면은 한 프레임에 한 번만 고침 (값이 몰려와도 멈추지 않게)
let frame = 0;

function openStream() {
  closeStream();
  stream = new EventSource(`${API}/events?token=${encodeURIComponent(session.token)}`);
  stream.addEventListener("reading", onReading);
  stream.addEventListener("status", onStatus);
  stream.addEventListener("alert", onAlert);
  stream.addEventListener("open", onStreamOpen);
  stream.addEventListener("error", onStreamError);
}

function closeStream() {
  clearTimeout(retry);
  if (stream) stream.close();
  stream = null;
  $("live").hidden = true;
}

let opened = 0;
let retry = 0;
function onStreamOpen() {
  $("live").hidden = false;
  $("live").textContent = "실시간";
  $("live").classList.remove("is-down");
  // 다시 연결된 경우: 끊긴 동안 바뀐 상태를 놓쳤을 수 있으니 목록을 새로 받음
  if (opened++ > 0) { loadDevices(); loadAlerts(); }
}

function onStreamError() {
  $("live").hidden = false;
  $("live").textContent = "다시 연결 중";
  $("live").classList.add("is-down");
  // 서버가 접속을 거절하면(토큰 만료 등) 브라우저는 다시 시도하지 않음 → 토큰이 살아 있는지 확인
  // 401이면 api()가 로그인 화면으로 보내고(session이 비워짐), 그 밖의 경우(서버가 잠깐 꺼짐 · 접속 한도)는 3초 뒤 다시 접속
  if (stream && stream.readyState === EventSource.CLOSED) {
    const again = () => { if (session) { clearTimeout(retry); retry = setTimeout(openStream, 3000); } };
    api("/devices").then(again, again);
  }
}

function onReading(event) {
  let item;
  try { item = JSON.parse(event.data); } catch { return; }
  const row = rows.get(item.device_id);
  if (!row) { loadDevices(); return; }      // 처음 보는 기기: 목록을 새로 받아 표에 넣음
  row.seen = Date.now();
  flowReading();
  if (!row.busy) row.hint = null;           // 실제 측정값이 왔으니 응답으로 추측한 상태는 버림
  addPoints(row, [item]);
  dirty.add(row);
  if (!frame) frame = requestAnimationFrame(paintDirty);
}

function paintDirty() {
  frame = 0;
  for (const row of dirty) {
    paintValue(row);
    row.agoCell.textContent = ago(row.seen);
  }
  dirty.clear();
}

function onStatus(event) {
  let item;
  try { item = JSON.parse(event.data); } catch { return; }
  const row = rows.get(item.device_id);
  if (!row) { loadDevices(); return; }
  row.device.status = item.status;
  paintStatus(row);
  if (item.status !== "online" && item.status in STATUS_KO) scene.badge("sim", `${item.device_id} ${STATUS_KO[item.status]}`);
}

/* ── 구성도 ───────────────────────────────────────────────
   쪽지는 "방금 이런 일이 있었다"를 다시 보여 주는 그림임: 브라우저가 이벤트를 받은 순간에 sim에서 출발시킴
   (실제 메시지는 그 전에 이미 sim → mosquitto → app → DB를 지나 화면에 도착해 있음) */
const FLOW_GAP_MS = 300;              // 측정값 쪽지는 0.3초에 하나까지만 그림 (값이 몰려와도 화면이 밀리지 않게)
let scene = null;
let flowAt = 0;

function startScene() {
  if (!scene) scene = createScene($("scene"));
  syncPause();
}

function syncPause() {
  $("pause").setAttribute("aria-pressed", String(scene.paused));
  $("pause").textContent = scene.paused ? "흐름 재생" : "흐름 멈춤";
}

function flowReading() {
  const now = Date.now();
  if (now - flowAt < FLOW_GAP_MS) return;
  flowAt = now;
  scene.send(["sim-broker", "broker-app", "app-db"], "reading");             // 받아서 장부에 적고
  setTimeout(() => scene.send(["app-browser"], "push", 500), 1300);         // 화면으로 내보냄
}

/* ── 환풍기 명령 (manager) ───────────────────────────────────
   응답: {cmd_id, result, state}. result = acked(기기가 응답) · state_confirmed(응답은 없었지만 상태로 확인) · failed
   서버가 최대 10초 기다린 뒤 답하므로 그동안 단추를 잠가 둠 */
const RESULT_KO = { acked: "적용됨", state_confirmed: "적용됨 (상태 확인)", failed: "실패 (응답 없음)" };
const NOTE_MS = 15 * 1000;            // 명령 결과 글자를 보여 두는 시간

function newKey() {
  // 누를 때마다 새 열쇠. 같은 열쇠로 다시 보내면 서버가 명령을 또 내보내지 않고 앞의 결과를 돌려줌
  if (crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function sendCommand(row) {
  if (!row || row.busy) return;
  const action = row.button.textContent === "끄기" ? "off" : "on";
  row.busy = true;
  row.noteUntil = 0;
  row.note = "명령 보내는 중";
  paintValue(row);
  scene.send(["browser-app", "app-broker", "broker-sim"], "cmd", 450);        // 명령이 가는 길
  try {
    const res = await api(`/devices/${encodeURIComponent(row.device.device_id)}/commands`, {
      method: "POST",
      headers: { "Idempotency-Key": newKey() },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      const body = await res.json();
      row.note = RESULT_KO[body.result] || body.result;
      if (body.state) row.hint = body.state;
      if (body.result === "acked") scene.send(["sim-broker", "broker-app", "app-browser"], "ack", 450);   // ack가 돌아오는 길
      if (body.result === "failed") scene.badge("sim", "응답 없음");
    } else {
      row.note = res.status === 403 ? "권한이 없습니다" : `명령 실패 (${res.status})`;
    }
  } catch {
    if (!session) return;               // 401: 이미 로그인 화면으로 돌아감
    row.note = "명령을 보내지 못했습니다";
  }
  // 표가 다시 만들어졌을 수 있으니 지금 화면에 있는 줄을 찾아 고침
  const now = rows.get(row.device.device_id) || row;
  now.busy = false;
  now.note = row.note;
  now.noteUntil = Date.now() + NOTE_MS;
  now.hint = row.hint;
  paintValue(now);
}

/* ── 경보 ─────────────────────────────────────────────────
   서버가 주는 경보 한 건: {alert_id, type, device_id, room, started_at, created_at, message}
   처음에 /alerts로 전부 받고, 그 뒤로는 실시간 alert 이벤트를 앞에 붙임. 같은 alert_id는 한 번만 */
const ALERT_PAGE = 5;                 // 한 쪽에 보이는 건수
const ALARM_MARK_MS = 30 * 1000;      // 경보가 난 기기 줄을 물들여 두는 시간
const alerts = new Map();             // alert_id → 경보
let alertPage = 0;

const two = n => String(n).padStart(2, "0");
function clock(ms) {
  const d = new Date(ms), today = new Date();
  const time = `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  return d.toDateString() === today.toDateString() ? time : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`;
}

async function loadAlerts() {
  try {
    const res = await api("/alerts");
    if (!res.ok) return;
    for (const a of (await res.json()).items) alerts.set(a.alert_id, a);
    renderAlerts();
  } catch {
    /* 401이면 api()가 이미 로그인 화면으로 보냄 */
  }
}

function renderAlerts(freshId) {
  const list = [...alerts.values()].sort((a, b) => b.created_at - a.created_at);
  const pages = Math.max(1, Math.ceil(list.length / ALERT_PAGE));
  alertPage = Math.min(Math.max(alertPage, 0), pages - 1);
  $("alert-count").textContent = `${list.length}건`;
  const body = $("alerts");
  body.replaceChildren();
  if (!list.length) {
    const cell = el("td", "none", "아직 경보가 없습니다.");
    cell.colSpan = 4;
    const tr = el("tr");
    tr.append(cell);
    body.append(tr);
  }
  for (const a of list.slice(alertPage * ALERT_PAGE, (alertPage + 1) * ALERT_PAGE)) {
    const tr = el("tr", a.alert_id === freshId ? "new" : "");
    const what = el("td");
    what.append(el("span", "kind", a.type), el("span", "msg", a.message));
    tr.append(el("td", "when", clock(a.started_at)), what, el("td", "", a.room), el("td", "", a.device_id));
    body.append(tr);
  }
  $("pager").hidden = list.length <= ALERT_PAGE;
  $("pg-now").textContent = `${alertPage + 1} / ${pages}`;
  $("pg-prev").disabled = alertPage === 0;
  $("pg-next").disabled = alertPage >= pages - 1;
}

function onAlert(event) {
  let a;
  try { a = JSON.parse(event.data); } catch { return; }
  if (alerts.has(a.alert_id)) return;
  alerts.set(a.alert_id, a);
  renderAlerts(a.alert_id);           // 다른 쪽을 보고 있으면 그 쪽에 그대로 두고 건수만 늘어남
  scene.send(["sim-broker", "broker-app", "app-browser"], "alert");
  scene.badge("app", `경보 ${a.type}`);
  const row = rows.get(a.device_id);
  if (row) {
    row.alarmUntil = Date.now() + ALARM_MARK_MS;
    paintStatus(row);
  }
}

/* ── 로그인 ────────────────────────────────────────────────── */
async function onLogin(event) {
  event.preventDefault();             // 폼의 기본 동작(페이지 새로 열기)을 막음
  const button = $("login-button");
  const username = $("username").value.trim();
  button.disabled = true;
  $("login-error").textContent = "";
  try {
    const res = await fetch(API + "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: $("password").value }),
    });
    if (res.status === 401) {
      $("login-error").textContent = "아이디 또는 비밀번호가 틀렸습니다.";
      return;
    }
    if (!res.ok) {
      $("login-error").textContent = `로그인 실패 (${res.status})`;
      return;
    }
    const body = await res.json();
    saveSession({ token: body.access_token, role: body.role, username });
    enterDashboard();
  } catch {
    $("login-error").textContent = "서버에 연결할 수 없습니다.";
  } finally {
    button.disabled = false;
  }
}

/* ── 시작 ──────────────────────────────────────────────────── */
async function start() {
  $("login-form").addEventListener("submit", onLogin);
  $("logout").addEventListener("click", () => logout());
  $("pause").addEventListener("click", () => { scene.setPaused(!scene.paused); syncPause(); });
  $("pg-prev").addEventListener("click", () => { alertPage--; renderAlerts(); });
  $("pg-next").addEventListener("click", () => { alertPage++; renderAlerts(); });
  loadSession();
  if (!session) {
    show("login");
    return;
  }
  // 보관해 둔 토큰이 아직 유효한지 서버에 물어봄 (401이면 api()가 로그인 화면으로 보냄)
  try {
    const res = await api("/devices");
    enterDashboard(res.ok ? await res.json() : null);
  } catch {
    if (session) logout("서버에 연결할 수 없습니다.");
  }
}

start();
