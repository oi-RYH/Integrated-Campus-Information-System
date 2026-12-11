/* 교육기관 통합 정보 시스템 — 대시보드 (브라우저에서 실행)
   13a: 로그인 · 토큰 보관 · 로그아웃
   13b: 기기 목록을 받아 방마다 표로 보여 줌 · 위 막대에 토픽 prefix
   13c: 실시간 값(SSE) · 수신 시각 · 작은 그래프
   13d: 경보 표(5건씩) · 경보가 난 기기 줄 표시
   13e: manager만 보이는 환풍기 단추
   13g: 구성도 위로 실제 이벤트가 쪽지로 지나감 (그리기는 scene.js)
   13h: 추이를 누르면 그 기기의 큰 그래프 화면 */

const API = "/api/v1";              // 같은 주소(origin)의 API라서 CORS 설정이 필요 없음
const KEY = "icis.session";         // sessionStorage 이름표

const $ = id => document.getElementById(id);

/* ── 세션: {token, role, username} ──────────────────────────────
   sessionStorage: 새로고침해도 남고, 탭을 닫으면 사라짐 */
let session = null;
let serverSkew = 0;                   // 서버 시계 − 브라우저 시계 (ms)
let skewKnown = false;
const STALE = new Error("stale");     // 옛 세션의 요청에 대한 응답이라는 표시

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
  const token = session ? session.token : null;       // 보낼 때의 토큰을 기억해 둠
  if (session) headers["Authorization"] = "Bearer " + session.token;
  if (options.body) headers["Content-Type"] = "application/json";
  const res = await fetch(API + path, { ...options, headers });
  // 그 사이에 로그아웃했거나 다른 계정으로 다시 들어왔으면 이 응답은 옛 세션의 것 → 버림
  if (token && (!session || session.token !== token)) throw STALE;
  // 응답의 Date 헤더로 서버 시계와 브라우저 시계의 차이를 어림. 상세 그래프의 "지금" 위치와 시각 표시에 씀
  // 헤더는 초 아래를 버리므로 어림값은 늘 조금 작게 나옴 → 본 것 중 가장 큰 값이 실제에 가장 가까움
  const stamp = Date.parse(res.headers.get("date") || "");
  if (Number.isFinite(stamp)) {
    serverSkew = skewKnown ? Math.max(serverSkew, stamp - Date.now()) : stamp - Date.now();
    skewKnown = true;
  }
  if (res.status === 401 && session) {
    // 토큰이 만료됐거나 서버의 서명 키가 바뀜 → 다시 로그인
    logout("로그인이 만료되었습니다. 다시 로그인해 주세요.");
    throw new Error("401");
  }
  return res;
}

/* ── 화면 전환 ─────────────────────────────────────────────── */
/* 상세 창(dialog)을 열고 닫음. showModal()이 뒤 화면을 누를 수 없게 하고 초점을 창 안에 가둠 */
function openDetail(on) {
  const box = $("view-detail");
  if (on === box.open) return;
  if (on) box.showModal(); else box.close();
  // 떠 있던 알림 카드는 지금 보이는 자리로 옮김 (창 뒤에 깔리거나 창과 함께 사라지지 않게)
  $(on ? "toasts" : "toasts-dash").append(...$(on ? "toasts-dash" : "toasts").children);
}

function show(view) {
  $("view-login").hidden = view !== "login";
  $("view-dash").hidden = view !== "dash";
  openDetail(false);                    // 상세 창은 showView()가 주소를 보고 엶
  $("who").hidden = view !== "dash";
}

function enterDashboard(list) {
  // 역할은 우리말로 (아이디와 역할 이름이 같으면 "manager (manager)"처럼 겹쳐 보였음)
  const role = Object.hasOwn(ROLE_KO, session.role) ? ROLE_KO[session.role] : session.role;
  $("who-name").textContent = $("who-name").title = `${session.username} (${role})`;
  show("dash");
  startScene();
  if (list) renderDevices(list);
  else { waitRooms(); loadDevices(); }
  loadPrefix();
  renderAlerts();                       // 받아 오는 동안은 자리 표시
  loadAlerts();
  openStream();
  clearInterval(tick);
  tick = setInterval(updateAges, 1000);              // "n초 전"은 1초마다 다시 계산
}

