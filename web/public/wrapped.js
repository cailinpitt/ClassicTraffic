'use strict';

// Draws wrapped-2026.json (built by scripts/export-wrapped.js from highlights.js).
const DATA_URL = 'https://data.classictraffic.fyi';
const YEAR = 2026;

const STATE_NAMES = {
  newhampshire: 'New Hampshire', newjersey: 'New Jersey', newmexico: 'New Mexico', newyork: 'New York',
  northcarolina: 'North Carolina', northdakota: 'North Dakota', rhodeisland: 'Rhode Island', southcarolina: 'South Carolina',
  southdakota: 'South Dakota', westvirginia: 'West Virginia', roadtrip: 'Road trip',
};
const stateName = key => STATE_NAMES[key] || key.charAt(0).toUpperCase() + key.slice(1);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('en-US');
const hourLabel = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const pct = share => `${Math.round(share * 100)}%`;
const degrees = t => `${Math.round(t)}°F`;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of [].concat(children)) node.append(c);
  return node;
}
const text = s => document.createTextNode(s);

function card(kicker, big, where, url) {
  return el('div', { class: 'card' }, [
    el('span', { class: 'kicker' }, kicker),
    el('span', { class: 'big' }, big),
    el('span', { class: 'where' }, where),
    ...(url ? [el('a', { href: url, rel: 'noopener' }, 'See the clip →')] : []),
  ]);
}
const clipWhere = clip => `${clip.name ? `${clip.name}, ` : ''}${stateName(clip.state)}`;

function render(d) {
  $('hero-lede').textContent = `${fmt(d.clips)} clips from ${d.states} states across ${d.days} days of ${d.year}.`;
  $('totals').replaceChildren(...[['Clips', d.clips], ['States', d.states], ['Days', d.days], ['Sunsets', d.sunsets], ['Sunrises', d.sunrises]]
    .map(([label, value]) => el('div', {}, [el('dt', {}, label), el('dd', {}, fmt(value))])));

  const cards = [];
  if (d.coldest) cards.push(card('Coldest clip', degrees(d.coldest.tempF), clipWhere(d.coldest), d.coldest.url));
  if (d.warmest) cards.push(card('Warmest clip', degrees(d.warmest.tempF), clipWhere(d.warmest), d.warmest.url));
  if (d.biggestSwing) {
    const s = d.biggestSwing;
    cards.push(card('Biggest swing in one clip', `${s.deltaF > 0 ? '+' : '−'}${Math.abs(Math.round(s.deltaF))}°F`, `${degrees(s.fromF)} to ${degrees(s.toF)}, ${clipWhere(s)}`, s.url));
  }
  for (const [kicker, key] of [['Snowiest state', 'snowiestState'], ['Rainiest state', 'rainiestState'], ['Foggiest state', 'foggiestState']]) {
    const s = d[key];
    if (s) cards.push(card(kicker, stateName(s.state), `${pct(s.share)} of its clips with weather`));
  }
  $('extremes').replaceChildren(...cards);

  const max = Math.max(1, ...d.byMonth.map(([, n]) => n));
  $('months').replaceChildren(...d.byMonth.map(([month, n]) => el('li', {}, [
    el('span', { class: 'label' }, MONTHS[Number(month.slice(5)) - 1] || month),
    el('span', { class: 'track', 'aria-hidden': 'true' }, [el('span', { class: 'fill', style: `--w:${(n / max * 100).toFixed(1)}%` })]),
    el('span', { class: 'n' }, fmt(n)),
  ])));

  $('league').replaceChildren(...d.byState.map(([state, n], i) => el('li', {}, [
    el('span', { class: 'rank' }, `#${i + 1}`),
    el('span', {}, stateName(state)),
    el('span', { class: 'share' }, pct(n / d.clips)),
    el('span', { class: 'n' }, fmt(n)),
  ])));

  const fun = [];
  if (d.busiestHour) fun.push(['Rush hour:', ` ${hourLabel(d.busiestHour.hour)} local time was the busiest, with ${fmt(d.busiestHour.n)} clips.`]);
  if (d.quietestHour) fun.push(['Dead of night:', ` ${hourLabel(d.quietestHour.hour)} was the quietest hour (${fmt(d.quietestHour.n)} clips).`]);
  if (d.busiestDay) fun.push(['Busiest day:', ` ${new Date(`${d.busiestDay.day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}, with ${fmt(d.busiestDay.n)} clips.`]);
  if (d.topState) fun.push(['Most-posted state:', ` ${stateName(d.topState.state)} with ${fmt(d.topState.n)} clips.`]);
  if (d.sunrises + d.sunsets) fun.push(['Golden hours:', ` ${fmt(d.sunsets)} sunsets and ${fmt(d.sunrises)} sunrises.`]);
  if (d.days) fun.push(['Daily average:', ` ${fmt(Math.round(d.clips / d.days))} clips a day.`]);
  $('fun').replaceChildren(...fun.map(([lead, rest]) => el('li', {}, [el('strong', {}, lead), text(rest)])));

  $('wrapped').hidden = false;
  $('wrapped-status').hidden = true;
}

function setupShare(d) {
  const url = location.href.split('#')[0];
  const message = `${fmt(d.clips)} traffic camera clips from ${d.states} states: Classic Traffic ${YEAR} Wrapped`;
  $('share').addEventListener('click', async () => {
    const note = $('share-note');
    if (navigator.share) {
      try { await navigator.share({ title: `${YEAR} Wrapped | Classic Traffic`, text: message, url }); return; } catch (err) { if (err.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); note.textContent = 'Link copied!'; } catch { note.textContent = url; }
    setTimeout(() => { note.textContent = ''; }, 3000);
  });
}

fetch(`${DATA_URL}/wrapped-${YEAR}.json`, { cache: 'no-cache' })
  .then(res => { if (!res.ok) throw new Error(res.status); return res.json(); })
  .then(d => { render(d); setupShare(d); })
  .catch(() => { $('wrapped-status').textContent = 'The year in review is not ready yet. Check back soon.'; });
