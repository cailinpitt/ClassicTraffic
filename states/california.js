const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];
const NUM_DISTRICTS = 12;

class CaliforniaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'california',
      repeatsExpected: true,
      timezone: 'America/Los_Angeles',
      tzAbbrev: 'PT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async fetchCameras() {
    if (!this.wantAllCameras) return this.fetchDistrict(_.random(1, NUM_DISTRICTS));
    const all = [];
    for (let district = 1; district <= NUM_DISTRICTS; district++) {
      // Camera ids are only unique within a district
      all.push(...(await this.fetchDistrict(district)).map(c => ({ ...c, id: `${district}-${c.id}` })));
    }
    return all;
  }

  async fetchDistrict(district) {
    const districtPadded = String(district).padStart(2, '0');
    const url = `https://cwwp2.dot.ca.gov/data/d${district}/cctv/cctvStatusD${districtPadded}.json`;

    console.log(`Fetching cameras from Caltrans District ${district}...`);

    try {
      const response = await Axios.get(url, {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const entries = response.data?.data || [];

      const cameras = entries
        .filter(entry => entry.cctv?.inService === 'true')
        .map(entry => {
          const cam = entry.cctv;
          const loc = cam.location;
          return {
            id: cam.index,
            name: loc.locationName,
            url: cam.imageData?.static?.currentImageURL,
            streamingUrl: cam.imageData?.streamingVideoURL || '',
            hasVideo: !!cam.imageData?.streamingVideoURL,
            latitude: parseFloat(loc.latitude) || 0,
            longitude: parseFloat(loc.longitude) || 0,
          };
        })
        .filter(cam => cam.url || cam.streamingUrl);

      console.log(`Found ${cameras.length} active cameras in District ${district}`);
      return cameras;
    } catch (error) {
      console.error(`Error fetching District ${district} cameras:`, error.message);
      return [];
    }
  }

  async getVideoUrl() {
    return this.chosenCamera.streamingUrl;
  }

  async isCameraAvailable(camera) {
    if (!camera.hasVideo) return true;
    try {
      await Axios.head(camera.streamingUrl, { timeout: 5000 });
      return true;
    } catch {
      console.log(`Stream 404 for ${camera.id}, trying another...`);
      return false;
    }
  }
}

const bot = new CaliforniaBot();
if (require.main === module) bot.start();
module.exports = CaliforniaBot;
