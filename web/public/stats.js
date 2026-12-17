'use strict';

// Reads the pre-aggregated stats.json that run-push-web-data.sh publishes (see
// buildStats.js for how it is made) and draws it as plain HTML and SVG.
const DATA_URL = 'https://data.classictraffic.fyi';
const SVG_NS = 'http://www.w3.org/2000/svg';

const STATE_NAMES = {
  newhampshire: 'New Hampshire', newjersey: 'New Jersey', newmexico: 'New Mexico', newyork: 'New York',
  northcarolina: 'North Carolina', northdakota: 'North Dakota', rhodeisland: 'Rhode Island', southcarolina: 'South Carolina',
  southdakota: 'South Dakota', westvirginia: 'West Virginia', roadtrip: 'Road trip',
};
const stateName = key => STATE_NAMES[key] || key.charAt(0).toUpperCase() + key.slice(1);
const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('en-US');
const hourLabel = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;

function el(tag, attrs = {}, children = []) {
  const node = document.createElementNS(tag === 'svg' || svgTags.has(tag) ? SVG_NS : 'http://www.w3.org/1999/xhtml', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of [].concat(children)) node.append(c);
  return node;
}
const svgTags = new Set(['rect', 'text', 'line', 'g', 'title']);
// The road trip has no state page
const stateHref = key => (key === 'roadtrip' ? null : `state.html#${key}`);
const stateLink = key => (stateHref(key) ? el('a', { href: stateHref(key) }, stateName(key)) : stateName(key));

// ── Pieces ─────────────────────────────────────────────────────────────────

function tiles(target, items) {
  target.replaceChildren(...items.map(([label, value]) => el('div', {}, [el('dt', {}, label), el('dd', {}, fmt(value))])));
}

/** A ranked list of bars; every row says its number in text. */
function bars(target, rows) {
  const max = Math.max(1, ...rows.map(r => r.n));
  target.replaceChildren(...rows.map(({ label, note, n }) => el('li', {}, [
    el('span', { class: 'label' }, [label, ...(note ? [el('small', {}, [' ', note])] : [])]),
    el('span', { class: 'track', 'aria-hidden': 'true' }, [el('span', { class: 'fill', style: `--w:${(n / max * 100).toFixed(1)}%` })]),
    el('span', { class: 'n' }, fmt(n)),
  ])));
}

function hours(target, byHour, summary) {
  const W = 720, H = 220, left = 8, bottom = 24, top = 10;
  const max = Math.max(1, ...byHour);
  const peak = byHour.indexOf(Math.max(...byHour));
  const slot = (W - left) / 24;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Clips posted by local hour of day. Busiest: ${hourLabel(peak)}, with ${fmt(byHour[peak])} clips.` });
  for (const f of [0.5, 1]) {
    const y = top + (H - top - bottom) * (1 - f);
    svg.append(el('line', { class: 'grid', x1: left, x2: W, y1: y, y2: y }));
  }
  byHour.forEach((n, h) => {
    const bh = (H - top - bottom) * n / max;
    const x = left + h * slot + 2;
    svg.append(el('rect', { class: `hour${h === peak ? ' peak' : ''}`, x, y: H - bottom - bh, width: slot - 4, height: Math.max(bh, n ? 1 : 0), rx: 2 }, [el('title', {}, `${hourLabel(h)}: ${fmt(n)} clips`)]));
    if (h % 3 === 0) svg.append(el('text', { x: x + (slot - 4) / 2, y: H - 7, 'text-anchor': 'middle' }, hourLabel(h)));
  });
  target.replaceChildren(svg);
  summary.textContent = `Local time at the camera. The most clips go up around ${hourLabel(peak)} (${fmt(byHour[peak])} so far).`;
}

function heatmap(target, summary, { days, states, counts }) {
  const cell = 8, gap = 1, labelW = 112, top = 18, rowH = 11;
  const W = labelW + days.length * (cell + gap), H = top + states.length * rowH + 2;
  const max = Math.max(1, ...counts.flat());
  const level = n => (n === 0 ? 0 : Math.min(4, 1 + Math.floor(3.999 * Math.sqrt(n / max))));
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Clips per state for each of the last ${days.length} days; the table of numbers is the clips-per-state list above.` });
  days.forEach((day, i) => {
    if (day.endsWith('-01') || i === 0) svg.append(el('text', { x: labelW + i * (cell + gap), y: 11 }, new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })));
  });
  states.forEach((state, r) => {
    const label = el('text', { x: labelW - 6, y: top + r * rowH + 8, 'text-anchor': 'end', style: 'font-size:9px' }, stateName(state));
    if (stateHref(state)) {
      const link = document.createElementNS(SVG_NS, 'a');
      link.setAttribute('href', stateHref(state));
      link.append(label);
      svg.append(link);
    } else svg.append(label);
    counts[r].forEach((n, i) => {
      svg.append(el('rect', { class: `heat-cell s${level(n)}`, x: labelW + i * (cell + gap), y: top + r * rowH, width: cell, height: rowH - gap, rx: 1 },
        [el('title', {}, `${stateName(state)}, ${days[i]}: ${fmt(n)} clips`)]));
    });
  });
  target.replaceChildren(svg);
  const quiet = counts.filter(row => row.slice(-7).every(n => n === 0)).length;
  summary.textContent = `One row per state, one column per day, darker for more clips. ${quiet ? `${quiet} ${quiet === 1 ? 'state has' : 'states have'} been quiet this past week.` : 'Every state has posted in the past week.'}`;
}

// ── Page ───────────────────────────────────────────────────────────────────

function render(s) {
  tiles($('totals'), [['clips', s.totals.clips], ['states', s.totals.states], ['cameras', s.totals.cameras], ['days on the road', s.totals.days]]);
  hours($('hours'), s.byHour, $('hours-summary'));
  bars($('states'), s.byState.map(([state, n]) => ({ label: stateLink(state), n })));
  bars($('weather'), s.weather.map(([sky, n]) => ({ label: sky, n })));
  bars($('cameras'), s.topCameras.map(c => ({ label: c.name || `Camera ${c.id}`, note: stateLink(c.state), n: c.n })));
  tiles($('special'), [['sunrises', s.special.sunrise], ['sunsets', s.special.sunset], ['storm watch', s.special.storm], ['FAA cameras', s.special.faa], ['road trip', s.special.roadtrip]]);
  heatmap($('heat'), $('heat-summary'), s.heatmap);
  $('totals-section').hidden = false;
  $('charts').hidden = false;
  const when = new Date(s.generatedAt);
  $('stats-status').textContent = `Updated ${when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}${s.totals.firstDay ? ` · records start ${s.totals.firstDay}` : ''}`;
}

async function load() {
  // A local copy of stats.json next to the page is used when the live one can't be reached
  for (const url of [`${DATA_URL}/stats.json`, 'stats.json']) {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (res.ok) return await res.json();
    } catch { /* try the next */ }
  }
  throw new Error('no stats');
}

load().then(render).catch(() => {
  $('stats-status').textContent = 'The stats are on a coffee break. Try again in a few minutes.';
});
