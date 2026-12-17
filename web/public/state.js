'use strict';

// One state's page: reads states/<state>.json (see stateStats.js) and draws it.
// state.html#ohio; an unknown key shows a picker.
const DATA_URL = 'https://data.classictraffic.fyi';
const API = 'https://public.api.bsky.app/xrpc';
const LIST = 'at://did:plc:tywcq5ggl4bggjgisgrvhlkr/app.bsky.graph.list/3mjggq72zz62x';
const SVG_NS = 'http://www.w3.org/2000/svg';

const STATES = ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
  'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine',
  'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada',
  'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma',
  'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont',
  'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'];
const CODES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const keyOf = name => name.toLowerCase().replace(/ /g, '');
const NAME_BY_KEY = new Map(STATES.map(name => [keyOf(name), name]));
const CODE_BY_KEY = new Map(STATES.map((name, i) => [keyOf(name), CODES[i]]));

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('en-US');
const hourLabel = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const svgTags = new Set(['rect', 'text', 'line', 'g', 'title']);

function el(tag, attrs = {}, children = []) {
  const node = document.createElementNS(tag === 'svg' || svgTags.has(tag) ? SVG_NS : 'http://www.w3.org/1999/xhtml', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of [].concat(children)) node.append(c);
  return node;
}

function tiles(target, items) {
  target.replaceChildren(...items.map(([label, value]) => el('div', {}, [el('dt', {}, label), el('dd', {}, typeof value === 'number' ? fmt(value) : value)])));
}

function bars(target, rows) {
  const max = Math.max(1, ...rows.map(r => r.n));
  target.replaceChildren(...rows.map(({ label, href, n }) => el('li', {}, [
    el('span', { class: 'label' }, href ? [el('a', { href }, label)] : label),
    el('span', { class: 'track', 'aria-hidden': 'true' }, [el('span', { class: 'fill', style: `--w:${(n / max * 100).toFixed(1)}%` })]),
    el('span', { class: 'n' }, fmt(n)),
  ])));
}

/** A column chart: one bar per entry; `label(i)` returns axis text for some of them. */
function columns(target, values, { title, aria, label, peakClass = 'peak', cls = 'hour', last }) {
  const W = 720, H = 200, left = 8, bottom = 24, top = 10;
  const max = Math.max(1, ...values);
  const slot = (W - left) / values.length;
  const peak = values.indexOf(Math.max(...values));
  const gap = values.length > 40 ? 1 : 4;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': aria });
  for (const f of [0.5, 1]) {
    const y = top + (H - top - bottom) * (1 - f);
    svg.append(el('line', { class: 'grid', x1: left, x2: W, y1: y, y2: y }));
  }
  values.forEach((n, i) => {
    const bh = (H - top - bottom) * n / max;
    const x = left + i * slot + gap / 2;
    const klass = cls === 'day' ? `day${i === last ? ' today' : ''}` : `hour${i === peak ? ` ${peakClass}` : ''}`;
    svg.append(el('rect', { class: klass, x, y: H - bottom - bh, width: slot - gap, height: Math.max(bh, n ? 1 : 0), rx: 1.5 }, [el('title', {}, title(i, n))]));
    const text = label(i);
    if (text) svg.append(el('text', { x: x + (slot - gap) / 2, y: H - 7, 'text-anchor': 'middle' }, text));
  });
  target.replaceChildren(svg);
  return peak;
}

