const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];

const KITTY_BREW_CAMERA = {
  id: 'kitty-brew',
  name: 'Kitty Brew Cat Cafe',
  url: 'https://kittybrew.lorexddns.net:8888/stream3/index.m3u8',
  hasVideo: true,
  latitude: 39.35096988742476,
  longitude: -84.32375557204591,
};

class OhioBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'ohio',
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
      threadProbability: 0.25,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async fetchCameras() {
    const threeMonthsFromNow = new Date();
    threeMonthsFromNow.setMonth(threeMonthsFromNow.getMonth() + 3);

    const year = threeMonthsFromNow.getFullYear();
    const month = threeMonthsFromNow.getMonth() + 1;
    const day = threeMonthsFromNow.getDate();
    const dateStr = `${year}-${month}-${day}`;

    const ohgoUrl = `https://api.ohgo.com/road-markers/multi-markers?before=${dateStr}`;
    console.log(`Fetching cameras from API (before=${dateStr})...`);

    try {
      const response = await Axios.get(ohgoUrl);
      const cameraMarkers = response.data.CameraMarkers || [];

      const cameras = [];
      cameraMarkers.forEach((marker) => {
        if (marker.Cameras && marker.Cameras.length > 0) {
          marker.Cameras.forEach((camera, index) => {
            cameras.push({
              id: `${marker.Id}-${index}`,
              name: marker.Description,
              url: camera.LargeURL,
              hasVideo: false,
              location: marker.Location,
              latitude: marker.Latitude,
              longitude: marker.Longitude
            });
          });
        }
      });

      cameras.push(KITTY_BREW_CAMERA);
      console.log(`Fetched ${cameras.length} cameras from API`);
      return cameras;
    } catch (error) {
      console.error('Error fetching cameras:', error.message);
      return [];
    }
  }
}

const bot = new OhioBot();
if (require.main === module) bot.start();
module.exports = OhioBot;
