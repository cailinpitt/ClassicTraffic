// Writes public/camera-locations.json: state -> camera name as posts show it ->
// [latitude, longitude]. It lets the site map posts made without coordinates.
// Only needed until those posts age out; the bots now include locations.
//
//   node web/build-camera-names.js
const Fs = require('fs');
const Path = require('path');
const { cleanName } = require('../postText.js');

const STATES = ['hawaii', 'iowa', 'kansas', 'massachusetts', 'montana', 'nebraska', 'rhodeisland', 'texas', 'wyoming'];

async function run() {
  const out = {};
  const log = console.log;
  for (const state of STATES) {
    const Bot = require(`../states/${state}.js`);
    const bot = new Bot();
    bot.wantAllCameras = true;
    console.log = () => {};
    const cameras = await bot.fetchCameras();
    console.log = log;

    const points = new Map();
    for (const camera of cameras) {
      if (!camera.latitude || !camera.longitude) continue;
      const name = cleanName(state, camera.name);
      const point = [Math.round(camera.latitude * 1e5) / 1e5, Math.round(camera.longitude * 1e5) / 1e5];
      const earlier = points.get(name);
      // Two places sharing a name can't be told apart from a post
      const apart = earlier && (Math.abs(earlier[0] - point[0]) > 0.02 || Math.abs(earlier[1] - point[1]) > 0.02);
      points.set(name, earlier === null || apart ? null : point);
    }
    out[state] = Object.fromEntries([...points].filter(([, point]) => point));
    log(`${state}: ${Object.keys(out[state]).length} names`);
  }
  Fs.writeFileSync(Path.join(__dirname, 'public', 'camera-locations.json'), JSON.stringify(out));
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
