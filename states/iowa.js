const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');
const { exec } = require('child_process');
const { addLocations, get511Locations } = require('../cameraLocations.js');

const numImagesPerVideoOptions = [15, 30, 45, 60, 75, 90];

const GRAPHQL_URL = 'https://511ia.org/api/graphql';
const GRAPHQL_QUERY = `query ($input: ListArgs!) {
  listCameraViewsQuery(input: $input) {
    cameraViews {
      category
      title
      uri
      url
      sources {
        type
        src
      }
    }
    totalRecords
  }
}`;

class IowaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'iowa',
      repeatsExpected: true,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 60000,
    });
  }

  getImageUrl() { return `${this.chosenCamera.url}?t=${Date.now()}`; }
  getImageHeaders() { return { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' }; }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async fetchCameras() {
    console.log('Fetching cameras from 511 Iowa...');

    try {
      const cameras = [];
      let offset = 0;
      const limit = 100;
      let totalRecords = Infinity;

      while (offset < totalRecords) {
        const response = await Axios.post(GRAPHQL_URL, {
          query: GRAPHQL_QUERY,
          variables: {
            input: {
              west: -180,
              south: -85,
              east: 180,
              north: 85,
              sortDirection: 'DESC',
              sortType: 'ROADWAY',
              freeSearchTerm: '',
              classificationsOrSlugs: [],
              recordLimit: limit,
              recordOffset: offset,
            },
          },
        }, {
          headers: {
            'Content-Type': 'application/json',
            'Accept': '*/*',
            'Origin': 'https://511ia.org',
            'Referer': 'https://511ia.org/list/cameras',
            'Language': 'en',
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
          },
        });

        const data = response.data.data.listCameraViewsQuery;
        totalRecords = data.totalRecords;

        for (const view of data.cameraViews) {
          if (!view.url) continue;

          const uriParts = view.uri.split('/');
          const id = uriParts[1] || view.uri;

          const hlsSource = view.sources?.find(s => s.type === 'application/x-mpegURL');
          const hasVideo = view.category === 'VIDEO' && !!hlsSource;

          const baseUrl = view.url.replace(/\?\d+$/, '');

          cameras.push({
            id,
            name: view.title,
            url: hasVideo ? hlsSource.src : baseUrl,
            hasVideo,
            latitude: 0,
            longitude: 0,
          });
        }

        offset += limit;
      }

      const videoCount = cameras.filter(c => c.hasVideo).length;
      const imageCount = cameras.filter(c => !c.hasVideo).length;
      console.log(`Found ${cameras.length} cameras (${videoCount} video, ${imageCount} image-only)`);
      await addLocations(cameras, () => get511Locations('https://511ia.org'));
      return cameras;
    } catch (error) {
      console.error('Error fetching 511 Iowa cameras:', error.message);
      return [];
    }
  }


  async downloadVideoSegment(duration) {
    this.getSetpts(duration);
    console.log(`Recording ${duration}s of video from ${this.chosenCamera.name} at ${this.videoSpeedFactor}x...`);

    const tempPath = `${this.assetDirectory}raw.ts`;
    const MIN_FILE_SIZE = 500 * 1024;

    const captureCmd = `ffmpeg -y -rw_timeout 15000000 -t ${duration} -i "${this.chosenCamera.url}" -map 0:v:0 -c copy "${tempPath}"`;

    await new Promise((resolve, reject) => {
      exec(captureCmd, { timeout: (duration + 60) * 1000 }, (error) => {
        if (Fs.existsSync(tempPath) && Fs.statSync(tempPath).size > MIN_FILE_SIZE) {
          return resolve();
        }
        if (error) return reject(error);
        resolve();
      });
    });

    const encodeCmd = `ffmpeg -y -i "${tempPath}" -c:v libx264 -preset ultrafast -crf 28 -maxrate 10M -bufsize 20M -pix_fmt yuv420p -vf "setpts=${this.getSetpts(duration)}*PTS" -an "${this.pathToVideo}"`;

    await new Promise((resolve, reject) => {
      exec(encodeCmd, { timeout: (duration * 2 + 300) * 1000 }, (error) => {
        if (error) return reject(error);
        resolve();
      });
    });

    Fs.removeSync(tempPath);

    const stats = Fs.statSync(this.pathToVideo);
    const fileSizeInMB = stats.size / (1024 * 1024);
    console.log(`Video saved: ${this.pathToVideo} (${fileSizeInMB.toFixed(2)} MB)`);
  }
}

const bot = new IowaBot();
if (require.main === module) bot.start();
module.exports = IowaBot;
