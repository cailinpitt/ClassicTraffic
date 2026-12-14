#!/usr/bin/env node
// Watches NWS alerts and, while a big storm is under way somewhere with a
// camera in it, starts that state's bot on the camera with a note about the
// warning.
//
//   node scripts/storm-watch.js --dry-run             print what would start
//   node scripts/storm-watch.js --only minnesota,iowa
//   node scripts/storm-watch.js --fixture alerts.json read alerts from a file
//   node scripts/storm-watch.js --now 2026-12-14T18:00Z  pretend it's this time

const Path = require('path');
const Fs = require('fs-extra');
const _ = require('lodash');
const { execFileSync } = require('child_process');
const argv = require('minimist')(process.argv.slice(2), { string: ['only', 'fixture', 'now'] });

const { STATE_NAMES } = require('../postText.js');
const { sunAltitude } = require('./sun-times.js');

const ROOT = Path.join(__dirname, '..');
const HISTORY_FILE = Path.join(ROOT, 'cron', 'storm-watch-state.json');
const ZONE_DIR = Path.join(ROOT, 'cron', 'nws-zones');
const USER_AGENT = 'ClassicTraffic storm-watch';
const ALERTS_URL = 'https://api.weather.gov/alerts/active?status=actual&message_type=alert,update';

// In priority order. Short-lived warnings need a camera that records right away.
const EVENTS = {
  'Blizzard Warning':         { emoji: '❄️', tag: 'Blizzard', minRemainingMin: 60 },
  'Hurricane Warning':        { emoji: '🌀', tag: 'Hurricane', minRemainingMin: 60 },
  'Ice Storm Warning':        { emoji: '🧊', tag: 'IceStorm', minRemainingMin: 60 },
  'Snow Squall Warning':      { emoji: '🌨️', tag: 'SnowSquall', minRemainingMin: 20, videoOnly: true },
  'Dust Storm Warning':       { emoji: '💨', tag: 'DustStorm', minRemainingMin: 20, videoOnly: true },
  'Lake Effect Snow Warning': { emoji: '🌨️', tag: 'LakeEffectSnow', minRemainingMin: 60 },
  'Winter Storm Warning':     { emoji: '❄️', tag: 'WinterStorm', minRemainingMin: 60 },
  'Tropical Storm Warning':   { emoji: '🌀', tag: 'TropicalStorm', minRemainingMin: 60 },
  'Flash Flood Warning':      { emoji: '🌊', tag: 'FlashFlood', minRemainingMin: 45 },
  'Dense Fog Advisory':       { emoji: '🌫️', tag: 'Fog', minRemainingMin: 60 },
};

const CAPS = {
  perRun: 3,
  perStatePerDay: 2,
  perDay: 10,
  sameEventHours: 20,
};
const HISTORY_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

// Cameras show nothing in the dark, so the sun must be up now and still up
// when a long image timelapse finishes
const MIN_SUN_ALTITUDE = 5;
const SUN_CHECK_AHEAD_MIN = 60;
// Image states slower than this take hours to make a timelapse
const MAX_IMAGE_DELAY_MS = 5 * 60 * 1000;

const STATE_ABBRS = {
  AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado', CT: 'connecticut',
  DE: 'delaware', FL: 'florida', GA: 'georgia', HI: 'hawaii', ID: 'idaho', IL: 'illinois', IN: 'indiana', IA: 'iowa',
  KS: 'kansas', KY: 'kentucky', LA: 'louisiana', ME: 'maine', MD: 'maryland', MA: 'massachusetts', MI: 'michigan',
  MN: 'minnesota', MS: 'mississippi', MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'newhampshire',
  NJ: 'newjersey', NM: 'newmexico', NY: 'newyork', NC: 'northcarolina', ND: 'northdakota', OH: 'ohio', OK: 'oklahoma',
  OR: 'oregon', PA: 'pennsylvania', RI: 'rhodeisland', SC: 'southcarolina', SD: 'southdakota', TN: 'tennessee',
  TX: 'texas', UT: 'utah', VT: 'vermont', VA: 'virginia', WA: 'washington', WV: 'westvirginia', WI: 'wisconsin',
  WY: 'wyoming',
};

