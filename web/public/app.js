'use strict';

// Posts come from our own records on R2, with Bluesky's public API to fall back
// on, so there is no backend. The list behind the starter pack holds every bot;
// it's addressed by DID, so handle changes don't affect it.
const API = 'https://public.api.bsky.app/xrpc';
const LIST = 'at://did:plc:tywcq5ggl4bggjgisgrvhlkr/app.bsky.graph.list/3mjggq72zz62x';
// Where our own post records are published (run-push-web-data.sh)
const DATA_URL = 'https://data.classictraffic.fyi';
// With fewer clips than this in the records, fill the map in from Bluesky
const ENOUGH_POSTS = 500;
const MAX_DATA_AGE_MS = 60 * 60 * 1000;
const MAX_FEED_PAGES = 6;
const PAGE_SIZE = 24;
const REFRESH_MS = 5 * 60 * 1000;

const STATES = ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
  'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine',
  'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada',
  'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma',
  'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont',
  'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'];
const keyOf = name => name.toLowerCase().replace(/ /g, '');
const NAME_BY_KEY = new Map(STATES.map(name => [keyOf(name), name]));
// Postal codes, in the same order as STATES
const CODES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const CODE_BY_KEY = new Map(STATES.map((name, i) => [keyOf(name), CODES[i]]));
const BOARD_MS = 4500;
const FIRST_DAY = '2026-01-28';   // the oldest day in our records

const $ = id => document.getElementById(id);
const posts = new Map();          // uri -> post
const accounts = new Map();       // state key -> {did, handle}
const fetchedStates = new Set();  // states whose own feed has been read
let selectedState = null;
let selectedDay = '';             // '' is live, otherwise YYYY-MM-DD where the visitor is
let dayPosts = new Map();         // uri -> post, for the selected day
let dayStatus = '';               // '', 'loading' or 'failed'
const dayCache = new Map();       // UTC date -> records, for days that won't change
const current = () => selectedDay ? dayPosts : posts;
let shown = PAGE_SIZE;
let activeUri = null;
let hls = null;
let namedLocations = {};          // for posts made without coordinates
let boardIndex = 0;
let boardPost = null;

async function api(method, params) {
  const res = await fetch(`${API}/${method}?${new URLSearchParams(params)}`);
  if (!res.ok) throw new Error(`${method}: ${res.status}`);
  return res.json();
}

// ── Posts ───────────────────────────────────────────────────────────────────

function parsePost(post) {
  if (post.embed?.$type !== 'app.bsky.embed.video#view') return null;
  const { record, author } = post;
  const features = (record.facets || []).flatMap(f => f.features);
  const tags = features.filter(f => f.tag).map(f => f.tag);
  const state = tags.map(t => t.toLowerCase()).find(t => NAME_BY_KEY.has(t));
  if (!state) return null;

  const coords = features.map(f => /^https:\/\/www\.google\.com\/maps\?q=(-?[\d.]+),(-?[\d.]+)$/.exec(f.uri || '')).find(Boolean);
  const name = (record.text || '').split('\n')[0];
  const point = coords ? [Number(coords[1]), Number(coords[2])] : namedLocations[state]?.[name];
  return {
    uri: post.uri,
    state,
    name,
    details: detailsOf(record.text || ''),
    lat: point ? point[0] : null,
    lng: point ? point[1] : null,
    thumb: post.embed.thumbnail,
    playlist: post.embed.playlist,
    created: new Date(record.createdAt),
    url: `https://bsky.app/profile/${author.did}/post/${post.uri.split('/').pop()}`,
  };
}

// The text under the camera name, without the hashtags
function detailsOf(text) {
  const [heading = '', ...rest] = text.split('\n\n');
  return [...heading.split('\n').slice(1), ...rest.filter(block => !block.startsWith('#'))].join('\n');
}