function logout(message = "") {
  closeStream();
  alerts.clear();
  alertsState = "wait";
  $("toasts").replaceChildren(); $("toasts-dash").replaceChildren();
  clearTimeout(fellTimer); fellTimer = 0; fell.length = 0; fellCard = null;
  alertPage = 0;
  // 표를 비움: 다음에 다른 계정(역할)으로 들어오면 단추 유무가 달라지므로 처음부터 다시 만듦
  rows.clear();
  opened = 0;                           // 다음 로그인 뒤의 첫 접속을 "다시 연결"로 세지 않게
  skewKnown = false;
  detail.id = null;
  document.title = TITLE;
  shape = "";
  note("");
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
const ROLE_KO = { manager: "관리자", viewer: "보기 전용" };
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

/* 기기 종류마다 "data에서 무엇을 대표값으로 보여 줄지". states가 있으면 숫자가 아니라 상태(계단 그래프)
   limit: 경보 기준. 경보 판정은 서버가 하고, 여기 숫자는 상세 그래프의 기준선과 "아직 기준을 넘어 있는 줄"의 색에만 씀
   (계약 5절과 같은 값. 정원은 메시지에 든 값). above: 기준과 같을 때는 넘은 것으로 치지 않는 종류 (정원) */
const KIND = {
  env:       { label: "온도", value: d => d.temperature, unit: "°C", dp: 1, limit: () => 30, sub: d => (isNum(d.humidity) ? `습도 ${d.humidity.toFixed(0)}%` : ""),
               more: [{ label: "습도", value: d => d.humidity, unit: "%", dp: 0 }] },
  co2:       { label: "CO2", value: d => d.co2, unit: "ppm", dp: 0, limit: () => 2500 },
  occupancy: { label: "재실 인원", value: d => d.count, unit: "명", dp: 0, limit: d => d.capacity, above: true, sub: d => (isNum(d.capacity) ? `정원 ${d.capacity}` : "") },
  power:     { label: "전력", value: d => d.power, unit: "W", dp: 1, limit: () => 600 },
  imu:       { label: "최대 가속도", value: imuPeak, unit: "g", dp: 2, limit: () => 2.5, sub: () => "최대 가속도" },
  door:      { label: "문 상태", value: d => d.state, states: ["closed", "open"] },
  vent:      { label: "상태", value: d => d.state, states: ["off", "on"], command: true },   // 추이 칸은 manager의 단추 자리
};
/* 모르는 종류: data의 첫 번째 숫자를 보여 줌 */
const OTHER = { value: d => Object.values(d).find(isNum), unit: "", dp: 1 };
const kindOf = type => (Object.hasOwn(KIND, type) ? KIND[type] : OTHER);     // hasOwn: 종류 이름이 toString 같은 글자여도 안전

/* 서버에서 온 글자는 반드시 textContent로 넣음: 기기 이름은 MQTT 토픽에서 온 값이라 태그로 해석되면 안 됨 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const SVG = "http://www.w3.org/2000/svg";

/* ── 기다릴 때 · 비었을 때 · 값이 바뀔 때의 작은 꾸밈 ─────────────────
   자리 표시(회색 줄): 받아 오는 동안 빈 칸 대신 보여 줌. 개수는 뜻이 없는 자리 표시일 뿐 (방 · 기기 수는 목록이 와야 앎)
   빈 상태: 받아 왔는데 보여 줄 것이 없을 때. 작은 그림 + 한 줄 + 설명
   숫자 굴림: 값이 바뀐 자릿수만 굴러 넘어감 (올랐으면 아래에서 위로, 내렸으면 위에서 아래로) */
const calm = matchMedia("(prefers-reduced-motion: reduce)");
// 그림은 48×48 칸에 그린 선. 이 파일에 적어 둔 글자만 들어감 (서버가 준 글자 없음)
const ICON = {
  bell: `<path style="fill:var(--color-ok)" d="M24 8c-7 0-11 5-11 12v8l-4 6h30l-4-6v-8c0-7-4-12-11-12z"/><path d="M20 38a4 4 0 0 0 8 0"/><path d="M19.5 22.5l3.2 3.2 6-6.4"/>`,
  sensor: `<rect style="fill:var(--packet-push)" x="11" y="23" width="26" height="16" rx="4"/><path d="M24 23V13"/><circle style="fill:var(--color-paper)" cx="24" cy="10.5" r="2.5"/><path style="stroke:var(--color-muted)" stroke-dasharray="1 4" d="M15.5 14a9.5 9.5 0 0 1 3-7M32.5 14a9.5 9.5 0 0 0-3-7"/><path d="M17 31h4M27 31h4"/>`,
  chart: `<path d="M10 8v30h30"/><path style="stroke:var(--color-muted)" stroke-dasharray="2 5" d="M15 28h22"/><circle style="fill:var(--color-accent)" cx="15" cy="28" r="2.5"/>`,
};
function emptyBox(icon, title, hint) {
  const box = el("div", "empty"), pic = el("span", "empty-pic");
  pic.setAttribute("aria-hidden", "true");
  pic.innerHTML = `<svg viewBox="0 0 48 48" width="48" height="48">${ICON[icon]}</svg>`;
  box.append(pic, el("b", "", title), el("span", "", hint));
  return box;
}
function skeleton(parent, rows, head) {
  if (head) parent.append(el("i", "skel skel-hd"));
  for (let k = 0; k < rows; k++) parent.append(el("i", "skel skel-row"));
}
function roll(box, text) {
  const old = box.dataset.t;
  if (old === text) return;
  box.dataset.t = text;
  const a = parseFloat(old), b = parseFloat(text);
  // 처음 값 · 숫자가 아닌 값 · 안 보이는 탭 · 움직임 줄이기 설정이면 그냥 바꿈
  if (old === undefined || calm.matches || document.hidden || !Number.isFinite(a) || !Number.isFinite(b)) { box.textContent = text; return; }
  const digit = c => c >= "0" && c <= "9", chars = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i], o = old[old.length - text.length + i], ch = el("span", "ch", c);     // 오른쪽 끝(낮은 자리)부터 맞춰 비교
    if (c !== o && digit(c)) { ch.className = b > a ? "ch roll-up" : "ch roll-down"; if (digit(o)) ch.dataset.o = o; }
    chars.push(ch);
  }
  box.replaceChildren(...chars);
  box.classList.add("rolling");         // 굴리는 동안에만 위아래로 넘친 숫자를 자름
  clearTimeout(box.rolling);
  box.rolling = setTimeout(() => { box.classList.remove("rolling"); if (box.dataset.t === text) box.textContent = text; }, 340);     // 다 굴렀으면 보통 글자로 되돌림
}
const detailHref = id => `#/devices/${encodeURIComponent(id)}`;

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
    chip.title = `MQTT 토픽 prefix: ${chip.textContent}`;       // 길어서 잘려 보여도 전체를 볼 수 있게
    chip.hidden = false;
  } catch {
    /* 401이면 api()가 이미 로그인 화면으로 보냄 */
  }
}

let retried = false;                  // "다시 시도"를 눌러서 받아 오는 중인지
/* 기기 목록을 기다리는 동안: 방 상자 모양의 자리 표시 */
function waitRooms() {
  if (rows.size) return;
  note("");                             // 앞서 남은 안내문(불러오기 실패)을 지움
  const box = $("rooms");
  box.replaceChildren();
  box.setAttribute("aria-busy", "true");
  for (let i = 0; i < 3; i++) {
    const card = el("div", "room-box skel-box");
    card.setAttribute("aria-hidden", "true");
    skeleton(card, 4, true);
    box.append(card);
  }
}

async function loadDevices() {
  try {
    const res = await api("/devices");
    if (!res.ok) throw new Error(String(res.status));
    renderDevices(await res.json());
  } catch (e) {
    if (e === STALE || !session) return;      // 401이면 api()가 이미 로그인 화면으로 보냄
    $("rooms").removeAttribute("aria-busy");
    if (rows.size) return note("기기 목록을 불러오지 못했습니다.", true);      // 이미 보이는 표는 그대로 둠
    if ($("rooms").querySelector(".failed")) return;      // 이미 떠 있으면 그대로 둠 (누르려는 단추가 바뀌지 않게)
    const box = emptyBox("sensor", "기기 목록을 불러오지 못했습니다", "잠시 뒤 다시 시도해 주세요"), again = el("button", "btn btn-quiet", "다시 시도");
    box.classList.add("failed");
    box.setAttribute("role", "status");
    again.type = "button";
    again.addEventListener("click", () => { retried = true; waitRooms(); loadDevices(); });
    box.append(again);
    $("rooms").replaceChildren(box);
    if (retried) again.focus();         // 다시 시도를 눌렀다가 또 실패했으면 초점을 새 단추에 돌려줌
    retried = false;
  }
}