// --- Alerts ----------------------------------------------------------------

// "/O.CON.PAJK.WS.W.0020.000000T0000Z-261215T0000Z/" stays the same across a
// warning's updates and across the separate messages one office sends per area
function parseVtec(alert) {
  const vtec = alert.properties.parameters?.VTEC?.[0];
  const m = vtec && vtec.match(/^\/[OTEX]\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\./);
  return m ? { action: m[1], key: `${m[2]}.${m[3]}.${m[4]}.${m[5]}` } : null;
}

function alertKeys(alert) {
  const p = alert.properties;
  return _.compact([parseVtec(alert)?.key, p.id, ...(p.references || []).map(r => r.identifier)]);
}

function alertStates(alert) {
  return _.uniq((alert.properties.geocode?.UGC || []).map(ugc => STATE_ABBRS[ugc.slice(0, 2)]).filter(Boolean));
}

function alertEnd(alert) {
  const p = alert.properties;
  return new Date(p.ends || p.expires);
}

/** Why an alert can't be used right now, or null if it can. */
function screenAlert(alert, now) {
  const p = alert.properties;
  const config = EVENTS[p.event];
  if (!config) return 'event not covered';
  if (p.status !== 'Actual') return `status ${p.status}`;
  if (!['Alert', 'Update'].includes(p.messageType)) return `message ${p.messageType}`;
  const action = parseVtec(alert)?.action;
  if (['CAN', 'EXP', 'UPG'].includes(action)) return `VTEC ${action}`;
  const onset = new Date(p.onset || p.effective);
  if (onset > now) return `starts ${onset.toISOString()}`;
  const remainingMin = (alertEnd(alert) - now) / 60000;
  if (!(remainingMin >= config.minRemainingMin)) return `ends in ${Math.round(remainingMin)} min`;
  return null;
}

/** Why another post for this state and alert would be too many, or null. */
function checkCaps(history, { state, event, keys }, now) {
  const day = history.filter(h => now - new Date(h.at) < DAY_MS);
  if (history.some(h => h.state === state && h.keys.some(k => keys.includes(k)))) return 'already posted for this alert';
  if (day.length >= CAPS.perDay) return `daily cap of ${CAPS.perDay} reached`;
  if (day.filter(h => h.state === state).length >= CAPS.perStatePerDay) return `state cap of ${CAPS.perStatePerDay} a day reached`;
  if (history.some(h => h.state === state && h.event === event && now - new Date(h.at) < CAPS.sameEventHours * 3600000)) {
    return `${event} posted in the last ${CAPS.sameEventHours}h`;
  }
  return null;
}

function buildNote(alert, timezone, tzAbbrev, now) {
  const { event, ends } = alert.properties;
  const lead = `${EVENTS[event].emoji} ${event} in effect`;
  if (!ends) return lead;
  const end = new Date(ends);
  const sameDay = d => d.toLocaleDateString('en-US', { timeZone: timezone });
  const time = end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone }).replace(':00', '');
  const day = sameDay(end) === sameDay(now) ? '' : `${end.toLocaleDateString('en-US', { weekday: 'short', timeZone: timezone })} `;
  return `${lead} until ${day}${time} ${tzAbbrev}`;
}

// --- Geometry --------------------------------------------------------------

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const inPolygon = (point, [outer, ...holes]) => inRing(point, outer) && !holes.some(h => inRing(point, h));

/** point is [lng, lat], as in GeoJSON */
function pointInGeometry(point, geometry) {
  if (!geometry) return false;
  switch (geometry.type) {
    case 'Polygon': return inPolygon(point, geometry.coordinates);
    case 'MultiPolygon': return geometry.coordinates.some(poly => inPolygon(point, poly));
    case 'GeometryCollection': return geometry.geometries.some(g => pointInGeometry(point, g));
    default: return false;
  }
}

