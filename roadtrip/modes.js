'use strict';

// Pure selection logic for road trip modes and highways.

const WEST_COAST = new Set(['california', 'oregon', 'washington']);
const EAST_COAST = new Set(['maine', 'newhampshire', 'massachusetts', 'rhodeisland', 'connecticut', 'newyork',
  'newjersey', 'delaware', 'maryland', 'virginia', 'northcarolina', 'southcarolina', 'georgia', 'florida']);
const GULF_COAST = new Set(['texas', 'louisiana', 'mississippi', 'alabama', 'florida']);

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_AUTO_MS = 7 * DAY_MS;

/** Highways whose two end states are on opposite coasts (Pacific vs Atlantic/Gulf). */
function coastToCoastHighways(highways) {
  return Object.keys(highways).filter(name => {
    const states = highways[name].states || [];
    if (states.length < 4) return false;
    const [first, last] = [states[0], states[states.length - 1]];
    const eastern = s => EAST_COAST.has(s) || GULF_COAST.has(s);
    return (WEST_COAST.has(first) && eastern(last)) || (WEST_COAST.has(last) && eastern(first));
  });
}

const toTs = iso => (iso ? new Date(iso).getTime() : 0);
const lastTouched = (state, h) => Math.max(toTs(state?.lastRunAt?.[h]), toTs(state?.lastAttemptAt?.[h]));

/** The stalest of `names` (oldest run or attempt, or never run). */
function stalest(names, state) {
  let best = null;
  let bestTs = Infinity;
  for (const h of names) {
    const ts = lastTouched(state, h);
    if (ts < bestTs) { bestTs = ts; best = h; }
  }
  return best;
}

/** Longest highways not attempted in the last week, falling back to the stalest overall. */
function pickAutoHighway(highways, state, now = Date.now()) {
  const names = Object.keys(highways);
  const byMiles = [...names].sort((a, b) => (highways[b].miles || 0) - (highways[a].miles || 0));
  const fresh = byMiles.find(h => now - lastTouched(state, h) >= RECENT_AUTO_MS && (highways[h].states || []).length >= 5);
  return fresh || stalest(names, state);
}

/**
 * @param {object} argv parsed CLI flags
 * @param {{key: string}|null} holiday the active holiday window, if any
 * @returns {'thread'|'stitched'|'coast'}
 */
function resolveMode(argv, holiday = null) {
  const mode = argv.mode;
  if (mode !== undefined && mode !== true && !['thread', 'stitched', 'coast'].includes(String(mode))) {
    throw new Error(`Unknown --mode "${mode}". Use thread, stitched or coast.`);
  }
  if (mode === 'coast' || mode === 'stitched' || mode === 'thread') return mode;
  if (argv.auto && holiday) return 'stitched';
  return 'thread';
}

/**
 * Choose the highway for a run. An explicit --highway always wins.
 * @returns {string|null}
 */
function chooseHighway({ argv, mode, highways, state, holiday, now }) {
  if (argv.highway) return String(argv.highway);
  if (mode === 'coast') {
    const candidates = coastToCoastHighways(highways);
    const interstates = candidates.filter(h => h.startsWith('I-'));
    return stalest(interstates.length ? interstates : candidates.length ? candidates : Object.keys(highways), state);
  }
  if (argv.auto && holiday) return pickAutoHighway(highways, state, now);
  return stalest(Object.keys(highways), state);
}

module.exports = { coastToCoastHighways, pickAutoHighway, resolveMode, chooseHighway, stalest };
