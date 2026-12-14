// Coordinates for the sources whose camera lists don't include them.
//
// Where a source publishes locations somewhere else, they're fetched live.
// Montana, Wyoming and Rhode Island don't, so theirs come from
// data/camera-locations.json (see scripts/build-camera-locations.js).

const Axios = require('axios');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
};

const MAP_QUERY = `query ($input: MapFeaturesArgs!) {
  mapFeaturesQuery(input: $input) {
    mapFeatures { uri bbox }
    error { message }
  }
}`;

/**
 * Locations from a 511 site's map query, keyed by camera number.
 * @param {string} site - e.g. https://511ia.org
 * @returns {Promise<Map<string, number[]>>} id -> [latitude, longitude]
 */
async function get511Locations(site) {
  const { data } = await Axios.post(`${site}/api/graphql`, {
    query: MAP_QUERY,
    // Zoomed in far enough that nothing is clustered
    variables: { input: { north: 50, south: 24, east: -60, west: -130, zoom: 18, layerSlugs: ['normalCameras'] } },
  }, { headers: { ...HEADERS, Language: 'en', Origin: site }, timeout: 30000 });

  return new Map(data.data.mapFeaturesQuery.mapFeatures
    .filter(f => f.bbox)
    .map(f => [f.uri.split('/')[1], [f.bbox[1], f.bbox[0]]]));
}

let saved = null;

/** The saved locations for one state: key -> [latitude, longitude] */
function savedLocations(state) {
  saved = saved || require('./data/camera-locations.json');
  return new Map(Object.entries(saved[state] || {}));
}

/**
 * Set latitude and longitude on the cameras a lookup knows about. A location
 * only improves a post, so a failed lookup is logged and the run carries on.
 * @param {object[]} cameras
 * @param {() => Map|Promise<Map>} lookup
 * @param {(camera: object) => string} [keyOf]
 */
async function addLocations(cameras, lookup, keyOf = camera => String(camera.id)) {
  try {
    const locations = await lookup();
    for (const camera of cameras) {
      const found = locations.get(keyOf(camera));
      if (found) [camera.latitude, camera.longitude] = found;
    }
    const located = cameras.filter(c => c.latitude && c.longitude).length;
    console.log(`Located ${located} of ${cameras.length} cameras`);
  } catch (error) {
    console.log(`Camera locations unavailable: ${error.message}`);
  }
  return cameras;
}

module.exports = { addLocations, get511Locations, savedLocations };
