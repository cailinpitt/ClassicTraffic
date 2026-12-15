// FAA WeatherCams: aviation weather cameras at airports and mountain passes.
//
// The FAA's Weather Camera Program gave permission to use the same feed as its
// website, including the website's Referer header, and asked only for credit.
// Each camera keeps about six hours of pictures, so a timelapse needs no waiting.

const Axios = require('axios');
const Fs = require('fs-extra');
const Path = require('path');

const API = 'https://weathercams.faa.gov/api';
const HEADERS = { 'User-Agent': 'ClassicTraffic/1.0 (+https://classictraffic.fyi)', Referer: 'https://weathercams.faa.gov/' };
const CACHE_FILE = Path.join(__dirname, 'cron', 'faa-sites.json');
const CACHE_MS = 6 * 60 * 60 * 1000;

// A camera whose last picture is older than this is skipped
const MAX_STALE_MS = 90 * 60 * 1000;
// Fewest pictures worth a timelapse
const MIN_FRAMES = 12;
const DAY_MS = 24 * 60 * 60 * 1000;

const STATE_CODES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA',
  kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI',
  minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', newhampshire: 'NH',
  newjersey: 'NJ', newmexico: 'NM', newyork: 'NY', northcarolina: 'NC', northdakota: 'ND', ohio: 'OH', oklahoma: 'OK',
  oregon: 'OR', pennsylvania: 'PA', rhodeisland: 'RI', southcarolina: 'SC', southdakota: 'SD', tennessee: 'TN',
  texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', westvirginia: 'WV', wisconsin: 'WI',
  wyoming: 'WY',
};

const DIRECTIONS = { North: 'north', South: 'south', East: 'east', West: 'west', NorthEast: 'northeast',
  NorthWest: 'northwest', SouthEast: 'southeast', SouthWest: 'southwest' };

/**
 * How often a run in a state shows an FAA camera: a little for a state with one
 * site, up to half for a state with dozens, so a few cameras don't repeat.
 * @param {number} cameraCount
 */
function faaShare(cameraCount) {
  return Math.min(0.5, 0.1 + 0.02 * cameraCount);
}

/** The credit line for a post: the FAA, and whoever hosts the camera. */
function creditFor(site) {
  const host = String(site.attribution || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return host ? `FAA WeatherCams · ${host}` : 'FAA WeatherCams';
}

function cameraName(site, camera) {
  const name = String(site.siteName).replace(/\s+/g, ' ').trim();
  const direction = DIRECTIONS[camera.cameraDirection];
  return direction ? `${name}, looking ${direction}` : name;
}

async function loadSites() {
  try {
    const cached = JSON.parse(Fs.readFileSync(CACHE_FILE, 'utf8'));
    if (Date.now() - cached.fetchedAt < CACHE_MS) return cached.sites;
  } catch { /* no cache yet */ }

  const { data } = await Axios.get(`${API}/sites`, { headers: HEADERS, timeout: 30000 });
  const sites = data.payload.filter(s => s.country === 'US' && s.siteActive && !s.siteInMaintenance).map(s => ({
    siteId: s.siteId, siteName: s.siteName, state: s.state, latitude: s.latitude, longitude: s.longitude,
    sunrise: s.sunrise, sunset: s.sunset, attribution: s.attribution,
    cameras: (s.cameras || []).filter(c => !c.cameraInMaintenance && !c.cameraOutOfOrder).map(c => ({
      cameraId: c.cameraId, cameraDirection: c.cameraDirection, cameraLastSuccess: c.cameraLastSuccess,
      latitude: c.latitude, longitude: c.longitude,
    })),
  }));
  Fs.ensureDirSync(Path.dirname(CACHE_FILE));
  Fs.writeFileSync(CACHE_FILE, JSON.stringify({ fetchedAt: Date.now(), sites }));
  return sites;
}

/**
 * A state's cameras that are working and have reported lately.
 * @param {string} accountName - e.g. 'montana'
 * @param {number} [now]
 * @returns {Promise<object[]>} cameras, with `faa` marking them as FAA's
 */
async function faaCameras(accountName, now = Date.now()) {
  const state = STATE_CODES[accountName];
  if (!state) return [];
  const cameras = [];
  for (const site of await loadSites()) {
    if (site.state !== state) continue;
    for (const camera of site.cameras) {
      if (!camera.cameraLastSuccess || now - Date.parse(camera.cameraLastSuccess) > MAX_STALE_MS) continue;
      cameras.push({
        id: `faa-${site.siteId}-${camera.cameraId}`,
        name: cameraName(site, camera),
        url: null,
        hasVideo: false,
        latitude: camera.latitude || site.latitude,
        longitude: camera.longitude || site.longitude,
        credit: creditFor(site),
        faa: { siteId: site.siteId, cameraId: camera.cameraId, sunrise: site.sunrise, sunset: site.sunset },
      });
    }
  }
  return cameras;
}

/**
 * The last whole day of light at a site, from sunrise to sunset. The feed gives
 * the next sunrise and sunset: if the sunset comes first it is day now, and the
 * last whole day ended yesterday.
 * @param {{sunrise: string, sunset: string}} site
 * @param {number} now
 * @returns {[number, number]} start and end, in epoch milliseconds
 */
function lastDay({ sunrise, sunset }, now = Date.now()) {
  const next = iso => {
    const t = Date.parse(iso);
    return t - DAY_MS * Math.floor((t - now) / DAY_MS);
  };
  const nextSunrise = next(sunrise);
  const nextSunset = next(sunset);
  const isDay = nextSunset < nextSunrise;
  // By day, today's sunrise has passed but its sunset hasn't, so the last whole
  // day is yesterday's. By night, it is the day that just ended.
  return [nextSunrise - (isDay ? 2 : 1) * DAY_MS, nextSunset - DAY_MS];
}

/**
 * A camera's pictures for a timelapse, oldest first: the last 24 hours, or the
 * last whole day from sunrise to sunset (falling back to 24 hours where the sun
 * doesn't rise and set, as in the Alaskan winter).
 * @param {object} camera - from faaCameras
 * @param {'day'|'24h'} kind
 * @param {number} [now]
 * @returns {Promise<{frames: {url: string, at: Date}[], title: string}>}
 */
async function faaFrames(camera, kind = '24h', now = Date.now()) {
  const { siteId, cameraId } = camera.faa;
  let [start, end, title] = [now - DAY_MS, now, '24-Hour Timelapse'];
  if (kind === 'day') {
    const [dayStart, dayEnd] = lastDay(camera.faa, now);
    if (dayEnd - dayStart > 3 * 60 * 60 * 1000 && dayEnd - dayStart < DAY_MS) [start, end, title] = [dayStart, dayEnd, 'Sunrise to Sunset'];
  }
  const { data } = await Axios.get(`${API}/sites/${siteId}/images`, {
    params: { startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString() },
    headers: HEADERS,
    timeout: 60000,
  });
  const frames = (data.payload || [])
    .filter(image => image.cameraId === cameraId)
    .map(image => ({ url: image.imageUri, at: new Date(image.imageDatetime) }))
    .sort((a, b) => a.at - b.at);
  return { frames, title };
}

module.exports = { faaCameras, faaFrames, lastDay, faaShare, creditFor, cameraName, HEADERS, MIN_FRAMES };