const longDay = day => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function render(key, name, s, account) {
  document.title = `${name} | Classic Traffic`;
  $('state-shield').textContent = CODE_BY_KEY.get(key);
  $('state-name').textContent = name;
  $('state-map').href = `./#${key}`;
  $('latest-map').href = `./#${key}`;
  if (account) {
    $('state-bsky').href = `https://bsky.app/profile/${account.handle}`;
    $('state-bsky').textContent = `Follow @${account.handle}`;
    $('state-bsky').hidden = false;
  }

  tiles($('totals'), [['clips', s.totals.clips], ['cameras', s.totals.cameras], ['active days', s.totals.days], ['first day', s.totals.firstDay ? longDay(s.totals.firstDay) : '–']]);

  const { days, counts } = s.daily;
  const total = counts.reduce((a, b) => a + b, 0);
  columns($('daily'), counts, {
    cls: 'day', last: counts.length - 1,
    aria: `Clips per day in ${name} over the last ${days.length} days: ${fmt(total)} in all.`,
    title: (i, n) => `${longDay(days[i])}: ${fmt(n)} clips`,
    label: i => (i % 15 === 0 ? longDay(days[i]) : ''),
  });
  $('daily-summary').textContent = `${fmt(total)} clips in the last ${days.length} days, ${fmt(Math.max(...counts))} on the busiest day.`;

  const peak = columns($('hours'), s.byHour, {
    aria: 'Clips posted by local hour of day.',
    title: (h, n) => `${hourLabel(h)}: ${fmt(n)} clips`,
    label: h => (h % 3 === 0 ? hourLabel(h) : ''),
  });
  $('hours-summary').textContent = s.byHour[peak] ? `Local time at the camera. The most clips go up around ${hourLabel(peak)} (${fmt(s.byHour[peak])} so far).` : '';

  bars($('weather'), s.weather.map(([sky, n]) => ({ label: sky, n })));
  bars($('cameras'), s.topCameras.map(c => ({ label: c.name || `Camera ${c.id}`, href: `./#${key}/camera/${encodeURIComponent(c.id)}`, n: c.n })));
  tiles($('special'), [['sunrises', s.special.sunrise], ['sunsets', s.special.sunset], ['storm watch', s.special.storm], ['FAA cameras', s.special.faa]]);

  $('latest').replaceChildren(...s.latest.map(clip => {
    const img = Object.assign(document.createElement('img'), { src: clip.thumb, alt: '', loading: 'lazy' });
    const link = el('a', { href: clip.url, target: '_blank', rel: 'noopener', title: 'Watch on Bluesky' }, [
      img, el('strong', {}, clip.name || `Camera ${clip.cameraId}`),
      el('small', {}, new Date(clip.postedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))]);
    return el('li', {}, link);
  }));

  $('state-body').hidden = false;
  $('state-status').textContent = `Updated ${new Date(s.generatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
}

function picker(message) {
  $('state-status').textContent = message;
  $('picker-list').replaceChildren(...STATES.map(name => el('li', {}, [
    el('a', { href: `#${keyOf(name)}` }, [el('span', { class: 'state-shield' }, CODE_BY_KEY.get(keyOf(name))), name]),
  ])));
  $('picker').hidden = false;
}

async function accountFor(key) {
  try {
    const res = await fetch(`${API}/app.bsky.graph.getList?${new URLSearchParams({ list: LIST, limit: 100 })}`);
    if (!res.ok) return null;
    const name = NAME_BY_KEY.get(key);
    const names = [...STATES].sort((a, b) => b.length - a.length);
    for (const { subject } of (await res.json()).items) {
      if (names.find(n => subject.displayName?.startsWith(n)) === name) return subject;
    }
  } catch { /* the page works without it */ }
  return null;
}

async function load(key) {
  for (const url of [`${DATA_URL}/states/${key}.json`, `states/${key}.json`]) {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (res.ok) return await res.json();
    } catch { /* try the next */ }
  }
  throw new Error('no data');
}

function show() {
  const key = decodeURIComponent(location.hash.slice(1)).toLowerCase();
  $('state-body').hidden = true;
  $('picker').hidden = true;
  if (!NAME_BY_KEY.has(key)) {
    picker(key ? `We don't have a state called "${key}". Pick one:` : 'Which state?');
    return;
  }
  const name = NAME_BY_KEY.get(key);
  $('state-status').textContent = `Counting cars in ${name}…`;
  Promise.all([load(key), accountFor(key)])
    .then(([data, account]) => { if (key === decodeURIComponent(location.hash.slice(1)).toLowerCase()) render(key, name, data, account); })
    .catch(() => { $('state-status').textContent = `${name}'s numbers are on a coffee break. Try again in a few minutes.`; });
}

addEventListener('hashchange', show);
show();
