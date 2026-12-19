const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];
const CAMERAS_PER_PAGE = 10;

// NC video streams require a per-stream secure token (img.isVideoAuthRequired).
// The token is minted by NC's IVDS backend, the same platform Pennsylvania uses.
const NC_AUTH_URL = 'https://vds.nc.insight-atms.com/api/SecureTokenUri/GetSecureTokenUriBySourceId';

class NorthCarolinaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'northcarolina',
      repeatsExpected: true,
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
    return this.getAuthenticatedVideoUrl(this.chosenCamera.imageId, this.chosenCamera.url);
  }

  // NC's stream servers now reject the minted token (401) unless the request
  // carries the 511 site's Referer/Origin, as the browser player sends.
  getCaptureFlags() {
    return ['-rw_timeout', '15000000', '-headers', 'Referer: https://nc.prod.traveliq.co/\\r\\nOrigin: https://nc.prod.traveliq.co\\r\\n'];
  }

  // Mint a secure token for a video stream and append it to the stream URL.
  // Step 1: ask the NC 511 site for the stream's auth data. Step 2: exchange it
  // for a token query string via NC's IVDS endpoint. Step 3: append the token.
  async getAuthenticatedVideoUrl(imageId, originalVideoUrl) {
    console.log('Authenticating video stream...');

    const authResp = await Axios.get(`https://nc.prod.traveliq.co/Camera/GetVideoUrl?imageId=${imageId}`, {
      headers: {
        Cookie: this.session.cookies,
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        'X-Requested-With': 'XMLHttpRequest',
        '__requestverificationtoken': this.session.token,
      },
    });

    // A string response is already the final URL; an object needs exchanging.
    if (typeof authResp.data === 'string') {
      return authResp.data;
    }

    const tokenResp = await Axios.post(NC_AUTH_URL, authResp.data, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        'Origin': 'https://nc.prod.traveliq.co',
        'Referer': 'https://nc.prod.traveliq.co/',
      },
    });

    console.log('Video stream authenticated');
    return originalVideoUrl + tokenResp.data;
  }

  async getSession() { return this.get511DotSession('https://nc.prod.traveliq.co/cctv'); }

  async fetchCameras(options = {}) {
    console.log('Fetching cameras from North Carolina DOT...');

    try {
      const session = await this.getSession();
      this.session = session;

      const apiHeaders = {
        '__requestverificationtoken': session.token,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Cookie': session.cookies,
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      };

      const makeQuery = (start, length) => ({
        columns: [
          { data: null, name: '' },
          { name: 'sortOrder', s: true },
          { name: 'county', s: true },
          { name: 'roadway', s: true },
          { data: 4, name: '' },
        ],
        order: [
          { column: 1, dir: 'asc' },
          { column: 3, dir: 'asc' },
        ],
        start,
        length,
        search: { value: options.search || '' },
      });

      const makeUrl = (query) =>
        `https://nc.prod.traveliq.co/List/GetData/Cameras?query=${encodeURIComponent(JSON.stringify(query))}&lang=en`;

      let response;
      if (options.limit) {
        response = await Axios.get(makeUrl(makeQuery(0, options.limit)), { headers: apiHeaders });
      } else {
        const countResponse = await Axios.get(makeUrl(makeQuery(0, 1)), { headers: apiHeaders });
        const totalCameras = countResponse.data.recordsTotal;
        console.log(`Total cameras: ${totalCameras}`);
        const maxPage = Math.ceil(totalCameras / CAMERAS_PER_PAGE);
        const randomStart = Math.floor(Math.random() * maxPage) * CAMERAS_PER_PAGE;
        console.log(`Fetching page at offset ${randomStart}...`);
        response = await this.get511Page(makeUrl, makeQuery, randomStart, CAMERAS_PER_PAGE, totalCameras, apiHeaders);
      }

      const data = response.data;
      console.log(`Fetched ${data.data.length} cameras`);

      const cameras = data.data
        .filter(cam => {
          const img = cam.images && cam.images[0];
          return img && !img.disabled && !img.blocked;
        })
        .map(cam => {
          const img = cam.images[0];
          const coordMatch = cam.latLng?.geography?.wellKnownText?.match(
            /POINT \(([^ ]+) ([^ ]+)\)/
          );
          const longitude = coordMatch ? parseFloat(coordMatch[1]) : 0;
          const latitude = coordMatch ? parseFloat(coordMatch[2]) : 0;
          const hasVideo = !!(img.videoUrl && !img.videoDisabled);

          return {
            id: cam.id,
            name: cam.location || cam.roadway,
            url: hasVideo ? img.videoUrl : `https://nc.prod.traveliq.co${img.imageUrl}`,
            imageId: img.id,
            hasVideo,
            latitude,
            longitude,
          };
        });

      const videoCount = cameras.filter(c => c.hasVideo).length;
      const imageCount = cameras.filter(c => !c.hasVideo).length;
      console.log(`${cameras.length} cameras (${videoCount} video, ${imageCount} image-only)`);
      return cameras;
    } catch (error) {
      console.error('Error fetching North Carolina cameras:', error.message);
      return [];
    }
  }

  async fetchAllCameras(highway) {
    return this.fetchCameras({ search: highway, limit: 500 });
  }
}

const bot = new NorthCarolinaBot();
if (require.main === module) bot.start();
module.exports = NorthCarolinaBot;
