'use strict';
// Pure logic for TV mode: filters, merging record lists, and a shuffle that
// doesn't repeat a clip until all have played or a state twice in a row.
// Works in the browser (window.TvQueue) and under node --test.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./states.js'));
  else root.TvQueue = factory(root.States);
})(typeof self !== 'undefined' ? self : this, function (States) {
  const { STATES, NAME_BY_KEY, CODE_BY_KEY } = States;

  const STORM = /thunder|storm|tornado|hail|squall/i;

  /** '#ohio' -> {state:'ohio'}, '#sunset' -> {event:'sunset'}, '#storm' -> {storm:true}; anything else -> {} */
  function parseFilter(hash) {
    const word = String(hash || '').replace(/^#\/?/, '').trim().toLowerCase().replace(/[-_ ]/g, '');
    if (NAME_BY_KEY.has(word)) return { state: word };
    if (word === 'sunset' || word === 'sunrise') return { event: word };
    if (word === 'storm' || word === 'storms') return { storm: true };
    return {};
  }

  const hasTag = (record, name) => (record.tags || []).some(t => String(t).toLowerCase() === name);

  function isStorm(record) {
    return hasTag(record, 'storm') || hasTag(record, 'storms') ||
      STORM.test(record.weatherStart?.description || '') || STORM.test(record.weatherEnd?.description || '');
  }

  function matches(record, filter = {}) {
    if (filter.state && record.state !== filter.state) return false;
    if (filter.event && record.sunEvent !== filter.event && !hasTag(record, filter.event)) return false;
    if (filter.storm && !isStorm(record)) return false;
    return true;
  }

  /** Playable records only, de-duplicated by uri, newest data winning, filtered */
  function buildPool(lists, filter = {}) {
    const byUri = new Map();
    for (const list of lists) {
      for (const r of list || []) {
        if (r && r.uri && r.playlist && NAME_BY_KEY.has(r.state)) byUri.set(r.uri, r);
      }
    }
    return [...byUri.values()].filter(r => matches(r, filter));
  }

  /** One-line weather such as "34°F, Light snow" or "34→38°F, Cloudy" */
  function weatherLine(record) {
    const a = record.weatherStart;
    const b = record.weatherEnd;
    const num = w => (w && typeof w.tempF === 'number' ? Math.round(w.tempF) : null);
    if (num(a) !== null || num(b) !== null) {
      const first = num(a) ?? num(b);
      const last = num(b) ?? first;
      const temp = first === last ? `${first}°F` : `${first}→${last}°F`;
      const sky = (b || a).description;
      return sky ? `${temp}, ${sky}` : temp;
    }
    const match = /(-?\d+)(?:→(-?\d+))?°F, ([^\n]+)/.exec(record.text || '');
    return match ? match[0] : '';
  }

  function ago(date, now = Date.now()) {
    const minutes = Math.max(0, Math.round((now - date) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 48 * 60) return `${Math.round(minutes / 60)} hr ago`;
    return `${Math.round(minutes / 1440)} days ago`;
  }

  /**
   * A shuffler over a pool that can change between calls. next() never returns
   * a clip again until every clip in the pool has played, and avoids the same
   * state as the previous clip whenever another state is available.
   */
  function createShuffler(rng = Math.random) {
    const played = new Set();
    let lastState = null;
    return {
      next(pool) {
        if (!pool.length) return null;
        let fresh = pool.filter(r => !played.has(r.uri));
        if (!fresh.length) {
          played.clear();
          fresh = pool;
        }
        const other = fresh.filter(r => r.state !== lastState);
        // If only the last state is left unplayed, prefer a new round of other states
        const options = other.length ? other : (pool.some(r => r.state !== lastState) ? pool.filter(r => r.state !== lastState) : fresh);
        const pick = options[Math.floor(rng() * options.length) % options.length];
        played.add(pick.uri);
        lastState = pick.state;
        return pick;
      },
      markPlayed(record) { played.add(record.uri); lastState = record.state; },
      reset() { played.clear(); lastState = null; },
    };
  }

  return { STATES, NAME_BY_KEY, CODE_BY_KEY, parseFilter, matches, isStorm, buildPool, weatherLine, ago, createShuffler };
});
