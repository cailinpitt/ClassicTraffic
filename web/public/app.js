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
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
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
let selectedCamera = '';          // camera id, on a camera page (#ohio/camera/123)
let cameraView = null;            // {name, lat, lng, clips} for the selected camera
let cameraStatus = '';            // '', 'loading' or 'failed'
let cameraShown = PAGE_SIZE;
const cameraIndexes = new Map();  // state key -> promise of its camera index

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

// ── Cameras ─────────────────────────────────────────────────────────────────

const cameraHash = post => `#${post.state}/camera/${encodeURIComponent(post.cameraId)}`;

/** Every clip ever posted by each camera in a state; null if it isn't published */
function fetchCameraIndex(state) {
  if (!cameraIndexes.has(state)) {
    const request = fetch(`${DATA_URL}/cameras/${state}.json`)
      .then(res => res.ok ? res.json() : res.status === 404 ? null : Promise.reject(new Error(`cameras/${state}: ${res.status}`)))
      .catch(err => { cameraIndexes.delete(state); throw err; });
    cameraIndexes.set(state, request);
  }
  return cameraIndexes.get(state);
}

/** A camera id as a file name, as the exporter writes it */
const fileId = id => String(id).replace(/[^A-Za-z0-9_-]/g, c => `~${c.charCodeAt(0).toString(16)}`);

const cameraFiles = new Map();    // "state/id" -> promise of that camera's file

/** One camera's newest clips; null if it isn't published. Falls back to the state index's own clips (the older layout). */
function fetchCamera(state, id) {
  const key = `${state}/${id}`;
  if (!cameraFiles.has(key)) {
    const request = fetch(`${DATA_URL}/cameras/${state}/${fileId(id)}.json`)
      .then(async res => {
        if (res.ok) return res.json();
        if (res.status !== 404) throw new Error(`cameras/${key}: ${res.status}`);
        const entry = (await fetchCameraIndex(state))?.cameras?.[id];
        return entry?.clips ? entry : null;
      })
      .catch(err => { cameraFiles.delete(key); throw err; });
    cameraFiles.set(key, request);
  }
  return cameraFiles.get(key);
}

const weatherText = ({ tempF, description }) => `${Math.round(tempF)}°F, ${description}`;

/** A clip from the camera index, shaped like a post (the index keeps no text) */
function fromClip(state, cameraId, camera, clip) {
  const [a, b] = [clip.weatherStart, clip.weatherEnd];
  const details = !a ? '' : !b ? weatherText(a)
    : `${Math.round(a.tempF)}${Math.abs(b.tempF - a.tempF) >= 3 ? `→${Math.round(b.tempF)}` : ''}°F, ${a.description}${b.description !== a.description ? `→${b.description}` : ''}`;
  return { ...clip, state, cameraId, lat: camera.lat, lng: camera.lng, details, created: new Date(clip.postedAt) };
}

async function loadCamera(state, id) {
  cameraStatus = 'loading';
  cameraView = null;
  cameraShown = PAGE_SIZE;
  render();
  const clips = new Map();
  let camera = { name: '', lat: null, lng: null };
  try {
    const entry = await fetchCamera(state, id);
    if (entry) {
      camera = entry;
      for (const clip of entry.clips || []) clips.set(clip.uri, fromClip(state, id, entry, clip));
    }
    cameraStatus = '';
  } catch (err) {
    console.error(err);
    cameraStatus = 'failed';
  }
  if (state !== selectedState || id !== selectedCamera) return; // another page was opened meanwhile
  // Clips from the live feed and the archive are fuller than the index's, and newer
  for (const post of [...posts.values(), ...dayPosts.values()]) {
    if (post.state === state && post.cameraId === id) clips.set(post.uri, post);
  }
  const list = [...clips.values()].sort((a, b) => b.created - a.created);
  if (list.length) {
    cameraStatus = '';
    cameraView = { name: list[0].name || camera.name, lat: camera.lat ?? list[0].lat, lng: camera.lng ?? list[0].lng, clips: list };
  }
  render();
  if (list.length) {
    $('camera').scrollIntoView({ block: 'start' });
    $('camera-title').tabIndex = -1;
    $('camera-title').focus({ preventScroll: true });
  }
}

