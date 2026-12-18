// Is a bot posting as often as it normally does? Bots differ a lot: video bots post
// about every 30 minutes, but image bots (North Dakota, Alabama, Montana...) spend
// hours collecting frames, and the run lock skips later cron firings meanwhile.
// So "late" is judged against each bot's own history, not one flat threshold.
//
// typical gap  = median gap between the bot's last MAX_GAPS posts (the median ignores
//                the odd overnight pause or outage)
// stale after  = max(1 hour, 2.5 x typical gap). 2.5 means two whole runs in a row
//                missed (one run is just jitter) plus slack for runs that vary in length.
// amber / red  = past that point / past twice that point.
// Too little history (fewer than MIN_GAPS gaps): assume a slow bot, stale after 3 hours.

const MIN_STALE_MS = 60 * 60 * 1000;
const FACTOR = 2.5;
const MAX_GAPS = 12;
const MIN_GAPS = 3;
const UNKNOWN_STALE_MS = 3 * 60 * 60 * 1000;

const toMs = t => (typeof t === 'number' ? t : Date.parse(t));

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Median gap (ms) between the last MAX_GAPS posts, or null with too little history. */
function typicalGapMs(times) {
  const sorted = times.map(toMs).filter(Number.isFinite).sort((a, b) => a - b);
  const gaps = [];
  for (let i = Math.max(1, sorted.length - MAX_GAPS); i < sorted.length; i++) gaps.push(sorted[i] - sorted[i - 1]);
  return gaps.length >= MIN_GAPS ? median(gaps) : null;
}

function staleAfterMs(typicalMs) {
  return typicalMs == null ? UNKNOWN_STALE_MS : Math.max(MIN_STALE_MS, FACTOR * typicalMs);
}

/**
 * times: when the bot posted (ISO strings or ms), any order.
 * Returns {status: ok|late|down|unknown, lastPostMs, typicalGapMs, staleAfterMs, sinceMs}
 */
function assessBot(times, now = Date.now()) {
  const ms = times.map(toMs).filter(Number.isFinite);
  const typical = typicalGapMs(ms);
  const limit = staleAfterMs(typical);
  if (!ms.length) return { status: 'unknown', lastPostMs: null, typicalGapMs: null, staleAfterMs: limit, sinceMs: null };
  const lastPostMs = Math.max(...ms);
  const sinceMs = now - lastPostMs;
  const status = sinceMs <= limit ? 'ok' : sinceMs <= 2 * limit ? 'late' : 'down';
  return { status, lastPostMs, typicalGapMs: typical, staleAfterMs: limit, sinceMs };
}

/** Human duration: "35m", "4h 10m", "2d 3h". */
function formatDuration(ms) {
  if (ms == null) return '?';
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h${mins % 60 ? ` ${mins % 60}m` : ''}`;
  return `${Math.floor(hours / 24)}d${hours % 24 ? ` ${hours % 24}h` : ''}`;
}

// A bot can look healthy (it posted an hour ago) yet have had whole days with nothing:
// that's what a silent 12-day outage looks like once it is fixed. Count UTC days in the
// last ZERO_DAY_WINDOW complete days (today is still in progress, so it is skipped) with
// no post; ZERO_DAY_WARN or more earns a warning.
const ZERO_DAY_WINDOW = 14;
const ZERO_DAY_WARN = 2;

/** UTC dates (YYYY-MM-DD) among the last `window` complete days that have no post. */
function zeroPostDays(times, now = Date.now(), window = ZERO_DAY_WINDOW) {
  const seen = new Set(times.map(toMs).filter(Number.isFinite).map(ms => new Date(ms).toISOString().slice(0, 10)));
  const zero = [];
  for (let i = window; i >= 1; i--) {
    const day = new Date(now - i * 864e5).toISOString().slice(0, 10);
    if (!seen.has(day)) zero.push(day);
  }
  return zero;
}

module.exports = { zeroPostDays, ZERO_DAY_WINDOW, ZERO_DAY_WARN, assessBot, typicalGapMs, staleAfterMs, formatDuration, MIN_STALE_MS, FACTOR, MAX_GAPS, MIN_GAPS, UNKNOWN_STALE_MS };
