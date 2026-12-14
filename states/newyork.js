const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');
const argv = require('minimist')(process.argv.slice(2));

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];

const TIMES_SQUARE_PAGE_URL = 'https://www.earthcam.com/usa/newyork/timessquare/index.php';

const TIMES_SQUARE_CAMERAS = [
  {
    id: 'times-square-47th',
    name: 'Times Square (47th & Broadway)',
    fecnetworkId: 'hdtimes10',
    pageUrl: TIMES_SQUARE_PAGE_URL,
    hasVideo: true,
    isEarthCam: true,
    latitude: 40.7580,
    longitude: -73.9855,
  },
  {
    id: 'times-square-street',
    name: 'Times Square (Street Cam)',
    fecnetworkId: '9974',
    pageUrl: TIMES_SQUARE_PAGE_URL,
    hasVideo: true,
    isEarthCam: true,
    latitude: 40.7580,
    longitude: -73.9855,
  },
  {
    id: 'times-square-crossroads',
    name: 'Times Square (Crossroads)',
    fecnetworkId: '15559',
    pageUrl: TIMES_SQUARE_PAGE_URL,
    hasVideo: true,
    isEarthCam: true,
    latitude: 40.7580,
    longitude: -73.9855,
  },
  {
    id: 'times-square-north',
    name: 'Times Square (North View)',
    fecnetworkId: '485',
    pageUrl: TIMES_SQUARE_PAGE_URL,
    hasVideo: true,
    isEarthCam: true,
    latitude: 40.7580,
    longitude: -73.9855,
  },
  {
    id: 'times-square-south',
    name: 'Times Square (South View 4K)',
    fecnetworkId: '1415',
    pageUrl: TIMES_SQUARE_PAGE_URL,
    hasVideo: true,
    isEarthCam: true,
    latitude: 40.7580,
    longitude: -73.9855,
  },
  {
    id: 'times-square-fancam',
    name: 'Times Square (FanCam)',
    fecnetworkId: '4717',
    pageUrl: TIMES_SQUARE_PAGE_URL,
    hasVideo: true,
    isEarthCam: true,
    latitude: 40.7580,
    longitude: -73.9855,
  },
];

class NewYorkBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'newyork',
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async getVideoUrl() {
    return this.chosenCamera.isEarthCam
      ? this.getEarthCamStreamUrl(this.chosenCamera.fecnetworkId, this.chosenCamera.pageUrl)
      : this.chosenCamera.url;
  }

  getCaptureFlags() {
    return this.chosenCamera.isEarthCam
      ? `-rw_timeout 15000000 -headers 'Referer: https://www.earthcam.com/\\r\\n'`
      : '-rw_timeout 15000000';
  }

  // 511NY moved to the CARS platform (Nov 2026): the whole camera list now comes
  // from one public JSON endpoint, like Colorado/Indiana/Minnesota. Views are
  // WMP (HLS video) or STILL_IMAGE.
  async fetchCameras(options = {}) {
    console.log('Fetching cameras from New York DOT...');

    try {
      const response = await Axios.get('https://nysdottg.carsprogram.org/cameras_v1/api/cameras', {
        headers: {
          'Accept': 'application/json',
          'Origin': 'https://511ny.org',
          'Referer': 'https://511ny.org/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
        timeout: 30000,
      });

      const cameras = (response.data || [])
        .filter(cam => cam.public && cam.active !== false && cam.views && cam.views.length > 0 && cam.views[0].url)
        .map(cam => {
          const view = cam.views[0];
          return {
            id: cam.id,
            name: cam.name || view.name,
            url: view.url,
            hasVideo: view.type === 'WMP',
            latitude: cam.location?.latitude || 0,
            longitude: cam.location?.longitude || 0,
          };
        });

      // Highway search (road trip): return everything and let the caller
      // filter by name, fixed cameras included.
      if (options.search || options.limit || this.wantAllCameras) return [...cameras, ...TIMES_SQUARE_CAMERAS];

      // Give each fixed camera the same per-run odds as any NYSDOT camera.
      const grandTotal = cameras.length + TIMES_SQUARE_CAMERAS.length;
      if (Math.random() < TIMES_SQUARE_CAMERAS.length / grandTotal) {
        console.log(`Returning ${TIMES_SQUARE_CAMERAS.length} fixed cameras`);
        return [...TIMES_SQUARE_CAMERAS];
      }

      const videoCount = cameras.filter(c => c.hasVideo).length;
      console.log(`${cameras.length} cameras (${videoCount} video, ${cameras.length - videoCount} image-only)`);
      return cameras;
    } catch (error) {
      console.error('Error fetching New York cameras:', error.message);
      return [];
    }
  }

  async fetchAllCameras(highway) {
    return this.fetchCameras({ search: highway, limit: 500 });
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
      console.log(`ID ${this.chosenCamera.id}: ${this.chosenCamera.name} (${this.chosenCamera.hasVideo ? 'video' : 'image'})`);
      this.ensureAssetDir();

      this.startTime = new Date();

      if (this.chosenCamera.hasVideo) {
        const duration = _.sample(TrafficBot.DEFAULT_DURATION_OPTIONS);
        await this.captureVideoWithRetries(cameras, duration);
      } else {
        const numImages = this.getNumImages();
        console.log(`Downloading ${numImages} images every ${this.delayBetweenImageFetches / 1000}s...`);
        for (let i = 0; i < numImages; i++) {
          await this.downloadImage(i);
          if (i < numImages - 1) await this.sleep(this.delayBetweenImageFetches);
        }

        if (this.shouldAbort()) {
          return;
        }

        await this.createVideo();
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

const bot = new NewYorkBot();
if (require.main === module) bot.start();
module.exports = NewYorkBot;