function renderDevices(list) {
  if (!session) return;                 // 로그아웃한 뒤에 도착한 목록
  note("");
  retried = false;
  $("rooms").removeAttribute("aria-busy");
  // 방 이름순, 방 안에서는 기기 이름순
  list.sort((a, b) => a.room.localeCompare(b.room) || a.device_id.localeCompare(b.device_id));
  const next = list.map(d => `${d.room}/${d.device_id}/${d.type}`).join("|");
  if (scene) scene.setDevices(list);    // 구성도의 건물 안에도 같은 방 · 센서를 그림
  if (next !== shape) {
    buildRooms(list);
    shape = next;                       // 다 만든 뒤에 기록: 만들다 실패하면 다음에 다시 만듦
  }
  if (!list.length) {
    const box = emptyBox("sensor", "아직 들어온 기기가 없습니다", "센서가 메시지를 보내면 여기에 나타납니다");
    box.setAttribute("role", "status");
    $("rooms").replaceChildren(box);
  }
  for (const row of rows.values()) paintValue(row);      // 건물을 새로 지었으면 센서 그림에 값을 다시 입힘
  for (const d of list) {
    const row = rows.get(d.device_id);
    row.device = d;
    row.seen = d.last_seen;
    paintStatus(row);
    if (!row.asked) loadHistory(row);
  }
  updateAges();
  showView();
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
    // 방 하나 = 제목 + 세로로 넘겨 보는 표 (기기가 많아도 화면 전체는 늘어나지 않음)
    const table = el("table", "room");
    table.setAttribute("aria-label", room);
    const card = el("div", "room-box"), caption = el("div", "room-hd"), scroller = el("div", "room-scroll");
    caption.append(el("h3", "", room), el("span", "", `기기 ${devices.length}대`));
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
      const trend = el("td");
      const command = !!kindOf(d.type).command;
      let line = null, button = null;
      if (command) {
        // 명령을 받는 기기의 줄: 값 칸과 추이 칸을 하나로 합침. 윗줄에 값과 단추, 아랫줄에 명령 결과가 두 칸 너비로 들어감
        const grid = el("div", "cmd"), now = el("span");
        now.append(value, unit);
        grid.append(now);
        // 단추는 manager일 때만 만듦. viewer 화면에는 아예 없음 (서버도 viewer의 명령은 403으로 거절)
        if (session.role === "manager") {
          button = el("button", "btn");
          button.type = "button";
          button.addEventListener("click", () => sendCommand(rows.get(d.device_id)));
          grid.append(button);
        }
        sub.setAttribute("role", "status");      // 명령 결과는 나중에 바뀌는 글자라 화면 낭독기에도 알림
        grid.append(sub);
        val.colSpan = 2;
        val.append(grid);
      } else {
        val.append(value, unit, sub);
        const svg = document.createElementNS(SVG, "svg");
        svg.setAttribute("class", "spark");
        svg.setAttribute("viewBox", "0 0 72 22");
        line = document.createElementNS(SVG, "polyline");
        svg.append(line);
      }
      const agoCell = el("td", "ago");
      const pill = el("span", "st");
      const state = el("td", "state");
      state.append(pill);
      // 기기 이름과 작은 그래프 둘 다 상세 화면으로 감. 키보드 · 화면 낭독기에는 이름 링크 하나만 잡히게 함
      const idCell = el("td", "id");
      const idLink = el("a", "", d.device_id);
      idLink.href = detailHref(d.device_id);
      idCell.append(idLink);
      if (line) {
        const more = el("a", "trend");
        more.href = detailHref(d.device_id);
        more.tabIndex = -1;
        more.setAttribute("aria-hidden", "true");
        more.append(line.parentNode);
        trend.append(more);
      }
      if (command) tr.append(idCell, val, agoCell, state);
      else tr.append(idCell, val, trend, agoCell, state);
      tbody.append(tr);
      const before = old.get(d.device_id);
      const row = { device: d, seen: d.last_seen, points: before ? before.points : [], asked: before ? before.asked : false,
                    busy: before ? before.busy : false, note: before ? before.note : "", noteKind: before ? before.noteKind : "", hint: before ? before.hint : null,
                    noteUntil: before ? before.noteUntil : 0, alarmUntil: before ? before.alarmUntil : 0,
                    tr, value, unit, sub, line, button, agoCell, pill };
      rows.set(d.device_id, row);
      paintValue(row);
    }
    table.append(thead, tbody);
    scroller.append(table);
    card.append(caption, scroller);
    box.append(card);
  }
}

function paintStatus(row) {
  const status = row.device.status;
  const known = Object.hasOwn(STATUS_KO, status);
  row.tr.className = known ? `is-${status}` : "";
  markAlarm(row);
  row.pill.className = known ? `st st-${status}` : "st";
  row.pill.textContent = known ? STATUS_KO[status] : "확인 중";
}

/* 줄의 경보 색: 경보가 온 뒤 잠깐(ALARM_MARK_MS), 그리고 마지막 값이 기준을 넘어 있는 동안 계속
   서버는 구간이 시작될 때 경보를 한 번만 보내고 끝났다는 신호는 없어서, "아직 진행 중"은 마지막 값으로 가림
   값이 더 오지 않는 기기(끊김 · 멈춤)의 마지막 값은 지금 값이 아니므로 치지 않음. 문과 환풍기는 기준이 없어 시간만 씀 */
function overLimit(row) {
  const kind = kindOf(row.device.type), last = row.points[row.points.length - 1];
  if (!last || !kind.limit || row.device.status !== "online") return false;
  const limit = kind.limit(last.data);
  return isNum(limit) && (kind.above ? last.v > limit : last.v >= limit);
}

function markAlarm(row) {
  row.tr.classList.toggle("is-alarm", row.alarmUntil > Date.now() || overLimit(row));
}

function updateAges() {
  const now = Date.now();
  if (detail.id) drawDetail();          // 상세 그래프는 오른쪽 끝이 "지금"이라 1초마다 조금씩 흐름
  for (const row of rows.values()) {
    row.agoCell.textContent = ago(row.seen);
    if (row.noteUntil && row.noteUntil <= now && !row.busy) {   // 명령 결과 글자는 잠시 뒤 지움
      row.noteUntil = 0;
      row.note = "";
      paintValue(row);
    }
    if (row.alarmUntil && row.alarmUntil <= now) {     // 경보 표시 시간이 끝난 줄은 원래 색으로 (값이 아직 기준 위면 그대로)
      row.alarmUntil = 0;
      markAlarm(row);
    }
  }
}

/* ── 값과 작은 그래프 ────────────────────────────────────────
   기기마다 최근 점 30개: {seq, ts, v, data}. ts는 서버가 받은 시각, v는 종류별 대표값(숫자, 또는 상태 글자) */
/* 점의 시각 = 서버가 받은 시각. 기기가 적어 보낸 ts는 틀릴 수 있어(시계가 어긋난 기기) 순서와 위치에 쓰지 않음
   과거 값에는 received_at이 들어 있고, 실시간 값은 지금 도착했으니 "서버의 지금"으로 둠 (앞 점보다 이르지는 않게) */
function arrival(item, points) {
  if (isNum(item.received_at)) return item.received_at;
  return Math.max(serverNow(), points.length ? points[points.length - 1].ts : 0);
}

