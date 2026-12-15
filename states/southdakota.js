const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');

const numImagesPerVideoOptions = [10, 15, 20];

class SouthDakotaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'southdakota',
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 5,
      delayBetweenImageFetches: 600000,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  getTimeout() {
    return (Math.max(...numImagesPerVideoOptions) - 1) * this.delayBetweenImageFetches / 1000 + 600;
  }

  async fetchLayer(layer) {
    const response = await Axios.get(`https://sd.cdn.iteris-atis.com/geojson/icons/metadata/icons.${layer}.geojson`, {
      headers: {
        'Referer': 'https://www.sd511.org/',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        'Accept': 'application/json',
      },
      timeout: 30000,
    });
    return response.data.features || [];
  }

  async fetchCameras() {
    console.log('Fetching cameras from SD511...');

    try {
      // Highway cameras, then the cameras at road weather stations
      const layers = await Promise.all(['cameras', 'rwis'].map(layer => this.fetchLayer(layer)));
      const cameras = [];
      const seen = new Set();
      const staleBefore = Date.now() / 1000 - 24 * 60 * 60;

      layers.forEach((features, layerIndex) => {
        const isStation = layerIndex > 0;
        for (const f of features) {
          const p = f.properties;
          if (!p || !p.cameras || p.cameras.length === 0) continue;

          const coords = f.geometry?.coordinates || [0, 0];
          const latitude = parseFloat(coords[1]);
          const longitude = parseFloat(coords[0]);

          for (const cam of p.cameras) {
            if (!cam.image || seen.has(cam.image)) continue;
            if (isStation && cam.updateTime < staleBefore) continue;
            seen.add(cam.image);

            cameras.push({
              id: `${isStation ? 'rwis-' : ''}${f.id}-${cam.id}`,
              extraView: isStation,
              name: cam.description || `${p.name} - ${cam.name}`,
              url: cam.image,
              latitude,
              longitude,
            });
          }
        }
      });

      console.log(`Found ${cameras.length} camera views`);
      return cameras;
    } catch (error) {
      console.error('Error fetching South Dakota cameras:', error.message);
      return [];
    }
  }

}

const bot = new SouthDakotaBot();
if (require.main === module) bot.start();
module.exports = SouthDakotaBot;
