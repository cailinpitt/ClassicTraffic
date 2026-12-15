// Reposts videos that look interesting even if nobody has liked them yet.
//
// A random sample of the last 12 hours of post records (cron/posts) is rated by
// a local vision model (Ollama) that looks at four frames of each video. Only
// clips that score 9 or more are reposted, a few a day at most.
//
//   node meta/interesting-repost.js --dry-run     # rate and print, repost nothing
//   --model <name>   Ollama model (default gemma4:e2b)
//   --max <n>        reposts this run (default 2)
//   --post <url>     rate one post and say whether it would pass, then stop

const { AtpAgent } = require('@atproto/api');
const Fs = require('fs');
const Path = require('path');
const os = require('os');
const keys = require('../keys.js');
const { readDay } = require('../records.js');
const { sample, chooseReposts } = require('./interesting.js');

const argv = require('minimist')(process.argv.slice(2));
const dryRun = !!argv['dry-run'];

const MODEL = argv.model || 'gemma4:e2b';
const { grabFrames, rate, unloadModel, fetchPostRecord } = require('./vision.js');
// Set from posts labelled by hand (meta/labels.json): at 7, a random sample of
// real posts gave a frosty roadside and murky night lights that were judged dull;
// they scored 8, so only 9 and above is reposted. Expect only a few a week.
const MIN_SCORE = 9;
const MAX_PER_RUN = Number(argv.max) || 2;
const MAX_PER_DAY = 6;
const CAMERA_COOLDOWN_DAYS = 7;
const STATE_FILE = Path.join(__dirname, '..', 'cron', 'interesting-reposts.json');
const DAY_MS = 24 * 60 * 60 * 1000;

const readState = () => {
  try { return JSON.parse(Fs.readFileSync(STATE_FILE, 'utf8')); } catch { return []; }
};

async function recentRecords(now) {
  const days = [0, 1].map(n => new Date(now - n * DAY_MS).toISOString().slice(0, 10));
  return days.flatMap(day => readDay(day));
}

async function repostedUris(agent, did) {
  const uris = new Set();
  let cursor;
  for (let page = 0; page < 3; page++) {
    const res = await agent.com.atproto.repo.listRecords({ repo: did, collection: 'app.bsky.feed.repost', limit: 100, cursor });
    for (const r of res.data.records) if (r.value?.subject?.uri) uris.add(r.value.subject.uri);
    cursor = res.data.cursor;
    if (!cursor) break;
  }
  return uris;
}

/** Rate one post by its web address or at:// URI and say what the bot would make of it. */
async function checkPost(ref, now) {
  const rkey = String(ref).split('/').pop();
  const days = [0, 1, 2, 3].map(n => new Date(now - n * DAY_MS).toISOString().slice(0, 10));
  const all = days.flatMap(day => readDay(day));
  const record = all.find(r => r.uri.endsWith(`/${rkey}`)) || await fetchPostRecord(ref);

  const ageHours = (now - Date.parse(record.postedAt)) / 3600000;
  console.log(`${record.name} (${record.state}), posted ${ageHours.toFixed(1)} hours ago`);

  const dir = Fs.mkdtempSync(Path.join(os.tmpdir(), 'interesting-'));
  try {
    const verdict = await rate(record, await grabFrames(record, dir), MODEL);
    console.log(verdict ? `Model: ${verdict.score}/10 - ${verdict.why}` : 'Model gave no usable rating');
    if (verdict) console.log(verdict.score >= MIN_SCORE ? `Would be reposted (needs ${MIN_SCORE}+)` : `Would not be reposted (needs ${MIN_SCORE}+)`);
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
    await unloadModel(MODEL);
  }
}

async function main() {
  if (argv.post) return checkPost(argv.post, Date.now());
  const meta = keys.accounts.meta;
  if (!meta) throw new Error("Account 'meta' not found in keys.accounts");
  const now = Date.now();

  const history = readState().filter(h => now - Date.parse(h.at) < CAMERA_COOLDOWN_DAYS * DAY_MS);
  const today = history.filter(h => now - Date.parse(h.at) < DAY_MS);
  const room = Math.min(MAX_PER_RUN, MAX_PER_DAY - today.length);
  if (room <= 0) {
    console.log(`Already reposted ${today.length} in the last day`);
    return;
  }

  const agent = new AtpAgent({ service: keys.service });
  await agent.login({ identifier: meta.identifier, password: meta.password });
  const exclude = await repostedUris(agent, agent.session.did);
  history.forEach(h => exclude.add(h.uri));

  const candidates = sample(await recentRecords(now), {
    now, exclude, recentCameras: new Set(history.map(h => `${h.state}/${h.cameraId}`)),
  });
  console.log(`Looking at ${candidates.length} post(s) with ${MODEL}`);

  const rated = [];
  const dir = Fs.mkdtempSync(Path.join(os.tmpdir(), 'interesting-'));
  try {
    for (const record of candidates) {
      try {
        const verdict = await rate(record, await grabFrames(record, dir), MODEL);
        if (!verdict) { console.log(`  [${record.state}] no usable rating for ${record.name}`); continue; }
        console.log(`  [${record.state}] ${verdict.score}/10 ${record.name}: ${verdict.why}\n    ${record.url}`);
        rated.push({ record, ...verdict });
      } catch (err) {
        console.error(`  [${record.state}] could not rate ${record.name}: ${err.message}`);
      }
    }
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
    await unloadModel(MODEL);
  }
  if (candidates.length > 0 && rated.length === 0) throw new Error('Nothing could be rated');

  const picks = chooseReposts(rated, {
    minScore: MIN_SCORE, max: room, usedStates: new Set(today.map(h => h.state)),
  });
  if (picks.length === 0) {
    console.log(`\nNothing scored ${MIN_SCORE}+`);
    return;
  }
  if (dryRun) {
    for (const p of picks) console.log(`\n[dry run] Would repost ${p.record.state} (${p.score}/10): ${p.record.url}`);
    return;
  }

  for (const p of picks) {
    // The post may have been deleted since it was recorded
    const { data } = await agent.app.bsky.feed.getPosts({ uris: [p.record.uri] });
    const post = data.posts[0];
    if (!post) { console.log(`Skipping ${p.record.state}: post is gone`); continue; }
    await agent.repost(post.uri, post.cid);
    history.push({ uri: post.uri, state: p.record.state, cameraId: p.record.cameraId, at: new Date().toISOString(), score: p.score });
    Fs.writeFileSync(STATE_FILE, JSON.stringify(history, null, 1));
    console.log(`Reposted ${p.record.state}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
