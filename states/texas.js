const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');
const { exec } = require('child_process');
const argv = require('minimist')(process.argv.slice(2));

const CAMERAS_PER_PAGE = 10;

const MAPLARGE_HOST = 'https://dtx-e-cdn.maplarge.com';
const CAMERA_TABLE = 'appgeo/cameraPoint';

// DriveTexas dropped the route/jurisdiction columns and now returns them
// inside a JSON string in `metadata`.
function parseMetadata(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

class TexasBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'texas',
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
    });
  }

  async fetchCameras() {
    console.log('Fetching cameras from DriveTexas...');

    const request = {
      action: 'table/query',
      query: {
        table: { name: CAMERA_TABLE },
        select: { type: 'geo.dot' },
        where: [],
        take: 10000,
        start: 0,
      },
    };

    // The CDN serves a stale cached body for this exact query, and the stream
    // tokens inside it expire 300s after issue — so ask for a fresh one.
    const response = await Axios.get(`${MAPLARGE_HOST}/Api/ProcessDirect`, {
      params: { request: JSON.stringify(request), _: Date.now() },
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      },
      timeout: 30000,
    });

    const data = response.data;
    if (!data || !data.data || !data.data.data) {
      throw new Error('Unexpected response format from MapLarge API');
    }

    // MapLarge returns columnar data: { field: [val0, val1, ...], ... }
    const cols = data.data.data;
    const missing = ['id', 'active', 'problemstream', 'httpsurl', 'description', 'name']
      .filter((c) => !cols[c]);
    if (missing.length) {
      throw new Error(`MapLarge response missing columns: ${missing.join(', ')}`);
    }
    const count = cols.id.length;

    const cameras = [];
    for (let i = 0; i < count; i++) {
      if (cols.active[i] !== 1 || cols.problemstream[i] !== 0 || !cols.httpsurl[i]) continue;
      const meta = parseMetadata(cols.metadata?.[i]);
      cameras.push({
        id: cols.id[i],
        name: cols.description[i] || cols.name[i],
        description: cols.description[i],
        route: meta.route,
        jurisdiction: meta.jurisdiction,
        url: cols.httpsurl[i],
        latitude: 0,
        longitude: 0,
      });
    }

    console.log(`Total active cameras with video: ${cameras.length}`);
    return cameras;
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

      // Select a random page of cameras, then pick one
      if (!_.isUndefined(argv.id)) {
        this.chosenCamera = _.find(cameras, c => c.id == argv.id);
      } else {
        const recentIds = this.getRecentCameraIds();
        const filtered = cameras.filter(c => !recentIds.includes(String(c.id)));
        const pool = filtered.length > 0 ? filtered : cameras;
        const page = _.sampleSize(pool, CAMERAS_PER_PAGE);
        this.chosenCamera = _.sample(page);
      }

      if (!this.chosenCamera) {
        console.error('Could not select a camera');
        process.exitCode = 1;
        return;
      }

      this.saveRecentCameraId(this.chosenCamera.id);
      console.log(`ID ${this.chosenCamera.id}: ${this.chosenCamera.name} - ${this.chosenCamera.description} (${this.chosenCamera.jurisdiction})`);
      this.ensureAssetDir();

      this.startTime = new Date();

      const duration = _.sample(TrafficBot.DEFAULT_DURATION_OPTIONS);
      await this.captureVideoWithRetries(cameras, duration);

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

const bot = new TexasBot();
if (require.main === module) bot.start();
module.exports = TexasBot;
