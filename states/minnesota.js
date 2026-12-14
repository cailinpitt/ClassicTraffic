const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];

class MinnesotaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'minnesota',
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getImageUrl() { return `${this.chosenCamera.url}?t=${Date.now()}`; }
  getImageHeaders() { return { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' }; }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async fetchCameras() {
    console.log('Fetching cameras from MnDOT...');

    try {
      const response = await Axios.get('https://mntg.carsprogram.org/cameras_v1/api/cameras', {
        headers: {
          'Accept': 'application/json',
          'Origin': 'https://511mn.org',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const cameras = response.data
        .filter(cam => (cam.active !== false) && cam.public && cam.views && cam.views.length > 0)
        .map(cam => {
          const view = cam.views[0];
          const isVideo = view.type === 'WMP';
          return {
            id: String(cam.id),
            name: cam.name,
            url: isVideo ? view.url : view.url,
            hasVideo: isVideo,
            latitude: cam.location?.latitude || 0,
            longitude: cam.location?.longitude || 0,
          };
        })
        .filter(cam => cam.url);

      const videoCount = cameras.filter(c => c.hasVideo).length;
      const imageCount = cameras.filter(c => !c.hasVideo).length;
      console.log(`Found ${cameras.length} active cameras (${videoCount} video, ${imageCount} image-only)`);
      return cameras;
    } catch (error) {
      console.error('Error fetching MnDOT cameras:', error.message);
      return [];
    }
  }
}

const bot = new MinnesotaBot();
if (require.main === module) bot.start();
module.exports = MinnesotaBot;
