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
function box(c, w, d, h, palKey, z0 = 0, r = 9, shadowOn = true) {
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
    <path d="${sheen}" fill="var(--dg-45)" opacity=".22" filter="url(#blur-sm)"/>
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
function building(c) {
  const w = 74, d = 74, h = 112;
  let s = box(c, w, d, h, "green", 0, 10);
  // 창문: 왼쪽 면(y = d/2)과 오른쪽 면(x = w/2)
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
    const z0 = 16 + i * 23, a = -w / 2 + 12 + j * 30;
    s += poly([P(c, a, d / 2, z0), P(c, a + 18, d / 2, z0), P(c, a + 18, d / 2, z0 + 13), P(c, a, d / 2, z0 + 13)], "var(--dg-44)", 'stroke-width="1.5"');
    const b = d / 2 - 12 - j * 30;
    s += poly([P(c, w / 2, b, z0), P(c, w / 2, b - 18, z0), P(c, w / 2, b - 18, z0 + 13), P(c, w / 2, b, z0 + 13)], "var(--dg-32)", 'stroke-width="1.5"');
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
function block(c, palKey, ic, name, w = 92, h = 60) {
  const cy = c[1] - h / 2;
  return box(c, w, w, h, palKey, 0, 11) + icon(ic, c[0], cy - 6) + label(c[0], cy + 28, name, 19);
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
  svg.setAttribute("viewBox", `${L.x || 0} 0 ${L.w} ${L.h}`);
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
  </defs><rect x="${L.x || 0}" width="${L.w}" height="${L.h}" fill="url(#grid)"/>`;
  for (const [a, b] of SCENE_EDGES)
    s += `<polyline points="${pts(paths[a + "-" + b])}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/>`;
  for (const id of Object.keys(N).sort((p, q) => N[p].c[1] - N[q].c[1]))
    s += `<g id="obj-${id}">${DRAW[id](N[id].c)}${pill(N[id].c[0], N[id].c[1] + N[id].ly, N[id].name, N[id].role)}</g>`;
  s += `<g id="packets"></g><g id="badges"></g>`;
  svg.innerHTML = paint(s);
  const layer = svg.querySelector("#packets"), badges = svg.querySelector("#badges");
  const live = [];
  const ease = t => (t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  function frame(now) {
    for (let i = live.length - 1; i >= 0; i--) {
      const p = live[i], t = (now - p.t0) / p.dur;
      if (t >= 1) {
        p.hops.shift();
        if (!p.hops.length) { p.g.remove(); live.splice(i, 1); continue; }
        p.m = measure(paths[p.hops[0]]); p.t0 = now;
        continue;
      }
      if (t >= 0) { const [x, y] = p.m.at(p.m.L * ease(t)); p.g.setAttribute("transform", `translate(${x},${y})`); p.g.style.opacity = 1; }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let paused = still;
  return {
    /* 쪽지 하나를 hops 순서로 보냄. kind: reading · alert · cmd · ack · push. 몰릴 때는 12개까지만 그림 */
    send(hops, kind = "reading", dur = 650) {
      if (paused || document.hidden || live.length >= 12) return;     // 탭이 가려져 있으면 쌓아 두지 않음
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.innerHTML = paint(`<circle r="9" fill="var(--packet-${kind})" stroke="${INK}" stroke-width="2.2"/><circle r="3" cx="-3" cy="-3" fill="var(--dg-paper)" opacity=".6"/>`);
      g.style.opacity = 0; layer.appendChild(g);
      live.push({ g, hops: [...hops], m: measure(paths[hops[0]]), t0: performance.now(), dur });
    },
    /* 블록 위에 잠깐 뜨는 표시 (경보 등) */
    badge(node, text, ms = 4000) {
      if (document.hidden) return;
      // 같은 블록에 표시가 여럿이면 위로 쌓음 (겹쳐서 가려지지 않게)
      const stack = badges.querySelectorAll(`[data-node="${node}"]`).length;
      const [x, y0] = N[node].c, y = y0 - stack * 40, g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("data-node", node);
      const w = textW(text) * 1.5 + 28;
      g.innerHTML = paint(`<rect x="${x - w / 2}" y="${y - 150}" width="${w}" height="34" rx="17" fill="var(--packet-alert)" stroke="${INK}" stroke-width="2"/>
        <text x="${x}" y="${y - 126.5}" text-anchor="middle" font-size="19" font-weight="800" fill="${INK}"></text>`);
      g.querySelector("text").textContent = text;      // 서버에서 온 글자일 수 있어 textContent로 넣음
      badges.appendChild(g); setTimeout(() => g.remove(), ms);
    },
    /* 움직임 멈춤 · 재생 (움직임 줄이기 설정이면 처음부터 멈춤) */
    setPaused(v) { paused = v; if (v) { live.forEach(p => p.g.remove()); live.length = 0; } },
    get paused() { return paused; },
  };
}

window.createScene = createScene;     // 바깥에는 이 함수 하나만 내놓음 (다른 이름은 app.js와 겹치지 않게 안에 둠)
})();
