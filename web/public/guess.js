'use strict';

// The daily guess: five clips from yesterday's posts; guess each camera's place on the map.
const DATA_URL = 'https://data.classictraffic.fyi';
const { STATES, keyOf, NAME_BY_KEY } = window.States;
const G = window.GuessLogic;

const $ = id => document.getElementById(id);
const utcDay = date => date.toISOString().slice(0, 10);
const today = utcDay(new Date());
const yesterday = utcDay(new Date(Date.now() - 864e5));
const SAVE_KEY = `ct-guess-${today}`;
const STATS_KEY = 'ct-guess-stats';

const projection = d3.geoAlbersUsa().scale(1300).translate([487.5, 305]);
const path = d3.geoPath(projection);
const svg = d3.select('#map');
const statesLayer = svg.append('g').attr('class', 'states');
const marks = svg.append('g').attr('class', 'marks');

let features = [];
let clips = [];
let results = [];
let hls = null;

const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };

function stateAt(lng, lat) {
  const f = features.find(f => d3.geoContains(f, [lng, lat]));
  return f ? keyOf(f.properties.name) : null;
}

function playClip(clip) {
  const video = $('video');
  hls?.destroy();
  hls = null;
  video.poster = clip.thumb;
  if (window.Hls?.isSupported()) {
    hls = new Hls();
    hls.loadSource(clip.playlist);
    hls.attachMedia(video);
  } else {
    video.src = clip.playlist;
  }
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) video.play().catch(() => {});
}

function showRound() {
  const i = results.length;
  if (i >= clips.length) return showDone();
  $('round').hidden = false;
  $('done').hidden = true;
  $('result').hidden = true;
  $('round-title').textContent = `Clip ${i + 1} of ${clips.length}`;
  $('score').textContent = `${results.reduce((n, r) => n + r.points, 0).toLocaleString('en-US')} points`;
  $('state-pick').value = '';
  marks.selectAll('*').remove();
  statesLayer.selectAll('path').classed('answer', false).classed('guessed', false);
  svg.classed('locked', false);
  playClip(clips[i]);
}

function guess(lat, lng, state) {
  const i = results.length;
  if (i >= clips.length || !$('result').hidden) return;
  const clip = clips[i];
  const result = { ...G.score({ lat, lng, state }, clip), guess: { lat, lng, state } };
  results.push(result);
  save(SAVE_KEY, results);
  reveal(clip, result);
}

function reveal(clip, result) {
  svg.classed('locked', true);
  statesLayer.selectAll('path')
    .classed('answer', f => keyOf(f.properties.name) === clip.state)
    .classed('guessed', f => keyOf(f.properties.name) === result.guess.state && result.guess.state !== clip.state);
  const g = projection([result.guess.lng, result.guess.lat]);
  const a = projection([clip.lng, clip.lat]);
  if (g && a) marks.append('line').attr('x1', g[0]).attr('y1', g[1]).attr('x2', a[0]).attr('y2', a[1]);
  if (g) marks.append('circle').attr('class', 'guess').attr('cx', g[0]).attr('cy', g[1]).attr('r', 7);
  if (a) marks.append('circle').attr('class', 'truth').attr('cx', a[0]).attr('cy', a[1]).attr('r', 9);
  const where = result.guess.state === clip.state ? `Right state! ${result.miles.toLocaleString('en-US')} miles off.`
    : `${result.miles.toLocaleString('en-US')} miles away.`;
  $('result-text').textContent = `${result.mark} ${clip.name}, ${NAME_BY_KEY.get(clip.state)}. ${where} +${result.points} points.`;
  $('next').textContent = results.length >= clips.length ? 'See your score →' : 'Next clip →';
  $('result').hidden = false;
  $('score').textContent = `${results.reduce((n, r) => n + r.points, 0).toLocaleString('en-US')} points`;
  $('next').focus({ preventScroll: true });
}

function recordStats() {
  const stats = load(STATS_KEY, { played: 0, streak: 0, best: 0, last: null });
  if (stats.last === today) return stats;
  const total = results.reduce((n, r) => n + r.points, 0);
  stats.streak = stats.last === yesterday ? stats.streak + 1 : 1;
  stats.played += 1;
  stats.best = Math.max(stats.best, total);
  stats.last = today;
  save(STATS_KEY, stats);
  return stats;
}

function showDone() {
  hls?.destroy();
  hls = null;
  $('round').hidden = true;
  $('done').hidden = false;
  const total = results.reduce((n, r) => n + r.points, 0);
  $('done-title').textContent = `#${G.puzzleNumber(today)}: ${total.toLocaleString('en-US')} of ${(clips.length * 1000).toLocaleString('en-US')}`;
  $('done-grid').textContent = results.map(r => r.mark).join(' ');
  $('done-list').replaceChildren(...clips.map((c, i) => {
    const li = document.createElement('li');
    const a = Object.assign(document.createElement('a'), { href: c.url, textContent: `${c.name}, ${NAME_BY_KEY.get(c.state)}` });
    li.append(`${results[i].mark} `, a, ` · ${results[i].points} points`);
    return li;
  }));
  const text = G.shareText(today, results);
  $('bsky').href = `https://bsky.app/intent/compose?text=${encodeURIComponent(text)}`;
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied!'; } catch { prompt('Copy your result', text); }
  };
  const stats = recordStats();
  $('streak').textContent = `Played ${stats.played} · streak ${stats.streak} · best ${stats.best.toLocaleString('en-US')}`;
}

async function init() {
  const [us, day] = await Promise.all([
    d3.json('states-10m.json'),
    fetch(`${DATA_URL}/days/${yesterday}.json`).then(r => (r.ok ? r.json() : { posts: [] })),
  ]);
  features = topojson.feature(us, us.objects.states).features.filter(f => NAME_BY_KEY.has(keyOf(f.properties.name)));
  statesLayer.selectAll('path').data(features).join('path').attr('d', path);
  $('state-pick').append(...STATES.map(name => Object.assign(document.createElement('option'), { value: keyOf(name), textContent: name })));

  clips = G.choosePuzzle(day.posts || [], today);
  if (clips.length < G.ROUNDS) {
    $('guess-status').textContent = 'Not enough clips for today’s puzzle yet. Try again soon.';
    return;
  }
  $('guess-status').hidden = true;
  results = load(SAVE_KEY, []).slice(0, clips.length);

  svg.on('click', event => {
    if (svg.classed('locked')) return;
    const p = projection.invert(d3.pointer(event));
    if (!p) return;
    guess(p[1], p[0], stateAt(p[0], p[1]));
  });
  $('pick-go').addEventListener('click', () => {
    const key = $('state-pick').value;
    const f = features.find(f => keyOf(f.properties.name) === key);
    if (!f) return;
    const [lng, lat] = d3.geoCentroid(f);
    guess(lat, lng, key);
  });
  $('next').addEventListener('click', showRound);
  showRound();
}

init().catch(err => {
  console.error(err);
  $('guess-status').textContent = 'Couldn’t load today’s clips. Try again in a minute.';
});
