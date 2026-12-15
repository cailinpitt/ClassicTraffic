// Set each account's bio and pin an explainer post, so people who find one bot
// can find the rest.
//
//   node meta/setup-profiles.js                  preview only, no logins
//   node meta/setup-profiles.js --apply          publish to every account
//   node meta/setup-profiles.js --apply --only ohio,texas
//
// Safe to re-run: an account that already has a pinned post keeps it. With
// --repin, an explainer this script posted with an out-of-date starter pack
// link is replaced, and the old one deleted. Other pinned posts are left alone.
const argv = require('minimist')(process.argv.slice(2));
const { AtpAgent, RichText } = require('@atproto/api');
const keys = require('../keys.js');
const { STATE_NAMES } = require('../postText.js');

const STARTER_PACK = 'https://bsky.app/starter-pack/did:plc:tywcq5ggl4bggjgisgrvhlkr/3mjggqgewhm25';
const ROAD_TRIPS = '@roadtrips.classictraffic.fyi';
const UMBRELLA = '@classictraffic.fyi';

function copyFor(key) {
  // The umbrella account's bio is hand-written; only give it a pinned post.
  if (key === 'meta') {
    return {
      bio: null,
      pin: `📷 ClassicTraffic: automated clips from traffic cameras in all 50 states. This account reposts the best of them.\n\nFollow every state: ${STARTER_PACK}\nHighway road trips: ${ROAD_TRIPS}`,
    };
  }
  if (key === 'roadtrip') {
    return {
      bio: `Road trips by traffic camera: one highway, state by state 🛣️\nAll 50 states: ${STARTER_PACK}\nBest of: ${UMBRELLA}`,
      pin: `📷 Each thread here follows one highway across the country, with a live look from a traffic camera in each state along the way.\n\nFollow every state: ${STARTER_PACK}`,
    };
  }
  const state = STATE_NAMES[key];
  return {
    bio: `Automated clips from ${state} traffic cameras. Unofficial.\nAll 50 states: ${STARTER_PACK}\nRoad trips: ${ROAD_TRIPS}`,
    pin: `📷 Automated clips from ${state} traffic cameras. Each post has the camera, time, weather and usually a map link.\n\nFollow every state: ${STARTER_PACK}\nHighway road trips: ${ROAD_TRIPS}`,
  };
}

// The long link is shown cut short, the way Bluesky's own composer does it
const SHORT_LINK = 'bsky.app/starter-pack/did:plc:t...';

async function pinText(agent, pin) {
  const text = new RichText({ text: pin.split(STARTER_PACK).join(SHORT_LINK) });
  await text.detectFacets(agent);
  const links = [];
  for (let at = text.text.indexOf(SHORT_LINK); at >= 0; at = text.text.indexOf(SHORT_LINK, at + 1)) {
    const byteStart = Buffer.byteLength(text.text.slice(0, at));
    links.push({
      index: { byteStart, byteEnd: byteStart + Buffer.byteLength(SHORT_LINK) },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: STARTER_PACK }],
    });
  }
  const facets = [...(text.facets || []).filter(f => !links.some(l => l.index.byteStart === f.index.byteStart)), ...links];
  return { text: text.text, facets };
}

// Whether a pinned post is one of our explainers with a dead link in it
async function isStaleExplainer(agent, pinned) {
  const { data } = await agent.getPosts({ uris: [pinned.uri] });
  const record = data.posts[0]?.record;
  if (!record?.text.startsWith('📷') || !record.text.includes('bsky.app/starter-pack/')) return false;
  const links = (record.facets || []).flatMap(f => f.features.map(x => x.uri)).filter(Boolean);
  return !links.includes(STARTER_PACK);
}

async function apply(key, account) {
  const { bio, pin } = copyFor(key);
  const agent = new AtpAgent({ service: keys.service });
  await agent.login({ identifier: account.identifier, password: account.password });

  const { data: profile } = await agent.getProfile({ actor: agent.session.did });
  let pinnedPost;
  const stale = argv.repin && profile.pinnedPost && await isStaleExplainer(agent, profile.pinnedPost)
    ? profile.pinnedPost : null;
  if (!profile.pinnedPost || stale) {
    const post = await agent.post({ ...await pinText(agent, pin), createdAt: new Date().toISOString() });
    pinnedPost = { uri: post.uri, cid: post.cid };
  }

  if (bio || pinnedPost) {
    await agent.upsertProfile(existing => ({
      ...existing,
      ...(bio && { description: bio }),
      ...(pinnedPost && { pinnedPost }),
    }));
  }
  // Only once the new one is pinned
  if (stale) await agent.deletePost(stale.uri);
  const pinned = stale ? 'explainer replaced' : pinnedPost ? 'explainer pinned' : 'existing pin kept';
  console.log(`[${key}] ${bio ? 'bio updated' : 'bio kept'}, ${pinned}`);
}

async function run() {
  const only = argv.only ? String(argv.only).split(',') : null;
  const accounts = Object.entries(keys.accounts).filter(([key]) => !only || only.includes(key));

  for (const [key, account] of accounts) {
    if (!argv.apply) {
      const { bio, pin } = copyFor(key);
      console.log(`\n=== ${key} ===\nBio (${bio ? [...bio].length : 0}/256):\n${bio ?? '(unchanged)'}\n\nPinned post (${[...pin].length}/300):\n${pin}`);
      continue;
    }
    try {
      await apply(key, account);
    } catch (error) {
      console.error(`[${key}] ${error.message}`);
      process.exitCode = 1;
    }
  }
  if (!argv.apply) console.log(`\n${accounts.length} account(s). Preview only; pass --apply to publish.`);
}

run();
