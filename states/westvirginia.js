const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');
const { exec } = require('child_process');
const argv = require('minimist')(process.argv.slice(2));


class WestVirginiaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'westvirginia',
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
    });
  }

  async fetchCameras() {
    console.log('Fetching cameras from WV511...');

    try {
      // WV511's web map loads its camera list as a JS file that assigns a
      // `camera_data` object ({ count, cams: [...] }). Each camera's stream is
      // served at vtc1.roadsummary.com/rtplive/<md5>/playlist.m3u8 (the same
      // URL the site's player page builds). The old geojson export lived on a
      // retired dev host.
      const response = await Axios.get('https://wv511.org/wsvc/gmap.asmx/buildCamerasJSONjs', {
        headers: {
          'Accept': '*/*',
          'Referer': 'https://wv511.org/webmapi.aspx',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
        timeout: 15000,
        responseType: 'text',
      });

      const data = this.parseCameraData(response.data);

      const cameras = data.cams
        .filter(c => c.md5 && (c.description || '').includes('<!--STREAMING:1-->'))
        .map(c => ({
          id: c.md5,
          name: this.cameraName(c),
          url: `https://vtc1.roadsummary.com/rtplive/${encodeURIComponent(c.md5)}/playlist.m3u8`,
          latitude: parseFloat(c.start_lat) || 0,
          longitude: parseFloat(c.start_lng) || 0,
        }));

      console.log(`Found ${cameras.length} active streaming cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching West Virginia cameras:', error.message);
      return [];
    }
  }

  // Pull the `camera_data = {...}` object literal out of the JS file.
  parseCameraData(js) {
    const start = js.indexOf('{', js.indexOf('camera_data'));
    if (start < 0) throw new Error('camera_data not found in WV511 response');
    let depth = 0;
    for (let k = start; k < js.length; k++) {
      if (js[k] === '{') depth++;
      else if (js[k] === '}' && --depth === 0) return JSON.parse(js.slice(start, k + 1));
    }
    throw new Error('Unterminated camera_data in WV511 response');
  }

  // "[BER]I-81 @ 0.5" inside #camDescription, minus the county code and markup.
  cameraName(c) {
    const m = /<div id="camDescription">([\s\S]*?)<span/.exec(c.description || '');
    const text = (m ? m[1] : c.title || c.md5).replace(/<[^>]+>/g, '').replace(/^\[[A-Z]+\]\s*/, '').trim();
    return text || c.title || c.md5;
  }


  async run() {
    this.cleanupStaleAssets();

    if (argv.list) {
      try {
        await this.listCameras();
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      }
      return;
    }

    try {
      const keys = require('../keys.js');
      const account = keys.accounts[this.accountName];
      if (!account) {
        throw new Error(`Account '${this.accountName}' not found in keys.js`);
      }

      const { AtpAgent } = require('@atproto/api');
      this.agent = new AtpAgent({ service: keys.service });

      await this.agent.login({
        identifier: account.identifier,
        password: account.password,
      });

      if (!this.agent.session?.did) {
        console.error('Failed to get DID after login');
        process.exitCode = 1;
        return;
      }

      const cameras = await this.fetchCameras();
      if (cameras.length === 0) {
        console.error('No cameras available');
        process.exitCode = 1;
        return;
      }

      this.ensureAssetDir();

      if (!_.isUndefined(argv.id)) {
        this.chosenCamera = _.find(cameras, { id: argv.id });
        if (!this.chosenCamera) {
          console.error('Could not select a camera');
          process.exitCode = 1;
          return;
        }
        console.log(`ID ${this.chosenCamera.id}: ${this.chosenCamera.name}`);
        this.startTime = new Date();
        await this.downloadVideoSegment(_.sample(TrafficBot.DEFAULT_DURATION_OPTIONS));
      } else {
        const recentIds = this.getRecentCameraIds();
        const filtered = cameras.filter(c => !recentIds.includes(String(c.id)));
        const pool = filtered.length > 0 ? filtered : cameras;

        const MAX_ATTEMPTS = 5;
        const triedIds = new Set();
        let downloaded = false;

        while (!downloaded && triedIds.size < MAX_ATTEMPTS) {
          const available = pool.filter(c => !triedIds.has(c.id));
          if (available.length === 0) break;

          this.chosenCamera = _.sample(available);
          triedIds.add(this.chosenCamera.id);
          if (triedIds.size === 1) this.saveRecentCameraId(this.chosenCamera.id);

          console.log(`ID ${this.chosenCamera.id}: ${this.chosenCamera.name}`);
          this.startTime = new Date();

          try {
            await this.downloadVideoSegment(_.sample(TrafficBot.DEFAULT_DURATION_OPTIONS));
            downloaded = true;
          } catch (error) {
            console.log(`Stream unavailable for camera ${this.chosenCamera.id}, trying another...`);
            await this.sleep(2000);
          }
        }

        if (!downloaded) {
          throw new Error(`All ${triedIds.size} camera attempts failed`);
        }
      }

      this.endTime = new Date();

      if (argv['dry-run']) {
        console.log('Dry run - skipping post to Bluesky');
      } else {
        await this.postToBluesky();
      }
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      this.cleanup();
    }
  }
}

const bot = new WestVirginiaBot();
if (require.main === module) bot.start();
module.exports = WestVirginiaBot;