/** Posts from our published records; false if they're not available or stale */
async function loadRecords() {
  if (!DATA_URL) return false;
  try {
    const res = await fetch(`${DATA_URL}/latest.json`);
    if (!res.ok) throw new Error(`latest.json: ${res.status}`);
    const data = await res.json();
    if (Date.now() - new Date(data.generatedAt) > MAX_DATA_AGE_MS) return false;
    for (const record of data.posts) {
      if (!NAME_BY_KEY.has(record.state)) continue;
      posts.set(record.uri, fromRecord(record));
    }
    render();
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}

const fromRecord = record => ({ ...record, details: detailsOf(record.text), created: new Date(record.postedAt) });

// ── The archive ─────────────────────────────────────────────────────────────

const localDay = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
const utcDay = date => date.toISOString().slice(0, 10);

/** One UTC day's records; a day with no posts has no file */
async function fetchRecords(day) {
  if (dayCache.has(day)) return dayCache.get(day);
  const res = await fetch(`${DATA_URL}/days/${day}.json`);
  if (!res.ok && res.status !== 404) throw new Error(`${day}: ${res.status}`);
  const records = res.ok ? (await res.json()).posts : [];
  // Today's and yesterday's files are still being written
  if (day < utcDay(new Date(Date.now() - 864e5))) dayCache.set(day, records);
  return records;
}

// The files are split by UTC date, so the visitor's day usually spans two
async function loadDay(day) {
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  dayStatus = dayPosts.size ? '' : 'loading';
  render();
  try {
    const files = await Promise.all([...new Set([utcDay(start), utcDay(new Date(end - 1))])].map(fetchRecords));
    if (day !== selectedDay) return; // another day was picked meanwhile
    dayPosts = new Map(files.flat()
      .map(fromRecord)
      .filter(p => p.created >= start && p.created < end && NAME_BY_KEY.has(p.state))
      .map(p => [p.uri, p]));
    dayStatus = '';
  } catch (err) {
    if (day !== selectedDay) return;
    console.error(err);
    dayStatus = 'failed';
  }
  render();
}

async function loadPosts() {
  // A record and its Bluesky post share a URI, so the two merge cleanly
  if (!await loadRecords() || posts.size < ENOUGH_POSTS) await loadListFeed();
}

function addFeed(feed) {
  for (const item of feed) {
    if (item.reason) continue;
    const post = parsePost(item.post);
    if (post) posts.set(post.uri, post);
  }
}

async function loadListFeed() {
  let cursor;
  for (let page = 0; page < MAX_FEED_PAGES; page++) {
    const data = await api('app.bsky.feed.getListFeed', { list: LIST, limit: 100, ...(cursor && { cursor }) });
    addFeed(data.feed);
    render();
    cursor = data.cursor;
    const complete = new Set([...posts.values()].map(p => p.state)).size === STATES.length;
    if (!cursor || (complete && posts.size >= ENOUGH_POSTS)) break;
  }
}

async function loadAccounts() {
  const { items } = await api('app.bsky.graph.getList', { list: LIST, limit: 100 });
  // Longest names first, so "West Virginia" isn't taken for "Virginia"
  const names = [...STATES].sort((a, b) => b.length - a.length);
  for (const { subject } of items) {
    const name = names.find(n => subject.displayName?.startsWith(n));
    if (name) accounts.set(keyOf(name), { did: subject.did, handle: subject.handle });
  }
}

// A state that posts rarely may not be in the combined feed
async function loadState(key) {
  const account = accounts.get(key);
  if (!account || fetchedStates.has(key)) return;
  fetchedStates.add(key);
  try {
    addFeed((await api('app.bsky.feed.getAuthorFeed', { actor: account.did, limit: 30 })).feed);
    render();
  } catch (err) {
    fetchedStates.delete(key);
    console.error(err);
  }
}

// ── Map ─────────────────────────────────────────────────────────────────────

const svg = d3.select('#map');
const projection = d3.geoAlbersUsa().scale(1300).translate([487.5, 305]);
const path = d3.geoPath(projection);
const layer = svg.append('g');
const stateLayer = layer.append('g');
const roadLayer = layer.append('g');
const shieldLayer = layer.append('g');
const dotLayer = layer.append('g');
let zoomScale = 1;
let features = [];
let routes = [];

const zoom = d3.zoom()
  .scaleExtent([1, 40])
  .translateExtent([[0, 0], [975, 610]])
  // Leave the wheel and one-finger drags to page scrolling until zoomed in
  .filter(event => event.type !== 'dblclick' && !event.button
    && (event.type === 'wheel' ? event.ctrlKey || zoomScale > 1
      : event.type === 'touchstart' ? event.touches.length > 1 || zoomScale > 1 : true))
  .on('zoom', ({ transform }) => {
    zoomScale = transform.k;
    layer.attr('transform', transform);
    sizeDots();
    showRoads();
    $('reset').hidden = transform.k === 1 && !selectedState;
    hideTooltip();
  })
  .on('end', drawShields);
svg.call(zoom);

function sizeDots() {
  // Keep dots readable on small screens, where the whole viewBox is shrunk
  const fit = 975 / Math.max(svg.node().clientWidth, 1);
  // Smaller while the whole country is on a narrow screen, or they merge
  const size = fit > 1.6 && zoomScale < 2 ? 2.3 * fit : Math.min(Math.max(4, 3 * fit), 9);
  const radius = size / zoomScale;
  dotLayer.selectAll('circle').attr('r', radius);
}

function zoomToState(key) {
  const feature = features.find(f => keyOf(f.properties.name) === key);
  let transform = d3.zoomIdentity;
  if (feature) {
    const [[x0, y0], [x1, y1]] = path.bounds(feature);
    const k = Math.min(40, 0.85 / Math.max((x1 - x0) / 975, (y1 - y0) / 610));
    transform = d3.zoomIdentity.translate(487.5, 305).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  }
  const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500;
  svg.transition().duration(duration).call(zoom.transform, transform);
}

function renderDots(list) {
  const points = list
    .map(post => ({ post, xy: post.lat === null ? null : projection([post.lng, post.lat]) }))
    .filter(d => d.xy)
    .reverse(); // newest drawn on top
  dotLayer.selectAll('circle')
    .data(points, d => d.post.uri)
    .join('circle')
    .attr('class', d => `dot${d.post.uri === activeUri ? ' active' : ''}`)
    .attr('cx', d => d.xy[0])
    .attr('cy', d => d.xy[1])
    .on('click', (_, d) => openCard(d.post))
    .on('pointerenter', (event, d) => showTooltip(event, d.post))
    .on('pointerleave', hideTooltip)
    .order();
  sizeDots();
}

function showTooltip(event, post) {
  if (event.pointerType !== 'mouse') return;
  const tooltip = $('tooltip');
  const img = Object.assign(document.createElement('img'), { src: post.thumb, alt: '' });
  const label = Object.assign(document.createElement('span'), { textContent: `${post.name} · ${NAME_BY_KEY.get(post.state)}` });
  tooltip.replaceChildren(img, label);
  tooltip.hidden = false;
  const box = tooltip.parentElement.getBoundingClientRect();
  const x = event.clientX - box.left;
  const y = event.clientY - box.top;
  tooltip.style.left = `${x + 212 > box.width ? x - 212 : x + 12}px`;
  tooltip.style.top = `${Math.max(0, y - 150)}px`;
}

function hideTooltip() {
  $('tooltip').hidden = true;
}

// ── Highways ────────────────────────────────────────────────────────────────

const US_ROUTES_FROM = 3; // zoom level at which US routes join the Interstates

async function loadRoads() {
  const data = await d3.json('highways.json');
  routes = data.features.map(f => ({
    ...f.properties,
    d: path(f),
    points: f.geometry.coordinates.flat().map(c => projection(c)).filter(Boolean),
  })).filter(r => r.d);
  // US routes first, so Interstates are drawn over them
  routes.sort((a, b) => (a.kind === 'i') - (b.kind === 'i'));
  roadLayer.selectAll('path').data(routes).join('path')
    .attr('class', r => `road ${r.kind}`)
    .attr('d', r => r.d);
  showRoads();
  drawShields();
}

function showRoads() {
  roadLayer.selectAll('.road.us').attr('display', zoomScale >= US_ROUTES_FROM ? null : 'none');
  shieldLayer.selectAll('g').attr('transform', d => `translate(${d.xy}) scale(${1 / zoomScale})`);
}

// Route numbers, one per route in view, skipping any that would overlap
function drawShields() {
  const transform = d3.zoomTransform(svg.node());
  const fit = Math.max(1, 975 / Math.max(svg.node().clientWidth, 1));
  const placed = [];
  if (transform.k >= 2) {
    for (const route of [...routes].reverse()) { // Interstates get space first
      if (!route.label || (route.kind === 'us' && transform.k < US_ROUTES_FROM)) continue;
      const inView = route.points.filter(p => {
        const [x, y] = transform.apply(p);
        return x > 30 && x < 945 && y > 20 && y < 590;
      });
      for (const at of [0.5, 0.25, 0.75]) {
        const xy = inView[Math.floor(inView.length * at)];
        if (!xy) break;
        const [x, y] = transform.apply(xy);
        if (placed.some(p => Math.abs(p.x - x) < 90 * fit && Math.abs(p.y - y) < 48 * fit)) continue;
        placed.push({ x, y, xy, kind: route.kind, label: route.label, fit });
        break;
      }
    }
  }
  const shields = shieldLayer.selectAll('g').data(placed, d => d.label).join(enter => {
    const g = enter.append('g');
    g.append('rect');
    g.append('text').attr('dy', '0.35em');
    return g;
  });
  shields.attr('class', d => `shield ${d.kind}`).attr('transform', d => `translate(${d.xy}) scale(${1 / zoomScale})`);
  shields.select('text').text(d => d.label).style('font-size', d => `${11 * d.fit}px`);
  shields.select('rect')
    .attr('x', d => -(d.label.length * 3.6 + 4) * d.fit)
    .attr('width', d => (d.label.length * 7.2 + 8) * d.fit)
    .attr('y', d => -8 * d.fit)
    .attr('height', d => 16 * d.fit)
    .attr('rx', 4);
}

// ── Card ────────────────────────────────────────────────────────────────────

function openCard(post) {
  hideTooltip();
  activeUri = post.uri;
  const video = $('video');
  stopVideo();
  video.poster = post.thumb;
  // hls.js first: Chrome claims native HLS support but doesn't always play it
  if (window.Hls?.isSupported()) {
    hls = new Hls();
    hls.loadSource(post.playlist);
    hls.attachMedia(video);
  } else {
    video.src = post.playlist;
  }
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) video.play().catch(() => {});

  $('card-shield').textContent = CODE_BY_KEY.get(post.state);
  $('card-name').textContent = post.name;
  const posted = selectedDay ? `${dayName({ month: 'short', day: 'numeric', year: 'numeric' })}, ${when(post)}` : ago(post.created);
  $('card-meta').textContent = `${NAME_BY_KEY.get(post.state)} · ${posted}\n${post.details}`;
  $('card-post').href = post.url;
  $('card-map').hidden = post.lat === null;
  if (post.lat !== null) $('card-map').href = `https://www.google.com/maps?q=${post.lat},${post.lng}`;
  $('card').hidden = false;
  dotLayer.selectAll('circle').classed('active', d => d.post.uri === activeUri);
}

