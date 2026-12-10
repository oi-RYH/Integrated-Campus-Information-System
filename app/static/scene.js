(() => {
/* 시스템 구성도: 격자 위의 블록(sim · mosquitto · app · DB · 브라우저)과 그 사이를 오가는 쪽지
   색은 모두 style.css의 :root에 있음. SVG 속성은 var()를 못 읽어서, 그리는 순간 값을 읽어 채움 */
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const paint = s => s.replace(/var\((--[a-z0-9-]+)\)/g, (m, n) => cssVar(n) || m);
const INK = "var(--color-ink)";
const C30 = Math.cos(Math.PI / 6), S30 = 0.5;
const P = (c, x, y, z = 0) => [c[0] + (x - y) * C30, c[1] + (x + y) * S30 - z];
const pts = a => a.map(p => p.map(n => n.toFixed(1)).join(",")).join(" ");
const f2 = n => n.toFixed(2);

/* 둥근 다각형: 꼭짓점마다 반지름(r 또는 [r0, r1, …])만큼 깎아서 2차 곡선으로 잇기 */
function roundPath(a, r) {
  const rad = i => (Array.isArray(r) ? r[i] : r);
  const toward = (from, to, len) => {
    const dx = to[0] - from[0], dy = to[1] - from[1], L = Math.hypot(dx, dy) || 1, k = Math.min(len, L / 2) / L;
    return [from[0] + dx * k, from[1] + dy * k];
  };
  let d = "";
  a.forEach((p, i) => {
    const prev = a[(i - 1 + a.length) % a.length], next = a[(i + 1) % a.length];
    const s = toward(p, prev, rad(i)), e = toward(p, next, rad(i));
    d += `${i ? "L" : "M"}${f2(s[0])},${f2(s[1])} Q${f2(p[0])},${f2(p[1])} ${f2(e[0])},${f2(e[1])} `;
  });
  return d + "Z";
}
/* 열린 꺾은선의 가운데 꼭짓점만 둥글게 (윗모서리 하이라이트용) */
function roundLine(a, r) {
  let d = `M${f2(a[0][0])},${f2(a[0][1])}`;
  for (let i = 1; i < a.length - 1; i++) {
    const [p, q, n] = [a[i - 1], a[i], a[i + 1]];
    const l1 = Math.hypot(q[0] - p[0], q[1] - p[1]), l2 = Math.hypot(n[0] - q[0], n[1] - q[1]), k = Math.min(r, l1 / 2, l2 / 2);
    d += ` L${f2(q[0] + (p[0] - q[0]) / l1 * k)},${f2(q[1] + (p[1] - q[1]) / l1 * k)} Q${f2(q[0])},${f2(q[1])} ${f2(q[0] + (n[0] - q[0]) / l2 * k)},${f2(q[1] + (n[1] - q[1]) / l2 * k)}`;
  }
  const z = a[a.length - 1];
  return d + ` L${f2(z[0])},${f2(z[1])}`;
}
const poly = (a, fill, extra = "", r = 3) => `<path d="${roundPath(a, r)}" fill="${fill}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round" ${extra}/>`;

/* 팔레트: 윗면 · 옆면 각각 위→아래 그라디언트 두 색 */
const PAL = {
  green:  { top: ["var(--dg-28)", "var(--dg-20)"], side: ["var(--dg-13)", "var(--dg-09)"] },
  gold:   { top: ["var(--dg-46)", "var(--dg-43)"], side: ["var(--dg-42)", "var(--dg-37)"] },
  violet: { top: ["var(--dg-36)", "var(--dg-29)"], side: ["var(--dg-21)", "var(--dg-15)"] },
  blue:   { top: ["var(--dg-24)", "var(--dg-16)"], side: ["var(--dg-10)", "var(--dg-08)"] },
  mint:   { top: ["var(--dg-33)", "var(--dg-25)"], side: ["var(--dg-18)", "var(--dg-12)"] },
  desk:   { top: ["var(--dg-40)", "var(--dg-34)"], side: ["var(--dg-31)", "var(--dg-26)"] },
  metal:  { top: ["var(--dg-38)", "var(--dg-30)"], side: ["var(--dg-22)", "var(--dg-19)"] },
};
function gradientDefs() {
  let s = "";
  for (const k in PAL) s += `
    <linearGradient id="g-${k}-top" x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stop-color="${PAL[k].top[0]}"/><stop offset="1" stop-color="${PAL[k].top[1]}"/></linearGradient>
    <linearGradient id="g-${k}-side" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PAL[k].side[0]}"/><stop offset="1" stop-color="${PAL[k].side[1]}"/></linearGradient>`;
  return s + `
    <filter id="blur-sm" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2"/></filter>
    <filter id="blur-lg" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="7"/></filter>`;
}

/* 둥근 상자: 바닥 중심 c, 너비 w(x) · 깊이 d(y) · 높이 h, 바닥 높이 z0, 모서리 반지름 r
   ① 육각형 실루엣을 옆면 색으로 채우고 ② 오른쪽 면만 살짝 어둡게 ③ 윗면 ④ 윗면 광택
   ⑤ 앞쪽 윗모서리 흰 하이라이트 ⑥ 마지막에 실루엣 외곽선만 그림 (안쪽 모서리는 선 없음) */
function box(c, w, d, h, palKey, z0 = 0, r = 9, shadowOn = true, lite = false) {
  const p = (x, y, z) => P(c, x, y, z + z0);
  const hw = w / 2, hd = d / 2;
  const TB = p(-hw, -hd, h), TR = p(hw, -hd, h), TF = p(hw, hd, h), TL = p(-hw, hd, h);
  const BR = p(hw, -hd, 0), BF = p(hw, hd, 0), BL = p(-hw, hd, 0);
  const q = Math.max(1, Math.min(r, h / 2 - .5));
  const sil = roundPath([TB, TR, BR, BF, BL, TL], [r + 1, q, q, r + 3, q, q]);
  const topPts = [TB, TR, TF, TL];
  const top = roundPath(topPts, [r + 1, q, 6, q]);
  const midY = (TB[1] + TF[1]) / 2;
  const sheen = roundPath(topPts.map(([x, y]) => [x, y - 3 + (y - midY) * -.25]), [r + 1, q, 6, q]);
  const right = roundPath([TF, TR, BR, BF], [6, q, q, r + 3]);
  const bevel = roundLine([TL, TF, TR], 8);
  return (shadowOn ? `<path d="${sil}" transform="translate(4 ${8 + z0})" fill="var(--dg-05)" opacity=".28" filter="url(#blur-lg)"/>` : "") + `
    <path d="${sil}" fill="url(#g-${palKey}-side)"/>
    <path d="${right}" fill="var(--dg-02)" opacity=".06"/>
    <path d="${top}" fill="url(#g-${palKey}-top)"/>
    ${lite ? "" : `<path d="${sheen}" fill="var(--dg-45)" opacity=".22" filter="url(#blur-sm)"/>`}
    <path d="${bevel}" transform="translate(0 1.4)" fill="none" stroke="var(--dg-45)" stroke-opacity=".75" stroke-width="1.6" stroke-linecap="round"/>
    <path d="${bevel}" transform="translate(0 3.4)" fill="none" stroke="var(--dg-04)" stroke-opacity=".07" stroke-width="2.4" stroke-linecap="round"/>
    <path d="${sil}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>`;
}
/* 아이콘(선 아이콘, 24×24 기준) */
const ICON = {
  mail:   `<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>`,
  server: `<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>`,
  db:     `<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>`,
};
const icon = (name, x, y, s = 30) =>
  `<g transform="translate(${x - s / 2},${y - s / 2}) scale(${s / 24})" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</g>`;
const label = (x, y, t, size = 15, weight = 800) =>
  `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="${weight}" fill="${INK}" stroke="var(--dg-47)" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${t}</text>`;

/* ── 사물들 ─────────────────────────────────────────── */
const SIM_W = 74;                              // 건물 바닥 한 변
const simHeight = floors => Math.min(200, Math.max(96, floors * 30));
function building(c, floors = 1) {
  const w = SIM_W, d = SIM_W, h = simHeight(floors), fh = h / floors;
  let s = box(c, w, d, h, "green", 0, 10);
  // 창문: 층마다 한 줄. 왼쪽 면(y = d/2)과 오른쪽 면(x = w/2)
  for (let i = 0; i < floors; i++) for (let j = 0; j < 2; j++) {
    const z0 = i * fh + fh * 0.32, wh = fh * 0.44, a = -w / 2 + 12 + j * 30;
    s += poly([P(c, a, d / 2, z0), P(c, a + 18, d / 2, z0), P(c, a + 18, d / 2, z0 + wh), P(c, a, d / 2, z0 + wh)], "var(--dg-44)", 'stroke-width="1.5"');
    const b = d / 2 - 12 - j * 30;
    s += poly([P(c, w / 2, b, z0), P(c, w / 2, b - 18, z0), P(c, w / 2, b - 18, z0 + wh), P(c, w / 2, b, z0 + wh)], "var(--dg-32)", 'stroke-width="1.5"');
  }
  // 옥상 안테나 + 전파
  const [tx, ty] = P(c, 0, 0, h);
  s += `<line x1="${tx}" y1="${ty}" x2="${tx}" y2="${ty - 24}" stroke="${INK}" stroke-width="2.2"/>
        <circle cx="${tx}" cy="${ty - 26}" r="4.5" fill="var(--dg-35)" stroke="${INK}" stroke-width="2"/>
        <g class="waves" id="waves" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round">
          <path d="M${tx - 11} ${ty - 35} q11 -10 22 0"/>
          <path d="M${tx - 18} ${ty - 41} q18 -16 36 0"/>
        </g>`;
  return s;
}

/* ── 건물 안: 방 하나 = 한 층, 센서는 창가에 한 줄로 섬 ─────────────
   방 · 센서의 수와 이름은 전부 밖에서 받은 목록에서 옴 (여기에는 아무 이름도 적혀 있지 않음) */
const TYPE_PAL = { env: "green", co2: "mint", occupancy: "blue", power: "gold", door: "desk", imu: "violet", vent: "metal" };
/* 작은 받침대: 건물과 같은 둥근 상자를 4배로 그린 뒤 1/4로 줄여 놓음 (선 굵기 · 모서리 · 윗면 하이라이트가 같은 비율이 되게) */
function miniBox(c, x, y, z, s, h, palKey) {
  const K = 4, [px, py] = P(c, x, y, z);
  return `<g transform="translate(${f2(px)} ${f2(py)}) scale(${1 / K})">${box([0, 0], s * K, s * K, h * K, palKey, 0, s * K * 0.14, false, true)}</g>`;
}
/* 센서 종류별 그림 (10×10 칸, 바닥이 y=10). 바닥에 바로 서 있고, 지금 값에 따라 모양이 바뀜
   종류별 색의 낮은 받침대 위에 섬. env 온도계(눈금 높이) · co2 구름(짙어짐) · occupancy 사람(정원 대비 색이 참) · power 번개(밝기)
   door 문(열림 · 닫힘) · imu 넘어지는 사람(충격이 클수록 눕음) · vent 날개(켜지면 돎). 모르는 종류는 작은 상자 */
const CLOUD = "M2.9 9.6 a2.1 2.1 0 0 1 .3-4.2 a2.7 2.7 0 0 1 5.1.5 a1.9 1.9 0 0 1-.4 3.7 z";
const BUST = `<circle cx="5" cy="3.6" r="1.8"/><path d="M2 10 v-1.2 a3 3 0 0 1 6 0 v1.2 z"/>`;
const BOLT = "M6.2 1 2.6 6.2 h2.2 l-.8 3.8 3.6-5.3 h-2.2 z";
const GLYPH = {
  env:       `<rect x="3.9" y="1.4" width="2.2" height="7" rx="1.1" fill="var(--dg-paper)"/><rect class="lvl-h" x="4.55" y="2.2" width=".9" height="5.4" fill="var(--packet-alert)" stroke="none"/><circle cx="5" cy="8.4" r="1.6" fill="var(--packet-alert)"/>`,
  co2:       `<path d="${CLOUD}" fill="var(--dg-paper)"/><path class="smog" d="${CLOUD}" fill="var(--dg-05)" stroke="none"/><path d="${CLOUD}" fill="none"/>`,
  occupancy: `<g fill="var(--dg-paper)">${BUST}</g><g class="lvl" fill="var(--packet-push)" stroke="none">${BUST}</g><g fill="none">${BUST}</g>`,
  power:     `<path d="${BOLT}" fill="var(--dg-paper)"/><path class="lvl" d="${BOLT}" fill="var(--packet-reading)" stroke="none"/><path d="${BOLT}" fill="none"/>`,
  door:      `<rect x="2.6" y="1.4" width="4.8" height="8.6" rx=".4" fill="var(--dg-05)"/>
              <g class="shut"><rect x="2.6" y="1.4" width="4.8" height="8.6" rx=".4" fill="var(--dg-34)"/><circle cx="6.5" cy="6" r=".5" fill="INK" stroke="none"/></g>
              <g class="ajar"><path d="M2.6 1.4 4.7 2.6 V10.9 L2.6 10 z" fill="var(--dg-34)"/><circle cx="4.1" cy="6.7" r=".4" fill="INK" stroke="none"/></g>`,
  imu:       `<g class="faller" fill="none" stroke-width=".95"><circle cx="5" cy="2.3" r="1.35" fill="var(--packet-cmd)" stroke-width=".65"/><path d="M5 3.7 V6.7 M3.1 4.2 5 5 6.9 4.2 M5 6.7 3.7 9.9 M5 6.7 6.3 9.9"/></g>`,
  vent:      `<circle cx="5" cy="5.6" r="4" fill="var(--dg-paper)"/>
              <g class="fan"><circle cx="5" cy="5.6" r="3.6" fill="none" stroke="none"/>${[0, 120, 240].map(a => `<path transform="rotate(${a} 5 5.6)" d="M5 5.6 q-1.9-1.3-.9-3.3 q2.2.5.9 3.3 z" fill="var(--packet-ack)"/>`).join("")}</g>
              <circle cx="5" cy="5.6" r=".7" fill="INK" stroke="none"/>`,
};
const glyph = (type, x, y, s) => `<g transform="translate(${f2(x - s / 2)} ${f2(y - s)}) scale(${f2(s / 10)})" stroke="${INK}" stroke-width=".65" stroke-linejoin="round" stroke-linecap="round">${GLYPH[type].replaceAll("INK", INK)}</g>`;

function interior(c, rooms) {
  const w = SIM_W, floors = rooms.length, h = simHeight(floors), fh = h / floors, edge = w / 2;
  // 건물이 비쳐도 윤곽선은 또렷하게 남음 (box()의 실루엣과 같은 모양)
  const e = edge, q = 10, sil = roundPath([P(c, -e, -e, h), P(c, e, -e, h), P(c, e, -e, 0), P(c, e, e, 0), P(c, -e, e, 0), P(c, -e, e, h)], [11, q, q, 13, q, q]);
  let s = `<path d="${sil}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round" pointer-events="none"/>`;
  rooms.forEach(([room, devices], i) => {
    const z = i * fh;
    // 층 바닥선 (앞쪽 두 면을 따라)
    s += `<polyline points="${pts([P(c, -edge, edge, z), P(c, edge, edge, z), P(c, edge, -edge, z)])}" fill="none" stroke="${INK}" stroke-width=".8" stroke-opacity=".55"/>`;
    // 창가 자리: 왼쪽 면을 따라 먼저 채우고, 넘치면 오른쪽 면으로
    const perFace = Math.ceil(devices.length / (devices.length > 8 ? 2 : 1)), slot = Math.min(11, (w - 8) / perFace), size = Math.min(slot * 0.68, (fh - 1) / 1.9);   // 한 층 높이 안에 들어오게
    const spots = devices.map((d, k) => {
      const onLeft = k < perFace, t = -edge + 4 + slot * ((onLeft ? k : k - perFace) + 0.5);
      return { d, k, x: onLeft ? t : edge - 6, y: onLeft ? edge - 6 : -t };
    }).sort((a, b) => (a.x + a.y) - (b.x + b.y));        // 뒤쪽부터 그림
    for (const { d, k, x, y } of spots) {
      // 종류별 색의 낮은 받침대 위에 그림이 섬. 모르는 종류는 상자만
      const known = Object.hasOwn(GLYPH, d.type), base = known ? size * 0.28 : size * 0.9, tall = known ? size * 1.55 : 0;
      const [lx, ly0] = P(c, x, y, z + 0.6 + base), ly = ly0 + size * 0.12;
      s += `<a class="sensor" data-floor="${i}" data-k="${k}">${miniBox(c, x, y, z + 0.6, size, base, Object.hasOwn(TYPE_PAL, d.type) ? TYPE_PAL[d.type] : "metal")}
        ${known ? glyph(d.type, lx, ly, tall) : ""}
        <circle class="ring" cx="${f2(lx)}" cy="${f2(ly - tall / 2)}" r="${f2(size * 1.05)}" fill="none" stroke="var(--packet-reading)" stroke-width=".9"/>
        <text x="${f2(lx)}" y="${f2(ly - tall - 1.5)}" text-anchor="middle" font-size="4.2" font-weight="700" fill="${INK}" stroke="var(--dg-47)" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"></text></a>`;
    }
    const [rx, ry] = P(c, -edge, edge, z + 5);
    s += `<text class="room-name" x="${f2(rx - 5)}" y="${f2(ry + 2)}" text-anchor="end" font-size="6.5" font-weight="800" fill="${INK}" stroke="var(--dg-47)" stroke-width="2" stroke-linejoin="round" paint-order="stroke"></text>`;
  });
  return s;
}

function block(c, palKey, ic, name, w = 92, h = 60) {
  const cy = c[1] - h / 2;
  return box(c, w, w, h, palKey, 0, 11) + icon(ic, c[0], cy - 6) + label(c[0], cy + 28, name, 19);
}
/* ── 블록 안: 가까이 보면 비쳐 보이는 내부 ──────────────────────
   브라우저는 mosquitto와 app의 속을 직접 볼 수 없음. 구조를 그려 두고, 화면이 받은 이벤트가 지나갈 때 불을 켬
   자리 하나 = 낮은 받침대 + 표지 + 퍼지는 고리 + 마우스를 올리면 뜨는 이름 */
const BLOCK_W = 92, BLOCK_H = 60;
function frameOf(c, w, h) {
  const e = w / 2, q = Math.min(11, h / 2 - .5);
  return `<path d="${roundPath([P(c, -e, e, 0), P(c, e, e, 0), P(c, e, -e, 0), P(c, -e, -e, 0)], 6)}" fill="var(--dg-paper)" fill-opacity=".55" stroke="none"/>
    <path d="${roundPath([P(c, -e, -e, h), P(c, e, -e, h), P(c, e, -e, 0), P(c, e, e, 0), P(c, -e, e, 0), P(c, -e, e, h)], [12, q, q, 14, q, q])}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round" pointer-events="none"/>`;
}
const SPOT = {
  inbox: `<path d="M1.6 6 h6.8 v3.4 h-6.8 z" fill="var(--dg-paper)"/><path d="M2.6 6 3.6 2.6 h2.8 L7.4 6" fill="var(--packet-reading)"/>`,
  check: `<circle cx="5" cy="5.4" r="3.6" fill="var(--packet-ack)"/><path d="M3.2 5.5 4.6 7 7 4" fill="none" stroke-width="1"/>`,
  save:  `<rect x="2" y="1.8" width="6" height="7.6" rx=".6" fill="var(--packet-cmd)"/><path d="M3.4 4 h3.2 M3.4 5.6 h3.2 M3.4 7.2 h2" fill="none"/>`,
  judge: `<path d="M5 1.6 a2.7 2.7 0 0 1 2.7 2.7 v2.1 l1 1.5 h-7.4 l1-1.5 v-2.1 a2.7 2.7 0 0 1 2.7-2.7 z" fill="var(--dg-43)"/><path d="M4.1 8.9 a1 1 0 0 0 1.8 0" fill="none"/>`,
  push:  `<rect x="1.4" y="2.4" width="7.2" height="5" rx=".6" fill="var(--packet-push)"/><path d="M3.6 9.4 h2.8 M5 7.4 v2" fill="none"/>`,
};
function spot(c, x, y, size, kind, palKey, key, sign = null) {
  const base = size * 0.28, tall = size * 1.5, [lx, ly0] = P(c, x, y, 0.6 + base), ly = ly0 + size * 0.12;
  // 책상 직원은 PNG 한 칸(192px, 책상 바닥 가운데가 (102, 156))을 받침대 위에 올림
  const cell = size * 2.3, art = kind === "desk"
    ? `<svg class="desk" x="${f2(lx - cell * 102 / 192)}" y="${f2(ly0 - cell * 156 / 192)}" width="${f2(cell)}" height="${f2(cell)}" viewBox="0 0 192 192"><image href="clerk.png" width="576" height="192"/></svg>` +
      // 맡은 일 그림: 책상 앞판의 명패에 그려진 것처럼 면의 기울기에 맞춰 눕힘 (명패 가운데 = 칸의 (133, 152))
      (sign ? `<g transform="translate(${f2(lx - cell * 102 / 192)} ${f2(ly0 - cell * 156 / 192)}) scale(${f2(cell / 192)}) translate(133 152) matrix(${f2(C30 * 2.5)} -1.25 0 2.5 0 0) translate(-5 -5.4)" stroke="${INK}" stroke-width=".8" stroke-linejoin="round" stroke-linecap="round">${SPOT[sign]}</g>` : "")
    : `<g transform="translate(${f2(lx - tall / 2)} ${f2(ly - tall)}) scale(${f2(tall / 10)})" stroke="${INK}" stroke-width=".65" stroke-linejoin="round" stroke-linecap="round">${SPOT[kind]}</g>`;
  return `<g class="spot" data-key="${key}">${miniBox(c, x, y, 0.6, size, base, palKey)}
    ${art}
    <circle class="ring" cx="${f2(lx)}" cy="${f2(ly - tall / 2)}" r="${f2(size * 1.05)}" fill="none" stroke="var(--packet-reading)" stroke-width=".9"/>
    <text x="${f2(lx)}" y="${f2(ly - tall - 1.5)}" text-anchor="middle" font-size="4.2" font-weight="700" fill="${INK}" stroke="var(--dg-47)" stroke-width="1.6" stroke-linejoin="round" paint-order="stroke"></text></g>`;
}
/* mosquitto(우체국): 직원 네 명이 책상에 앉아 있음. 들어온 편지는 차례대로 한 명씩 맡음 */
const CLERKS = 4;
function insideBroker(c) {
  const cell = (BLOCK_W - 16) / 2, size = 22;
  const at = k => [(k % 2 - 0.5) * cell, (Math.floor(k / 2) - 0.5) * cell];
  return frameOf(c, BLOCK_W, BLOCK_H) + [0, 1, 2, 3].sort((p, q) => (at(p)[0] + at(p)[1]) - (at(q)[0] + at(q)[1])).map(k => spot(c, ...at(k), size, "desk", "gold", "clerk-" + k)).join("");
}
/* app(관리실): 메시지가 거치는 자리 다섯 곳. 자리마다 직원이 앉아 있고 머리 위 표지판이 맡은 일을 알려 줌 */
const DESKS = [["inbox", "desk", "받기"], ["check", "mint", "검사"], ["save", "violet", "저장"], ["judge", "gold", "경보 판정"], ["push", "blue", "화면 전송"]];
function insideApp(c) {
  return frameOf(c, BLOCK_W, BLOCK_H) + DESKS.map(([kind, pal], k) => spot(c, -34 + k * 17, (k % 2 ? 17 : -17), 17, "desk", pal, kind, kind)).join("");
}

function cylinder(c) {
  const rx = 52, ry = 28, h = 70, [x, y] = c;
  const body = `M${x - rx} ${y - h} L${x - rx} ${y} A${rx} ${ry} 0 0 0 ${x + rx} ${y} L${x + rx} ${y - h} A${rx} ${ry} 0 0 0 ${x - rx} ${y - h} Z`;
  return `<path d="${body}" transform="translate(4 8)" fill="var(--dg-05)" opacity=".28" filter="url(#blur-lg)"/>
    <path d="${body}" fill="url(#gViolet)"/>
    <path d="M${x + rx * .25} ${y - h + ry * .97} L${x + rx * .25} ${y + ry * .97} A${rx} ${ry} 0 0 0 ${x + rx} ${y} L${x + rx} ${y - h} Z" fill="var(--dg-02)" opacity=".06"/>
    <ellipse cx="${x}" cy="${y - h}" rx="${rx}" ry="${ry}" fill="url(#g-violet-top)"/>
    <ellipse cx="${x - 6}" cy="${y - h - 4}" rx="${rx * .7}" ry="${ry * .55}" fill="var(--dg-45)" opacity=".25" filter="url(#blur-sm)"/>
    <path d="M${x - rx + 2} ${y - h + 1.4} A${rx} ${ry} 0 0 0 ${x + rx - 2} ${y - h + 1.4}" fill="none" stroke="var(--dg-45)" stroke-opacity=".75" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M${x - rx} ${y - h} A${rx} ${ry} 0 0 0 ${x + rx} ${y - h}" fill="none" stroke="${INK}" stroke-width="1.9"/>
    <path d="${body}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>
    ${icon("db", x, y - h / 2 + 22, 28)}`;
}
function laptop(c) {
  let s = box(c, 124, 100, 14, "desk", 0, 10);
  s += box(c, 72, 52, 5, "metal", 14, 5, false);
  // 화면: 노트북 뒤쪽 가장자리(y = -26)에서 세운 판
  const y = -26, z0 = 19, H = 50, a = -36, b = 36;
  const q = (x, z) => P(c, x, y, z0 + z);
  s += poly([q(a, 0), q(b, 0), q(b, H), q(a, H)], "var(--dg-03)");
  s += poly([q(a + 5, 5), q(b - 5, 5), q(b - 5, H - 5), q(a + 5, H - 5)], "var(--dg-39)", 'stroke-width="1.2"');
  // 화면 속 대시보드 막대
  const bars = [[10, 38, 30, "var(--dg-14)"], [10, 28, 22, "var(--dg-11)"], [10, 18, 40, "var(--dg-17)"]];
  for (const [x0, z, len, col] of bars)
    s += `<polygon points="${pts([q(a + x0, z), q(a + x0 + len, z), q(a + x0 + len, z + 5), q(a + x0, z + 5)])}" fill="${col}"/>`;
  // 키보드 줄
  for (let i = 0; i < 3; i++) {
    const yy = -18 + i * 9;
    s += `<polyline points="${pts([P(c, -28, yy, 19), P(c, 28, yy, 19)])}" stroke="var(--dg-06)" stroke-width="2.5" stroke-dasharray="3 3" fill="none"/>`;
  }
  return s;
}

/* 두 블록을 잇는 길: 격자 방향(30도)으로 한 번 꺾임 */
function route(A, B) {
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const a = (dx / C30 + dy / S30) / 2;
  const M = [A[0] + a * C30, A[1] + a * S30];
  return Math.hypot(M[0] - A[0], M[1] - A[1]) < 2 || Math.hypot(M[0] - B[0], M[1] - B[1]) < 2 ? [A, B] : [A, M, B];
}
function measure(pl) {
  const seg = [];
  let L = 0;
  for (let i = 1; i < pl.length; i++) { const l = Math.hypot(pl[i][0] - pl[i-1][0], pl[i][1] - pl[i-1][1]); seg.push(l); L += l; }
  const at = d => {
    d = Math.max(0, Math.min(L, d));
    for (let i = 0; i < seg.length; i++) {
      if (d <= seg[i] || i === seg.length - 1) { const t = seg[i] ? d / seg[i] : 0; return [pl[i][0] + (pl[i+1][0] - pl[i][0]) * t, pl[i][1] + (pl[i+1][1] - pl[i][1]) * t]; }
      d -= seg[i];
    }
  };
  return { L, at, seg };
}

/* 블록의 자리 (가로로 긴 띠) */
const LAYOUT = { x: 100, w: 1320, h: 500, nodes: {
  sim:     { c: [210, 300], r: 58, ly: 68, role: "건물", name: "sim" },
  broker:  { c: [590, 200], r: 64, ly: 72, role: "우체국", name: "mosquitto" },
  app:     { c: [950, 220], r: 64, ly: 72, role: "관리실", name: "app" },
  db:      { c: [1210, 130], r: 58, ly: 60, role: "장부", name: "DB" },
  browser: { c: [1250, 393], r: 74, ly: 80, role: "화면", name: "브라우저" },
} };
const DRAW = {
  sim: c => building(c), broker: c => block(c, "gold", "mail", "broker"), app: c => block(c, "violet", "server", "app"),
  db: c => cylinder(c), browser: c => laptop(c),
};
const SCENE_EDGES = [["sim", "broker"], ["broker", "app"], ["app", "db"], ["app", "browser"]];
const textW = t => [...t].reduce((s, ch) => s + (ch.charCodeAt(0) > 255 ? 13 : 7.8), 0);
function pill(x, y, name, role) {
  // 구성도는 화면에서 약 0.65배로 줄어들므로 글자를 20으로 잡아 12px 이상으로 보이게 함
  const k = 20 / 13, wn = textW(name) * k * 1.06, wr = textW(role) * k, w = wn + wr + 46, h = 36, x0 = x - w / 2;
  return `<g><rect x="${x0 + 1.5}" y="${y - h / 2 + 2.5}" width="${w}" height="${h}" rx="18" fill="${INK}"/>
    <rect x="${x0}" y="${y - h / 2}" width="${w}" height="${h}" rx="18" fill="var(--dg-paper)" stroke="${INK}" stroke-width="2"/>
    <text x="${x0 + 16}" y="${y + 7}" font-size="20" font-weight="800" fill="${INK}">${name}</text>
    <line x1="${x0 + 23 + wn}" y1="${y - 9}" x2="${x0 + 23 + wn}" y2="${y + 9}" stroke="var(--dg-muted)" stroke-width="1.2"/>
    <text x="${x0 + 30 + wn}" y="${y + 7}" font-size="20" fill="var(--dg-muted)">${role}</text></g>`;
}

function createScene(svg) {
  const L = LAYOUT, N = L.nodes, paths = {};
  svg.setAttribute("viewBox", `${L.x} 0 ${L.w} ${L.h}`);
  for (const [a, b] of SCENE_EDGES) {
    const pl = route(N[a].c, N[b].c), m = measure(pl), d0 = N[a].r, d1 = m.L - N[b].r, out = [m.at(d0)];
    let acc = 0;
    for (let i = 0; i < m.seg.length - 1; i++) { acc += m.seg[i]; if (acc > d0 && acc < d1) out.push(pl[i + 1]); }
    out.push(m.at(d1));
    paths[a + "-" + b] = out; paths[b + "-" + a] = [...out].reverse();
  }
  let s = `<defs>
    <pattern id="grid" width="${f2(32 * C30 * 2)}" height="32" patternUnits="userSpaceOnUse">
      <path d="M0 16 L${f2(32 * C30)} 0 L${f2(32 * C30 * 2)} 16 L${f2(32 * C30)} 32 Z" fill="none" stroke="var(--dg-07)" stroke-opacity=".25" stroke-width=".8"/></pattern>
    <linearGradient id="gViolet" x1="0" x2="1"><stop offset="0" stop-color="var(--dg-27)"/><stop offset="1" stop-color="var(--dg-15)"/></linearGradient>${gradientDefs()}
  </defs><rect x="-6000" y="-6000" width="14000" height="14000" fill="url(#grid)"/>`;
  for (const [a, b] of SCENE_EDGES)
    s += `<polyline points="${pts(paths[a + "-" + b])}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/>`;
  for (const id of Object.keys(N).sort((p, q) => N[p].c[1] - N[q].c[1]))
    s += `<g id="obj-${id}" data-node="${id}"><g class="shell">${DRAW[id](N[id].c)}</g><g class="inside"></g>${pill(N[id].c[0], N[id].c[1] + N[id].ly, N[id].name, N[id].role)}</g>`;
  s += `<g id="packets"></g><g id="badges"></g>`;
  svg.innerHTML = paint(s);
  const layer = svg.querySelector("#packets"), badges = svg.querySelector("#badges");
  /* ── 움직이는 것들 ────────────────────────────────────────
     측정값 = 걷는 병정(한 명이 여러 건을 들고 감) · 화면 전송 = 파란 옷 병정 · 명령 = 전령 자동차 · ack = 깃발병 · 경보 = 로켓
     그림은 Blender로 만든 모델을 찍어 다시 그린 PNG (tools/ 참고). 한 칸 192px, 발이 닿는 곳은 칸의 (96, 153) */
  const CELL = 129, FOOT = [CELL / 2, CELL * 153 / 192];
  const CAST = {
    reading: { sheet: "soldier.png", cols: 4, rows: 2, speed: 85, step: 150 },
    push:    { sheet: "soldier.png", cols: 4, rows: 2, speed: 95, step: 140 },
    ack:     { sheet: "flag.png",    cols: 4, rows: 2, speed: 420, step: 70 },
    cmd:     { sheet: "car.png",     cols: 2, rows: 1, speed: 600, step: 0 },
  };
  const BATCH = 10, CROWD = 10;        // 병정 한 명 = 측정값 10건, 화면 전체에 병정은 10명까지
  const live = [];
  const walkers = () => live.filter(a => a.kind === "reading" || a.kind === "push").length;
  function actor(kind, hops, count = 0, floor = null) {
    const cast = CAST[kind], g = document.createElementNS("http://www.w3.org/2000/svg", "g"), tagW = 20 + String(count).length * 9;
    g.setAttribute("class", "actor is-" + kind);
    g.innerHTML = paint(`<g class="flip"><svg width="${CELL}" height="${CELL}" viewBox="0 0 192 192"><image href="${cast.sheet}" width="${192 * cast.cols}" height="${192 * cast.rows}"/></svg></g>` +
      (count ? `<g class="tag" transform="translate(${CELL / 2} ${f2(CELL * 0.14)})"><rect x="${-tagW / 2}" y="-10" width="${tagW}" height="20" rx="10" fill="var(--dg-paper)" stroke="${INK}" stroke-width="1.6"/><text y="5" text-anchor="middle" font-size="14" font-weight="800" fill="${INK}">×${count}</text></g>` : ""));
    g.style.opacity = 0;                // 첫 위치가 정해지기 전에는 보이지 않게 (안 그러면 한 장 동안 그림의 원점에 나타남)
    layer.appendChild(g);
    live.push({ g, kind, cast, cell: g.querySelector("svg"), flip: g.querySelector(".flip"), hops: hops.map(h => (Array.isArray(h) ? h : paths[h])), floor, i: 0, d: 0, m: null, face: "se", born: performance.now(), done: false, then: null });
    return live[live.length - 1];
  }
  /* 건물이 열려 있으면 병정이 그 방의 층에서 나와 땅으로 내려온 뒤 길에 오름 */
  function fromFloor(floor) {
    const c = N.sim.c, first = paths["sim-broker"][0], edge = SIM_W / 2;
    if (floor === null || !simObj.classList.contains("is-open")) return [P(c, edge + 4, 4, 0), first];
    const z = floor * (simTall / Math.max(1, simRooms));
    return [P(c, edge + 1, 4, z), P(c, edge + 4, 4, 0), first];
  }
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(100, now - last) / 1000;
    last = now;
    for (let k = live.length - 1; k >= 0; k--) {
      const a = live[k];
      if (a.kind === "alert") { if (!fly(a, now)) { a.g.remove(); live.splice(k, 1); } continue; }
      if (!a.m) a.m = measure(a.hops[a.i]);
      a.d += a.cast.speed * dt;
      if (a.d >= a.m.L) {
        // 측정값 병정이 app에 닿으면 화면으로 가는 병정이 따로 출발
        if (a.kind === "reading" && a.hops[a.i] === paths["broker-app"] && walkers() < CROWD) actor("push", ["app-browser"]);
        arrive(a);
        a.i++; a.d = 0; a.m = null;
        if (a.i >= a.hops.length) {
          a.g.remove(); live.splice(k, 1);
          a.done = true;
          if (a.then) a.then();            // 이 자동차를 기다리던 깃발병이 출발
        }
        continue;
      }
      const [x, y] = a.m.at(a.d), [x2, y2] = a.m.at(a.d + 1), dx = x2 - x, dy = y2 - y;
      if (Math.abs(dx) > 0.2) a.face = (dx > 0 ? "" : "-") + (dy >= 0 ? "se" : "ne");     // 내려오면 앞모습, 올라가면 뒷모습. 왼쪽으로 가면 좌우 반전
      const back = a.face.endsWith("ne"), mirror = a.face.startsWith("-");
      const col = a.cast.step ? Math.floor((now - a.born) / a.cast.step) % 4 : (back ? 1 : 0), row = a.cast.step && back ? 1 : 0;
      a.cell.setAttribute("viewBox", `${col * 192} ${row * 192} 192 192`);
      a.flip.setAttribute("transform", mirror ? `translate(${CELL} 0) scale(-1 1)` : "");
      const bob = a.cast.step ? 0 : Math.sin(now / 60) * 0.5;
      a.g.setAttribute("transform", `translate(${f2(x - FOOT[0])} ${f2(y - FOOT[1] + bob)})`);
      a.g.style.opacity = Math.min(1, a.d / 10, (a.m.L - a.d) / 10).toFixed(2);       // 블록에 들어가고 나올 때 살짝 사라짐
    }
    requestAnimationFrame(frame);
  }
  /* 로켓: app에서 솟아 브라우저로 떨어짐. 뒤에 연기가 남음 */
  function fly(a, now) {
    const t = (now - a.born) / 1500;
    if (t >= 1) { burst(a.to); return false; }
    const e = t * t * (3 - 2 * t), x = a.from[0] + (a.to[0] - a.from[0]) * e, y = a.from[1] + (a.to[1] - a.from[1]) * e - Math.sin(Math.PI * e) * 90;
    const e2 = Math.min(1, e + 0.02), x2 = a.from[0] + (a.to[0] - a.from[0]) * e2, y2 = a.from[1] + (a.to[1] - a.from[1]) * e2 - Math.sin(Math.PI * e2) * 90;
    const turn = Math.atan2(y2 - y, x2 - x) * 180 / Math.PI - 30;       // 그림 속 로켓은 오른쪽 아래 30도를 향함
    a.cell.setAttribute("viewBox", `${(Math.floor(now / 70) % 2) * 192} 0 192 192`);
    a.g.setAttribute("transform", `translate(${f2(x)} ${f2(y)}) rotate(${f2(turn)}) translate(${-CELL * 0.6} ${-CELL * 0.6})`);
    if (now - a.puff > 55) {
      a.puff = now;
      const s = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      s.setAttribute("class", "smoke"); s.setAttribute("cx", f2(x)); s.setAttribute("cy", f2(y)); s.setAttribute("r", "8");
      layer.insertBefore(s, a.g); setTimeout(() => s.remove(), 900);
    }
    return true;
  }
  function burst([x, y]) {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.innerHTML = paint(`<circle class="boom" cx="${x}" cy="${y}" r="26" fill="none" stroke="var(--packet-alert)" stroke-width="5"/><circle class="boom" cx="${x}" cy="${y}" r="14" fill="var(--packet-alert)" stroke="${INK}" stroke-width="2"/>`);
    layer.appendChild(g); setTimeout(() => g.remove(), 700);
  }
  const pending = new Map();           // 층(방)마다 아직 병정이 들고 가지 않은 측정값 수
  requestAnimationFrame(frame);
  const still = matchMedia("(prefers-reduced-motion: reduce)");     // 쓰는 도중에 바뀔 수 있어 그때그때 읽음
  let paused = still.matches;
  let away = false;                     // 처음 보기(전체)에서 벗어나 있는가

  /* ── 지도처럼 보기: 끌어서 이동, 휠 · 두 손가락으로 확대 ──────────────
     그림을 옮기는 대신 viewBox(보이는 범위)를 바꿈. view = 지금 보이는 범위, home() = 전체가 딱 들어오는 범위 */
  const ZOOM_IN = 12, ZOOM_OUT = 1.5;         // 처음 크기의 12배까지 확대, 1.5배 범위까지 축소
  let view = null, tween = 0, H0 = null, simTall = simHeight(1), simRooms = 0, simShape = "";
  const simObj = svg.querySelector("#obj-sim"), brokerObj = svg.querySelector("#obj-broker"), appObj = svg.querySelector("#obj-app"), sensors = new Map();
  const fillInside = (obj, html, names) => {
    const inside = obj.querySelector(".inside");
    inside.innerHTML = paint(html);
    for (const g of inside.querySelectorAll(".spot")) g.querySelector("text").textContent = names(g.dataset.key);      // 이름은 textContent로
  };
  fillInside(appObj, insideApp(N.app.c), key => DESKS.find(d => d[0] === key)[2]);
  fillInside(brokerObj, insideBroker(N.broker.c), () => "분류");
  /* 고리가 한 번 퍼짐. 퍼지는 중이면 처음부터 다시 (배치를 다시 계산시키지 않으려고 움직임 자체를 되감음) */
  function again(g) {
    const ring = g.querySelector(".ring"), run = ring && ring.getAnimations()[0];
    if (run) { run.currentTime = 0; run.play(); } else g.classList.add("ping");
  }
  svg.addEventListener("animationend", event => {
    if (event.animationName === "ping") { const g = event.target.closest(".ping"); if (g) g.classList.remove("ping", "alarm"); }
  });
  let turn = 0;                        // 다음 편지를 맡을 직원
  /* 자리 하나에 불을 켬 (고리가 퍼지고, 우편함이면 편지가 들어감) */
  function light(obj, key, delay = 0, alarm = false) {
    const g = obj.querySelector(`.spot[data-key="${key}"]`);
    if (!g || paused || !obj.classList.contains("is-open")) return;
    setTimeout(() => {
      g.classList.toggle("alarm", alarm); again(g);
      // 책상 직원이면 도장을 들었다 찍음 (두 번)
      const cell = g.querySelector(".desk");
      if (!cell) return;
      clearTimeout(g.busy);
      const frames = [1, 2, 1, 2, 0];
      const next = () => { cell.setAttribute("viewBox", `${frames.shift() * 192} 0 192 192`); if (frames.length) g.busy = setTimeout(next, 150); };
      next();
    }, delay);
  }
  /* 우체국 직원: 편지가 오면 차례가 된 한 명이 도장을 찍음 (들었다 → 찍었다 두 번) */
  function post() { light(brokerObj, "clerk-" + (turn++ % CLERKS)); }
  /* 메시지가 블록에 닿았을 때 안에서 일어나는 일 */
  function arrive(a) {
    const hop = a.hops[a.i];
    if (hop === paths["sim-broker"] || hop === paths["app-broker"]) post();
    if (hop === paths["broker-app"]) ["inbox", "check", "save", "judge", "push"].forEach((key, k) => light(appObj, key, k * 280));
    if (hop === paths["browser-app"]) { light(appObj, "inbox"); light(appObj, "check", 200); }
  }
  function home() {
    const r = svg.getBoundingClientRect();
    let w = L.w, h = L.h;
    if (r.width && r.height) { const a = r.width / r.height; if (a > w / h) w = h * a; else h = w / a; }   // 칸의 비율에 맞춰 넓힘
    return { x: L.x + (L.w - w) / 2, y: (L.h - h) / 2, w, h };
  }
  function show(v) {
    const H = H0 = home(), a = H.w / H.h;
    const w = Math.min(H.w * ZOOM_OUT, Math.max(H.w / ZOOM_IN, v.w)), h = w / a;
    let cx = v.x + v.w / 2, cy = v.y + v.h / 2;
    cx = Math.min(L.x + L.w, Math.max(L.x, cx)); cy = Math.min(L.h, Math.max(0, cy));     // 그림 밖으로 완전히 벗어나지 않게
    view = { x: cx - w / 2, y: cy - h / 2, w, h };
    svg.setAttribute("viewBox", `${f2(view.x)} ${f2(view.y)} ${f2(view.w)} ${f2(view.h)}`);
    peek();
    // 전체 보기에서 벗어났는지가 바뀌면 바깥에 알림 (돌아가는 단추를 보이고 숨기는 데 씀)
    const off = Math.abs(view.w - H.w) > 1 || Math.abs(view.x - H.x) > 1 || Math.abs(view.y - H.y) > 1;
    if (off !== away) { away = off; svg.dispatchEvent(new CustomEvent("sceneview", { detail: { away } })); }
  }
  /* 가까이 보면 건물이 비쳐 보임: 충분히 확대했고 건물이 보이는 범위 안에 있을 때 */
  const OPEN_AT = 1.7;
  function peek() {
    const near = H0.w / view.w >= OPEN_AT;
    for (const [id, obj, tall, ready] of [["sim", simObj, simTall, simRooms > 0], ["broker", brokerObj, BLOCK_H, true], ["app", appObj, BLOCK_H, true]]) {
      const [x, y] = N[id].c;
      const inView = x > view.x - 60 && x < view.x + view.w + 60 && y > view.y - 40 && y - tall < view.y + view.h + 40;
      obj.classList.toggle("is-open", near && inView && ready);
    }
  }
  /* 화면의 한 점(px)을 붙잡은 채 k배 확대 */
  function zoomAt(k, px, py) {
    const r = svg.getBoundingClientRect(), fx = (px - r.left) / r.width, fy = (py - r.top) / r.height;
    const wx = view.x + fx * view.w, wy = view.y + fy * view.h;
    const H = home(), w = Math.min(H.w * ZOOM_OUT, Math.max(H.w / ZOOM_IN, view.w / k)), h = w * view.h / view.w;
    show({ x: wx - fx * w, y: wy - fy * h, w, h });
  }
  /* 키보드로 움직일 때는 0.2초 동안 부드럽게 (움직임 줄이기 설정이면 바로) */
  function glide(to) {
    cancelAnimationFrame(tween);
    if (still.matches) return show(to);
    const from = { ...view }, t0 = performance.now();
    const step = now => {
      const t = Math.min(1, (now - t0) / 200), e = 1 - Math.pow(1 - t, 3);
      show({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e });
      if (t < 1) tween = requestAnimationFrame(step);
    };
    tween = requestAnimationFrame(step);
  }
  const scaled = k => ({ x: view.x + view.w * (1 - 1 / k) / 2, y: view.y + view.h * (1 - 1 / k) / 2, w: view.w / k, h: view.h / k });
  show(home());
  // 칸의 크기가 바뀌면(창 크기 · 화면 전환) 가운데와 배율을 지킨 채 다시 맞춤
  let lastHome = home();
  new ResizeObserver(() => {
    const H = home(), k = view.w / lastHome.w, cx = view.x + view.w / 2, cy = view.y + view.h / 2;
    lastHome = H;
    show({ x: cx - H.w * k / 2, y: cy - H.h * k / 2, w: H.w * k, h: H.h * k });
  }).observe(svg);
  svg.addEventListener("wheel", event => {
    // 칸 위에서는 휠이 확대 (지도 방식). 페이지가 세로로 넘기는 배치일 때는 휠을 페이지에 양보하고, Ctrl · ⌘ · 두 손가락 벌리기만 확대
    const pageScrolls = document.documentElement.scrollHeight > innerHeight + 1;
    if (pageScrolls && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    cancelAnimationFrame(tween);
    zoomAt(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)), event.clientX, event.clientY);
  }, { passive: false });
  const fingers = new Map();
  let moved = 0, pinched = false;
  svg.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;            // 왼쪽 단추 · 손가락만 (오른쪽 누르기는 메뉴에 맡김)
    svg.setPointerCapture(event.pointerId);
    fingers.set(event.pointerId, [event.clientX, event.clientY]);
    if (fingers.size === 1) { moved = 0; pinched = false; } else pinched = true;      // 두 손가락이 닿았던 동작은 누르기로 치지 않음
    cancelAnimationFrame(tween);
  });
  svg.addEventListener("pointermove", event => {
    const was = fingers.get(event.pointerId);
    if (!was) return;
    if (event.pointerType === "mouse" && event.buttons === 0) return void lift(event);       // 뗀 것을 놓쳤으면(메뉴가 가로챔) 여기서 끝냄
    const now = [event.clientX, event.clientY], r = svg.getBoundingClientRect();
    if (fingers.size === 1) {
      moved += Math.abs(now[0] - was[0]) + Math.abs(now[1] - was[1]);
      if (moved > 4) svg.classList.add("is-dragging");
      show({ ...view, x: view.x - (now[0] - was[0]) * view.w / r.width, y: view.y - (now[1] - was[1]) * view.h / r.height });
    } else if (fingers.size === 2) {
      const other = [...fingers].find(([id]) => id !== event.pointerId)[1];
      const before = Math.hypot(was[0] - other[0], was[1] - other[1]), after = Math.hypot(now[0] - other[0], now[1] - other[1]);
      if (before > 0) zoomAt(after / before, (now[0] + other[0]) / 2, (now[1] + other[1]) / 2);
    }
    fingers.set(event.pointerId, now);
  });
  const lift = event => {
    if (!fingers.delete(event.pointerId) || fingers.size) return;      // 따라가던 손가락이 아니면(오른쪽 단추 등) 아무 일도 없음
    svg.classList.remove("is-dragging");
    if (event.type !== "pointerup" || moved > 4 || pinched) return;
    // 끌지 않고 눌렀다 뗀 것 = 누르기. 센서면 그 기기의 상세 화면으로, sim 건물이면 안이 보이게 다가감 (열려 있으면 처음으로)
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const sensor = hit && hit.closest(".sensor"), node = hit && hit.closest("[data-node]");
    if (sensor && simObj.classList.contains("is-open")) location.hash = "#/devices/" + encodeURIComponent(sensor.dataset.device);
    else if (node && ["sim", "broker", "app"].includes(node.dataset.node) && (node.dataset.node !== "sim" || simRooms)) {
      if (node.classList.contains("is-open")) return glide(home());
      // 블록 전체가 들어오는 만큼만 다가감
      const id = node.dataset.node, tall = id === "sim" ? simTall : BLOCK_H + 40, H = home(), [x, y] = N[id].c;
      const w = Math.max(H.w / ZOOM_IN, Math.min(H.w / (OPEN_AT + 0.05), (tall + 130) * H.w / H.h)), h = w * H.h / H.w;
      glide({ x: x - w / 2, y: y - tall / 2 + 12 - h / 2, w, h });
    }
  };
  svg.addEventListener("pointerup", lift);
  svg.addEventListener("pointercancel", lift);
  svg.addEventListener("lostpointercapture", lift);
  svg.addEventListener("keydown", event => {
    const stepX = view.w * 0.12, stepY = view.h * 0.12;
    const to = { ArrowLeft: { ...view, x: view.x - stepX }, ArrowRight: { ...view, x: view.x + stepX }, ArrowUp: { ...view, y: view.y - stepY }, ArrowDown: { ...view, y: view.y + stepY },
                 "+": scaled(1.4), "=": scaled(1.4), "-": scaled(1 / 1.4), "0": home() }[event.key];
    if (!to || event.ctrlKey || event.metaKey || event.altKey) return;      // 브라우저 단축키(⌘+ · Alt+← 등)는 건드리지 않음
    event.preventDefault();
    glide(to);
  });

  /* 기기 목록으로 sim 건물을 다시 지음: 층 수 = 방 수, 층마다 그 방의 센서 */
  function setDevices(list) {
    const byRoom = new Map();
    for (const d of list) { if (!byRoom.has(d.room)) byRoom.set(d.room, []); byRoom.get(d.room).push(d); }
    const rooms = [...byRoom].reverse();                  // 목록의 첫 방이 맨 위층
    const shape = list.map(d => `${d.room}/${d.device_id}/${d.type}`).join(" ");
    if (shape !== simShape) {
      simShape = shape; simRooms = rooms.length; simTall = simHeight(Math.max(1, rooms.length));
      simObj.querySelector(".shell").innerHTML = paint(building(N.sim.c, Math.max(1, rooms.length)));
      const inside = simObj.querySelector(".inside");
      inside.innerHTML = paint(interior(N.sim.c, rooms));
      sensors.clear();
      // 이름은 서버에서 온 글자라 그린 뒤에 textContent · dataset으로 넣음
      for (const g of inside.querySelectorAll(".sensor")) {
        const d = rooms[+g.dataset.floor][1][+g.dataset.k];
        g.dataset.device = d.device_id;
        g.querySelector("text").textContent = d.device_id;
        sensors.set(d.device_id, g);
      }
      [...inside.querySelectorAll(".room-name")].forEach((t, i) => { t.textContent = rooms[i][0]; });
      peek();
    }
    for (const d of list) setStatus(d.device_id, d.status);
  }
  function setStatus(id, status) {
    const g = sensors.get(id);
    if (!g) return;
    g.classList.remove("is-stale", "is-offline");
    if (status === "stale" || status === "offline") g.classList.add("is-" + status);
  }
  /* 지금 값을 그림에 반영. state: on · open이면 켜진(열린) 모습, ratio: 값 ÷ 경보 기준 (없으면 null) */
  function setValue(id, { state = null, ratio = null }) {
    const g = sensors.get(id);
    if (!g) return;
    g.classList.toggle("is-on", state === "on" || state === "open");
    if (ratio !== null && Number.isFinite(ratio)) {
      const level = Math.min(1, Math.max(0, ratio));
      g.style.setProperty("--level", level.toFixed(3));
      g.style.setProperty("--tilt", (18 + Math.min(1, Math.max(0, (ratio - 0.5) / 0.5)) * 68).toFixed(1) + "deg");    // 평소엔 살짝 기울고, 기준에 닿으면 눕음
    }
  }
  /* 측정값이 온 센서가 한 번 깜빡임 */
  function ping(id) {
    const g = sensors.get(id);
    if (!g || paused || !simObj.classList.contains("is-open")) return;
    again(g);
  }

  return {
    setDevices, setStatus, setValue, ping,
    reset() { glide(home()); },          // 전체 보기로 돌아감
    /* 측정값 한 건이 옴: 그 방에 쌓아 두었다가 10건이 되면 병정 한 명이 들고 출발. 화면에 병정이 꽉 찼으면 다음 병정이 더 많이 들고 감 */
    reading(id) {
      if (paused || document.hidden) return;
      const g = sensors.get(id), floor = g ? +g.dataset.floor : null, n = (pending.get(floor) || 0) + 1;
      if (n < BATCH || walkers() >= CROWD) return void pending.set(floor, n);
      pending.set(floor, 0);
      actor("reading", [fromFloor(floor), "broker-app", "app-db"].flatMap((h, i) => (i ? [h] : [h, "sim-broker"])), n, floor);
    },
    /* 한 건씩 보내는 것: cmd(전령 자동차) · ack(깃발병)는 hops를 따라 달리고, alert(로켓)는 app에서 브라우저로 날아감 */
    send(hops, kind, after = null) {
      if (paused || document.hidden) return null;
      // 실제 ack는 자동차 그림보다 먼저 돌아오지만, 그림에서는 그 명령의 자동차(after)가 sim에 닿은 뒤에 깃발병이 출발해야 순서가 맞음
      // 자동차가 출발한 적이 없거나(멈춤 중에 누름) 도중에 지워졌으면 깃발병도 내보내지 않음
      if (kind === "ack") {
        if (!after || (!after.done && !live.includes(after))) return null;
        if (!after.done) return void (after.then = () => actor(kind, hops));
      }
      if (kind !== "alert") return actor(kind, hops);
      light(appObj, "judge", 0, true);        // 경보 판정 자리가 울림
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", "actor is-alert");
      g.innerHTML = `<svg width="${CELL * 1.2}" height="${CELL * 1.2}" viewBox="0 0 192 192"><image href="rocket.png" width="384" height="192"/></svg>`;
      layer.appendChild(g);
      const [ax, ay] = N.app.c, [bx, by] = N.browser.c;
      live.push({ g, kind, cell: g.querySelector("svg"), from: [ax, ay - 75], to: [bx - 10, by - 30], born: performance.now(), puff: 0 });
    },
    /* 가던 것을 길에서 거둠 (명령이 거절됐거나 보내지 못했을 때의 자동차) */
    drop(a) {
      const k = live.indexOf(a);
      if (k >= 0) { a.g.remove(); live.splice(k, 1); }
    },
    /* 블록 위에 잠깐 뜨는 표시 (경보 등) */
    badge(node, text, ms = 4000) {
      if (document.hidden) return;
      // 같은 블록에 표시가 여럿이면 위로 쌓음 (겹쳐서 가려지지 않게)
      const mine = [...badges.children].filter(b => b.dataset.on === node);
      let stack = [0, 1, 2].find(k => !mine.some(b => +b.dataset.slot === k));
      if (stack === undefined) { stack = +mine[0].dataset.slot; mine[0].remove(); }       // 세 칸이 다 찼으면 가장 오래된 표시를 바꿈
      const [x, y0] = N[node].c, y = y0 - stack * 40, g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.dataset.on = node; g.dataset.slot = stack;
      const w = textW(text) * 1.5 + 28;
      g.innerHTML = paint(`<rect x="${x - w / 2}" y="${y - 150}" width="${w}" height="34" rx="17" fill="var(--packet-alert)" stroke="${INK}" stroke-width="2"/>
        <text x="${x}" y="${y - 126.5}" text-anchor="middle" font-size="19" font-weight="800" fill="${INK}"></text>`);
      g.querySelector("text").textContent = text;      // 서버에서 온 글자일 수 있어 textContent로 넣음
      badges.appendChild(g); setTimeout(() => g.remove(), ms);
    },
    /* 움직임 멈춤 · 재생 (움직임 줄이기 설정이면 처음부터 멈춤) */
    setPaused(v) { paused = v; if (v) { live.forEach(p => p.g.remove()); live.length = 0; pending.clear(); } },
    get paused() { return paused; },
  };
}

window.createScene = createScene;     // 바깥에는 이 함수 하나만 내놓음 (다른 이름은 app.js와 겹치지 않게 안에 둠)
})();
