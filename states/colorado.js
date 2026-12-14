const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];

class ColoradoBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'colorado',
      timezone: 'America/Denver',
      tzAbbrev: 'MT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async fetchCameras() {
    console.log('Fetching cameras from CDOT...');

    try {
      const response = await Axios.get('https://cotg.carsprogram.org/cameras_v1/api/cameras', {
        headers: {
          'Accept': 'application/json',
          'Origin': 'https://www.cotrip.org',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const cameras = response.data
        .filter(cam => cam.active && cam.public && cam.views && cam.views.length > 0)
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
      console.error('Error fetching CDOT cameras:', error.message);
      return [];
    }
  }
}

const bot = new ColoradoBot();
if (require.main === module) bot.start();
module.exports = ColoradoBot;