function stopVideo() {
  hls?.destroy();
  hls = null;
  const video = $('video');
  video.pause();
  video.removeAttribute('src');
  video.load();
}

function closeCard() {
  stopVideo();
  activeUri = null;
  $('card').hidden = true;
  dotLayer.selectAll('circle').classed('active', false);
}

// ── Page ────────────────────────────────────────────────────────────────────

function ago(date) {
  const minutes = Math.max(0, Math.round((Date.now() - date) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} hr ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

// How long ago while live; the time of day when looking back
const when = post => selectedDay
  ? post.created.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  : ago(post.created);
const dayName = options => new Date(`${selectedDay}T12:00:00`).toLocaleDateString('en-US', options);

function gridItem(post) {
  const img = Object.assign(document.createElement('img'), { src: post.thumb, alt: '', loading: 'lazy' });
  const weather = weatherOf(post);
  const text = el('span', '',
    el('strong', '', post.name),
    el('small', '', [NAME_BY_KEY.get(post.state), weather && `${weather.temp}°F ${weather.sky.toLowerCase()}`].filter(Boolean).join(' · ')),
    el('small', '', when(post)));
  const button = el('button', '',
    el('span', 'photo', img, el('span', 'cam', '● CAM')),
    el('span', 'caption', el('span', 'state-shield', CODE_BY_KEY.get(post.state)), text));
  button.type = 'button';
  button.addEventListener('click', () => openCard(post));
  return el('li', '', button);
}

// ── Message board ───────────────────────────────────────────────────────────

/** The conditions at the end of a clip, from the post's weather line */
function weatherOf(post) {
  const match = /(-?\d+)(?:→(-?\d+))?°F, ([^\n]+)/.exec(post.details);
  return match && { temp: Number(match[2] ?? match[1]), sky: match[3].split('→').at(-1) };
}

/** Road conditions worth reading out, each with the clip that shows it */
function boardMessages() {
  const all = [...posts.values()].sort((a, b) => b.created - a.created);
  if (!all.length) return [];
  const recent = all.filter(p => Date.now() - p.created < 6 * 36e5);
  const where = p => NAME_BY_KEY.get(p.state);
  const messages = [{ text: `Just in: ${all[0].name} · ${where(all[0])}`, post: all[0] }];

  const measured = recent.map(p => ({ p, ...weatherOf(p) })).filter(w => w.temp !== undefined)
    .sort((a, b) => a.temp - b.temp);
  if (measured.length) {
    const cold = measured[0];
    const warm = measured.at(-1);
    messages.push({ text: `Coldest cam: ${cold.temp}°F in ${where(cold.p)}`, post: cold.p });
    messages.push({ text: `Warmest cam: ${warm.temp}°F in ${where(warm.p)}`, post: warm.p });
  }
  for (const [label, pattern] of [['Snow', /snow/i], ['Fog', /fog/i], ['Storms', /thunder/i], ['Rain', /rain|drizzle|shower/i]]) {
    const wet = measured.filter(w => pattern.test(w.sky)).sort((a, b) => b.p.created - a.p.created);
    if (!wet.length) continue;
    const states = [...new Set(wet.map(w => where(w.p)))];
    const extra = states.length > 3 ? ` +${states.length - 3} more` : '';
    messages.push({ text: `${label} in ${states.slice(0, 3).join(', ')}${extra}`, post: wet[0].p });
  }
  const sunset = recent.find(p => p.details.includes('🌇'));
  if (sunset) messages.push({ text: `Sunset spotted in ${where(sunset)}`, post: sunset });
  messages.push({ text: `${all.length} clips · ${new Set(all.map(p => p.state)).size} states · drive safe` });
  return messages;
}

function showBoard(advance = true) {
  const messages = boardMessages();
  if (!messages.length) return;
  if (advance) boardIndex++;
  const message = messages[boardIndex % messages.length];
  boardPost = message.post || null;
  const text = $('board-text');
  if (text.textContent === message.text) return;
  // A fresh node restarts the flicker
  text.replaceWith(Object.assign(document.createElement('span'), { id: 'board-text', textContent: message.text }));
}

function statusText(count) {
  const how = 'Tap a dot to watch it, or tap a state to pull over there.';
  if (!selectedDay) return count ? `Each red dot is a camera clip. ${how}` : 'Loading recent posts…';
  if (dayStatus === 'loading') return 'Digging through the archive…';
  if (dayStatus === 'failed') return "Couldn't load that day. Pick it again to retry.";
  if (!count) return 'No clips from that day. Try another.';
  return `${count.toLocaleString('en-US')} clips from ${dayName({ month: 'long', day: 'numeric', year: 'numeric' })}. ${how}`;
}

function gridTitle() {
  const state = NAME_BY_KEY.get(selectedState);
  if (!selectedDay) return state ? `Greetings from ${state}` : 'Fresh off the road';
  const day = dayName({ month: 'short', day: 'numeric', year: 'numeric' });
  return state ? `${state} · ${day}` : day;
}

function render() {
  const all = [...current().values()].sort((a, b) => b.created - a.created);
  const list = selectedState ? all.filter(p => p.state === selectedState) : all;
  renderDots(all);
  $('grid').replaceChildren(...list.slice(0, shown).map(gridItem));
  $('more').hidden = list.length <= shown;
  $('grid-title').textContent = gridTitle();
  $('status').textContent = statusText(all.length);
  if ($('board-text').textContent.startsWith('WARMING')) showBoard(false);
}

// The address holds the state and the day, as in #ohio/2026-09-15
const hashFor = (state, day) => [state, day].filter(Boolean).join('/');

function go(state, day = selectedDay) {
  const hash = hashFor(state, day);
  if (location.hash.slice(1) === hash) route();
  else location.hash = hash;
}

function route() {
  const parts = location.hash.slice(1).split('/');
  const today = localDay(new Date());
  const day = parts.find(p => /^\d{4}-\d\d-\d\d$/.test(p) && p >= FIRST_DAY && p <= today) ?? '';
  const state = parts.find(p => NAME_BY_KEY.has(p)) ?? '';
  const newDay = day !== selectedDay;
  const newState = state !== selectedState;
  selectedDay = day;
  if (newDay) {
    dayPosts = new Map();
    dayStatus = '';
    $('date').value = day;
    $('live').hidden = !day;
  }
  shown = PAGE_SIZE;
  // A new day alone leaves the map where it is
  if (newState || !newDay) selectState(state);
  if (day && (newDay || dayStatus === 'failed')) loadDay(day);
  else render();
}

function selectState(key) {
  selectedState = key;
  $('state-select').value = selectedState;
  const account = accounts.get(selectedState);
  $('account-link').hidden = !account;
  if (account) {
    $('account-link').href = `https://bsky.app/profile/${account.did}`;
    $('account-link').textContent = `@${account.handle}`;
  }
  stateLayer.selectAll('path').classed('selected', f => keyOf(f.properties.name) === selectedState);
  $('reset').hidden = !selectedState;
  zoomToState(selectedState);
  loadState(selectedState);
}

async function init() {
  for (const [key, name] of NAME_BY_KEY) $('state-select').add(new Option(name, key));
  $('state-select').addEventListener('change', event => go(event.target.value));
  $('reset').addEventListener('click', () => go(''));
  $('date').min = FIRST_DAY;
  $('date').max = localDay(new Date());
  $('date').addEventListener('change', ({ target }) => {
    // Typing a year passes through values like 0002, so wait for a real one
    if (!target.value) go(selectedState, '');
    else if (target.value >= FIRST_DAY && target.value <= target.max) go(selectedState, target.value);
  });
  $('live').addEventListener('click', () => go(selectedState, ''));
  $('days').textContent = Math.floor((Date.now() - new Date(`${FIRST_DAY}T00:00:00`)) / 864e5) + 1;
  $('more').addEventListener('click', () => { shown += PAGE_SIZE; render(); });
  $('close').addEventListener('click', closeCard);
  $('detour').addEventListener('click', () => {
    const choices = [...current().values()].filter(p => p.uri !== activeUri && (!selectedState || p.state === selectedState));
    if (choices.length) openCard(choices[Math.floor(Math.random() * choices.length)]);
  });
  $('board').addEventListener('click', () => { if (boardPost) openCard(boardPost); else showBoard(); });
  // Hold the message while someone is reading it
  setInterval(() => { if (!$('board').matches(':hover, :focus-visible')) showBoard(); }, BOARD_MS);
  addEventListener('keydown', event => { if (event.key === 'Escape') closeCard(); });
  addEventListener('resize', () => { sizeDots(); drawShields(); });
  addEventListener('hashchange', route);

  const us = await d3.json('states-10m.json');
  features = topojson.feature(us, us.objects.states).features.filter(f => NAME_BY_KEY.has(keyOf(f.properties.name)));
  // Tint the states like a road atlas: no two neighbours alike
  const neighbors = topojson.neighbors(us.objects.states.geometries);
  const tints = [];
  neighbors.forEach((list, i) => {
    const taken = new Set(list.map(n => tints[n]));
    const free = [0, 1, 2, 3, 4].filter(t => !taken.has(t));
    tints[i] = free[i % free.length] ?? 0;
  });
  const tintOf = new Map(us.objects.states.geometries.map((g, i) => [g.properties.name, tints[i]]));

  stateLayer.selectAll('path').data(features).join('path')
    .attr('class', f => `state tint-${tintOf.get(f.properties.name)}`)
    .attr('d', path)
    .on('click', (_, f) => go(keyOf(f.properties.name)))
    .append('title').text(f => f.properties.name);

  loadRoads().catch(console.error); // the map works without them
  namedLocations = await d3.json('camera-locations.json').catch(() => ({}));
  await loadAccounts();
  route();
  await loadPosts();
  setInterval(() => {
    fetchedStates.clear();
    loadPosts().catch(console.error);
    loadState(selectedState);
    $('date').max = localDay(new Date());
    if (selectedDay && selectedDay === $('date').max) loadDay(selectedDay); // today is still filling up
  }, REFRESH_MS);
}

init().catch(err => {
  console.error(err);
  $('status').textContent = "Couldn't load recent posts. Try reloading.";
});
