'use strict';

// TV mode: a muted, controls-free shuffle of clips. Pure logic is in tv-queue.js.
(() => {
  const DATA_URL = 'https://data.classictraffic.fyi';
  const CLIP_MS = 17000;
  const REFRESH_MS = 10 * 60 * 1000;
  const RETRY_MS = 60 * 1000;
  const SLOW_MS = 12000;         // give up on a stream that hasn't started by then
  const DIM_AFTER_MS = 6000;
  const UI_HIDE_MS = 4000;
  const FADE_MS = 900;
  const { parseFilter, buildPool, createShuffler, weatherLine, ago, NAME_BY_KEY, CODE_BY_KEY } = window.TvQueue;

  const $ = id => document.getElementById(id);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(location.search);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get('day') || '') ? params.get('day') : '';
  let filter = parseFilter(location.hash);

  const slots = [0, 1].map(i => ({ video: $(`v${i}`), hls: null, rec: null, state: 'idle', timer: 0 }));
  const shuffler = createShuffler();
  let pool = [];
  let current = -1;            // index of the live slot
  let next = null;             // record queued in the other slot
  let history = [];            // records played, for the back arrow
  let paused = reduced;        // with reduced motion, wait for Play instead of autoplaying
  let overlayOn = true;
  let advanceTimer = 0;
  let remaining = CLIP_MS;
  let advanceAt = 0;
  let dimTimer = 0;
  let uiTimer = 0;
  let wakeLock = null;
  let started = false;

  // ── Data ──────────────────────────────────────────────────────────────────

  const utcDay = date => date.toISOString().slice(0, 10);

  async function getJson(path) {
    try {
      const res = await fetch(`${DATA_URL}/${path}`, { cache: 'no-cache' });
      return res.ok ? await res.json() : null;
    } catch (err) {
      console.error(path, err);
      return null;
    }
  }

  const dayBack = n => utcDay(new Date(Date.now() - n * 864e5));

  async function loadRecords() {
    if (day) return [(await getJson(`days/${day}.json`))?.posts || []];
    const lists = [(await getJson('latest.json'))?.posts || []];
    let found = buildPool(lists, filter).length;
    // latest.json covers a few hours; fall back to whole days when it's thin
    for (let n = 0; n <= 7 && found < 12; n++) {
      lists.push((await getJson(`days/${dayBack(n)}.json`))?.posts || []);
      found = buildPool(lists, filter).length;
    }
    return lists;
  }

  async function refresh() {
    const fresh = buildPool(await loadRecords(), filter);
    if (fresh.length) pool = fresh;
    if (!started && pool.length) start();
    else if (!pool.length && !started) showEmpty();
  }

  // ── Playback ──────────────────────────────────────────────────────────────

  function release(slot) {
    clearTimeout(slot.timer);
    slot.hls?.destroy();
    slot.hls = null;
    slot.video.pause();
    slot.video.removeAttribute('src');
    slot.video.load();
    slot.rec = null;
    slot.state = 'idle';
  }

  /** Start loading a clip in a slot, paused and invisible */
  function prepare(slot, rec) {
    release(slot);
    slot.rec = rec;
    slot.state = 'loading';
    const { video } = slot;
    video.poster = rec.thumb || '';
    const ok = () => { if (slot.rec === rec && slot.state === 'loading') { slot.state = 'ready'; clearTimeout(slot.timer); } };
    const fail = () => { if (slot.rec === rec) { slot.state = 'failed'; clearTimeout(slot.timer); if (slot === slots[current]) advance(); } };
    video.onloadeddata = ok;
    video.oncanplay = ok;
    video.onerror = fail;
    // hls.js first: Chrome claims native HLS support but doesn't always play it
    if (window.Hls?.isSupported()) {
      const hls = new Hls({ maxBufferLength: 8, startLevel: -1 });
      slot.hls = hls;
      hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) fail(); });
      hls.loadSource(rec.playlist);
      hls.attachMedia(video);
    } else {
      video.src = rec.playlist;
    }
    slot.timer = setTimeout(fail, SLOW_MS);
  }

  function pick() {
    for (let tries = 0; tries < 8; tries++) {
      const rec = shuffler.next(pool);
      if (rec && !(slots[current]?.rec && rec.uri === slots[current].rec.uri && pool.length > 1)) return rec;
    }
    return shuffler.next(pool);
  }

  function queueNext(spare) {
    next = pick();
    if (next) prepare(spare, next);
  }

  function start() {
    started = true;
    $('empty').hidden = true;
    const first = pick();
    if (!first) return showEmpty();
    current = 0;
    prepare(slots[0], first);
    // Show as soon as the first clip can play, or skip it
    const wait = setInterval(() => {
      const slot = slots[0];
      if (slot.state === 'ready') { clearInterval(wait); show(0, first); }
      else if (slot.state === 'failed') { clearInterval(wait); started = false; current = -1; advance(true); }
    }, 150);
  }

  /** Make a prepared slot the live one */
  function show(index, rec, remember = true) {
    const slot = slots[index];
    const old = slots[current];
    current = index;
    if (remember) history.push(rec);
    if (history.length > 50) history.shift();
    started = true;
    if (!paused) slot.video.play().catch(() => {});
    slot.video.classList.add('live');
    if (old && old !== slot) {
      old.video.classList.remove('live');
      setTimeout(() => { if (slots[current] !== old) release(old); }, reduced ? 0 : FADE_MS + 100);
    }
    setOverlay(rec);
    window.TvRadio?.scene(rec);
    slots.forEach(s => {
      if (s === slot) {
        s.video.removeAttribute('aria-hidden');
        s.video.setAttribute('aria-label', `Traffic camera clip: ${rec.name || 'traffic camera'}, ${NAME_BY_KEY.get(rec.state) || ''}`);
      } else s.video.setAttribute('aria-hidden', 'true');
    });
    if (paused) showUi();
    remaining = CLIP_MS;
    schedule();
    queueNext(slots[1 - index]);
  }

  function schedule() {
    clearTimeout(advanceTimer);
    if (paused) return;
    advanceAt = Date.now() + remaining;
    advanceTimer = setTimeout(() => advance(), remaining);
  }

  function advance(force) {
    if (!pool.length) return showEmpty();
    const spare = slots[1 - current] || slots[0];
    // Skip a queued clip whose stream failed or hasn't started
    let tries = 0;
    while (current >= 0 && spare.state !== 'ready' && tries++ < 4) {
      if (spare.state === 'loading' && tries === 1 && !force) {
        // Give it a moment before giving up on it
        setTimeout(() => advance(true), 1500);
        return;
      }
      queueNext(spare);
      if (spare.state === 'ready') break;
      if (tries >= 4) { setTimeout(() => advance(true), 2000); return; }
      return setTimeout(() => advance(true), 2500);
    }
    if (current < 0) { current = 1; }
    const index = slots.indexOf(spare);
    show(index, spare.rec);
  }

  function back() {
    if (history.length < 2) return;
    history.pop();
    const rec = history.pop();
    const spare = slots[1 - current];
    prepare(spare, rec);
    const wait = setInterval(() => {
      if (spare.state === 'ready') { clearInterval(wait); show(slots.indexOf(spare), rec); }
      else if (spare.state === 'failed') { clearInterval(wait); advance(true); }
    }, 100);
  }

  function setPaused(value) {
    paused = value;
    const slot = slots[current];
    if (paused) {
      remaining = Math.max(1000, advanceAt - Date.now());
      clearTimeout(advanceTimer);
      slot?.video.pause();
    } else {
      slot?.video.play().catch(() => {});
      schedule();
    }
    window.TvRadio?.pause(paused);
    $('pause').innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
    $('pause').setAttribute('aria-label', paused ? 'Play' : 'Pause');
  }
  if (paused) { $('pause').innerHTML = '&#9654;'; $('pause').setAttribute('aria-label', 'Play'); }

  // ── Overlay ───────────────────────────────────────────────────────────────

  function setOverlay(rec) {
    const box = $('overlay');
    const fill = () => {
      $('shield').textContent = CODE_BY_KEY.get(rec.state) || '';
      $('cam-name').textContent = (rec.name || (rec.text || '').split('\n')[0] || 'Traffic camera');
      $('cam-meta').textContent = `${NAME_BY_KEY.get(rec.state) || ''} · ${ago(new Date(rec.postedAt))}`;
      const weather = weatherLine(rec);
      $('cam-weather').textContent = weather;
      $('cam-weather').hidden = !weather;
      box.hidden = false;
      box.classList.remove('fading', 'dim');
      clearTimeout(dimTimer);
      dimTimer = setTimeout(() => box.classList.add('dim'), DIM_AFTER_MS);
    };
    if (box.hidden || reduced) return fill();
    box.classList.add('fading');
    setTimeout(fill, FADE_MS / 2);
  }

  function showEmpty(title = 'Road work ahead', text) {
    $('empty-title').textContent = title;
    const where = day ? ` on ${day}` : filter.state ? ` in ${NAME_BY_KEY.get(filter.state)}` : filter.event ? ` at ${filter.event}` : filter.storm ? ' in the storms' : '';
    $('empty-text').textContent = text || `No clips to show${where} right now. Trying again soon.`;
    $('empty').hidden = false;
    $('overlay').hidden = true;
    started = false;
  }

  // ── Controls ──────────────────────────────────────────────────────────────

  function showUi() {
    document.body.classList.add('show-ui');
    $('controls').hidden = false;
    $('overlay').classList.remove('dim');
    clearTimeout(uiTimer);
    uiTimer = setTimeout(hideUi, UI_HIDE_MS);
  }
  function hideUi() {
    // Keep the buttons while one has keyboard focus
    if ($('controls').contains(document.activeElement)) { clearTimeout(uiTimer); uiTimer = setTimeout(hideUi, UI_HIDE_MS); return; }
    document.body.classList.remove('show-ui');
    $('controls').hidden = true;
    clearTimeout(dimTimer);
    dimTimer = setTimeout(() => $('overlay').classList.add('dim'), 1000);
  }
  const toggleUi = () => ($('controls').hidden ? showUi() : hideUi());

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }
  function toggleSign() {
    overlayOn = !overlayOn;
    $('overlay').classList.toggle('off', !overlayOn);
  }

  const skip = () => { clearTimeout(advanceTimer); advance(true); };

  // ── Sound ─────────────────────────────────────────────────────────────────

  const SOUND_LABELS = { off: 'Sound: off', radio: 'Sound: radio', weather: 'Sound: weather' };
  let soundWanted = window.TvRadio?.saved() || 'off';
  const toggleSound = () => { soundWanted = null; window.TvRadio?.cycle(); };
  window.TvRadio?.onChange((mode, label) => {
    $('sound').textContent = SOUND_LABELS[mode];
    $('sound').setAttribute('aria-label', `${SOUND_LABELS[mode]} (M)`);
    $('now-playing').textContent = label ? `♪ ${label}` : '';
    $('now-playing').hidden = !label;
  });
  // Browsers only allow sound after a click or key press, so a saved choice waits for one
  const resumeSound = e => {
    const choosing = e.target.closest?.('#sound') || e.key?.toLowerCase() === 'm';
    if (!choosing && soundWanted && soundWanted !== 'off') window.TvRadio?.setMode(soundWanted);
    soundWanted = null;
    document.removeEventListener('pointerdown', resumeSound, true);
    document.removeEventListener('keydown', resumeSound, true);
  };
  document.addEventListener('pointerdown', resumeSound, true);
  document.addEventListener('keydown', resumeSound, true);

  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase();
    // On a focused button or link, Space and Enter work it; the arrows still skip
    if (e.target.closest?.('button, a') && (key === ' ' || key === 'enter')) { showUi(); return; }
    if (key === 'tab') { showUi(); return; }
    if (key === ' ') setPaused(!paused);
    else if (key === 'arrowright') skip();
    else if (key === 'arrowleft') back();
    else if (key === 'f') toggleFullscreen();
    else if (key === 's' || key === 'i') toggleSign();
    else if (key === 'm') { toggleSound(); showUi(); }
    else return;
    e.preventDefault();
  });

  $('prev').onclick = () => { back(); showUi(); };
  $('next').onclick = () => { skip(); showUi(); };
  $('pause').onclick = () => { setPaused(!paused); showUi(); };
  $('info').onclick = () => { toggleSign(); showUi(); };
  $('full').onclick = () => { toggleFullscreen(); showUi(); };
  $('sound').onclick = () => { toggleSound(); showUi(); };
  $('controls').addEventListener('click', e => e.stopPropagation());
  document.body.addEventListener('click', toggleUi);
  document.body.addEventListener('mousemove', () => { if (!$('controls').hidden) showUi(); });

  // Swipe left or right on a touch screen
  let touchX = null;
  document.addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, { passive: true });
  document.addEventListener('touchend', e => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 70) { dx < 0 ? skip() : back(); }
  }, { passive: true });

  window.addEventListener('hashchange', () => {
    filter = parseFilter(location.hash);
    shuffler.reset();
    pool = [];
    started = false;
    for (const slot of slots) release(slot);
    current = -1;
    history = [];
    refresh();
  });

  // ── Wake lock ─────────────────────────────────────────────────────────────

  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed; fine */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

  // ── Go ────────────────────────────────────────────────────────────────────

  keepAwake();
  refresh().then(() => { if (!started && !pool.length) showEmpty(); });
  if (!day) setInterval(refresh, REFRESH_MS);
  // Retry while there's nothing to show
  setInterval(() => { if (!started && !pool.length) refresh(); }, RETRY_MS);
})();
