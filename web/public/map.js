'use strict';

// Clip map: reads map.json (see scripts/export-map.js) and draws it on a canvas
// with the same US topology the other pages use. No libraries: a small Albers
// projection (with Alaska and Hawaii insets, like the main map) is built in here.
const DATA_URL = 'https://data.classictraffic.fyi';
const W = 1000, H = 620;
const K = 1040, TX = 500, TY = 300;
const SKY = ['Clear', 'Cloudy', 'Fog', 'Rain', 'Snow', 'Storm'];
// Okabe-Ito picks, distinguishable with the common kinds of color blindness
const SKY_COLORS = ['#f0e442', '#999999', '#56b4e9', '#0072b2', '#cc79a7', '#d55e00'];
const STATES = ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
  'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine',
  'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada',
  'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma',
  'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont',
  'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'];
const keyOf = name => name.toLowerCase().replace(/ /g, '');
const NAME_BY_KEY = new Map(STATES.map(name => [keyOf(name), name]));

// ── Projection ──────────────────────────────────────────────────────────────
const RAD = Math.PI / 180;

/** Albers equal-area conic, like d3.geoConicEqualArea: returns (lon, lat) -> [x, y] in pixels. */
function albers({ rotate, center, parallels, scale, translate }) {
  const s0 = Math.sin(parallels[0] * RAD), s1 = Math.sin(parallels[1] * RAD);
  const n = (s0 + s1) / 2, c = 1 + s0 * (2 * n - s0), r0 = Math.sqrt(c) / n;
  const raw = (lambda, phi) => {
    const r = Math.sqrt(c - 2 * n * Math.sin(phi)) / n;
    return [r * Math.sin(n * lambda), r0 - r * Math.cos(n * lambda)];
  };
  const wrap = deg => ((deg + 540) % 360) - 180;
  const [cx, cy] = raw(center[0] * RAD, center[1] * RAD);
  return (lon, lat) => {
    const [x, y] = raw(wrap(lon + rotate) * RAD, lat * RAD);
    return [translate[0] + scale * (x - cx), translate[1] - scale * (y - cy)];
  };
}

const lower48 = albers({ rotate: 96, center: [-0.6, 38.7], parallels: [29.5, 45.5], scale: K, translate: [TX, TY] });
const alaska = albers({ rotate: 154, center: [-2, 58.5], parallels: [55, 65], scale: K * 0.35, translate: [TX - 0.307 * K, TY + 0.201 * K] });
const hawaii = albers({ rotate: 157, center: [-3, 19.9], parallels: [8, 18], scale: K, translate: [TX - 0.205 * K, TY + 0.212 * K] });

/** Projects a point; Alaska and Hawaii land in the insets. */
function project(lon, lat) {
  if (lat > 51 && (lon < -129 || lon > 170)) return alaska(lon, lat);
  if (lat > 18 && lat < 23 && lon > -161 && lon < -154) return hawaii(lon, lat);
  return lower48(lon, lat);
}

// ── Topology ────────────────────────────────────────────────────────────────
function decodeArcs(topology) {
  const [sx, sy] = topology.transform.scale, [tx, ty] = topology.transform.translate;
  return topology.arcs.map(arc => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => [(x += dx) * sx + tx, (y += dy) * sy + ty]);
  });
}

function ringOf(indexes, arcs) {
  const ring = [];
  for (const i of indexes) {
    const points = i >= 0 ? arcs[i] : arcs[~i].slice().reverse();
    ring.push(...(ring.length ? points.slice(1) : points));
  }
  return ring;
}

/** [{name, rings: [[[lon, lat], ...], ...]}] for the 50 states. */
function statesOf(topology) {
  const arcs = decodeArcs(topology);
  return topology.objects.states.geometries.filter(g => NAME_BY_KEY.has(keyOf(g.properties.name))).map(g => {
    const polygons = g.type === 'Polygon' ? [g.arcs] : g.arcs;
    return { name: g.properties.name, rings: polygons.flatMap(polygon => polygon.map(r => ringOf(r, arcs))) };
  });
}

/** One state's outline in map pixels, as an SVG-style path string for Path2D. */
function pathOf(rings) {
  return rings.map(ring => `M${ring.map(([lon, lat]) => project(lon, lat).map(v => v.toFixed(1)).join(',')).join('L')}Z`).join('');
}