function geometryCenter(geometry) {
  const points = [];
  const walk = g => {
    if (g.type === 'GeometryCollection') return g.geometries.forEach(walk);
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    polys.forEach(poly => points.push(...poly[0]));
  };
  walk(geometry);
  if (points.length === 0) return null;
  const lngs = points.map(p => p[0]);
  const lats = points.map(p => p[1]);
  return [(_.min(lngs) + _.max(lngs)) / 2, (_.min(lats) + _.max(lats)) / 2];
}

function isDaylight(lat, lng, now) {
  return sunAltitude(now, lat, lng) >= MIN_SUN_ALTITUDE
    && sunAltitude(new Date(now.getTime() + SUN_CHECK_AHEAD_MIN * 60000), lat, lng) >= 0;
}

// --- Cameras ---------------------------------------------------------------

/**
 * The best camera inside the area: one picked for its view first, then a
 * video camera, avoiding ones the state posted recently.
 */
function chooseCamera(cameras, { geometry, pickedIds = new Set(), recentIds = [], canUse, now }) {
  const inside = cameras.filter(c => c.latitude && c.longitude
    && pointInGeometry([c.longitude, c.latitude], geometry)
    && canUse(c)
    && isDaylight(c.latitude, c.longitude, now));
  if (inside.length === 0) return null;
  const fresh = inside.filter(c => !recentIds.includes(String(c.id)));
  const pool = fresh.length ? fresh : inside;
  const tiers = [
    pool.filter(c => pickedIds.has(String(c.id))),
    pool.filter(c => c.hasVideo === true),
    pool,
  ];
  return _.sample(tiers.find(t => t.length));
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/geo+json' },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`${url} returned ${res.status}`);
  return res.json();
}

async function zoneGeometry(url) {
  const id = url.split('/').pop();
  const file = Path.join(ZONE_DIR, `${id}.json`);
  try {
    const cached = JSON.parse(Fs.readFileSync(file, 'utf8'));
    if (Date.now() - cached.fetchedAt < 30 * DAY_MS) return cached.geometry;
  } catch {}
  const { geometry } = await fetchJson(url);
  Fs.ensureDirSync(ZONE_DIR);
  Fs.writeFileSync(file, JSON.stringify({ fetchedAt: Date.now(), geometry }));
  return geometry;
}

/** The alert's own polygon, or else the outline of its zones in this state. */
async function areaFor(alert, state) {
  if (alert.geometry) return alert.geometry;
  const abbr = _.findKey(STATE_ABBRS, s => s === state);
  const zones = (alert.properties.affectedZones || []).filter(url => url.split('/').pop().startsWith(abbr));
  const geometries = [];
  for (const url of zones) {
    try {
      const g = await zoneGeometry(url);
      if (g) geometries.push(g);
    } catch (err) {
      console.log(`Zone ${url}: ${err.message}`);
    }
  }
  return geometries.length ? { type: 'GeometryCollection', geometries } : null;
}

// --- State -----------------------------------------------------------------

function loadHistory(now) {
  let history = [];
  try { history = JSON.parse(Fs.readFileSync(HISTORY_FILE, 'utf8')); } catch {}
  return history.filter(h => now - new Date(h.at) < HISTORY_DAYS * DAY_MS);
}

function saveHistory(history) {
  Fs.ensureDirSync(Path.dirname(HISTORY_FILE));
  Fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
}

