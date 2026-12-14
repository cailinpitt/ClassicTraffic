const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');
const { exec } = require('child_process');

const numImagesPerVideoOptions = [10, 15, 20];

const JANE_BYRNE_CAMERA = {
  id: 'jane-byrne',
  name: 'Jane Byrne Interchange (I-90/94/290)',
  // Live stream, used when it's up; otherwise the HD stills below
  liveUrl: 'https://media.travelmidwest.com:8443/GTIS/IK-0L.stream_GTIS/playlist.m3u8',
  url: 'https://cctv.travelmidwest.com/snapshots/IL-IDOTD1_1_Cook__I-290_4187371_-8765100_1_NONE.jpg',
  hasVideo: false,
  latitude: 41.8799,
  longitude: -87.6545,
};

const SKYDECK_CAMERAS = [
  {
    id: 'skydeck-east',
    name: 'Willis Tower Skydeck (East View)',
    fecnetworkId: '22820',
    pageUrl: 'https://www.earthcam.com/usa/illinois/chicago/skydeck/',
    hasVideo: true,
    isEarthCam: true,
    latitude: 41.8789,
    longitude: -87.6359,
  },
  {
    id: 'skydeck-west',
    name: 'Willis Tower Skydeck (West View)',
    fecnetworkId: '42881',
    pageUrl: 'https://www.earthcam.com/usa/illinois/chicago/skydeck/',
    hasVideo: true,
    isEarthCam: true,
    latitude: 41.8789,
    longitude: -87.6359,
  },
  {
    id: 'skydeck-north',
    name: 'Willis Tower Skydeck (North View)',
    fecnetworkId: '27623',
    pageUrl: 'https://www.earthcam.com/usa/illinois/chicago/skydeck/',
    hasVideo: true,
    isEarthCam: true,
    latitude: 41.8789,
    longitude: -87.6359,
  },
];

const MIDWAY_CAMERA = {
  id: 'midway-airport',
  name: 'Chicago Midway Airport',
  fecnetworkId: '22172',
  pageUrl: 'https://www.earthcam.com/usa/illinois/chicago/midwayairport/',
  hasVideo: true,
  isEarthCam: true,
  latitude: 41.7868,
  longitude: -87.7522,
};

const MIDWAY_YOUTUBE_CAMERA = {
  id: 'midway-airport-youtube',
  name: 'Chicago Midway Airport',
  youtubeId: '67BCsiW-1Io',
  hasVideo: true,
  isYouTube: true,
  latitude: 41.7868,
  longitude: -87.7522,
};

const MILLENNIUM_PARK_CAMERA = {
  id: 'millennium-park',
  name: "Millennium Park",
  wetMetUid: 'e610a1ff04cc219eb91c779e8861c124',
  hasVideo: true,
  isWetMet: true,
  latitude: 41.8817,
  longitude:-87.6248,
};

const CHICAGO_RIVER_CAMERA = {
  id: 'chicago-river',
  name: 'Chicago River',
  wetMetUid: '4f3e81c8ba5bf5a0ff1768c88aba1f8c',
  hasVideo: true,
  isWetMet: true,
  latitude: 41.8887,
  longitude: -87.6281,
};

const CNW_POWERHOUSE_CAMERA = {
  id: 'cnw-powerhouse',
  name: 'Chicago & North Western Power House',
  youtubeId: 'InQ0-b4DkCw',
  hasVideo: true,
  isYouTube: true,
  latitude: 41.8819,
  longitude: -87.6373,
};

const WRIGLEY_CAMERA = {
  id: 'wrigley-field',
  name: 'Wrigley Field',
  shareApiClient: 'tJ90CoLmq7TzrY396Yd88LOc-jcDgi0ca-YNv3MI9rc!.tJ90CoLmq7TzrY396Yd88G8-6CLOrQYCFNszQ91PWAs!.tJ90CoLmq7TzrY396Yd88DGHDxm0NvViWeCn-Q5a6NQ!',
  shareApiContext: 'tJ90CoLmq7TzrY396Yd88DGHDxm0NvViWeCn-Q5a6NQ!',
  hasVideo: true,
  isEarthCamNet: true,
  latitude: 41.947119,
  longitude: -87.656272,
};

class IllinoisBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'illinois',
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 5,
      delayBetweenImageFetches: 300000,
      maxImageCollectionMs: 90 * 60 * 1000,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  getTimeout() {
    return (Math.max(...numImagesPerVideoOptions) - 1) * this.delayBetweenImageFetches / 1000 + 600;
  }

  shouldAbort() {
    if (this.uniqueImageCount === 1) {
      console.error(`Camera ${this.chosenCamera.id}: ${this.chosenCamera.name} is frozen. Exiting`);
      return true;
    }
    return false;
  }

  async resolveCamera(camera) {
    if (!camera.liveUrl) return camera;
    try {
      await Axios.get(camera.liveUrl, { timeout: 10000 });
      return { ...camera, url: camera.liveUrl, hasVideo: true };
    } catch (err) {
      console.log(`Live stream unavailable (${err.message}), using stills`);
      return camera;
    }
  }

  async fetchCameras() {
    console.log('Fetching cameras from IDOT ArcGIS...');

    const base = 'https://services2.arcgis.com/aIrBD8yn1TDTEXoz/arcgis/rest/services/TrafficCamerasTM_Public/FeatureServer/0/query';

    try {
      const countResponse = await Axios.get(base, {
        params: { where: "TooOld='false'", returnCountOnly: true, f: 'json' },
      });
      const total = countResponse.data.count;
      console.log(`Total cameras: ${total}`);

      const pageSize = this.wantAllCameras ? 2000 : 50;
      const offset = Math.floor(Math.random() * Math.max(0, total - pageSize));

      const response = await Axios.get(base, {
        params: {
          where: "TooOld='false'",
          outFields: 'OBJECTID,CameraLocation,CameraDirection,SnapShot,y,x',
          resultOffset: offset,
          resultRecordCount: pageSize,
          f: 'json',
        },
      });

      const cameras = (response.data.features || [])
        .filter(f => f.attributes.SnapShot)
        .map(f => {
          const a = f.attributes;
          const dir = a.CameraDirection && a.CameraDirection !== 'NONE' ? ` (${a.CameraDirection})` : '';
          return {
            id: a.OBJECTID,
            name: `${a.CameraLocation}${dir}`,
            url: a.SnapShot,
            hasVideo: false,
            latitude: a.y || 0,
            longitude: a.x || 0,
          };
        });

      cameras.push(JANE_BYRNE_CAMERA);
      cameras.push(...SKYDECK_CAMERAS);
      cameras.push(MIDWAY_CAMERA);
      cameras.push(MIDWAY_YOUTUBE_CAMERA);
      cameras.push(MILLENNIUM_PARK_CAMERA);
      cameras.push(CHICAGO_RIVER_CAMERA);
      cameras.push(CNW_POWERHOUSE_CAMERA);
      cameras.push(WRIGLEY_CAMERA);
      console.log(`Found ${cameras.length} cameras (including Jane Byrne, Skydeck, and Midway Airport live video)`);
      return cameras;
    } catch (error) {
      console.error('Error fetching cameras:', error.message);
      return [];
    }
  }

  getImageUrl() { return `${this.chosenCamera.url}?t=${Date.now()}`; }
  getImageHeaders() { return { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' }; }

  async getCurrentChunklistUrl() {
    const masterResponse = await Axios.get(this.chosenCamera.url);
    const lines = masterResponse.data.split('\n').filter(l => l.trim() && !l.startsWith('#'));
    if (!lines[0]) throw new Error('No chunklist found in master playlist');
    const base = this.chosenCamera.url.substring(0, this.chosenCamera.url.lastIndexOf('/') + 1);
    return lines[0].startsWith('http') ? lines[0].trim() : base + lines[0].trim();
  }

  async downloadVideoSegment(duration) {
    console.log(`Recording ${duration}s of video from ${this.chosenCamera.name} in 60s segments...`);

    const SEG_DURATION = (this.chosenCamera.isEarthCam || this.chosenCamera.isEarthCamNet || this.chosenCamera.isYouTube || this.chosenCamera.isWetMet) ? 300 : 60;
    const numSegments = Math.ceil(duration / SEG_DURATION);
    const segmentPaths = [];

    const getNextUrl = () => {
      if (this.chosenCamera.isEarthCam) return this.getEarthCamStreamUrl(this.chosenCamera.fecnetworkId, this.chosenCamera.pageUrl);
      if (this.chosenCamera.isEarthCamNet) return this.getEarthCamNetStreamUrl(this.chosenCamera.shareApiClient, this.chosenCamera.shareApiContext);
      if (this.chosenCamera.isWetMet) return this.getWetMetStreamUrl(this.chosenCamera.wetMetUid);
      if (this.chosenCamera.isYouTube) return Promise.resolve(null); // URL not needed; yt-dlp handles fetching inline
      return this.getCurrentChunklistUrl();
    };

    // Pre-fetch the first URL before the loop starts
    let nextUrlPromise = getNextUrl();

    for (let i = 0; i < numSegments; i++) {
      const segDuration = Math.min(SEG_DURATION, duration - i * SEG_DURATION);
      const segPath = `${this.assetDirectory}seg-${i}.ts`;
      console.log(`Segment ${i + 1}/${numSegments} (${segDuration}s)...`);

      let chunklistUrl;
      try {
        chunklistUrl = await nextUrlPromise;
      } catch (err) {
        console.log(`Failed to get chunklist for segment ${i + 1}: ${err.message}`);
        // Fetch fresh for next segment before skipping
        if (i + 1 < numSegments) {
          nextUrlPromise = getNextUrl();
        }
        continue;
      }

      const referer = this.chosenCamera.isEarthCam ? 'https://www.earthcam.com/'
        : this.chosenCamera.isEarthCamNet ? 'https://share.earthcam.net/'
        : null;
      const earthCamFlags = referer ? `-headers 'Referer: ${referer}\\r\\n' ` : '';
      // For YouTube: streamlink downloads HLS segments using its own Python HTTP client,
      // which respects --force-ipv4 at the socket level. This avoids the problem where
      // yt-dlp/ffmpeg use different IPv6 source addresses than the one the CDN URL was
      // signed for, causing 403s. ffmpeg reads the piped bytes and makes no network calls.
      const captureCmd = this.chosenCamera.isYouTube
        ? `streamlink -o - "https://www.youtube.com/watch?v=${this.chosenCamera.youtubeId}" best | ffmpeg -y -t ${segDuration} -i pipe:0 -map 0:v:0 -c copy "${segPath}"`
        : `ffmpeg -y -rw_timeout 15000000 -t ${segDuration} ${earthCamFlags}-i "${chunklistUrl}" -map 0:v:0 -c copy "${segPath}"`;

      await new Promise((resolve) => {
        exec(captureCmd, { timeout: (segDuration + 30) * 1000 }, (error, _stdout, stderr) => {
          if (Fs.existsSync(segPath) && Fs.statSync(segPath).size > 100 * 1024) {
            segmentPaths.push(segPath);
          } else {
            const reason = error ? error.message : 'file too small or missing';
            console.log(`Segment ${i + 1} failed: ${reason}`);
            if (stderr) console.log(`ffmpeg stderr: ${stderr.slice(-500)}`);
            if (Fs.existsSync(segPath)) Fs.removeSync(segPath);
          }
          resolve();
        });

        // Pre-fetch next URL while this segment is recording
        if (i + 1 < numSegments) {
          const prefetchAfterMs = Math.max(0, (segDuration - 10) * 1000);
          setTimeout(() => {
            nextUrlPromise = getNextUrl();
          }, prefetchAfterMs);
        }
      });
    }

    if (segmentPaths.length === 0) {
      throw new Error('No segments captured');
    }

    console.log(`Captured ${segmentPaths.length}/${numSegments} segments, concatenating...`);
    const tempPath = `${this.assetDirectory}raw.ts`;

    await new Promise((resolve, reject) => {
      exec(`cat ${segmentPaths.map(p => `"${p}"`).join(' ')} > "${tempPath}"`, (error) => {
        if (error) return reject(error);
        resolve();
      });
    });

    segmentPaths.forEach(p => Fs.removeSync(p));

    const setpts = this.getSetpts(duration);
    const outputDurationS = duration / this.videoSpeedFactor;
    const targetBitrateKbps = Math.floor((90 * 1024 * 1024 * 8) / outputDurationS / 1000);
    const encodeCmd = `ffmpeg -y -i "${tempPath}" -c:v libx264 -preset ultrafast -b:v ${targetBitrateKbps}k -pix_fmt yuv420p -vf "setpts=${setpts}*PTS" -an "${this.pathToVideo}"`;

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

const bot = new IllinoisBot();
if (require.main === module) bot.start();
module.exports = IllinoisBot;
