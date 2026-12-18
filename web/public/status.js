'use strict';

// Reads status.json (built from the post records by scripts/export-status.js) and
// draws one lamp per state bot. Refreshes every minute.
const DATA_URL = 'https://data.classictraffic.fyi';
const REFRESH_MS = 60 * 1000;

const STATE_NAMES = {
  newhampshire: 'New Hampshire', newjersey: 'New Jersey', newmexico: 'New Mexico', newyork: 'New York',
  northcarolina: 'North Carolina', northdakota: 'North Dakota', rhodeisland: 'Rhode Island', southcarolina: 'South Carolina',
  southdakota: 'South Dakota', westvirginia: 'West Virginia',
};
const stateName = key => STATE_NAMES[key] || key.charAt(0).toUpperCase() + key.slice(1);
const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('en-US');
const LABELS = { ok: 'Reporting', late: 'Running late', down: 'Silent', unknown: 'No posts yet' };
const ORDER = { down: 0, late: 1, unknown: 2, ok: 3 };

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of [].concat(children)) node.append(c);
  return node;
}

function duration(min) {
  if (min < 1) return 'just now';
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h${Math.round(min % 60) ? ` ${Math.round(min % 60)} min` : ''}`;
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

function card(s, now) {
  const last = s.lastPostAt ? new Date(s.lastPostAt) : null;
  const ago = last ? `${duration((now - last) / 60000)}${(now - last) / 60000 < 1 ? '' : ' ago'}` : 'never';
  const absolute = last ? last.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const facts = [
    ['Clips, 24 h', fmt(s.clips24h)],
    ['Usual gap', s.typicalGapMin == null ? 'learning' : duration(s.typicalGapMin)],
  ];
  if (s.cameras) facts.push(['Cameras', fmt(s.cameras)]);
  return el('li', { class: `lamp-card ${s.status}` }, [
    el('div', { class: 'top' }, [
      el('span', { class: `lamp ${s.status}`, role: 'img', 'aria-label': LABELS[s.status] }),
      el('a', { class: 'name', href: `state.html#${s.state}` }, stateName(s.state)),
    ]),
    el('p', { class: 'last' }, [el('strong', {}, `${LABELS[s.status]}`), ` · last post ${ago}`, ...(absolute ? [el('small', {}, absolute)] : [])]),
    ...(s.warning ? [el('p', { class: 'warn' }, `Gaps: ${s.warning}`)] : []),
    el('dl', {}, facts.map(([k, v]) => el('div', {}, [el('dt', {}, k), el('dd', {}, v)]))),
    el('a', { class: 'handle', href: `https://bsky.app/profile/${s.state}.classictraffic.fyi` }, `@${s.state}.classictraffic.fyi`),
  ]);
}

const REASONS = { frozen: 'Frozen picture', offline: 'No picture', stream: 'Stream will not play' };

function deadSection(list) {
  const section = $('dead');
  section.hidden = !list.length;
  if (!list.length) return;
  const day = iso => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
  $('dead-list').replaceChildren(...list.map(d => el('li', {}, [
    el('strong', {}, stateName(d.state)), ` ${d.name || d.id} `,
    el('small', {}, `${REASONS[d.reason] || d.reason} since ${day(d.firstSeen)}; skipped until ${day(d.retryAt)}`),
  ])));
}

function draw(data) {
  const now = Date.now();
  const { total, ok } = data.summary;
  const headline = $('headline');
  headline.textContent = `${ok} of ${total} cameras reporting`;
  headline.className = ok === total ? 'all-ok' : ok >= total * 0.8 ? 'mostly-ok' : 'trouble';
  const age = (now - Date.parse(data.generatedAt)) / 60000;
  $('updated').textContent = `Checked ${duration(age)}${age < 1 ? '' : ' ago'}.${age > 20 ? ' The status feed itself looks stale.' : ''}`;
  const sorted = [...data.states].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.state.localeCompare(b.state));
  $('lamps').replaceChildren(...sorted.map(s => card(s, now)));
  deadSection(data.deadCameras || []);
}

async function load() {
  for (const url of [`${DATA_URL}/status.json`, 'status.json']) {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (res.ok) return draw(await res.json());
    } catch { /* try the next */ }
  }
  if (!$('lamps').children.length) $('headline').textContent = 'Status is unavailable right now.';
}

load();
setInterval(load, REFRESH_MS);
