/* 교육기관 통합 정보 시스템 — 대시보드 (브라우저에서 실행)
   13a: 로그인 · 토큰 보관 · 로그아웃
   13b: 기기 목록을 받아 방마다 표로 보여 줌 · 위 막대에 토픽 prefix */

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
  if (list) renderDevices(list);
  else loadDevices();
  loadPrefix();
  clearInterval(timers.poll);
  clearInterval(timers.tick);
  timers.poll = setInterval(loadDevices, POLL_MS);   // 13c에서 실시간 수신(SSE)으로 바꿀 자리
  timers.tick = setInterval(updateAges, 1000);       // "n초 전"은 1초마다 다시 계산
}

function logout(message = "") {
  clearInterval(timers.poll);
  clearInterval(timers.tick);
  saveSession(null);
  $("login-error").textContent = message;
  $("password").value = "";
  show("login");
}

/* ── 방별 현황 ─────────────────────────────────────────────
   서버가 주는 기기 한 대: {device_id, type, room, status, last_seen}
   방 이름과 기기 이름은 전부 서버가 준 목록에서 나옴 (여기에 적어 둔 이름은 없음) */
const POLL_MS = 5000;
const STATUS_KO = { online: "정상", stale: "멈춤", offline: "끊김" };
const timers = { poll: 0, tick: 0 };
const rows = new Map();             // device_id → 그 기기의 줄(칸들)과 마지막으로 받은 정보
let shape = "";                     // 지금 그려 둔 표의 구성 (방과 기기 목록). 달라졌을 때만 표를 새로 만듦

/* 서버에서 온 글자는 반드시 textContent로 넣음: 기기 이름은 MQTT 토픽에서 온 값이라 태그로 해석되면 안 됨 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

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
  for (const d of list) rows.get(d.device_id).device = d;
  updateRows();
}

/* 표의 뼈대는 구성이 바뀔 때만 만듦. 평소에는 칸의 글자만 바꿔서, 누르는 도중에 단추가 사라지는 일이 없게 함 */
function buildRooms(list) {
  const box = $("rooms");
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
    for (const [label, cls] of [["기기", ""], ["종류", ""], ["수신", "ago"], ["상태", "state"]]) {
      const th = el("th", cls, label);
      th.scope = "col";
      head.append(th);
    }
    const thead = el("thead");
    thead.append(head);
    const tbody = el("tbody");
    for (const d of devices) {
      const tr = el("tr");
      const agoCell = el("td", "ago");
      const pill = el("span", "st");
      const state = el("td", "state");
      state.append(pill);
      tr.append(el("td", "id", d.device_id), el("td", "kind", d.type), agoCell, state);
      tbody.append(tr);
      rows.set(d.device_id, { tr, agoCell, pill, device: d });
    }
    table.append(caption, thead, tbody);
    box.append(table);
  }
}

function updateRows() {
  for (const { tr, pill, device } of rows.values()) {
    const known = device.status in STATUS_KO;
    tr.className = known ? `is-${device.status}` : "";
    pill.className = known ? `st st-${device.status}` : "st";
    pill.textContent = known ? STATUS_KO[device.status] : "확인 중";
  }
  updateAges();
}

function updateAges() {
  for (const { agoCell, device } of rows.values()) agoCell.textContent = ago(device.last_seen);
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
