'use strict';

const { execFile } = require('child_process');

const MAX_POST_GRAPHEMES = 300;
const MIN_TEMP_SPREAD_F = 15;
const MIN_MOTION_STATES = 3;
const MIN_MOTION_LEAD = 1.5;
const MIN_MOTION_SCORE = 0.5;

const graphemes = text => [...new Intl.Segmenter('en').segment(text)].length;

/**
 * How much the picture changes from moment to moment in an encoded clip: the
 * mean luma difference between frames sampled 8 times a second at 320px wide,
 * dropping the largest tenth so a camera swinging round doesn't count as traffic.
 * Only comparable between clips played at the same speed.
 * @returns {Promise<number|null>}
 */
function measureMotion(videoPath) {
  const args = ['-hide_banner', '-nostats', '-i', videoPath,
    '-vf', 'fps=8,scale=320:-2,signalstats,metadata=print:key=lavfi.signalstats.YDIF:file=-',
    '-an', '-f', 'null', '-'];
  return new Promise(resolve => {
    execFile('ffmpeg', args, { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) return resolve(null);
      const diffs = [...stdout.matchAll(/YDIF=([\d.]+)/g)].map(m => Number(m[1])).slice(1);
      if (diffs.length < 8) return resolve(null);
      const kept = diffs.sort((a, b) => a - b).slice(0, Math.ceil(diffs.length * 0.9));
      resolve(kept.reduce((a, b) => a + b, 0) / kept.length);
    });
  });
}

/** The state whose camera clearly moved the most, or null when none stands out. */
function busiestState(entries) {
  const scored = entries.filter(e => typeof e.motion === 'number');
  if (scored.length < MIN_MOTION_STATES) return null;
  const sorted = [...scored].sort((a, b) => a.motion - b.motion);
  const median = sorted[Math.floor(sorted.length / 2)].motion;
  const top = sorted[sorted.length - 1];
  if (top.motion < MIN_MOTION_SCORE || top.motion < median * MIN_MOTION_LEAD) return null;
  return top.name;
}

/** "41°F in Michigan to 79°F in Florida", in highway order, when the spread is wide. */
function temperatureLine(entries) {
  const temps = entries.filter(e => typeof e.tempF === 'number');
  if (temps.length < 2) return null;
  const cold = temps.reduce((a, b) => (b.tempF < a.tempF ? b : a));
  const warm = temps.reduce((a, b) => (b.tempF > a.tempF ? b : a));
  if (warm.tempF - cold.tempF < MIN_TEMP_SPREAD_F) return null;
  const [first, last] = temps.indexOf(cold) < temps.indexOf(warm) ? [cold, warm] : [warm, cold];
  return `🌡️ ${Math.round(first.tempF)}°F in ${first.name} to ${Math.round(last.tempF)}°F in ${last.name}`;
}

const listStates = names => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Conditions grouped by runs of neighbouring states. */
function weatherSummary(entries) {
  const states = entries.filter(e => e.description);
  if (states.length === 0) return null;
  if (states.every(s => s.description === states[0].description)) return `${states[0].description} in all states`;
  const groups = [];
  for (const s of states) {
    const last = groups[groups.length - 1];
    if (last && last.description === s.description) last.names.push(s.name);
    else groups.push({ description: s.description, names: [s.name] });
  }
  return groups.map(g => `${g.description} in ${listStates(g.names)}`).join(', ');
}

/**
 * @param {object} options
 * @param {string} options.highway
 * @param {{miles?: number, endpoints?: {start: string, end: string}}} options.config
 * @param {{name: string, tempF?: number, description?: string, motion?: number}[]} options.entries
 *   one per captured state, in highway order
 * @param {boolean} [options.coast] coast-to-coast special
 * @param {{phrase: string}|null} [options.holiday] active holiday travel window
 * @returns {string}
 */
function buildIntroText({ highway, config, entries, coast = false, holiday = null }) {
  const miles = config.miles ? `${config.miles.toLocaleString('en-US')} miles` : null;
  const { start, end } = config.endpoints || {};

  let lead;
  if (start && end) {
    lead = coast ? `Coast to coast on ${highway}: ${start} to ${end} 🛣️` : `${highway} from ${start} to ${end} 🛣️`;
    if (miles) lead += ` — ${miles}.`;
    lead += `\n\nHere's what traffic looks like right now.`;
  } else {
    lead = coast ? `Coast to coast on ${highway}!` : `${highway} road trip!`;
    if (miles) lead += ` ${miles} —`;
    lead += ` Here's what traffic looks like right now 🛣️`;
  }

  if (holiday?.phrase) lead = `${holiday.phrase} on ${highway}\n\n${lead}`;

  const busiest = busiestState(entries);
  const extras = [
    { key: 'weather', text: weatherSummary(entries) },
    { key: 'temps', text: temperatureLine(entries) },
    { key: 'busiest', text: busiest && `🚗 Busiest-looking camera: ${busiest}` },
  ].filter(e => e.text);

  const assemble = parts => (parts.length ? `${lead}\n\n${parts.map(p => p.text).join('\n')}` : lead);
  for (const drop of ['weather', 'busiest', 'temps']) {
    if (graphemes(assemble(extras)) <= MAX_POST_GRAPHEMES) break;
    const i = extras.findIndex(e => e.key === drop);
    if (i >= 0) extras.splice(i, 1);
  }
  return assemble(extras);
}

module.exports = { buildIntroText, measureMotion, busiestState, temperatureLine, weatherSummary, graphemes };
