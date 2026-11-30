const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');

// NMRoads' live video server (rtmp://video.nmroads.com) went dark in Nov 2026
// and the site no longer plays video, so New Mexico posts image timelapses
// from the per-camera snapshots instead (320x240, refreshed about once a
// minute; served over plain HTTP only).
const numImagesPerVideoOptions = [15, 30, 45, 60];

class NewMexicoBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'newmexico',
      timezone: 'America/Denver',
      tzAbbrev: 'MT',
      framerate: 5,
      delayBetweenImageFetches: 60000,
    });
  }

  getImageHeaders() {
    return {
      'Referer': 'https://nmroads.com/',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
    };
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  // Worst case: every interval backed off 4x for duplicates, plus encode/post.
  getTimeout() {
    return (Math.max(...numImagesPerVideoOptions) - 1) * (this.delayBetweenImageFetches * 4) / 1000 + 600;
  }

  async fetchCameras() {
    console.log('Fetching cameras from NMRoads...');

    try {
      const response = await Axios.get('https://servicev5.nmroads.com/RealMapWAR/GetCameraInfo', {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
        timeout: 15000,
      });

      const cameras = (response.data.cameraInfo || [])
        .filter(cam => cam.enabled && cam.snapshotFile)
        .map(cam => ({
          id: cam.name,
          name: cam.title,
          url: cam.snapshotFile,
          hasVideo: false,
          latitude: cam.lat || 0,
          longitude: cam.lon || 0,
        }));

      console.log(`Found ${cameras.length} cameras with snapshots`);
      return cameras;
    } catch (error) {
      console.error('Error fetching New Mexico cameras:', error.message);
      return [];
    }
  }
}

const bot = new NewMexicoBot();
if (require.main === module) bot.start();
module.exports = NewMexicoBot;