// Sky conditions in the order they're shown
const SKIES = ['Clear', 'Cloudy', 'Fog', 'Rain', 'Snow', 'Storms'];
const SKY_PATTERNS = [
  ['Storms', /thunder|storm/i], ['Snow', /snow|sleet|flurr|blizzard|ice|freezing/i], ['Fog', /fog|mist|haze|smoke/i],
  ['Rain', /rain|drizzle|shower/i], ['Cloudy', /cloud|overcast/i], ['Clear', /clear|sunny|fair/i],
];

/** One of SKIES for a weather description such as "Light rain", or null */
const skyOf = description => SKY_PATTERNS.find(([, pattern]) => pattern.test(description || ''))?.[0] ?? null;

/** The newest clip for each sky condition the camera has been seen in, with its temperatures */
function skyGroups(clips) {
  const groups = new Map();
  for (const clip of clips) { // newest first
    const sky = skyOf(clip.weatherStart?.description);
    if (!sky) continue;
    const group = groups.get(sky) || { sky, clip, count: 0, temps: [] };
    group.count++;
    if (typeof clip.weatherStart.tempF === 'number') group.temps.push(clip.weatherStart.tempF);
    groups.set(sky, group);
  }
  return SKIES.filter(sky => groups.has(sky)).map(sky => groups.get(sky));
}

const tempRange = temps => {
  if (!temps.length) return '';
  const [lo, hi] = [Math.round(Math.min(...temps)), Math.round(Math.max(...temps))];
  return lo === hi ? `${lo}°F` : `${lo} to ${hi}°F`;
};

