// Dead-camera tracking. A camera whose feed is frozen (identical frames), serves a
// placeholder, or whose stream keeps failing wastes runs, so after repeated failures
// it is parked in cron/dead-cameras.json and skipped when bots choose a camera, until
// a retry window passes. Conservative on purpose: one bad run proves nothing (night
// scenes, a flaky upstream), so a camera needs MIN_STRIKES failures since its last
// success, on at least MIN_DAYS different UTC days and MIN_HOURS different hours of
// the day. Any success clears its record.
//
// File: { suspects: {key: {state, id, name, strikes: [{at, reason}]}},
//         dead:     {key: {state, id, name, reason, firstSeen, lastSeen, retryAt}} }
// key = "<state>:<camera id>". Writes are read-modify-write with an atomic rename; two
// bots racing can lose a strike, which is harmless.

const Fs = require('fs');
const Path = require('path');

const DEAD_FILE = Path.join(__dirname, 'cron', 'dead-cameras.json');
const MIN_STRIKES = 4;
const MIN_DAYS = 2;
const MIN_HOURS = 3;
const MAX_STRIKES_KEPT = 12;
const RETRY_MS = 7 * 864e5;
// A suspect untouched this long starts over (stale strikes shouldn't add up with new ones)
const SUSPECT_TTL_MS = 30 * 864e5;

const keyOf = (state, id) => `${state}:${id}`;

function load(file = DEAD_FILE) {
  try {
    const d = JSON.parse(Fs.readFileSync(file, 'utf8'));
    return { suspects: d.suspects || {}, dead: d.dead || {} };
  } catch {
    return { suspects: {}, dead: {} };
  }
}

function save(data, file = DEAD_FILE) {
  Fs.mkdirSync(Path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  Fs.writeFileSync(tmp, JSON.stringify(data));
  Fs.renameSync(tmp, file);
}

/** Do these strikes add up to a dead camera? */
function isConvincing(strikes) {
  if (strikes.length < MIN_STRIKES) return false;
  const days = new Set(strikes.map(s => new Date(s.at).toISOString().slice(0, 10)));
  const hours = new Set(strikes.map(s => new Date(s.at).getUTCHours()));
  return days.size >= MIN_DAYS && hours.size >= MIN_HOURS;
}

function commonReason(strikes) {
  const counts = {};
  for (const s of strikes) counts[s.reason] = (counts[s.reason] || 0) + 1;
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

/** Keys currently parked (retry window not yet over). */
function deadKeys(file = DEAD_FILE, now = Date.now()) {
  const { dead } = load(file);
  return new Set(Object.entries(dead).filter(([, d]) => now < d.retryAt).map(([k]) => k));
}

/** Cameras minus parked ones. Never empties the pool: if all are parked, tries them all. */
function filterDead(state, cameras, file = DEAD_FILE, now = Date.now()) {
  const dead = deadKeys(file, now);
  if (!dead.size) return cameras;
  const alive = cameras.filter(c => !dead.has(keyOf(state, c.id)));
  return alive.length ? alive : cameras;
}

/**
 * A camera failed a run. reason: 'frozen' (identical frames), 'offline' (no usable
 * image or placeholder) or 'stream' (video stream would not capture).
 * @returns {boolean} true if this strike parked the camera
 */
function recordFailure(state, camera, reason, { file = DEAD_FILE, now = Date.now() } = {}) {
  if (!camera || camera.id == null) return false;
  const key = keyOf(state, camera.id);
  const data = load(file);
  const name = camera.name || null;

  // Failing again after the retry window: park it for another window straight away
  const was = data.dead[key];
  if (was) {
    data.dead[key] = { ...was, name: name || was.name, reason, lastSeen: new Date(now).toISOString(), retryAt: now + RETRY_MS };
    save(data, file);
    return now >= was.retryAt;
  }

  let suspect = data.suspects[key];
  if (!suspect || now - Date.parse(suspect.strikes.at(-1)?.at) > SUSPECT_TTL_MS) {
    suspect = { state, id: String(camera.id), name, strikes: [] };
  }
  suspect.name = name || suspect.name;
  suspect.strikes = [...suspect.strikes, { at: new Date(now).toISOString(), reason }].slice(-MAX_STRIKES_KEPT);

  let parked = false;
  if (isConvincing(suspect.strikes)) {
    data.dead[key] = {
      state, id: String(camera.id), name: suspect.name, reason: commonReason(suspect.strikes),
      firstSeen: suspect.strikes[0].at, lastSeen: new Date(now).toISOString(), retryAt: now + RETRY_MS,
    };
    delete data.suspects[key];
    parked = true;
  } else {
    data.suspects[key] = suspect;
  }
  save(data, file);
  return parked;
}

/** A camera worked: forget its strikes and release it if it was parked. */
function recordSuccess(state, camera, { file = DEAD_FILE } = {}) {
  if (!camera || camera.id == null) return;
  const key = keyOf(state, camera.id);
  const data = load(file);
  if (!data.suspects[key] && !data.dead[key]) return; // the common case writes nothing
  delete data.suspects[key];
  delete data.dead[key];
  save(data, file);
}

/** Parked cameras for the status page, newest failure first. */
function activeDead(file = DEAD_FILE, now = Date.now()) {
  return Object.values(load(file).dead)
    .filter(d => now < d.retryAt)
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
    .map(({ state, id, name, reason, firstSeen, lastSeen, retryAt }) => ({
      state, id, name, reason, firstSeen, lastSeen, retryAt: new Date(retryAt).toISOString(),
    }));
}

module.exports = {
  recordFailure, recordSuccess, filterDead, deadKeys, activeDead, isConvincing, load, save,
  DEAD_FILE, MIN_STRIKES, MIN_DAYS, MIN_HOURS, RETRY_MS,
};
