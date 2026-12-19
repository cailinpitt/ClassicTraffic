'use strict';
// Pure logic for the daily guess: which clips make today's puzzle, and scoring.
// Works in the browser (window.GuessLogic) and under node --test.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./states.js'), require('./sun.js'));
  else root.GuessLogic = factory(root.States, root.Sun);
})(typeof self !== 'undefined' ? self : this, function (States, Sun) {
  const ROUNDS = 5;
  const LAUNCH = '2026-12-19';
  const MIN_SUN = 8;

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  function rng(seed) {
    return function () {
      seed = (seed + 0x6D2B79F5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const middle = r => {
    const start = Date.parse(r.startTime || r.postedAt);
    const end = Date.parse(r.endTime || r.postedAt);
    return new Date((start + end) / 2);
  };

  function usable(r) {
    return States.NAME_BY_KEY.has(r.state) && r.lat != null && r.lng != null && r.playlist
      && !String(r.cameraId || '').startsWith('faa-') && !/🛣/u.test(r.name || '') && Sun.altitude(middle(r), r.lat, r.lng) >= MIN_SUN;
  }

  /** Today's clips: the same five for everyone on `day`, each from a different state. */
  function choosePuzzle(records, day) {
    const pool = records.filter(usable).sort((a, b) => a.uri.localeCompare(b.uri));
    const random = rng(hash(`classictraffic:${day}`));
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const seen = new Set();
    const picks = [];
    for (const r of pool) {
      if (seen.has(r.state)) continue;
      seen.add(r.state);
      picks.push(r);
      if (picks.length === ROUNDS) break;
    }
    return picks;
  }

  function miles(a, b) {
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
      + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
    return 3959 * 2 * Math.asin(Math.sqrt(h));
  }

  /** {miles, points, mark} for a guess {lat, lng, state} at a clip. */
  function score(guess, clip) {
    const d = miles(guess, clip);
    const right = guess.state === clip.state;
    let points = Math.round(1000 * Math.exp(-d / 600));
    if (right) points = Math.max(points, 800);
    const mark = right ? '🟩' : d < 300 ? '🟨' : d < 800 ? '🟧' : '🟥';
    return { miles: Math.round(d), points, mark };
  }

  function puzzleNumber(day) {
    return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${LAUNCH}T00:00:00Z`)) / 864e5) + 1;
  }

  function shareText(day, results) {
    const total = results.reduce((n, r) => n + r.points, 0);
    return `Classic Traffic daily guess #${puzzleNumber(day)}: ${total.toLocaleString('en-US')}/${(ROUNDS * 1000).toLocaleString('en-US')}\n${results.map(r => r.mark).join('')}\nhttps://classictraffic.fyi/guess.html`;
  }

  return { ROUNDS, choosePuzzle, score, miles, puzzleNumber, shareText, usable };
});
