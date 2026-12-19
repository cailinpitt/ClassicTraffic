'use strict';
// Classic Traffic radio for TV mode: generated music (electric piano, bass, brushes)
// and weather sounds that follow the clip on screen. Everything is synthesized here,
// so there is nothing to license. Drop CC0 tracks in audio/ with an audio/tracks.json
// ([{file, title, artist}]) to play those instead of the generated music.
(function (root) {
  const MODES = ['off', 'radio', 'weather'];
  const LOOKAHEAD_S = 0.15;
  const TICK_MS = 30;

  // Each segment: key root (MIDI), tempo, and a progression of chords as semitone offsets from the root
  const SEGMENTS = [
    { name: 'Late Shift', root: 50, bpm: 70, chords: [[2, 5, 9, 12, 16], [7, 11, 14, 17, 21], [0, 4, 7, 11, 14], [9, 12, 16, 19, 23]] },
    { name: 'Overpass', root: 53, bpm: 76, chords: [[0, 4, 7, 11, 14], [5, 9, 12, 16, 19], [4, 7, 11, 14, 17], [9, 12, 16, 19, 21]] },
    { name: 'Mile Marker', root: 48, bpm: 66, chords: [[9, 12, 16, 19, 23], [2, 5, 9, 12, 16], [7, 11, 14, 17, 21], [0, 4, 7, 11, 14]] },
    { name: 'Exit Only', root: 51, bpm: 72, chords: [[0, 3, 7, 10, 14], [5, 8, 12, 15, 19], [10, 14, 17, 21, 24], [3, 7, 10, 14, 17]] },
  ];
  const BARS_PER_SEGMENT = 16;
  const PENTATONIC = [0, 2, 4, 7, 9, 12, 14, 16];

  const hz = midi => 440 * Math.pow(2, (midi - 69) / 12);

  let ctx = null;
  let master, musicBus, ambBus, noiseBuf, tickTimer = 0;
  let mode = 'off';
  let segment = 0, bar = 0, step = 0, nextTime = 0;
  let night = false;
  let amb = null;
  let sceneTarget = { hum: 0.5, rain: 0, wind: 0, cars: 0.6, thunder: 0, drops: 0 };
  let tracks = null, trackEl = null, trackIndex = 0;
  const listeners = [];

  function makeNoise() {
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b = 0.97 * b + 0.03 * white;
      data[i] = white * 0.5 + b * 2;
    }
    return buf;
  }

  function noiseSource() {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    src.loopStart = Math.random();
    return src;
  }

  function setup() {
    ctx = new (root.AudioContext || root.webkitAudioContext)();
    noiseBuf = makeNoise();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 3;
    master = ctx.createGain();
    master.gain.value = 1.1;
    master.connect(comp).connect(ctx.destination);
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 5200;
    musicBus = ctx.createGain();
    musicBus.gain.value = 0;
    musicBus.connect(tone).connect(master);
    musicBus.tone = tone;
    ambBus = ctx.createGain();
    ambBus.gain.value = 0;
    ambBus.connect(master);
    setupAmbience();
  }

  // ── Music ───────────────────────────────────────────────────────────────

  function epiano(midi, time, length, velocity) {
    const f = hz(midi);
    const carrier = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const amp = ctx.createGain();
    carrier.frequency.value = f;
    mod.frequency.value = f * 2;
    modGain.gain.setValueAtTime(f * 1.6 * velocity, time);
    modGain.gain.exponentialRampToValueAtTime(f * 0.08, time + 0.6);
    mod.connect(modGain).connect(carrier.frequency);
    amp.gain.setValueAtTime(0.0001, time);
    amp.gain.exponentialRampToValueAtTime(0.09 * velocity, time + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.03 * velocity, time + 0.5);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + length);
    carrier.connect(amp).connect(musicBus);
    carrier.start(time); mod.start(time);
    carrier.stop(time + length + 0.05); mod.stop(time + length + 0.05);
  }

  function bass(midi, time, length) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    osc.type = 'triangle';
    osc.frequency.value = hz(midi);
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    amp.gain.setValueAtTime(0.0001, time);
    amp.gain.exponentialRampToValueAtTime(0.22, time + 0.02);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + length);
    osc.connect(lp).connect(amp).connect(musicBus);
    osc.start(time);
    osc.stop(time + length + 0.05);
  }

  function kick(time) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.frequency.setValueAtTime(110, time);
    osc.frequency.exponentialRampToValueAtTime(45, time + 0.12);
    amp.gain.setValueAtTime(0.35, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.25);
    osc.connect(amp).connect(musicBus);
    osc.start(time);
    osc.stop(time + 0.3);
  }

  function brush(time, level, length = 0.09) {
    const src = noiseSource();
    const hp = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    hp.type = 'bandpass';
    hp.frequency.value = 6000;
    hp.Q.value = 0.6;
    amp.gain.setValueAtTime(level, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + length);
    src.connect(hp).connect(amp).connect(musicBus);
    src.start(time);
    src.stop(time + length + 0.02);
  }

  function crackle(time) {
    const src = noiseSource();
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.04 * Math.random(), time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.008);
    src.connect(amp).connect(musicBus);
    src.start(time);
    src.stop(time + 0.02);
  }

  // One eighth note at a time, with a lazy swing
  function scheduleStep(time) {
    const seg = SEGMENTS[segment];
    const eighth = 30 / (seg.bpm * (night ? 0.94 : 1));
    const chord = seg.chords[bar % seg.chords.length];
    const root = seg.root;
    const beat = step / 2;
    if (step === 0) chord.slice(1).forEach((n, i) => epiano(root + n, time + i * 0.012, eighth * 7, 0.7));
    if (step === 5 && Math.random() < 0.5) chord.slice(1, 4).forEach(n => epiano(root + n + 12, time, eighth * 2, 0.35));
    if (step === 0) bass(root + chord[0] - 12, time, eighth * 3.5);
    if (step === 4) bass(root + chord[0] - 12 + (Math.random() < 0.5 ? 7 : 12), time, eighth * 3);
    if (step === 0 || (step === 4 && Math.random() < 0.3)) kick(time);
    if (step === 2 || step === 6) brush(time, 0.07, 0.18);
    if (step % 2 === 1) brush(time, 0.02);
    if (Math.random() < (night ? 0.12 : 0.2) && beat >= 1) {
      const note = root + 12 + PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)];
      epiano(note, time, eighth * 3, 0.45);
    }
    if (Math.random() < 0.6) crackle(time + Math.random() * eighth);
    step = (step + 1) % 8;
    if (step === 0) {
      bar++;
      if (bar >= BARS_PER_SEGMENT) {
        bar = 0;
        segment = (segment + 1) % SEGMENTS.length;
        emit();
      }
    }
    return step % 2 === 1 ? eighth * 1.16 : eighth * 0.84;
  }

  function tick() {
    if (!ctx) return;
    if (mode === 'radio' && !tracks) {
      while (nextTime < ctx.currentTime + LOOKAHEAD_S) nextTime += scheduleStep(nextTime);
    } else {
      nextTime = ctx.currentTime + 0.05;
    }
    tickAmbience();
  }

  // ── Optional CC0 tracks ─────────────────────────────────────────────────

  async function loadTracks() {
    try {
      const res = await fetch('audio/tracks.json');
      if (!res.ok) return null;
      const list = (await res.json()).filter(t => t && t.file);
      return list.length ? list : null;
    } catch { return null; }
  }

  function playTrack() {
    if (!tracks) return;
    if (!trackEl) {
      trackEl = new Audio();
      trackEl.crossOrigin = 'anonymous';
      ctx.createMediaElementSource(trackEl).connect(musicBus);
      trackEl.onended = () => { trackIndex = (trackIndex + 1) % tracks.length; playTrack(); };
    }
    trackEl.src = `audio/${tracks[trackIndex].file}`;
    trackEl.play().catch(() => {});
    emit();
  }

  // ── Weather sounds ──────────────────────────────────────────────────────

  function loop(type, freq, q) {
    const src = noiseSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    filter.type = type;
    filter.frequency.value = freq;
    if (q) filter.Q.value = q;
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(ambBus);
    src.start();
    return { filter, gain };
  }

  function setupAmbience() {
    amb = {
      hum: loop('lowpass', 180),
      rain: loop('highpass', 1800),
      wind: loop('bandpass', 500, 0.7),
      target: sceneTarget,
      nextCar: 0, nextThunder: 0, nextDrop: 0,
    };
  }

  function car(time, loud) {
    const src = noiseSource();
    const bp = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    const length = 2.5 + Math.random() * 2;
    bp.type = 'bandpass';
    bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(350, time);
    bp.frequency.linearRampToValueAtTime(900, time + length / 2);
    bp.frequency.linearRampToValueAtTime(300, time + length);
    amp.gain.setValueAtTime(0.0001, time);
    amp.gain.exponentialRampToValueAtTime(0.12 * loud, time + length / 2);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + length);
    let node = src.connect(bp).connect(amp);
    if (pan) {
      const dir = Math.random() < 0.5 ? -1 : 1;
      pan.pan.setValueAtTime(-0.8 * dir, time);
      pan.pan.linearRampToValueAtTime(0.8 * dir, time + length);
      node = node.connect(pan);
    }
    node.connect(ambBus);
    src.start(time);
    src.stop(time + length + 0.1);
  }

  function thunder(time) {
    const src = noiseSource();
    const lp = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    lp.type = 'lowpass';
    lp.frequency.value = 140;
    amp.gain.setValueAtTime(0.0001, time);
    amp.gain.exponentialRampToValueAtTime(0.9, time + 0.4);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 5);
    src.connect(lp).connect(amp).connect(ambBus);
    src.start(time);
    src.stop(time + 5.2);
  }

  function drop(time) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.frequency.setValueAtTime(1800 + Math.random() * 2400, time);
    osc.frequency.exponentialRampToValueAtTime(400, time + 0.03);
    amp.gain.setValueAtTime(0.03, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);
    osc.connect(amp).connect(ambBus);
    osc.start(time);
    osc.stop(time + 0.05);
  }

  function tickAmbience() {
    if (!amb || mode === 'off') return;
    const t = ctx.currentTime;
    const { target } = amb;
    if (target.cars > 0 && t >= amb.nextCar) {
      car(t + 0.05, target.cars);
      amb.nextCar = t + (night ? 5 : 2) + Math.random() * (night ? 9 : 5);
    }
    if (target.thunder > 0 && t >= amb.nextThunder) {
      if (amb.nextThunder) thunder(t + 0.05);
      amb.nextThunder = t + 14 + Math.random() * 20;
    }
    if (target.drops > 0 && t >= amb.nextDrop) {
      drop(t + 0.02);
      amb.nextDrop = t + Math.random() * 0.25 / target.drops;
    }
  }

  function kindOf(description) {
    const d = String(description || '');
    if (/thunder/i.test(d)) return 'storm';
    if (/snow/i.test(d)) return 'snow';
    if (/rain|drizzle|shower/i.test(d)) return 'rain';
    if (/fog/i.test(d)) return 'fog';
    return 'dry';
  }

  function applyScene() {
    if (!amb) return;
    const t = ctx.currentTime;
    const ease = (param, value) => param.setTargetAtTime(value, t, 1.2);
    const { target } = amb;
    ease(amb.hum.gain.gain, target.hum);
    ease(amb.rain.gain.gain, target.rain);
    ease(amb.wind.gain.gain, target.wind);
    ease(amb.hum.filter.frequency, target.fog ? 110 : 180);
    ease(musicBus.tone.frequency, night ? 3200 : 5200);
  }

  /** Called by tv.js for each clip it shows. */
  function scene(rec) {
    if (!rec) return;
    const w = rec.weatherEnd || rec.weatherStart || {};
    const kind = kindOf(w.description);
    const mid = new Date(rec.startTime || rec.postedAt);
    night = rec.lat != null && root.Sun ? root.Sun.altitude(mid, rec.lat, rec.lng) < -4 : false;
    const t = {
      dry: { hum: 0.5, rain: 0, wind: 0, cars: 0.6, thunder: 0, drops: 0 },
      rain: { hum: 0.35, rain: 0.22, wind: 0.05, cars: 0.5, thunder: 0, drops: 0.6 },
      storm: { hum: 0.3, rain: 0.32, wind: 0.12, cars: 0.35, thunder: 1, drops: 1 },
      snow: { hum: 0.25, rain: 0, wind: 0.22, cars: 0.25, thunder: 0, drops: 0 },
      fog: { hum: 0.4, rain: 0, wind: 0.04, cars: 0.35, thunder: 0, drops: 0, fog: true },
    }[kind];
    if (night) { t.cars *= 0.6; t.hum *= 0.8; }
    sceneTarget = t;
    if (amb) amb.target = t;
    if (ctx && mode !== 'off') applyScene();
  }

  function emit() {
    const label = nowPlaying();
    listeners.forEach(fn => fn(mode, label));
  }

  function nowPlaying() {
    if (mode === 'off') return '';
    if (mode === 'weather') return 'Weather sounds';
    if (tracks) {
      const t = tracks[trackIndex];
      return [t.title, t.artist].filter(Boolean).join(' · ');
    }
    return `Classic Traffic radio · ${SEGMENTS[segment].name}`;
  }

  async function setMode(next) {
    mode = next;
    if (mode !== 'off' && !ctx) {
      setup();
      tracks = await loadTracks();
      tickTimer = setInterval(tick, TICK_MS);
    }
    if (ctx) {
      if (ctx.state === 'suspended' && mode !== 'off') await ctx.resume();
      const t = ctx.currentTime;
      musicBus.gain.setTargetAtTime(mode === 'radio' ? 0.9 : 0, t, 0.4);
      ambBus.gain.setTargetAtTime(mode === 'off' ? 0 : mode === 'radio' ? 0.35 : 0.8, t, 0.4);
      if (tracks && trackEl && mode !== 'radio') trackEl.pause();
      if (tracks && mode === 'radio') playTrack();
      if (mode !== 'off') applyScene();
    }
    try { localStorage.setItem('ct-tv-sound', mode); } catch { /* private mode */ }
    emit();
    return mode;
  }

  const cycle = () => setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);

  function pause(paused) {
    if (!ctx || mode === 'off') return;
    if (paused) { ctx.suspend(); trackEl?.pause(); } else { ctx.resume(); if (tracks && mode === 'radio') trackEl?.play().catch(() => {}); }
  }

  function saved() {
    try { return MODES.includes(localStorage.getItem('ct-tv-sound')) ? localStorage.getItem('ct-tv-sound') : 'off'; } catch { return 'off'; }
  }

  root.TvRadio = { setMode, cycle, scene, pause, saved, onChange: fn => listeners.push(fn), get mode() { return mode; } };
})(window);
