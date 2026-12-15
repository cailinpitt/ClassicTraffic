// Builds the text of a camera post: a readable camera name, the nearest town,
// time, weather and hashtags.

const STATE_NAMES = {
  alabama: 'Alabama', alaska: 'Alaska', arizona: 'Arizona', arkansas: 'Arkansas', california: 'California',
  colorado: 'Colorado', connecticut: 'Connecticut', delaware: 'Delaware', florida: 'Florida', georgia: 'Georgia',
  hawaii: 'Hawaii', idaho: 'Idaho', illinois: 'Illinois', indiana: 'Indiana', iowa: 'Iowa', kansas: 'Kansas',
  kentucky: 'Kentucky', louisiana: 'Louisiana', maine: 'Maine', maryland: 'Maryland', massachusetts: 'Massachusetts',
  michigan: 'Michigan', minnesota: 'Minnesota', mississippi: 'Mississippi', missouri: 'Missouri', montana: 'Montana',
  nebraska: 'Nebraska', nevada: 'Nevada', newhampshire: 'New Hampshire', newjersey: 'New Jersey',
  newmexico: 'New Mexico', newyork: 'New York', northcarolina: 'North Carolina', northdakota: 'North Dakota',
  ohio: 'Ohio', oklahoma: 'Oklahoma', oregon: 'Oregon', pennsylvania: 'Pennsylvania', rhodeisland: 'Rhode Island',
  southcarolina: 'South Carolina', southdakota: 'South Dakota', tennessee: 'Tennessee', texas: 'Texas', utah: 'Utah',
  vermont: 'Vermont', virginia: 'Virginia', washington: 'Washington', westvirginia: 'West Virginia',
  wisconsin: 'Wisconsin', wyoming: 'Wyoming',
};

const MAX_POST_GRAPHEMES = 300;
// A camera farther than this from any town just gets the state tag
const MAX_TOWN_MILES = 15;

// --- Camera names ---------------------------------------------------------

// Words that stay capitalised when an ALL CAPS name is re-cased
const KEEP_UPPER = new Set(['US', 'SR', 'CR', 'NB', 'SB', 'EB', 'WB', 'NE', 'NW', 'SE', 'SW', 'MM', 'MP', 'MLK',
  'USA', 'UIC', 'CSAH', 'RWIS', 'TH', 'VT', 'MD', 'DE', 'PA', 'NC', 'NH', 'NJ', 'NY', 'VA', 'WV', 'KY', 'TN', 'KS', 'MO']);

// Words that read as words, not codes, when re-casing
const SMALL_WORDS = new Set(['AT', 'OF', 'TO', 'ON', 'AND', 'THE', 'BEFORE', 'AFTER', 'NEAR']);
const STREET_WORDS = new Set(['ST', 'RD', 'DR', 'LN', 'PL', 'CT', 'AVE', 'WAY']);

const isShouting = name => {
  const letters = name.replace(/[^A-Za-z]/g, '');
  return letters.length > 0 && letters.replace(/[^A-Z]/g, '').length / letters.length >= 0.85;
};

// Re-case the ALL CAPS words of a name, leaving mixed-case words and codes alone
function titleCase(name) {
  return name.replace(/\b[A-Z]+(?:'[A-Z]+)?\b|\b\d+(?:ST|ND|RD|TH)\b/g, (word, offset) => {
    if (/^\d/.test(word)) return word.toLowerCase();
    if (SMALL_WORDS.has(word)) return offset === 0 ? word[0] + word.slice(1).toLowerCase() : word.toLowerCase();
    // Route prefixes like SH-51 or US 30
    const isRoute = word.length <= 3 && !STREET_WORDS.has(word) && /^[- ]?\d/.test(name.slice(offset + word.length));
    if (KEEP_UPPER.has(word) || isRoute || word.length === 1) return word;
    if (word.length === 2 && !STREET_WORDS.has(word)) return word;
    return word[0] + word.slice(1).toLowerCase();
  });
}

