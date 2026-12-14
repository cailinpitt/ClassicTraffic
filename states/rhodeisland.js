const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');
const { exec } = require('child_process');
const { addLocations, savedLocations } = require('../cameraLocations.js');


const CAMERA_PAGES = [
  'https://www.dot.ri.gov/travel/cameras_metro.php',
  'https://www.dot.ri.gov/travel/cameras_eastbay.php',
  'https://www.dot.ri.gov/travel/cameras_ncounty.php',
  'https://www.dot.ri.gov/travel/cameras_bstonenorth.php',
  'https://www.dot.ri.gov/travel/cameras_scounty.php',
  'https://www.dot.ri.gov/travel/cameras_westbay.php',
];

class RhodeIslandBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'rhodeisland',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
    });
  }

  // The Wowza CDN rejects the stream (HTTP 403) unless the RIDOT camera page
  // is sent as the Referer.
  getCaptureFlags() { return '-rw_timeout 15000000 -headers "Referer: https://www.dot.ri.gov/\\r\\n"'; }

  // Wowza playlists need a short-lived hdnts token, which RIDOT's page fetches
  // per view from /includes/getStreamUrl.php. Sign the chosen camera right
  // before capture; only the top-level playlist is signed, so a long capture
  // outlives the token fine.
  async getVideoUrl() {
    const cam = this.chosenCamera;
    const response = await Axios.get('https://www.dot.ri.gov/includes/getStreamUrl.php', {
      params: { path: cam.path, _: Date.now() },
      headers: {
        'Referer': cam.referer || 'https://www.dot.ri.gov/travel/',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      },
      timeout: 15000,
    });
    if (!response.data?.url) throw new Error(`RIDOT did not return a signed URL for ${cam.id}`);
    return response.data.url;
  }

  // RIDOT pages list each camera as
  //   <li><a id="camNNN" class="open-player" ...><img ... alt="Camera at ..."></a>NAME<img src="img/LIVE_STREAM...
  // with a click handler that passes an unsigned Wowza path to
  // openSignedVideoPopup('/1/<a>/<b>/hls/live/playlist.m3u8'). The page signs it
  // on demand via /includes/getStreamUrl.php (see getVideoUrl).
  parseCamerasFromHtml(html) {
    const cameras = [];
    const names = new Map();
    const nameRegex = /<a id="(cam\d+)" class="open-player"[^>]*>[\s\S]*?<\/a>([^<]*)/g;
    const pathRegex = /getElementById\("(cam\d+)"\)[\s\S]{0,200}?openSignedVideoPopup\('([^']+\.m3u8)'\)/g;
    let match;
    while ((match = nameRegex.exec(html)) !== null) {
      const name = match[2].replace(/&amp;/g, '&').trim();
      if (name) names.set(match[1], name);
    }
    while ((match = pathRegex.exec(html)) !== null) {
      const [, elId, path] = match;
      cameras.push({ name: names.get(elId) || elId, path });
    }
    return cameras;
  }


  async fetchCameras() {
    console.log('Fetching cameras from RIDOT...');

    try {
      const seen = new Set();
      const cameras = [];

      for (const pageUrl of CAMERA_PAGES) {
        const response = await Axios.get(pageUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
          },
          timeout: 15000,
        });

        const parsed = this.parseCamerasFromHtml(response.data);
        for (const cam of parsed) {
          if (!seen.has(cam.path)) {
            seen.add(cam.path);
            cameras.push({
              // '/1/<stream>/<key>/hls/live/playlist.m3u8' -> '<stream>', stable per camera
              id: cam.path.split('/')[2],
              name: cam.name,
              path: cam.path,
              url: `https://cdn3.wowza.com${cam.path}`,
              referer: pageUrl,
              latitude: 0,
              longitude: 0,
            });
          }
        }
      }

      console.log(`Found ${cameras.length} unique streaming cameras`);
      await addLocations(cameras, () => savedLocations('rhodeisland'), c => c.name);
      return cameras;
    } catch (error) {
      console.error('Error fetching Rhode Island cameras:', error.message);
      return [];
    }
  }
}

const bot = new RhodeIslandBot();
if (require.main === module) bot.start();
module.exports = RhodeIslandBot;
