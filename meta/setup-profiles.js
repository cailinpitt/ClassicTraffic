// Set each account's bio and pin an explainer post, so people who find one bot
// can find the rest.
//
//   node meta/setup-profiles.js                  preview only, no logins
//   node meta/setup-profiles.js --apply          publish to every account
//   node meta/setup-profiles.js --apply --only ohio,texas
//
// Safe to re-run: an account that already has a pinned post keeps it.
const argv = require('minimist')(process.argv.slice(2));
const { AtpAgent, RichText } = require('@atproto/api');
const keys = require('../keys.js');

const STARTER_PACK = 'https://bsky.app/starter-pack/classictraffic.bsky.social';
const ROAD_TRIPS = '@roadtriptrafficcam.bsky.social';
const UMBRELLA = '@classictraffic.bsky.social';

const DISPLAY_NAMES = {
  newhampshire: 'New Hampshire', newjersey: 'New Jersey', newmexico: 'New Mexico', newyork: 'New York',
  northcarolina: 'North Carolina', northdakota: 'North Dakota', rhodeisland: 'Rhode Island',
  southcarolina: 'South Carolina', southdakota: 'South Dakota', westvirginia: 'West Virginia',
};
const displayName = key => DISPLAY_NAMES[key] || key[0].toUpperCase() + key.slice(1);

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
  const state = displayName(key);
  return {
    bio: `Automated clips from ${state} traffic cameras. Unofficial.\nAll 50 states: ${STARTER_PACK}\nRoad trips: ${ROAD_TRIPS}`,
    pin: `📷 Automated clips from ${state} traffic cameras. Each post has the camera, time, weather and usually a map link.\n\nFollow every state: ${STARTER_PACK}\nHighway road trips: ${ROAD_TRIPS}`,
  };
}

async function apply(key, account) {
  const { bio, pin } = copyFor(key);
  const agent = new AtpAgent({ service: keys.service });
  await agent.login({ identifier: account.identifier, password: account.password });

  const { data: profile } = await agent.getProfile({ actor: agent.session.did });
  let pinnedPost;
  if (!profile.pinnedPost) {
    const text = new RichText({ text: pin });
    await text.detectFacets(agent);
    const post = await agent.post({ text: text.text, facets: text.facets, createdAt: new Date().toISOString() });
    pinnedPost = { uri: post.uri, cid: post.cid };
  }

  if (bio || pinnedPost) {
    await agent.upsertProfile(existing => ({
      ...existing,
      ...(bio && { description: bio }),
      ...(pinnedPost && { pinnedPost }),
    }));
  }
  console.log(`[${key}] ${bio ? 'bio updated' : 'bio kept'}, ${pinnedPost ? 'explainer pinned' : 'existing pin kept'}`);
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