const shortDate = date => date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function renderCamera() {
  const state = NAME_BY_KEY.get(selectedState);
  $('camera-shield').textContent = CODE_BY_KEY.get(selectedState);
  $('camera-shield').href = `state.html#${selectedState}`;
  $('camera-shield').setAttribute('aria-label', `State report for ${state}`);
  $('camera-back').href = `#${selectedState}`;
  $('camera-back').textContent = `← Back to ${state}`;
  const view = cameraView;
  if (!view) {
    $('camera-title').textContent = 'Camera';
    $('camera-meta').textContent = cameraStatus === 'loading' ? 'Pulling up the tape…'
      : cameraStatus === 'failed' ? "Couldn't load this camera's clips. Reload to retry."
        : "We haven't posted any clips from this camera.";
    $('weather-strip').hidden = true;
    $('camera-grid').replaceChildren();
    $('camera-more').hidden = true;
    return;
  }
  const { clips } = view;
  $('camera-title').textContent = view.name;
  const meta = el('span', '', Object.assign(el('a', '', state), { href: `state.html#${selectedState}` }),
    ` · ${clips.length.toLocaleString('en-US')} clip${clips.length === 1 ? '' : 's'}`
    + ` · first seen ${shortDate(clips.at(-1).created)}, last seen ${shortDate(clips[0].created)} `);
  if (view.lat != null) {
    meta.append(Object.assign(el('a', '', '📍 Camera location'),
      { href: `https://www.google.com/maps?q=${view.lat},${view.lng}`, target: '_blank', rel: 'noopener' }));
  }
  $('camera-meta').replaceChildren(meta);

  const groups = skyGroups(clips);
  $('weather-strip').hidden = groups.length < 2;
  if (groups.length >= 2) {
    $('weather-list').replaceChildren(...groups.map(({ sky, clip, count, temps }) => {
      const img = Object.assign(document.createElement('img'), { src: clip.thumb, alt: '', loading: 'lazy' });
      const button = el('button', '',
        el('span', 'photo', img, decorative(el('span', 'cam', '● CAM'))),
        el('strong', '', sky),
        el('small', '', [tempRange(temps), `${count} clip${count === 1 ? '' : 's'}`].filter(Boolean).join(' · ')),
        el('small', '', shortDate(clip.created)));
      button.type = 'button';
      button.addEventListener('click', () => openCard(clip));
      return el('li', '', button);
    }));
    const all = groups.flatMap(g => g.temps);
    $('weather-range').textContent = all.length ? `Seen from ${tempRange(all)} across ${groups.length} kinds of sky.` : '';
  }
  $('camera-grid').replaceChildren(...clips.slice(0, cameraShown).map(gridItem));
  $('camera-more').hidden = clips.length <= cameraShown;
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

// Keyboard: arrows pan, + and - zoom, 0 goes back to the state (or country) view
svg.on('keydown', event => {
  if (event.target !== svg.node() || event.ctrlKey || event.metaKey || event.altKey) return;
  const step = 80 / zoomScale;
  const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
  if (moves[event.key]) svg.call(zoom.translateBy, ...moves[event.key]);
  else if (event.key === '+' || event.key === '=') svg.call(zoom.scaleBy, 1.5);
  else if (event.key === '-' || event.key === '_') svg.call(zoom.scaleBy, 1 / 1.5);
  else if (event.key === '0') zoomToState(selectedState);
  else return;
  event.preventDefault();
});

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
  const duration = reducedMotion() ? 0 : 500;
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

let cardOpener = null;            // what had focus before the card opened, to give it back on close

function openCard(post) {
  hideTooltip();
  const wasOpen = !$('card').hidden;
  if (!wasOpen) cardOpener = document.activeElement;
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
  if (!reducedMotion()) video.play().catch(() => {});

  $('card-shield').textContent = CODE_BY_KEY.get(post.state);
  $('card-shield').href = `state.html#${post.state}`;
  $('card-shield').setAttribute('aria-label', `State report for ${NAME_BY_KEY.get(post.state)}`);
  $('card-name').textContent = post.name;
  const posted = selectedDay ? `${dayName({ month: 'short', day: 'numeric', year: 'numeric' })}, ${when(post)}` : selectedCamera ? when(post) : ago(post.created);
  $('card-meta').textContent = `${NAME_BY_KEY.get(post.state)} · ${posted}\n${post.details}`;
  // Captions aren't available, so say what the clip is: camera, place, time and weather
  video.setAttribute('aria-label', `Traffic camera clip: ${post.name}, ${NAME_BY_KEY.get(post.state)}, ${posted}`);
  $('video-desc').textContent = `Silent traffic camera clip from ${post.name} in ${NAME_BY_KEY.get(post.state)}, posted ${posted}.${post.details ? ` ${post.details.replace(/\s*\n+\s*/g, '. ')}` : ''}`;
  $('card-post').href = post.url;
  $('card-map').hidden = post.lat === null;
  if (post.lat !== null) $('card-map').href = `https://www.google.com/maps?q=${post.lat},${post.lng}`;
  const camera = $('card-camera');
  camera.hidden = post.cameraId === undefined;
  if (!camera.hidden) camera.href = cameraHash(post);
  $('card-copy').textContent = 'Copy link';
  $('card-copy').onclick = () => copyLink(post);
  $('card').hidden = false;
  dotLayer.selectAll('circle').classed('active', d => d.post.uri === activeUri);
  $('close').focus({ preventScroll: true });
}

/** A link that opens this clip's card; the day lets it be found in the archive */
function clipLink(post) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('clip', post.uri.split('/').pop());
  url.searchParams.set('day', utcDay(post.created));
  if (post.cameraId !== undefined) url.hash = `${post.state}/camera/${encodeURIComponent(post.cameraId)}`;
  return url.href;
}

async function copyLink(post) {
  const link = clipLink(post);
  try {
    await navigator.clipboard.writeText(link);
    $('card-copy').textContent = 'Link copied!';
  } catch {
    prompt('Copy this link', link);
  }
}

