const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');
const { addLocations } = require('../cameraLocations.js');

const durationOptions = [60, 90, 120, 180, 480, 960];
const numImagesPerVideoOptions = [15, 30, 45];

class HawaiiBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'hawaii',
      repeatsExpected: true,
      timezone: 'Pacific/Honolulu',
      tzAbbrev: 'HST',
      framerate: 5,
      delayBetweenImageFetches: 120000,
    });
  }

  getDurationOptions() {
    return durationOptions;
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  getTimeout() {
    return (Math.max(...numImagesPerVideoOptions) - 1) * (this.delayBetweenImageFetches * 4) / 1000 + 600;
  }

  getEncodeFlags() { return ['-err_detect', 'ignore_err', '-max_muxing_queue_size', '4096']; }
  getEncodeTimeout(duration) { return Math.max(duration * 10, 300) * 1000; }

  async isCameraAvailable(camera) {
    if (!camera.hasVideo) return true;
    try {
      await Axios.head(camera.url, { timeout: 5000 });
      return true;
    } catch {
      console.log(`Stream 404 for ${camera.id}, trying another...`);
      return false;
    }
  }

  async fetchCameras() {
    console.log('Fetching cameras from GoAkamai...');

    try {
      const response = await Axios.get('http://a.cameraservice.goakamai.org/cameras/?format=cameraPage', {
        headers: {
          'Accept': 'application/json',
          'Origin': 'http://www.goakamai.org',
          'Referer': 'http://www.goakamai.org/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
          'x-icx-copyright': 'ICxTransportationGroup',
          'x-icx-ts': String(Date.now()),
        },
      });

      const data = Array.isArray(response.data) ? response.data : response.data.cameras || [];

      const cameras = data
        .filter(cam => cam.id && cam.image && cam.image.status === 'OK')
        .map(cam => {
          const hasVideo = !!(cam.stream && cam.stream.status === 'OK' && cam.stream.URL);
          return {
            id: cam.id,
            name: cam.description || cam.id,
            url: hasVideo ? cam.stream.URL : cam.image.URL,
            hasVideo,
            latitude: 0,
            longitude: 0,
          };
        });

      const videoCount = cameras.filter(c => c.hasVideo).length;
      const imageCount = cameras.filter(c => !c.hasVideo).length;
      console.log(`Found ${cameras.length} active cameras (${videoCount} video, ${imageCount} image-only)`);
      await addLocations(cameras, async () => {
        const { data: detail } = await Axios.get('http://a.cameraservice.goakamai.org/cameras/', {
          headers: response.config.headers,
          timeout: 30000,
        });
        return new Map(detail.filter(c => c.location?.coordinates)
          .map(c => [String(c.id), [c.location.coordinates.latitude, c.location.coordinates.longitude]]));
      });
      return cameras;
    } catch (error) {
      console.error('Error fetching Hawaii cameras:', error.message);
      return [];
    }
  }
}

const bot = new HawaiiBot();
if (require.main === module) bot.start();
module.exports = HawaiiBot;