function addPoints(row, items) {
  const kind = kindOf(row.device.type);
  const seen = new Set(row.points.map(p => p.seq));
  for (const item of items) {
    if (seen.has(item.seq) || !item.data || typeof item.data !== "object") continue;
    const v = kind.value(item.data);
    if (kind.states ? !kind.states.includes(v) : !isNum(v)) continue;
    row.points.push({ seq: item.seq, ts: arrival(item, row.points), v, data: item.data });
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
  const text = shown == null || shown === false ? "–" : kind.states ? shown : shown.toFixed(kind.dp);
  // 숫자 값은 바뀐 자릿수가 굴러 넘어감. imu는 1초에 여러 번 바뀌어서 뺌
  if (kind.states || row.device.type === "imu") row.value.textContent = text;
  else roll(row.value, text);
  row.unit.textContent = last && kind.unit ? kind.unit : "";
  const subText = row.note || (last && kind.sub ? kind.sub(last.data) : "");
  if (row.sub.textContent !== subText) row.sub.textContent = subText;      // 같은 글자를 다시 넣으면 화면 낭독기가 또 읽음
  row.sub.className = row.note && row.noteKind ? `note-${row.noteKind}` : "";      // 명령 결과: 성공과 실패를 색으로 가름
  if (row.line) row.line.setAttribute("points", sparkPoints(row.points, kind));
  markAlarm(row);
  // 구성도의 센서 그림에도 지금 값을 알림 (문 열림 · 환풍기 켜짐 · 기준 대비 크기)
  if (scene) {
    const limit = last && kind.limit ? kind.limit(last.data) : null;
    scene.setValue(row.device.device_id, kind.states ? { state: shown || null } : { ratio: last && isNum(limit) && limit > 0 ? last.v / limit : null });
  }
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
    if (item.received_at - lastTs >= gapMs) {
      out.push(item);
      lastTs = item.received_at;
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
  // 다시 연결된 경우: 끊긴 동안의 상태 · 경보 · 값을 놓쳤으니 새로 받음
  if (opened++ > 0) {
    for (const row of rows.values()) row.asked = false;     // 끊긴 동안의 값을 /readings로 다시 채움
    loadDevices();
    loadAlerts();
    if (detail.id) loadDetail();
  }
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
  scene.reading(item.device_id);        // 병정이 들고 갈 측정값 한 건 (10건이 모이면 한 명 출발)
  scene.ping(item.device_id);
  if (item.device_id === detail.id) addDetailItems([item]);
  if (!row.busy) row.hint = null;           // 실제 측정값이 왔으니 응답으로 추측한 상태는 버림
  addPoints(row, [item]);
  dirty.add(row);
  if (!frame) frame = requestAnimationFrame(paintDirty);
}

function paintDirty() {
  frame = 0;
  let redraw = false;
  for (const row of dirty) {
    paintValue(row);
    row.agoCell.textContent = ago(row.seen);
    if (row.device.device_id === detail.id) redraw = true;
  }
  dirty.clear();
  if (redraw) drawDetail();
}

function onStatus(event) {
  let item;
  try { item = JSON.parse(event.data); } catch { return; }
  const row = rows.get(item.device_id);
  if (!row) { loadDevices(); return; }
  const was = row.device.status;
  row.device.status = item.status;
  paintStatus(row);
  if (item.status !== was && (item.status === "offline" || item.status === "stale")) fallen(row, item.status);
  if (item.status === "online") for (let k = fell.length - 1; k >= 0; k--) if (fell[k].id === item.device_id) fell.splice(k, 1);     // 알리기 전에 돌아온 기기는 뺌
  scene.setStatus(item.device_id, item.status);       // 구성도 안의 센서도 같이 흐려지거나 돌아옴
  if (item.device_id === detail.id) drawDetail();
  if (item.status !== "online" && Object.hasOwn(STATUS_KO, item.status)) scene.badge("sim", `${item.device_id} ${STATUS_KO[item.status]}`);
}

/* 기기가 끊기거나 멈추면 카드로도 알림. 여러 대가 잇달아 끊기면(예: sim 전체가 멈춤) 카드 한 장으로 묶음
   첫 카드는 바로 뜨고, 그 뒤 몇 초 안에 더 끊긴 기기는 새 카드를 만들지 않고 맨 앞의 그 카드에 합쳐짐 */
const FELL_JOIN_MS = 5000;
const fell = [];
let fellTimer = 0, fellCard = null;     // fellCard = { card, list, at }: 가장 최근에 띄운 끊김 카드
function fallen(row, status) {
  fell.push({ id: row.device.device_id, room: row.device.room, status });
  if (!fellTimer) fellTimer = setTimeout(tellFallen, 150);
}
function tellFallen() {
  let list = fell.splice(0);
  fellTimer = 0;
  if (!list.length) return;
  // 방금 띄운 끊김 카드가 아직 맨 앞에 있으면 그 카드에 합침 (같은 기기는 새 상태로 바꿈)
  const last = fellCard;
  const join = last && last.card.isConnected && !last.card.nextElementSibling && !last.card.classList.contains("out") && !last.card.contains(document.activeElement) && !last.card.matches(":hover") && Date.now() - last.at < FELL_JOIN_MS;
  if (join) { list = last.list.concat(list); last.card.remove(); }
  list = [...new Map(list.map(x => [x.id, x])).values()];       // 같은 기기는 한 번만 (나중 상태로)
  const show = a => { fellCard = { card: toast({ ...a, quiet: true, still: join }), list, at: Date.now() }; };
  const cut = list.some(x => x.status === "offline"), mixed = cut && list.some(x => x.status !== "offline");
  if (list.length === 1) {
    show({ type: cut ? "연결 끊김" : "값이 멈춤", message: cut ? "기기와의 연결이 끊어졌습니다" : "측정값이 한동안 오지 않습니다", room: list[0].room, device_id: list[0].id });
    return;
  }
  const names = list.slice(0, 3).map(x => x.id).join(", ") + (list.length > 3 ? ` 외 ${list.length - 3}대` : "");
  show({ type: `기기 ${list.length}대 ${mixed ? "끊김 또는 멈춤" : cut ? "연결 끊김" : "값이 멈춤"}`, message: names, where: [...new Set(list.map(x => x.room))].join(", ") });
}

/* ── 기기 상세: 큰 그래프 ─────────────────────────────────────
   주소가 #/devices/<기기>이면 그 기기 화면. 기간 탭 · 십자선 · 지금 값 선 · 경보 기준선
   가로축의 오른쪽 끝은 "지금"이라, 새 값이 오면 오른쪽에 붙고 옛 값은 왼쪽으로 밀려남 */
const RANGES = [["5분", 5 * 60e3], ["30분", 30 * 60e3], ["1시간", 3600e3], ["6시간", 6 * 3600e3]];
const RANGES_IMU = [["1분", 60e3], ["5분", 5 * 60e3]];     // imu는 1초에 여러 건이고 한 건이 커서 짧게만
const rangesOf = type => (type === "imu" ? RANGES_IMU : RANGES);
const fieldsOf = type => { const k = kindOf(type); return [k, ...(k.more || [])]; };
const detail = { id: null, field: 0, range: 1, points: [], seqs: new Set(), limit: undefined, hover: null, loading: false, failed: false, retrying: false, load: 0, geom: null };
const TITLE = document.title;

const serverNow = () => Date.now() + serverSkew;

function route() {
  const hit = location.hash.match(/^#\/devices\/(.+)$/);
  if (!hit) return null;
  try { return decodeURIComponent(hit[1]); } catch { return null; }
}

function showView() {
  if (!session) return;
  // "#/…"로 시작하지 않는 주소(#main 같은 건너뛰기 링크)는 화면 전환이 아님
  if (location.hash.length > 1 && !location.hash.startsWith("#/")) return;
  const id = route();
  const row = id ? rows.get(id) : null;
  const leaving = !row && detail.id ? rows.get(detail.id) : null;
  openDetail(!!row);                    // 대시보드는 뒤에 그대로 있고 상세는 그 위의 창으로 뜸
  document.title = row ? `${id} 추이, ${TITLE}` : TITLE;
  if (!row) {
    detail.id = null;
    // 상세에서 돌아왔으면 들어갈 때 누른 기기 이름으로 초점을 되돌림
    if (leaving) { const back = leaving.tr.querySelector(".id a"); if (back) back.focus({ preventScroll: true }); }
    return;
  }
  if (detail.id === id) return;
  detail.id = id;
  detail.failed = false;                // 앞에 보던 기기의 실패는 이 기기와 상관없음
  detail.field = 0;
  detail.range = row.device.type === "imu" ? 0 : 1;
  buildDetail();
  loadDetail();
  $("view-detail").scrollTop = 0;
  $("d-title").focus({ preventScroll: true });
}

function segment(box, labels, on, pick) {
  box.replaceChildren();
  labels.forEach((label, i) => {
    const button = el("button", "btn btn-quiet", label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(i === on));
    button.addEventListener("click", () => {
      pick(i);                          // 단추들을 새로 만드므로
      if (box.children[i]) box.children[i].focus();     // 같은 자리의 새 단추로 초점을 되돌림
    });
    box.append(button);
  });
}

function buildDetail() {
  const d = rows.get(detail.id).device;
  $("d-title").textContent = d.device_id;
  $("d-meta").textContent = `${d.room} 방, ${d.type} 기기`;
  const fields = fieldsOf(d.type);
  $("d-fields").hidden = fields.length < 2;
  segment($("d-fields"), fields.map(f => f.label || d.type), detail.field, i => { detail.field = i; detail.hover = null; buildDetail(); drawDetail(); });
  segment($("d-ranges"), rangesOf(d.type).map(r => `최근 ${r[0]}`), detail.range, i => { detail.range = i; detail.hover = null; buildDetail(); loadDetail(); });
}

/* 서버가 준 한 건을 그래프의 점으로: 값은 볼 수 있는 항목마다 하나씩. imu의 샘플 원본은 버리고 대표값만 둠 */
function addDetailItems(items) {
  const d = rows.get(detail.id).device, fields = fieldsOf(d.type), kind = fields[0];
  for (const item of items) {
    if (detail.seqs.has(item.seq) || !item.data || typeof item.data !== "object") continue;
    const v = fields.map(f => f.value(item.data));
    if (kind.states ? !kind.states.includes(v[0]) : !isNum(v[0])) continue;
    detail.seqs.add(item.seq);
    detail.points.push({ seq: item.seq, ts: arrival(item, detail.points), v });
    if (kind.limit) detail.limit = kind.limit(item.data);
  }
  detail.points.sort((a, b) => a.ts - b.ts);
  // 고른 기간보다 오래된 점은 버림 (화면을 오래 열어 둬도 점이 끝없이 쌓이지 않게)
  const oldest = serverNow() - rangesOf(d.type)[detail.range][1] - 60e3;
  let drop = 0;
  while (drop < detail.points.length && detail.points[drop].ts < oldest) detail.seqs.delete(detail.points[drop++].seq);
  if (drop) detail.points.splice(0, drop);
}

/* retry: 못 받은 것을 다시 받는 중인가 (다시 시도 단추, 또는 못 받은 상태에서 기간 바꿈 · 다시 연결). 그동안 알림 자리를 비우지 않음 */
async function loadDetail(retry = false) {
  const d = rows.get(detail.id).device;
  const mine = ++detail.load;           // 기간을 연달아 바꾸면 마지막 요청만 씀
  detail.points = [];
  detail.seqs = new Set();
  detail.limit = undefined;
  detail.loading = true;
  detail.retrying = retry || detail.failed;
  detail.failed = false;
  drawDetail();
  const from = Math.round(serverNow() - rangesOf(d.type)[detail.range][1]);
  const items = [];
  let cursor = null, failed = false;
  try {
    for (let page = 0; page < 6; page++) {      // 한 번에 10000건. 6시간치 전력(약 10800건)도 두 번이면 끝남
      const query = `device_id=${encodeURIComponent(d.device_id)}&from=${from}&limit=10000` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res = await api("/readings?" + query);
      if (!res.ok) { failed = true; break; }
      const body = await res.json();
      items.push(...body.items);
      cursor = body.next;
      if (!cursor) break;
    }
  } catch {
    failed = true;
  }
  if (mine !== detail.load || !detail.id) return;
  detail.loading = false;
  detail.retrying = false;
  detail.failed = failed;
  const onRetry = document.activeElement === $("d-retry");
  addDetailItems(items);
  drawDetail();
  // 초점이 다시 시도 단추에 있었는데 단추가 사라졌으면(성공) 창 제목으로 옮김. 다른 곳으로 옮겨 간 초점은 건드리지 않음
  if (onRetry && !failed) $("d-title").focus({ preventScroll: true });
}

/* 과거 값을 못 받았으면 그래프 아래에 알림과 다시 시도 단추를 계속 둠
   (실시간 값은 계속 들어와 그래프가 그려지므로, 알림이 없으면 앞쪽이 비어 있는 까닭을 알 수 없음) */
function retryDetail() {
  if (!detail.id || detail.loading) return;
  loadDetail(true);
}

/* 점이 그래프 폭(px)보다 많으면 2px 칸마다 가장 낮은 점과 높은 점만 남김 (짧은 튐이 사라지지 않게)
   처음과 마지막 점은 꼭 남김: 선의 끝이 "지금 값" 표시와 어긋나지 않게 */
function envelope(points, value, x, width) {
  if (points.length <= width) return points;
  const out = [];
  let slot = null, lo = null, hi = null;
  const flush = () => { if (lo) out.push(...(lo === hi ? [lo] : lo.ts < hi.ts ? [lo, hi] : [hi, lo])); };
  for (const p of points) {
    const s = Math.floor(x(p) / 2);
    if (s !== slot) { flush(); slot = s; lo = hi = p; continue; }
    if (value(p) < value(lo)) lo = p;
    if (value(p) > value(hi)) hi = p;
  }
  flush();
  if (out[0] !== points[0]) out.unshift(points[0]);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

/* 눈금: 1 · 2 · 5 단위의 딱 떨어지는 값. 표시 자릿수(dp)보다 잘게 나누지 않음 (같은 숫자가 여러 줄에 찍히지 않게) */
function niceTicks(lo, hi, dp) {
  const raw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  let step = [1, 2, 5, 10].map(k => k * mag).find(s => s >= raw) || raw;
  step = Math.max(step, Math.pow(10, -dp));
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(dp + 2));
  return out;
}

function drawDetail() {
  if (!detail.id) return;
  const row = rows.get(detail.id);
  if (!row) return;
  const d = row.device, fields = fieldsOf(d.type), f = fields[detail.field], step = !!f.states;
  // 오른쪽 끝 = 지금. 서버 시계 어림(1초 단위)이 조금 늦을 수 있어, 가장 새 점보다 앞서지는 않게 함
  const newest = detail.points.length ? detail.points[detail.points.length - 1].ts : 0;
  const span = rangesOf(d.type)[detail.range][1], t1 = Math.max(serverNow(), newest), t0 = t1 - span;
  const value = p => (step ? f.states.indexOf(p.v[detail.field]) : p.v[detail.field]);
  const text = v => (step ? f.states[v] : v.toFixed(f.dp));
  const points = detail.points.filter(p => p.ts >= t0 && (step || isNum(p.v[detail.field])));
  const last = points[points.length - 1];

  // 머리: 지금 값 · 상태 · 수신
  const big = $("d-val"), bigText = last ? text(value(last)) : "–", bigKey = `${d.device_id}/${detail.field}`;
  // 같은 기기 · 같은 값을 보는 동안에만 굴림 (다른 기기로 넘어갈 때는 그냥 바꿈)
  if (big.dataset.k !== bigKey || step || d.type === "imu") { big.dataset.k = bigKey; big.dataset.t = bigText; big.textContent = bigText; }
  else roll(big, bigText);
  $("d-unit").textContent = last && f.unit ? f.unit : "";
  const known = Object.hasOwn(STATUS_KO, d.status);
  $("d-st").className = known ? `st st-${d.status}` : "st";
  $("d-st").textContent = known ? STATUS_KO[d.status] : "확인 중";
  $("d-ago").textContent = `${ago(row.seen)} 수신`;

  // 그래프: 화면에 보이는 크기 그대로 그려서 글자가 줄어들지 않게 함
  const svg = $("chart"), W = svg.clientWidth || 600, H = svg.clientHeight || 320, m = { l: 56, r: 70, t: 14, b: 26 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const limit = detail.field === 0 && isNum(detail.limit) ? detail.limit : null;
  let lo = -0.25, hi = 1.25, ticks = [0, 1], limitShown = false;
  if (!step && points.length) {
    let a = Infinity, b = -Infinity;
    for (const p of points) { const v = value(p); if (v < a) a = v; if (v > b) b = v; }
    // 기준선은 값이 가까이 갔을 때만 범위에 넣음 (평소에 넣으면 그래프가 바닥에 붙은 한 줄이 됨)
    if (limit !== null && b >= limit * 0.6) { limitShown = true; a = Math.min(a, limit); b = Math.max(b, limit); }
    const pad = Math.max((b - a) * 0.1, Math.pow(10, -f.dp));
    lo = a >= 0 ? Math.max(0, a - pad) : a - pad;       // 음수가 없는 값(인원 · ppm 등)의 축은 0 아래로 내려가지 않음
    hi = b + pad;
    ticks = niceTicks(lo, hi, f.dp);
  }
  const x = p => m.l + (p.ts - t0) / span * (W - m.l - m.r);
  const y = v => m.t + (hi - v) / (hi - lo) * (H - m.t - m.b);
  const n1 = n => n.toFixed(1);
  let g = "";
  for (const v of ticks) g += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${n1(y(v))}" y2="${n1(y(v))}"/><text x="${m.l - 8}" y="${n1(y(v) + 4)}" text-anchor="end">${text(v)}</text>`;
  const nx = W < 480 ? 3 : 5, withSec = span <= 5 * 60e3;
  for (let i = 0; i < nx; i++) {
    const t = t0 + span * i / (nx - 1), px = m.l + (W - m.l - m.r) * i / (nx - 1);
    const dt = new Date(t - serverSkew);
    g += `<text x="${n1(px)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === nx - 1 ? "end" : "middle"}">${two(dt.getHours())}:${two(dt.getMinutes())}${withSec ? ":" + two(dt.getSeconds()) : ""}</text>`;
  }
  g += `<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>`;
  if (limitShown) g += `<line class="limit" x1="${m.l}" x2="${W - m.r}" y1="${n1(y(limit))}" y2="${n1(y(limit))}"/><text class="limit-t" x="${m.l + 6}" y="${n1(y(limit) - 5)}">경보 기준 ${text(limit)}${f.unit}</text>`;
  let hit = null;
  if (points.length) {
    const drawn = step ? points : envelope(points, value, x, W - m.l - m.r);
    const coords = [];
    drawn.forEach((p, i) => {
      coords.push(`${n1(x(p))},${n1(y(value(p)))}`);
      if (step) coords.push(`${n1(drawn[i + 1] ? x(drawn[i + 1]) : W - m.r)},${n1(y(value(p)))}`);
    });
    g += `<polyline class="line" points="${coords.join(" ")}"/>`;
    // 지금 값: 가로 점선과 오른쪽 이름표
    const ly = y(value(last));
    g += `<line class="nowline" x1="${m.l}" x2="${W - m.r}" y1="${n1(ly)}" y2="${n1(ly)}"/><rect class="now-box" x="${W - m.r + 4}" y="${n1(ly - 10)}" width="${m.r - 6}" height="20" rx="6"/><text class="now-t" x="${W - m.r / 2 + 1}" y="${n1(ly + 4)}" text-anchor="middle">${text(value(last))}</text>`;
    if (detail.hover !== null) {
      // hover는 그래프 폭에서의 비율(0~1): 마우스를 가만히 두면 십자선도 그 자리에 있음
      const at = t0 + detail.hover * span;
      if (step) hit = points.filter(p => p.ts <= at).pop() || points[0];        // 상태값: 그 시점에 유효하던 상태
      else hit = points.reduce((best, p) => (Math.abs(p.ts - at) < Math.abs(best.ts - at) ? p : best));
      g += `<line class="cursor" x1="${n1(x(hit))}" x2="${n1(x(hit))}" y1="${m.t}" y2="${H - m.b}"/><line class="cursor" x1="${m.l}" x2="${W - m.r}" y1="${n1(y(value(hit)))}" y2="${n1(y(value(hit)))}"/>`;
    }
    const mark = hit || last;
    g += `<circle class="dot" cx="${n1(x(mark))}" cy="${n1(y(value(mark)))}" r="4.5"/>`;
  } else {
    const cx = (W + m.l - m.r) / 2, cy = H / 2;
    if (detail.loading) {
      // 받아 오는 동안: 선이 그려질 자리에 흐린 물결 (자리 표시)
      let wavy = "";
      for (let k = 0; k <= 24; k++) wavy += `${k ? "L" : "M"}${n1(m.l + 16 + (W - m.l - m.r - 32) * k / 24)} ${n1(cy + Math.sin(k / 2.2) * (H - m.t - m.b) * 0.16)}`;
      g += `<path class="skel-line" d="${wavy}"/><text x="${cx}" y="${H - m.b - 10}" text-anchor="middle">불러오는 중</text>`;
    } else {
      const [title, hint] = detail.failed ? ["값을 불러오지 못했습니다", "아래의 다시 시도를 눌러 보세요"] : ["이 기간에 받은 값이 없습니다", "다른 기간을 골라 보세요"];
      g += `<g class="empty-pic" transform="translate(${n1(cx - 24)} ${n1(cy - 56)})">${ICON.chart}</g><text class="empty-t" x="${cx}" y="${cy + 14}" text-anchor="middle">${title}</text><text x="${cx}" y="${cy + 34}" text-anchor="middle">${hint}</text>`;
    }
  }
  svg.innerHTML = g;                   // 숫자와 이 파일에 적어 둔 글자만 들어감 (서버가 준 글자는 없음)
  detail.geom = { left: m.l, width: W - m.l - m.r };

  const shown = hit || last;
  $("d-read-k").textContent = hit ? "가리킨 값" : "마지막 값";
  $("d-read-v").textContent = shown ? `${text(value(shown))}${f.unit || ""}` : "없음";
  $("d-read-t").textContent = shown ? clock(shown.ts - serverSkew) : "";
  $("d-limit").textContent = limit !== null && !limitShown && !step ? `경보 기준 ${text(limit)}${f.unit} (그래프 범위 밖)` : "";

  const stats = $("d-stats");
  // 과거 값을 못 받은 동안: 까닭과 다시 시도 단추. 방금 들어온 몇 점만으로 낸 최소 · 평균 · 최대는 보이지 않음
  const retrying = detail.loading && detail.retrying;
  // 알림 글자의 자리(role=status)는 늘 화면에 두고 글자만 바꿈: 숨겼다 꺼내면서 글자를 넣으면 화면 낭독기가 못 읽는 일이 있음
  $("d-fail").classList.toggle("is-on", detail.failed || retrying);
  $("d-retry").hidden = !detail.failed && !retrying;
  const failText = retrying ? "이전 값을 다시 받는 중입니다" : !detail.failed ? "" : points.length ? "이전 값을 불러오지 못했습니다. 그래프에는 방금 들어온 값만 있습니다." : "이전 값을 불러오지 못했습니다.";
  if ($("d-fail-t").textContent !== failText) $("d-fail-t").textContent = failText;
  $("d-retry").setAttribute("aria-disabled", String(retrying));     // disabled로 하면 초점이 단추에서 떨어짐
  stats.hidden = step || !points.length || detail.failed || detail.loading;
  stats.replaceChildren();
  if (!stats.hidden) {
    let a = Infinity, b = -Infinity, sum = 0;
    for (const p of points) { const v = value(p); if (v < a) a = v; if (v > b) b = v; sum += v; }
    for (const [name, v] of [["최소", a], ["평균", sum / points.length], ["최대", b]]) {
      const box = el("div");
      box.append(el("dt", "", name), el("dd", "", `${v.toFixed(f.dp)}${f.unit}`));
      stats.append(box);
    }
  }
  const recent = points.slice(-10).reverse();
  $("d-recent-n").textContent = `${recent.length}건`;
  const body = $("d-rows");
  body.replaceChildren();
  for (const p of recent) {
    const tr = el("tr");
    tr.append(el("td", "", clock(p.ts - serverSkew)), el("td", "num", `${text(value(p))}${f.unit || ""}`));
    body.append(tr);
  }
}

function onChartMove(event) {
  const q = detail.geom;
  if (!q) return;
  const box = event.currentTarget.getBoundingClientRect();
  detail.hover = Math.min(1, Math.max(0, (event.clientX - box.left - q.left) / q.width));
  drawDetail();
}

/* ── 구성도 ───────────────────────────────────────────────
   쪽지는 "방금 이런 일이 있었다"를 다시 보여 주는 그림임: 브라우저가 이벤트를 받은 순간에 sim에서 출발시킴
   (실제 메시지는 그 전에 이미 sim → mosquitto → app → DB를 지나 화면에 도착해 있음) */
let scene = null;

function startScene() {
  if (!scene) scene = createScene($("scene"));
  syncPause();
}

function syncPause() {
  $("pause").setAttribute("aria-pressed", String(scene.paused));
  $("pause").textContent = scene.paused ? "흐름 재생" : "흐름 멈춤";
  $("scene").classList.toggle("is-paused", scene.paused);       // 안테나 전파 움직임도 같이 멈춤
}



/* ── 환풍기 명령 (manager) ───────────────────────────────────
   응답: {cmd_id, result, state}. result = acked(기기가 응답) · state_confirmed(응답은 없었지만 상태로 확인) · failed
   서버가 최대 10초 기다린 뒤 답하므로 그동안 단추를 잠가 둠 */
const RESULT_KO = { acked: "적용됨", state_confirmed: "적용됨 (상태로 확인)", failed: "기기가 응답하지 않았습니다. 다시 눌러 보세요." };
const NOTE_MS = 15 * 1000;            // 명령 결과 글자를 보여 두는 시간
const NOTE_BAD_MS = 60 * 1000;        // 실패는 못 보고 지나치지 않게 더 오래 둠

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
  row.note = "명령 보내는 중…";
  row.noteKind = "";
  paintValue(row);
  const car = scene.send(["browser-app", "app-broker", "broker-sim"], "cmd");        // 명령이 가는 길
  try {
    const res = await api(`/devices/${encodeURIComponent(row.device.device_id)}/commands`, {
      method: "POST",
      headers: { "Idempotency-Key": newKey() },
      body: JSON.stringify({ action }),
    });
    if (res.ok) {
      const body = await res.json();
      row.note = Object.hasOwn(RESULT_KO, body.result) ? RESULT_KO[body.result] : String(body.result);
      row.noteKind = body.result === "failed" ? "bad" : "ok";
      if (body.state) row.hint = body.state;
      if (body.result === "acked") scene.send(["sim-broker", "broker-app", "app-browser"], "ack", car);   // ack가 돌아오는 길 (그 자동차가 닿은 뒤에)
      if (body.result === "failed") scene.badge("sim", "응답 없음");
    } else {
      row.note = res.status === 403 ? "권한이 없습니다. 관리자 계정만 보낼 수 있습니다." : `서버가 명령을 받지 않았습니다 (오류 ${res.status}). 다시 눌러 보세요.`;
      row.noteKind = "bad";
      scene.drop(car); scene.badge("app", "명령 거절");      // sim까지 가지 못한 명령
    }
  } catch (e) {
    scene.drop(car);
    if (e === STALE || !session) return;      // 로그아웃했거나 이미 로그인 화면으로 돌아감
    row.note = "서버에 닿지 못했습니다. 연결을 확인하고 다시 눌러 보세요.";
    row.noteKind = "bad";
    scene.badge("browser", "전송 실패");
  }
  // 표가 다시 만들어졌을 수 있으니 지금 화면에 있는 줄을 찾아 고침
  const now = rows.get(row.device.device_id) || row;
  now.busy = false;
  now.note = row.note;
  now.noteKind = row.noteKind;
  now.noteUntil = Date.now() + (row.noteKind === "bad" ? NOTE_BAD_MS : NOTE_MS);
  now.hint = row.hint;
  paintValue(now);
  // 결과 글자로 줄이 길어져 표 아래로 가려지면 그 표만 올려서 보이게 함 (페이지나 옆 방은 건드리지 않음)
  const pane = now.tr.closest(".room-scroll");
  if (pane) { const over = now.tr.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom; if (over > 0) pane.scrollTop += over; }
}

/* ── 경보 ─────────────────────────────────────────────────
   서버가 주는 경보 한 건: {alert_id, type, device_id, room, started_at, created_at, message}
   처음에 /alerts로 전부 받고, 그 뒤로는 실시간 alert 이벤트를 앞에 붙임. 같은 alert_id는 한 번만 */
const ALERT_PAGE = 5;                 // 한 쪽에 보이는 건수
const ALARM_MARK_MS = 30 * 1000;      // 경보가 난 기기 줄을 적어도 이만큼은 물들여 둠 (그 뒤로는 값이 기준 위인 동안)
const alerts = new Map();             // alert_id → 경보
let alertsState = "wait";             // wait: 받아 오는 중 · ok: 받음 · failed: 못 받음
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
    if (!res.ok) throw new Error(String(res.status));
    for (const a of (await res.json()).items) alerts.set(a.alert_id, a);
    alertsState = "ok";
  } catch (e) {
    if (e === STALE || !session) return;      // 401이면 api()가 이미 로그인 화면으로 보냄
    alertsState = "failed";
  }
  renderAlerts();
}

function renderAlerts(freshId) {
  const list = [...alerts.values()].sort((a, b) => b.created_at - a.created_at);
  const pages = Math.max(1, Math.ceil(list.length / ALERT_PAGE));
  alertPage = Math.min(Math.max(alertPage, 0), pages - 1);
  $("alert-count").textContent = !list.length && alertsState !== "ok" ? "" : `${list.length}건`;
  const body = $("alerts");
  body.replaceChildren();
  if (!list.length) {
    const cell = el("td", "none");
    cell.colSpan = 4;
    if (alertsState === "wait") { cell.setAttribute("aria-hidden", "true"); skeleton(cell, 3); }
    else if (alertsState === "failed") {
      const box = emptyBox("bell", "경보를 불러오지 못했습니다", "지난 경보가 보이지 않을 수 있습니다"), again = el("button", "btn btn-quiet", "다시 시도");
      again.type = "button";
      again.addEventListener("click", () => { alertsState = "wait"; renderAlerts(); loadAlerts(); });
      box.append(again);
      cell.append(box);
    }
    else cell.append(emptyBox("bell", "아직 경보가 없습니다", "기준을 넘는 값이 들어오면 여기에 쌓입니다"));
    const tr = el("tr");
    tr.append(cell);
    body.append(tr);
  }
  for (const a of list.slice(alertPage * ALERT_PAGE, (alertPage + 1) * ALERT_PAGE)) {
    const tr = el("tr", a.alert_id === freshId ? "new" : "");
    const what = el("td");
    what.append(el("span", "kind", a.type), el("span", "msg", a.message));
    const who = el("td");
    const whoLink = el("a", "", a.device_id);
    whoLink.href = detailHref(a.device_id);
    who.append(whoLink);
    tr.append(el("td", "when", clock(a.started_at - serverSkew)), what, el("td", "", a.room), who);     // 다른 시각 표시와 같이 브라우저 시계로 맞춤
    body.append(tr);
  }
  $("pager").hidden = list.length <= ALERT_PAGE;
  $("pg-now").textContent = `${alertPage + 1} / ${pages}`;
  $("pg-prev").disabled = alertPage === 0;
  $("pg-next").disabled = alertPage >= pages - 1;
}

/* 알림 카드: 잠시 떴다 사라지고, 누르면 그 기기의 상세로 감
   세 장까지 카드 더미처럼 겹쳐 쌓임 (새 카드가 맨 앞, 앞의 카드는 뒤로 밀려 윗변만 보임)
   대시보드에서는 구성도 칸의 왼쪽 아래, 상세 창이 열려 있으면 화면 오른쪽 아래 */
const TOAST_MS = 7000;
function toast(a) {
  const inDetail = $("view-detail").open, box = $(inDetail ? "toasts" : "toasts-dash"), card = el("div", (a.quiet ? "toast toast-quiet" : "toast") + (a.still ? " toast-still" : "")), go = el(a.device_id ? "a" : "div", "toast-go"), close = el("button", "toast-x", "닫기");
  if (a.device_id) go.href = detailHref(a.device_id);        // 여러 기기를 묶은 카드는 갈 곳이 하나가 아니라 링크가 아님
  go.append(el("b", "", a.type), el("span", "", a.message), el("small", "", a.where || `${a.room} ${a.device_id}`));      // 서버에서 온 글자라 textContent로
  close.type = "button";
  close.setAttribute("aria-label", `${a.device_id || a.type} 알림 닫기`);
  let timer = 0, hover = false, focus = false;
  const leave = () => { clearTimeout(timer); card.classList.add("out"); setTimeout(() => card.remove(), calm.matches ? 0 : 200); };
  const wait = ms => { clearTimeout(timer); timer = setTimeout(leave, ms); };
  // 마우스를 올렸거나 초점이 있으면 사라지지 않고 기다림. 둘 다 떠났을 때 다시 셈
  const hold = () => { if (hover || focus) clearTimeout(timer); else wait(3000); };
  close.addEventListener("click", leave);
  if (a.device_id) go.addEventListener("click", leave);
  card.addEventListener("mouseenter", () => { hover = true; hold(); });
  card.addEventListener("mouseleave", () => { hover = false; hold(); });
  card.addEventListener("focusin", () => { focus = true; hold(); });
  card.addEventListener("focusout", () => { focus = false; hold(); });
  card.bury = () => { hover = focus = false; wait(3000); };       // 새 카드에 깔리면 더는 기다리지 않음
  card.append(go, close);
  for (const old of box.children) if (old.bury) old.bury();
  while (box.children.length >= 3) box.firstChild.remove();
  box.append(card);
  wait(TOAST_MS);
  return card;
}

function onAlert(event) {
  let a;
  try { a = JSON.parse(event.data); } catch { return; }
  if (alerts.has(a.alert_id)) return;
  alerts.set(a.alert_id, a);
  renderAlerts(a.alert_id);           // 쪽 번호는 그대로 둠 (1쪽으로 끌려가지 않음). 줄은 한 칸씩 밀림
  scene.send([], "alert");               // 경보는 app이 판정하므로 app에서 화면으로 날아감
  scene.badge("app", `경보 ${a.type}`);
  toast(a);                              // 카드로도 알림 (상세 창이 열려 있으면 경보 표가 창 뒤에 가려져 있음)
  const row = rows.get(a.device_id);
  if (row) {
    row.alarmUntil = Date.now() + ALARM_MARK_MS;
    markAlarm(row);
  }
}

/* ── 로그인 ────────────────────────────────────────────────── */
async function onLogin(event) {
  event.preventDefault();             // 폼의 기본 동작(페이지 새로 열기)을 막음
  const button = $("login-button");
  const username = $("username").value.trim();
  const wrong = (message, bad) => {
    $("login-error").textContent = message;
    for (const id of ["username", "password"]) $(id).setAttribute("aria-invalid", String(bad));
    refocus = bad ? $("password") : null;
  };
  let refocus = null;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "들어가는 중…";
  wrong("", false);
  refocus = null;
  try {
    const res = await fetch(API + "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: $("password").value }),
    });
    if (res.status === 401) {
      wrong("아이디 또는 비밀번호가 틀렸습니다. 다시 입력해 주세요.", true);
      return;
    }
    if (!res.ok) {
      wrong(`서버가 로그인을 처리하지 못했습니다 (오류 ${res.status}). 잠시 뒤 다시 눌러 주세요.`, false);
      return;
    }
    const body = await res.json();
    saveSession({ token: body.access_token, role: body.role, username });
    enterDashboard();
  } catch {
    wrong("서버에 연결할 수 없습니다. 서버가 켜져 있는지 확인한 뒤 다시 눌러 주세요.", false);
  } finally {
    button.disabled = false;
    button.setAttribute("aria-busy", "false");
    button.textContent = "들어가기";
    // 실패하면 고칠 곳으로 초점을 옮김 (틀린 비밀번호는 통째로 골라 바로 다시 칠 수 있게)
    if ($("view-login").hidden) refocus = null;
    else if (refocus) { refocus.focus(); refocus.select(); }
    else if (document.activeElement === document.body) button.focus();     // 잠가 둔 동안 단추가 초점을 잃었으면 돌려줌
  }
}