/** Opens the clip named by ?clip=<rkey>, from the live feed or the archive */
async function openSharedClip() {
  const params = new URLSearchParams(location.search);
  const rkey = params.get('clip');
  if (!rkey) return;
  const find = list => [...list].find(p => p.uri.split('/').pop() === rkey);
  let post = find(posts.values()) || find(dayPosts.values()) || find(cameraView?.clips || []);
  if (!post) {
    // The link says which day it was posted; otherwise try today and yesterday
    const given = /^\d{4}-\d\d-\d\d$/.test(params.get('day') || '') ? [params.get('day')] : [];
    const days = given.length ? given : [utcDay(new Date()), utcDay(new Date(Date.now() - 864e5))];
    for (const day of days) {
      try {
        const record = (await fetchRecords(day)).find(r => r.uri.split('/').pop() === rkey);
        if (record) { post = fromRecord(record); break; }
      } catch (err) { console.error(err); }
    }
  }
  if (!post) {
    // A link to a camera page can be found in that camera's index
    const [state, , id] = location.hash.slice(1).split('/');
    const entry = NAME_BY_KEY.has(state) && id
      ? await fetchCamera(state, decodeURIComponent(id)).catch(() => null) : null;
    const clip = entry?.clips?.find(c => c.uri.split('/').pop() === rkey);
    if (clip) post = fromClip(state, decodeURIComponent(id), entry, clip);
  }
  if (post) openCard(post);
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
  if (cardOpener && document.contains(cardOpener) && !cardOpener.hidden) cardOpener.focus({ preventScroll: true });
  cardOpener = null;
  if (new URLSearchParams(location.search).has('clip')) history.replaceState(null, '', location.pathname + location.hash);
}

// ── Search ──────────────────────────────────────────────────────────────────

const searchNorm = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
let searchIndex = null;           // promise of [{state, id, name, hay}]
let searchHits = [];
let searchActive = -1;

/** Loads the all-states camera list the first time the box is used */
function loadSearchIndex() {
  searchIndex ||= fetch(`${DATA_URL}/cameras/search-index.json`)
    .then(res => res.ok ? res.json() : Promise.reject(new Error(`search-index: ${res.status}`)))
    .then(({ s, c }) => c.map(([i, id, name]) => ({ state: s[i], id, name, hay: searchNorm(name) })))
    .catch(err => { searchIndex = null; throw err; });
  return searchIndex;
}

/** Cameras whose name contains every typed word, best first (names starting with the words, then word starts, then the rest) */
function searchCameras(list, query, limit = 8) {
  const terms = searchNorm(query).split(' ').filter(Boolean);
  if (!terms.length) return [];
  const scored = [];
  for (const camera of list) {
    const state = NAME_BY_KEY.get(camera.state)?.toLowerCase() || camera.state;
    let score = 0;
    for (const term of terms) {
      let at = camera.hay.indexOf(term);
      if (at < 0) {
        // A word may also name the state
        if (!state.includes(term)) { score = -1; break; }
        score += 1;
        continue;
      }
      const wordStart = at === 0 || camera.hay[at - 1] === ' ';
      score += at === 0 ? 4 : wordStart ? 3 : 1;
    }
    if (score >= 0) scored.push([score, camera]);
  }
  return scored.sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length).slice(0, limit).map(([, camera]) => camera);
}

function renderSearch(message) {
  const list = $('search-results');
  list.replaceChildren(...(message ? [Object.assign(document.createElement('li'), { className: 'none', textContent: message })].map(li => { li.setAttribute('role', 'option'); li.setAttribute('aria-disabled', 'true'); return li; })
    : searchHits.map((camera, i) => {
      const item = document.createElement('li');
      item.setAttribute('role', 'option');
      item.id = `search-hit-${i}`;
      item.setAttribute('aria-selected', String(i === searchActive));
      const name = document.createElement('span');
      name.textContent = camera.name;
      const where = document.createElement('small');
      where.textContent = CODE_BY_KEY.get(camera.state) || camera.state;
      item.append(name, where);
      item.addEventListener('mousedown', event => { event.preventDefault(); chooseCamera(camera); });
      return item;
    })));
  list.hidden = !message && !searchHits.length;
  $('search-input').setAttribute('aria-expanded', String(!list.hidden));
  $('search-status').textContent = message || (searchHits.length ? `${searchHits.length} camera${searchHits.length === 1 ? '' : 's'} found. Use the up and down arrows, then Enter.` : '');
  if (searchActive >= 0 && searchHits.length) {
    $('search-input').setAttribute('aria-activedescendant', `search-hit-${searchActive}`);
    $(`search-hit-${searchActive}`)?.scrollIntoView({ block: 'nearest' });
  } else $('search-input').removeAttribute('aria-activedescendant');
}

function closeSearch() {
  searchHits = [];
  searchActive = -1;
  renderSearch();
}