// Source-specific codes that mean nothing to a reader
const STATE_RULES = {
  // "1-070-059-4-1 SR 39" is I-70 near mile 59; "01-006-011-cam1 US421 ..." has a district code
  indiana: name => name
    .replace(/^1-0*(\d+)-0*(\d+)-\d-\d\s+(?:@\s*)?(.*)$/, (_, route, mile, rest) => `I-${route} at ${rest} (MM ${mile})`)
    .replace(/^\d\d-\d{3}-\d{3}-cam\d+\s+/i, ''),
  // "CCTV07-I40-219E_US29" is I-40 at mile 219, US 29
  northcarolina: name => name
    .replace(/^CCTV\d+-(I|US|NC)(\d+)(BYP)?-([\d.]*)[A-Z]?(?:_(.*))?$/, (_, type, route, bypass, mile, cross) =>
      [`${type}-${route}${bypass ? ' Bypass' : ''}`, cross && `at ${cross}`, mile && `(MM ${mile})`].filter(Boolean).join(' '))
    .replace(/^CCTV\d+-/, ''),
  georgia: name => name.replace(/^[A-Z]+-[A-Z0-9_]+:\s*/, '')
    .replace(/\(([A-Z])([A-Z ]+)\)$/, (_, first, rest) => `(${first}${rest.toLowerCase()})`),
  colorado: name => name.replace(/\s+:\s+/g, ', '),
  california: name => name.replace(/\(\d+\)\s*/, '').replace(/\s+:\s+/g, ', '),
  southdakota: name => name.replace(/^([A-Za-z][A-Za-z .']{2,})-(?=\d|east|west|north|south)/i, '$1, '),
  connecticut: name => name.replace(/^CAM\s+\d+\s+/, ''),
  maryland: name => name.replace(/\s*\((?:C|CAM )\d+\)/g, '').replace(/^RWIS\s+/, ''),
  tennessee: name => name.replace(/\s*\(R\d-\d+\)/, ''),
  florida: name => name.replace(/^\d{4}[A-Z]?_(\d+)_(.*)_M(\d+)$/, 'I-$1 $2 (MM $3)').replace(/S\/O[_ ]/, 'south of ')
    .replace(/N\/O[_ ]/, 'north of ').replace(/^\d{4}[A-Z]?[_ ]+/, '').replace(/\s+\d{4}\/\d+$/, ''),
  ohio: name => name.replace(/,\s*\d{3,5}$/, ''),
  vermont: name => name.replace(/\s*CCTV(-\d+)?/g, ''),
  utah: name => name.replace(/,\s*[A-Z]{2,3}$/, '').replace(/Milepost/g, 'MM'),
  iowa: name => name.replace(/^[^:]+:\s*(?:(?:CR|CB|DM|DQ|SC|WL|QC|AM|MC)\s*-\s*)?/, '').replace(/^RWIS\s*-\s*/, '')
    .replace(/:\s*R\d+:.*$/, ''),
  // "I-93: I-93-NB-MM16.5-Boston-over Broadway Br: NORTH"
  massachusetts: name => name.replace(/^[^:]+:\s*/, '').replace(/:\s*(NORTH|SOUTH|EAST|WEST)$/, '')
    .replace(/-(NB|SB|EB|WB)-/, ' $1 ').replace(/\bMM([\d.]+)-([^-]+)-(.*)$/, '$2: $3 (MM $1)')
    .replace(/-b\/w /, ': between ').replace(/\bx(\d+)\b/g, 'Exit $1'),
  nebraska: name => name.replace(/:\s*Looking (\w+)$/i, ', looking $1'),
};

function cleanName(accountName, raw) {
  const original = String(raw ?? '').trim();
  let name = STATE_RULES[accountName] ? STATE_RULES[accountName](original) : original;
  name = name
    .replace(/_-_/g, ' - ')
    .replace(/_/g, ' ')
    .replace(/\s*@\s*(?:at\s+)?/gi, ' at ')
    .replace(/\bT\.H\.\s*/g, 'Hwy ')
    .replace(/\bU\.S\.\s*/g, 'US ')
    .replace(/\s+:\s+/g, ' at ')
    .replace(/\s+/g, ' ')
    .replace(/^at\s+/, '')
    .trim();
  // New Hampshire names are mostly road codes ("95 MS"), so leave their case be
  if (accountName !== 'newhampshire' && isShouting(original)) name = titleCase(name);
  return name || original;
}

// --- Nearest town ----------------------------------------------------------

let places = null;

// "Columbus, OH" for coordinates in or near a town, otherwise null. Big cities
// win over small places inside their reach, because distance is measured to the
// town's edge rather than its centre.
function nearestTown(lat, lng) {
  if (!lat || !lng) return null;
  places = places || require('./data/us-places.json');
  const milesPerLng = 69.17 * Math.cos(lat * Math.PI / 180);
  let best = null;
  let bestMiles = MAX_TOWN_MILES;
  for (const [name, state, placeLat, placeLng, radius] of places) {
    if (Math.abs(placeLat - lat) > 0.6) continue;
    const miles = Math.hypot((placeLat - lat) * 69.05, (placeLng - lng) * milesPerLng) - radius;
    if (miles < bestMiles) {
      bestMiles = miles;
      best = `${name}, ${state}`;
    }
  }
  return best;
}

// --- Post ------------------------------------------------------------------

function weatherEmoji(description, night) {
  if (/thunder/i.test(description)) return '⛈️';
  if (/snow/i.test(description)) return '❄️';
  if (/fog/i.test(description)) return '🌫️';
  if (/drizzle|shower/i.test(description)) return '🌦️';
  if (/rain/i.test(description)) return '🌧️';
  if (/overcast/i.test(description)) return '☁️';
  if (/partly/i.test(description)) return night ? '☁️' : '⛅';
  if (/clear/i.test(description)) return night ? '🌙' : /mostly/i.test(description) ? '🌤️' : '☀️';
  return '🌡️';
}

function weatherLine(start, end, night) {
  if (!start) return null;
  const tempChanged = end && Math.abs(end.tempF - start.tempF) >= 3;
  const descChanged = end && end.description !== start.description;
  const temp = tempChanged ? `${Math.round(start.tempF)}→${Math.round(end.tempF)}°F` : `${Math.round(start.tempF)}°F`;
  const description = descChanged ? `${start.description}→${end.description}` : start.description;
  return `${weatherEmoji(descChanged ? end.description : start.description, night)} ${temp}, ${description}`;
}

const graphemes = text => [...new Intl.Segmenter('en').segment(text)].length;

/**
 * @param {object} options
 * @param {string} options.accountName
 * @param {{name: string, latitude: number, longitude: number}} options.camera
 * @param {string} [options.title] - used as-is instead of the camera name (road trips)
 * @param {string} [options.note]
 * @param {string} options.timeLabel - e.g. "7:14 PM - 7:15 PM ET (3x speed)"
 * @param {'sunrise'|'sunset'} [options.sunEvent]
 * @param {{tempF: number, description: string}} [options.weatherStart]
 * @param {{tempF: number, description: string}} [options.weatherEnd]
 * @param {boolean} [options.night]
 * @param {string[]} [options.extraTags] - e.g. ['WinterStorm']
 * @returns {{text: string, facets: object[]}}
 */
function buildPost({ accountName, camera, title, note, timeLabel, sunEvent, weatherStart, weatherEnd, night, extraTags = [] }) {
  const state = STATE_NAMES[accountName];
  const hasCoordinates = !!(camera.latitude && camera.longitude);
  const town = hasCoordinates ? nearestTown(camera.latitude, camera.longitude) : null;
  const place = hasCoordinates ? (town ? `Near ${town}` : 'Map') : null;
  const clock = sunEvent === 'sunrise' ? '🌅' : sunEvent === 'sunset' ? '🌇' : '🕒';

  const tags = [];
  if (state) tags.push(state.replace(/ /g, ''));
  if (sunEvent) tags.push(sunEvent === 'sunrise' ? 'Sunrise' : 'Sunset');
  tags.push(...extraTags.filter(tag => /^[A-Za-z][A-Za-z0-9]*$/.test(tag)));
  tags.push('TrafficCam');

  const assemble = heading => [
    [heading, note, place && `📍 ${place}`, camera.credit && `📷 ${camera.credit}`].filter(Boolean).join('\n'),
    [`${clock} ${timeLabel}`, weatherLine(weatherStart, weatherEnd, night)].filter(Boolean).join('\n'),
    tags.map(tag => `#${tag}`).join(' '),
  ].join('\n\n');

  let heading = title || cleanName(accountName, camera.name);
  let text = assemble(heading);
  while (graphemes(text) > MAX_POST_GRAPHEMES && heading.length > 10) {
    heading = `${heading.replace(/…$/, '').slice(0, -10).trim()}…`;
    text = assemble(heading);
  }

  // Facets are located by byte offset
  const facet = (start, value, feature) => {
    const byteStart = Buffer.byteLength(text.slice(0, start));
    return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(value) }, features: [feature] };
  };
  const facets = [];
  if (place) {
    const uri = `https://www.google.com/maps?q=${camera.latitude.toFixed(6)},${camera.longitude.toFixed(6)}`;
    facets.push(facet(text.indexOf(`📍 ${place}`) + '📍 '.length, place, { $type: 'app.bsky.richtext.facet#link', uri }));
  }
  let from = text.lastIndexOf('\n\n');
  for (const tag of tags) {
    from = text.indexOf(`#${tag}`, from);
    facets.push(facet(from, `#${tag}`, { $type: 'app.bsky.richtext.facet#tag', tag }));
  }
  return { text, facets };
}

module.exports = { buildPost, cleanName, nearestTown, STATE_NAMES };