const shellQuote = s => (/^[\w@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);

function launchCommand(state, cameraId, note, tag) {
  return [`${ROOT}/run-bot.sh`, state, '--lock-key', `${state}-storm`, '--id', cameraId, '--note', note, '--tag', tag]
    .map(shellQuote).join(' ');
}

// --- Main ------------------------------------------------------------------

async function loadAlerts() {
  if (argv.fixture) return JSON.parse(Fs.readFileSync(argv.fixture, 'utf8')).features;
  const events = Object.keys(EVENTS).map(encodeURIComponent).join(',');
  return (await fetchJson(`${ALERTS_URL}&event=${events}`)).features;
}

async function main() {
  const dryRun = !!argv['dry-run'];
  const only = argv.only ? argv.only.split(',') : null;
  const now = argv.now ? new Date(argv.now) : new Date();
  const keys = require('../keys.js');
  const TrafficBot = require('../TrafficBot.js');

  const alerts = await loadAlerts();
  console.log(`${alerts.length} active alert(s) of the covered types`);
  const history = loadHistory(now);
  const priority = event => Object.keys(EVENTS).indexOf(event);
  const sorted = _.sortBy(alerts, a => priority(a.properties.event));

  const camerasByState = {};
  let launched = 0;

  for (const alert of sorted) {
    if (launched >= CAPS.perRun) break;
    const p = alert.properties;
    const label = `${p.event} (${p.areaDesc.slice(0, 60)})`;
    const skip = screenAlert(alert, now);
    if (skip) {
      console.log(`Skip ${label}: ${skip}`);
      continue;
    }

    for (const state of alertStates(alert)) {
      if (launched >= CAPS.perRun) break;
      if (only && !only.includes(state)) continue;
      const tagged = `[${state}] ${label}`;
      const keysForAlert = alertKeys(alert);
      const capped = checkCaps(history, { state, event: p.event, keys: keysForAlert }, now);
      if (capped) {
        console.log(`Skip ${tagged}: ${capped}`);
        continue;
      }
      const stateFile = Path.join(ROOT, 'states', `${state}.js`);
      if (!Fs.existsSync(stateFile) || !keys.accounts[state]) {
        console.log(`Skip ${tagged}: no bot`);
        continue;
      }

      const area = await areaFor(alert, state);
      const center = area && geometryCenter(area);
      if (!center) {
        console.log(`Skip ${tagged}: no area`);
        continue;
      }
      if (!isDaylight(center[1], center[0], now)) {
        console.log(`Skip ${tagged}: dark`);
        continue;
      }

      const BotClass = require(stateFile);
      const bot = new BotClass();
      if (!camerasByState[state]) {
        bot.wantAllCameras = true;
        try {
          camerasByState[state] = await bot.fetchCameras();
        } catch (err) {
          console.log(`Skip ${tagged}: cameras unavailable (${err.message})`);
          camerasByState[state] = [];
        }
      }
      const isVideo = c => (typeof c.hasVideo === 'boolean' ? c.hasVideo : bot.run !== TrafficBot.prototype.run);
      const imagesOk = !bot.is24HourTimelapse && bot.delayBetweenImageFetches <= MAX_IMAGE_DELAY_MS;
      const config = EVENTS[p.event];
      const picks = require('../data/sun-cameras.json')[STATE_NAMES[state]] || [];
      const { matchPicks } = require('../sunMode.js');
      const pickedIds = new Set(matchPicks(state, camerasByState[state], picks).map(m => String(m.camera.id)));

      const camera = chooseCamera(camerasByState[state], {
        geometry: area,
        pickedIds,
        recentIds: bot.getRecentCameraIds(),
        canUse: c => (isVideo(c) ? true : imagesOk && !config.videoOnly),
        now,
      });
      if (!camera) {
        console.log(`Skip ${tagged}: no usable camera in the area`);
        continue;
      }

      const note = buildNote(alert, bot.timezone, bot.tzAbbrev, now);
      const cmd = launchCommand(state, camera.id, note, config.tag);
      if (dryRun) {
        console.log(`Would start ${tagged} on ${camera.id} "${camera.name}"\n  ${cmd}`);
      } else {
        execFileSync('at', ['now'], { input: cmd, stdio: ['pipe', 'inherit', 'inherit'] });
        console.log(`Started ${state} ${p.event} on ${camera.id} "${camera.name}"`);
      }
      history.push({ at: now.toISOString(), state, event: p.event, keys: keysForAlert, cameraId: String(camera.id) });
      launched++;
    }
  }

  if (!dryRun) saveHistory(history);
  console.log(`${dryRun ? 'Would start' : 'Started'} ${launched} storm post(s)`);
}

if (require.main === module) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = {
  EVENTS, CAPS, parseVtec, alertKeys, alertStates, screenAlert, checkCaps, buildNote,
  pointInGeometry, geometryCenter, isDaylight, chooseCamera, launchCommand,
};