function chooseCamera(camera) {
  closeSearch();
  $('search-input').value = '';
  $('search-input').blur();
  location.hash = `#${camera.state}/camera/${encodeURIComponent(camera.id)}`;
}

function setupSearch() {
  const input = $('search-input');
  const update = async () => {
    const query = input.value;
    if (!searchNorm(query)) return closeSearch();
    let list;
    try { list = await loadSearchIndex(); } catch (err) { console.error(err); return renderSearch("Search isn't available right now"); }
    if (input.value !== query) return; // typed on meanwhile
    searchHits = searchCameras(list, query);
    searchActive = searchHits.length ? 0 : -1;
    renderSearch(searchHits.length ? '' : 'No cameras found');
  };
  input.addEventListener('focus', () => loadSearchIndex().catch(() => {}));
  input.addEventListener('input', update);
  input.addEventListener('blur', closeSearch);
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!searchHits.length) return;
      event.preventDefault();
      searchActive = (searchActive + (event.key === 'ArrowDown' ? 1 : -1) + searchHits.length) % searchHits.length;
      renderSearch();
    } else if (event.key === 'Enter') {
      if (searchHits[searchActive]) { event.preventDefault(); chooseCamera(searchHits[searchActive]); }
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      closeSearch();
    }
  });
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
  : selectedCamera
    ? `${shortDate(post.created)}, ${post.created.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : ago(post.created);
const dayName = options => new Date(`${selectedDay}T12:00:00`).toLocaleDateString('en-US', options);

const decorative = node => { node.setAttribute('aria-hidden', 'true'); return node; };

function gridItem(post) {
  const img = Object.assign(document.createElement('img'), { src: post.thumb, alt: '', loading: 'lazy' });
  const weather = weatherOf(post);
  const text = el('span', '',
    el('strong', '', post.name),
    el('small', '', [NAME_BY_KEY.get(post.state), weather && `${weather.temp}°F ${weather.sky.toLowerCase()}`].filter(Boolean).join(' · ')),
    el('small', '', when(post)));
  const button = el('button', '',
    el('span', 'photo', img, decorative(el('span', 'cam', '● CAM'))),
    el('span', 'caption', decorative(el('span', 'state-shield', CODE_BY_KEY.get(post.state))), text));
  button.type = 'button';
  button.addEventListener('click', () => openCard(post));
  const item = el('li', '', button);
  // Not on the camera's own page, and not for posts from before records had camera ids
  if (post.cameraId !== undefined && !(selectedCamera && post.cameraId === selectedCamera)) {
    item.append(Object.assign(el('a', 'cam-link', 'All clips from this camera →'), { href: cameraHash(post), title: `Every clip from ${post.name}` }));
  }
  return item;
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
  $('board').setAttribute('aria-label', `Road conditions: ${message.text}. ${boardPost ? 'Opens the clip.' : 'Shows the next message.'}`);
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
  $('camera').hidden = !selectedCamera;
  $('archive').hidden = !!selectedCamera;
  if (selectedCamera) {
    renderDots(cameraView?.lat != null ? [cameraView.clips[0]] : []);
    renderCamera();
    $('status').textContent = 'The red dot is where this camera sits.';
    return;
  }
  renderDots(all);
  $('grid').replaceChildren(...list.slice(0, shown).map(gridItem));
  $('more').hidden = list.length <= shown;
  $('grid-title').textContent = gridTitle();
  $('status').textContent = statusText(all.length);
  renderDayJumps();
  if ($('board-text').textContent.startsWith('WARMING')) showBoard(false);
}

// The address holds the state and the day, as in #ohio/2026-09-15
const hashFor = (state, day) => [state, day].filter(Boolean).join('/');

function addDays(day, n) {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + n);
  return localDay(date);
}

/** The same date a month earlier, or the month's last day if it has no such date */
function monthBefore(day) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 2, 1, 12);
  date.setDate(Math.min(d, new Date(y, m - 1, 0).getDate()));
  return localDay(date);
}

// Quick jumps next to the date picker, and previous/next while on a day
function renderDayJumps() {
  const today = localDay(new Date());
  const from = selectedDay || today;
  const shortcuts = [['Yesterday', addDays(today, -1)], ['A week ago', addDays(today, -7)],
    ['A month ago', addDays(today, -30)], [selectedDay ? 'Same day last month' : 'This day last month', monthBefore(from)]];
  const seen = new Set();
  const available = shortcuts.filter(([, day]) => day >= FIRST_DAY && day <= today && !seen.has(day) && seen.add(day));
  $('shortcuts').replaceChildren(...available.map(([label, day]) => {
    const button = el('button', '', label);
    button.type = 'button';
    button.title = day;
    button.addEventListener('click', () => go(selectedState, day));
    return button;
  }));
  $('day-step').hidden = !selectedDay;
  $('day-prev').disabled = !selectedDay || addDays(selectedDay, -1) < FIRST_DAY;
  $('day-next').disabled = !selectedDay || addDays(selectedDay, 1) > today;
}

function go(state, day = selectedDay) {
  const hash = hashFor(state, day);
  if (location.hash.slice(1) === hash) route();
  else location.hash = hash;
}

function route() {
  let parts = location.hash.slice(1).split('/');
  const today = localDay(new Date());
  // #ohio/camera/123 is a camera's page
  let camera = '';
  const at = parts.indexOf('camera', 1);
  if (at > 0 && parts[at + 1]) {
    try { camera = decodeURIComponent(parts[at + 1]); } catch { camera = parts[at + 1]; }
    parts = parts.slice(0, at);
  }
  if (!NAME_BY_KEY.has(parts[0])) camera = '';
  const day = camera ? '' : parts.find(p => /^\d{4}-\d\d-\d\d$/.test(p) && p >= FIRST_DAY && p <= today) ?? '';
  const state = parts.find(p => NAME_BY_KEY.has(p)) ?? '';
  const newDay = day !== selectedDay;
  const newState = state !== selectedState;
  const newCamera = camera !== selectedCamera;
  selectedDay = day;
  selectedCamera = camera;
  if (newCamera) {
    cameraView = null;
    cameraStatus = '';
  }
  if (newDay) {
    dayPosts = new Map();
    dayStatus = '';
    $('date').value = day;
    $('live').hidden = !day;
  }
  shown = PAGE_SIZE;
  // A new day alone leaves the map where it is
  if (newState || !newDay) selectState(state);
  if (camera && (newCamera || cameraStatus === 'failed')) loadCamera(state, camera);
  else if (day && (newDay || dayStatus === 'failed')) loadDay(day);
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
  // Show more, and put focus on the first new clip so the button disappearing doesn't strand it
  $('more').addEventListener('click', () => { shown += PAGE_SIZE; render(); $('grid').children[shown - PAGE_SIZE]?.querySelector('button')?.focus({ preventScroll: true }); });
  $('camera-more').addEventListener('click', () => { cameraShown += PAGE_SIZE; render(); $('camera-grid').children[cameraShown - PAGE_SIZE]?.querySelector('button')?.focus({ preventScroll: true }); });
  $('day-prev').addEventListener('click', () => go(selectedState, addDays(selectedDay, -1)));
  $('day-next').addEventListener('click', () => go(selectedState, addDays(selectedDay, 1)));
  $('card-camera').addEventListener('click', closeCard);
  $('close').addEventListener('click', closeCard);
  $('detour').addEventListener('click', () => {
    const choices = [...current().values()].filter(p => p.uri !== activeUri && (!selectedState || p.state === selectedState));
    if (choices.length) openCard(choices[Math.floor(Math.random() * choices.length)]);
  });
  $('board').addEventListener('click', () => { if (boardPost) openCard(boardPost); else showBoard(); });
  // Hold the message while someone is reading it
  // (not at all under reduced motion: the message changes only when it's tapped)
  setInterval(() => { if (!reducedMotion() && !$('board').matches(':hover, :focus-visible')) showBoard(); }, BOARD_MS);
  addEventListener('keydown', event => { if (event.key === 'Escape' && !$('card').hidden) closeCard(); });
  addEventListener('resize', () => { sizeDots(); drawShields(); });
  addEventListener('hashchange', route);
  setupSearch();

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
  await openSharedClip();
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