/* ── 시작 ──────────────────────────────────────────────────── */
async function start() {
  $("login-form").addEventListener("submit", onLogin);
  $("logout").addEventListener("click", () => logout());
  // 구성도를 옮기거나 확대한 동안에만 "전체 보기" 단추가 보임
  $("scene").addEventListener("sceneview", event => { $("scene-home").hidden = !event.detail.away; });
  $("scene-home").addEventListener("click", () => { $("scene").focus({ preventScroll: true }); scene.reset(); });
  // 쓰는 도중에 "움직임 줄이기"를 켜면 흐름도 멈춤
  for (const id of ["username", "password"]) $(id).addEventListener("input", () => { $("username").removeAttribute("aria-invalid"); $("password").removeAttribute("aria-invalid"); });
  if (calm.addEventListener) calm.addEventListener("change", () => { if (calm.matches && scene && !scene.paused) { scene.setPaused(true); syncPause(); } });
  $("pause").addEventListener("click", () => { scene.setPaused(!scene.paused); syncPause(); });
  $("chart").addEventListener("pointermove", onChartMove);
  $("chart").addEventListener("pointerleave", () => { detail.hover = null; drawDetail(); });
  window.addEventListener("hashchange", showView);
  // 상세 창 닫기: Esc · 창 바깥(어두운 곳) 누르기 → 주소를 대시보드로 돌리면 showView()가 닫음
  $("view-detail").addEventListener("cancel", event => { event.preventDefault(); location.hash = "#/"; });
  // 바깥인지는 위치로 판단 (창 안의 여백을 눌러도 대상이 dialog로 나오므로). 누르기 시작한 곳도 바깥이어야 함 (글자를 끌다 바깥에서 놓은 것은 제외)
  const outside = event => { const r = $("view-detail").getBoundingClientRect(); return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom; };
  let downOutside = false;
  $("view-detail").addEventListener("pointerdown", event => { downOutside = outside(event); });
  $("view-detail").addEventListener("click", event => { if (downOutside && outside(event)) location.hash = "#/"; downOutside = false; });
  $("d-close").addEventListener("click", () => { location.hash = "#/"; });
  $("d-retry").addEventListener("click", retryDetail);
  window.addEventListener("resize", drawDetail);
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
  } catch (e) {
    // 서버에 닿지 않는 것은 로그인이 틀린 것과 다름 → 세션은 두고 화면을 띄움 (목록은 "다시 시도", 실시간은 스스로 다시 접속)
    if (e !== STALE && session) enterDashboard(null);
  }
}

start();