// ── Page ────────────────────────────────────────────────────────────────────
if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const canvas = $('map-canvas'), wrap = $('map-wrap'), card = $('map-card'), ctx = canvas.getContext('2d');
  const state = { window: '24h', view: 'dots', k: 1, x: 0, y: 0, shapes: [], cams: [], heat: null, selected: null };
  const pointers = new Map();
  let drag = null, raf = 0, data = null;
  let opener = null;  // the list button that opened the card, so focus can go back to it

  const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fmt = n => n.toLocaleString('en-US');
  const windowIndex = () => ({ '24h': 5, '7d': 6, all: 7 })[state.window];
  const windowLabel = () => ({ '24h': 'the last 24 hours', '7d': 'the last 7 days', all: 'all time' })[state.window];

  function size() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(w * H / W);
    if (canvas.width !== w) { canvas.width = w; canvas.height = h; }
    return canvas.width / W;
  }

  function clampView() {
    state.k = Math.min(40, Math.max(1, state.k));
    state.x = Math.min(0, Math.max(W * (1 - state.k), state.x));
    state.y = Math.min(0, Math.max(H * (1 - state.k), state.y));
  }

  function zoomAt(px, py, factor) {
    const k = Math.min(40, Math.max(1, state.k * factor)), f = k / state.k;
    state.x = px - (px - state.x) * f; state.y = py - (py - state.y) * f; state.k = k;
    clampView();
    schedule();
  }

  const toMap = e => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height];
  };

  function dotRadius(c) { return Math.min(14, 4 + Math.sqrt(c[windowIndex()]) * 1.3); }
  function visible() {
    const i = windowIndex();
    return state.window === 'all' ? data.a : data.a.filter(c => c[i] > 0);
  }

  /** The heat layer: baked once per window at 1.5x map size, then just scaled while panning. */
  function bakeHeat() {
    const S = 1.5, w = W * S, h = H * S;
    const field = document.createElement('canvas'); field.width = w; field.height = h;
    const g = field.getContext('2d');
    g.globalCompositeOperation = 'lighter';
    const i = windowIndex();
    const points = data.a.filter(c => c[i] > 0).map(c => [state.points.get(c), c[i]]);
    if (state.window === 'all') for (const p of state.heatOnly) points.push(p);
    const max = Math.max(1, ...points.map(p => p[1]));
    const r = 11 * S;
    for (const [[x, y], n] of points) {
      const a = 0.18 + 0.5 * Math.log1p(n) / Math.log1p(max);
      const grad = g.createRadialGradient(x * S, y * S, 0, x * S, y * S, r);
      grad.addColorStop(0, `rgba(255,255,255,${a})`); grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad; g.fillRect(x * S - r, y * S - r, 2 * r, 2 * r);
    }
    // Color ramp (light yellow to dark purple, color-blind safe), alpha rising with density
    const img = g.getImageData(0, 0, w, h), px = img.data;
    const ramp = [[253, 231, 37], [94, 201, 98], [33, 145, 140], [59, 82, 139], [68, 1, 84]];
    for (let p = 0; p < px.length; p += 4) {
      const t = px[p + 3] / 255;
      if (!t) { px[p + 3] = 0; continue; }
      const f = Math.min(1, t) * (ramp.length - 1), lo = Math.min(ramp.length - 2, Math.floor(f)), m = f - lo;
      for (let ch = 0; ch < 3; ch++) px[p + ch] = ramp[lo][ch] + (ramp[lo + 1][ch] - ramp[lo][ch]) * m;
      px[p + 3] = Math.min(235, 70 + t * 300);
    }
    g.globalCompositeOperation = 'source-over';
    g.putImageData(img, 0, 0);
    state.heat = { canvas: field, window: state.window, S };
  }

  function draw() {
    raf = 0;
    const scale = size();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale * state.k, 0, 0, scale * state.k, scale * state.x, scale * state.y);
    ctx.fillStyle = cssVar('--paper'); ctx.strokeStyle = cssVar('--road');
    ctx.lineWidth = 0.8 / state.k; ctx.lineJoin = 'round';
    for (const s of state.shapes) { ctx.fill(s); ctx.stroke(s); }

    if (state.view === 'heat') {
      if (!state.heat || state.heat.window !== state.window) bakeHeat();
      ctx.drawImage(state.heat.canvas, 0, 0, W, H);
      return;
    }
    // Dots stay a constant size on screen while zooming
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const line = cssVar('--line');
    state.cams = visible().map(c => {
      const [px, py] = state.points.get(c);
      return { c, x: px * state.k + state.x, y: py * state.k + state.y, r: dotRadius(c) };
    }).filter(d => d.x > -20 && d.x < W + 20 && d.y > -20 && d.y < H + 20);
    // Biggest first so small dots stay on top
    for (const d of [...state.cams].sort((a, b) => b.r - a.r)) {
      const sky = d.c[9];
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 2 * Math.PI);
      ctx.globalAlpha = sky >= 0 ? 0.9 : 0.35;
      ctx.fillStyle = sky >= 0 ? SKY_COLORS[sky] : cssVar('--paper'); ctx.fill();
      ctx.globalAlpha = 1; ctx.lineWidth = d.c === state.selected ? 3 : 1.5; ctx.strokeStyle = d.c === state.selected ? cssVar('--accent') : line; ctx.stroke();
    }
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(draw); }

  function nearest(mx, my) {
    let best = null, bestD = Infinity;
    for (const d of state.cams) {
      const dist = Math.hypot(d.x - mx, d.y - my);
      if (dist <= Math.max(d.r + 3, 9) && dist < bestD) { best = d; bestD = dist; }
    }
    return best;
  }

  function el(tag, attrs = {}, kids = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...[].concat(kids));
    return node;
  }

  function showCard(d) {
    const c = d.c, did = data.d[c[10]];
    const state_ = NAME_BY_KEY.get(data.s[c[0]]) || data.s[c[0]];
    const kids = [];
    const close = el('button', { type: 'button', class: 'close', 'aria-label': 'Close camera details' }, el('span', { 'aria-hidden': 'true' }, '×'));
    close.onclick = hideCard;
    kids.push(close);
    if (did && c[11]) kids.push(el('img', { src: `https://video.bsky.app/watch/${encodeURIComponent(did)}/${c[11]}/thumbnail.jpg`, alt: `Still from the latest clip at ${c[2] || 'this camera'}`, loading: 'lazy' }));
    kids.push(el('strong', {}, c[2] || 'Camera'));
    const when = new Date(c[8] * 60000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    kids.push(el('small', {}, `${state_} · ${fmt(c[state.window === 'all' ? 7 : windowIndex()])} clip${c[windowIndex()] === 1 ? '' : 's'} (${windowLabel()}) · ${SKY[c[9]] || 'sky unknown'}`));
    kids.push(el('small', {}, `Latest ${when}`));
    const links = el('div', { class: 'links' });
    if (c[1] && !c[1].startsWith('~')) links.append(el('a', { href: `./#${data.s[c[0]]}/camera/${encodeURIComponent(c[1])}` }, 'Camera page'));
    if (did && c[12]) links.append(el('a', { href: `https://bsky.app/profile/${did}/post/${c[12]}`, target: '_blank', rel: 'noopener' }, 'Latest clip'));
    kids.push(links);
    card.replaceChildren(...kids);
    card.setAttribute('aria-label', `${c[2] || 'Camera'}, ${state_}`);
    card.hidden = false;
    // Sit beside the dot, flipped so it stays inside the map
    const r = canvas.getBoundingClientRect(), f = r.width / W;
    const left = d.x * f + 14 + 220 > r.width ? d.x * f - 14 - 220 : d.x * f + 14;
    card.style.left = `${Math.max(4, left)}px`;
    card.style.top = `${Math.max(4, Math.min(r.height - card.offsetHeight - 4, d.y * f - 20))}px`;
    state.selected = c;
    schedule();
  }
  function hideCard() {
    card.hidden = true;
    if (state.selected) { state.selected = null; schedule(); }
    if (opener) { if (document.contains(opener)) opener.focus(); opener = null; }
  }

  /** Open a camera's card from the list: bring it to the middle of the map and move focus into the card. */
  function openFromList(c, button) {
    if (state.view !== 'dots') choose('view', 'dots');
    const [px, py] = state.points.get(c);
    state.x = W / 2 - px * state.k; state.y = H / 2 - py * state.k;
    clampView();
    showCard({ c, x: px * state.k + state.x, y: py * state.k + state.y, r: dotRadius(c) });
    opener = button;
    card.querySelector('.close').focus();
  }

  const LIST_MAX = 300;
  /** The cameras in the window as buttons, most clips first: the keyboard and screen reader way into the map. */
  function renderList() {
    const box = $('map-list');
    if (!box.open || !data) return;
    const i = windowIndex();
    const all = visible().slice().sort((a, b) => b[i] - a[i] || String(a[2]).localeCompare(String(b[2])));
    $('map-list-note').textContent = all.length > LIST_MAX
      ? `Showing the ${LIST_MAX} busiest of ${fmt(all.length)} cameras in ${windowLabel()}.`
      : `${fmt(all.length)} camera${all.length === 1 ? '' : 's'} in ${windowLabel()}.`;
    $('map-list-items').replaceChildren(...all.slice(0, LIST_MAX).map(c => {
      const button = el('button', { type: 'button' }, [
        el('span', {}, c[2] || 'Camera'),
        el('small', {}, `${NAME_BY_KEY.get(data.s[c[0]]) || data.s[c[0]]} · ${fmt(c[i])} clip${c[i] === 1 ? '' : 's'} · ${SKY[c[9]] || 'sky unknown'}`),
      ]);
      button.onclick = () => openFromList(c, button);
      return el('li', {}, button);
    }));
  }
  $('map-list').addEventListener('toggle', renderList);

  // Keyboard: arrows pan, + and - zoom, 0 resets
  canvas.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 60;
    if (e.key === 'ArrowLeft') state.x += step;
    else if (e.key === 'ArrowRight') state.x -= step;
    else if (e.key === 'ArrowUp') state.y += step;
    else if (e.key === 'ArrowDown') state.y -= step;
    else if (e.key === '+' || e.key === '=') return (e.preventDefault(), hideCard(), zoomAt(W / 2, H / 2, 1.4));
    else if (e.key === '-' || e.key === '_') return (e.preventDefault(), hideCard(), zoomAt(W / 2, H / 2, 1 / 1.4));
    else if (e.key === '0') { state.k = 1; state.x = 0; state.y = 0; hideCard(); schedule(); e.preventDefault(); return; }
    else return;
    e.preventDefault();
    clampView();
    schedule();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !card.hidden) hideCard(); });

  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, toMap(e));
    drag = { moved: 0, start: toMap(e), pinch: null };
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', e => {
    const p = toMap(e);
    if (!pointers.has(e.pointerId)) { // hover
      if (state.view === 'dots') canvas.style.cursor = nearest(...p) ? 'pointer' : 'grab';
      return;
    }
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (drag.pinch) zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, dist / drag.pinch);
      drag.pinch = dist; drag.moved = 99;
    } else if (pointers.size === 1) {
      drag.moved += Math.abs(p[0] - prev[0]) + Math.abs(p[1] - prev[1]);
      if (drag.moved > 6) { state.x += p[0] - prev[0]; state.y += p[1] - prev[1]; clampView(); schedule(); }
    }
  });
  const end = e => {
    if (!pointers.has(e.pointerId)) return;
    const p = toMap(e);
    pointers.delete(e.pointerId);
    canvas.classList.remove('dragging');
    if (drag && drag.moved <= 6 && pointers.size === 0 && e.type === 'pointerup') {
      const hit = state.view === 'dots' ? nearest(...p) : null;
      if (hit) showCard(hit); else hideCard();
    }
    if (!pointers.size) drag = null; else if (drag) drag.pinch = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = toMap(e); hideCard(); zoomAt(x, y, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  canvas.addEventListener('dblclick', e => { const [x, y] = toMap(e); zoomAt(x, y, 2); });
  $('zoom-in').onclick = () => zoomAt(W / 2, H / 2, 1.6);
  $('zoom-out').onclick = () => zoomAt(W / 2, H / 2, 1 / 1.6);
  $('zoom-reset').onclick = () => { state.k = 1; state.x = 0; state.y = 0; hideCard(); schedule(); };
  window.addEventListener('resize', schedule);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule);

  function updateCount() {
    const n = visible().length;
    $('map-count').textContent = state.window === 'all'
      ? `${fmt(data.a.length)} cameras active this week, ${fmt(data.h.length / 3 + data.a.length)} in all time`
      : `${fmt(n)} camera${n === 1 ? '' : 's'} posted in ${windowLabel()}`;
    renderList();
  }

  function choose(attr, value) {
    for (const b of document.querySelectorAll(`[data-${attr}]`)) b.setAttribute('aria-pressed', String(b.dataset[attr] === value));
    state[attr === 'window' ? 'window' : 'view'] = value;
    hideCard(); updateCount(); schedule();
    $('map-announce').textContent = `${state.view === 'heat' ? 'Heat layer' : 'Camera dots'}, ${windowLabel()}. ${$('map-count').textContent}`;
  }
  for (const b of document.querySelectorAll('[data-window]')) b.onclick = () => choose('window', b.dataset.window);
  for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => choose('view', b.dataset.view);

  async function start() {
    const [topology, json] = await Promise.all([
      fetch('states-10m.json').then(r => r.json()),
      fetch(`${DATA_URL}/map.json`).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }),
    ]);
    data = json;
    state.shapes = statesOf(topology).map(s => new Path2D(pathOf(s.rings)));
    state.points = new Map(data.a.map(c => [c, project(c[4], c[3])]));
    state.heatOnly = [];
    for (let i = 0; i < data.h.length; i += 3) state.heatOnly.push([project(data.h[i + 1] / 100, data.h[i] / 100), data.h[i + 2]]);
    $('map-legend').replaceChildren(...SKY.map((name, i) => {
      const swatch = el('span', { class: 'swatch', style: `background:${SKY_COLORS[i]}` });
      return el('li', {}, [swatch, name]);
    }), el('li', {}, [el('span', { class: 'swatch', style: 'background:transparent' }), 'Sky unknown']));
    $('map-status').hidden = true; $('map-body').hidden = false;
    updateCount(); schedule();
  }
  start().catch(() => { $('map-status').textContent = 'Could not load the map data. Try again in a minute.'; });
}

if (typeof module !== 'undefined') module.exports = { project, statesOf, pathOf, decodeArcs, albers, W, H };
