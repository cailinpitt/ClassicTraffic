// Choosing posts worth reposting before anyone has liked them: a random sample
// of recent posts, each rated by a local vision model that looks at frames of
// the video (see interesting-repost.js).

/**
 * The posts to look at: a random sample of recent ones not yet reposted, with
 * no more than `perState` from one state and none from a camera reposted
 * lately. Weather and the like say little about what people find interesting,
 * so the sample is random and the model decides.
 * @param {object[]} records
 * @param {object} options
 * @param {number} options.now - epoch ms
 * @param {Set<string>} options.exclude - post URIs already reposted
 * @param {Set<string>} options.recentCameras - "state/cameraId" keys reposted lately
 * @param {number} [options.count]
 * @param {number} [options.maxAgeHours]
 * @param {number} [options.minAgeMinutes]
 * @param {number} [options.perState]
 * @param {() => number} [options.random]
 * @returns {object[]}
 */
function sample(records, { now, exclude, recentCameras, count = 12, maxAgeHours = 12, minAgeMinutes = 10, perState = 2, random = Math.random }) {
  const eligible = records.filter(r => {
    const age = now - Date.parse(r.postedAt);
    return age >= minAgeMinutes * 60000 && age <= maxAgeHours * 3600000
      && r.playlist && !exclude.has(r.uri) && !recentCameras.has(`${r.state}/${r.cameraId}`);
  });

  const perStateCount = new Map();
  const picked = [];
  for (const r of eligible.map(r => [random(), r]).sort((a, b) => a[0] - b[0]).map(x => x[1])) {
    if (picked.length >= count) break;
    if ((perStateCount.get(r.state) || 0) >= perState) continue;
    perStateCount.set(r.state, (perStateCount.get(r.state) || 0) + 1);
    picked.push(r);
  }
  return picked;
}

/** The question put to the model about one clip. */
function buildPrompt(record) {
  const place = String(record.text || '').split('\n').slice(0, 2).join(', ');
  return [
    `These are frames, in order, from a short clip from a public road, airport or weather camera (${place}). Time passes between them.`,
    'Almost every clip from cameras like this is plain, and plain scores 1-3. Snow, fog, rain or darkness on an ordinary road, ordinary traffic, headlights at night and a normal sunset are all still plain.',
    'Score 6-10 only when something would make a viewer say "huh, look at that":',
    '- something odd ON or NEAR the lens: a bug, spider, bird or animal, a spider web, big raindrops or frost with lights glowing through, a smear, a reflection',
    '- something unexpected in the scene: an animal, an unusual vehicle or object, debris, a crash, emergency vehicles, a person where there should not be one',
    '- an extremely packed road: bumper-to-bumper traffic across every lane',
    '- an odd camera view: pointing at the ground, the sky or a wall, tilted, or looking at something that is not a road',
    '- a truly spectacular sky or light, not just a normal sunrise or sunset',
    'Look closely at all the frames for small things that move or appear partway through.',
    'Reply with JSON only: {"score": <number 1-10>, "why": "<one short sentence naming the odd thing, or saying it is plain>"}',
  ].join('\n');
}

/**
 * Read the model's reply. Returns null if there's no usable score.
 * @param {string} text
 * @returns {{score: number, why: string}|null}
 */
function parseVerdict(text) {
  const match = /\{[\s\S]*\}/.exec(String(text));
  if (!match) return null;
  try {
    const { score, why } = JSON.parse(match[0]);
    const n = Number(score);
    if (!Number.isFinite(n) || n < 1 || n > 10) return null;
    return { score: n, why: String(why || '').slice(0, 200) };
  } catch {
    return null;
  }
}

/**
 * The reposts to make: the best-rated that clear the bar, within the limits.
 * @param {{record: object, score: number}[]} rated
 * @param {object} options
 * @param {number} options.minScore
 * @param {number} options.max - for this run
 * @param {Set<string>} options.usedStates - states already reposted today
 */
function chooseReposts(rated, { minScore, max, usedStates }) {
  const chosen = [];
  const states = new Set(usedStates);
  for (const item of [...rated].sort((a, b) => b.score - a.score)) {
    if (chosen.length >= max) break;
    if (item.score < minScore || states.has(item.record.state)) continue;
    states.add(item.record.state);
    chosen.push(item);
  }
  return chosen;
}

module.exports = { sample, buildPrompt, parseVerdict, chooseReposts };
