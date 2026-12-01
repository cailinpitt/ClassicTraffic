const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');
const { exec } = require('child_process');
const argv = require('minimist')(process.argv.slice(2));


class MissouriBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'missouri',
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  // MoDOT's tisvc CameraStream URLs (~40% of cameras) return 403 unless the
  // request carries the Traveler map's Referer/Origin, as the browser sends.
  // The other hosts ignore the headers.
  getCaptureFlags() {
    return '-rw_timeout 15000000 -headers "Referer: https://traveler.modot.org/map/\\r\\nOrigin: https://traveler.modot.org\\r\\n"';
  }

  // tisvc CameraStream URLs answer with a 303 to a tokenized Wowza playlist.
  // ffmpeg's own redirect handling gets a 403 there, so resolve the redirect
  // first and hand ffmpeg the final playlist URL. Other hosts pass through.
  async getVideoUrl() {
    const url = this.chosenCamera.url;
    if (!url.includes('traveler.modot.org/tisvc/')) return url;
    try {
      const res = await Axios.get(url, {
        headers: { 'Referer': 'https://traveler.modot.org/map/', 'Origin': 'https://traveler.modot.org' },
        maxRedirects: 0,
        timeout: 15000,
        validateStatus: s => s >= 300 && s < 400,
      });
      if (res.headers.location) return new URL(res.headers.location, url).toString();
    } catch (err) {
      console.log(`Could not resolve MoDOT stream redirect: ${err.message}`);
    }
    return url;
  }

  async fetchCameras() {
    console.log('Fetching cameras from MoDOT...');

    try {
      const response = await Axios.get('https://traveler.modot.org/timconfig/feed/desktop/StreamingCams2.json', {
        headers: {
          'Referer': 'https://traveler.modot.org/map/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const cameras = response.data
        .filter(cam => cam.html)
        .map(cam => {
          const idMatch = cam.html.match(/MODOT_CAM_(\d+)/);
          return {
            id: idMatch ? idMatch[1] : cam.location,
            name: cam.location,
            url: cam.html,
            latitude: cam.y || 0,
            longitude: cam.x || 0,
          };
        });

      console.log(`Found ${cameras.length} cameras with HLS streams`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Missouri cameras:', error.message);
      return [];
    }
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

      if (!_.isUndefined(argv.id)) {
        this.chosenCamera = _.find(cameras, { id: argv.id });
      } else {
        const recentIds = this.getRecentCameraIds();
        const filtered = cameras.filter(c => !recentIds.includes(String(c.id)));
        const pool = filtered.length > 0 ? filtered : cameras;
        this.chosenCamera = _.sample(pool);
      }

      if (!this.chosenCamera) {
        console.error('Could not select a camera');
        process.exitCode = 1;
        return;
      }

      this.saveRecentCameraId(this.chosenCamera.id);
      console.log(`ID ${this.chosenCamera.id}: ${this.chosenCamera.name}`);
      this.ensureAssetDir();

      this.startTime = new Date();

      const duration = !_.isUndefined(argv.duration)
        ? parseInt(argv.duration, 10)
        : _.sample(TrafficBot.DEFAULT_DURATION_OPTIONS);
      // Several MoDOT stream hosts go down for long stretches (sfs02/04/07
      // serve ~28% of cameras), and a dead stream fails within seconds, so
      // allow more attempts than the default.
      await this.captureVideoWithRetries(cameras, duration, 6);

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

const bot = new MissouriBot();
if (require.main === module) bot.start();
module.exports = MissouriBot;
