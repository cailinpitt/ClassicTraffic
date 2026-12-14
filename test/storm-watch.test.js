const test = require('node:test');
const assert = require('node:assert');
const {
  screenAlert, alertKeys, alertStates, checkCaps, buildNote, pointInGeometry,
  isDaylight, chooseCamera, launchCommand, CAPS,
} = require('../scripts/storm-watch.js');

const alerts = require('./fixtures/nws-alerts.json').features;
const zone = require('./fixtures/nws-zone-AKZ318.json').geometry;
const byArea = text => alerts.find(a => a.properties.areaDesc.includes(text));
const fog = byArea('Los Banos');
const flood = byArea('Wilkes');
const skagway = byArea('Skagway');
const haines = byArea('Haines');

const NOW = new Date('2026-12-14T22:00:00Z');
const NC_MIDDAY = new Date('2026-12-14T18:00:00Z');

test('screens out alerts that have not started or are about to end', () => {
  assert.match(screenAlert(fog, NOW), /^starts /);
  assert.strictEqual(screenAlert(flood, NOW), null);
  assert.strictEqual(screenAlert(skagway, NOW), null);
  assert.match(screenAlert(flood, new Date('2026-12-14T23:30:00Z')), /^ends in 15 min/);
  const tornado = { ...flood, properties: { ...flood.properties, event: 'Tornado Warning' } };
  assert.strictEqual(screenAlert(tornado, NOW), 'event not covered');
  const cancelled = { ...flood, properties: { ...flood.properties, parameters: { VTEC: ['/O.CAN.KRNK.FF.W.0042.000000T0000Z-261214T2345Z/'] } } };
  assert.strictEqual(screenAlert(cancelled, NOW), 'VTEC CAN');
});

test('finds the states an alert covers', () => {
  assert.deepStrictEqual(alertStates(flood), ['northcarolina']);
  assert.deepStrictEqual(alertStates(skagway), ['alaska']);
  assert.deepStrictEqual(alertStates(fog), ['california']);
  const marine = { properties: { geocode: { UGC: ['AMZ250', 'GMZ655', 'NCZ001'] } } };
  assert.deepStrictEqual(alertStates(marine), ['northcarolina']);
});

test('one warning sent as two messages counts as one alert', () => {
  const posted = [{ at: NOW.toISOString(), state: 'alaska', event: 'Winter Storm Warning', keys: alertKeys(skagway) }];
  assert.ok(alertKeys(skagway).includes('PAJK.WS.W.0020'));
  assert.strictEqual(
    checkCaps(posted, { state: 'alaska', event: 'Winter Storm Warning', keys: alertKeys(haines) }, NOW),
    'already posted for this alert',
  );
  assert.strictEqual(checkCaps(posted, { state: 'northcarolina', event: 'Flash Flood Warning', keys: alertKeys(flood) }, NOW), null);
});

test('enforces the caps', () => {
  const entry = (state, event, hoursAgo, key) => ({
    at: new Date(NOW - hoursAgo * 3600000).toISOString(), state, event, keys: [key],
  });
  const ask = (history, state, event) => checkCaps(history, { state, event, keys: ['new'] }, NOW);

  assert.match(ask([entry('iowa', 'Blizzard Warning', 2, 'a')], 'iowa', 'Blizzard Warning'), /last 20h/);
  assert.strictEqual(ask([entry('iowa', 'Blizzard Warning', 21, 'a')], 'iowa', 'Blizzard Warning'), null);
  assert.match(ask([entry('iowa', 'Blizzard Warning', 21, 'a'), entry('iowa', 'Dense Fog Advisory', 3, 'b')], 'iowa', 'Ice Storm Warning'), /state cap/);
  const busy = Array.from({ length: CAPS.perDay }, (_, i) => entry(`s${i}`, 'Winter Storm Warning', 1, `k${i}`));
  assert.match(ask(busy, 'texas', 'Ice Storm Warning'), /daily cap/);
  assert.strictEqual(ask([entry('iowa', 'Blizzard Warning', 25, 'a'), entry('iowa', 'Blizzard Warning', 30, 'b')], 'iowa', 'Ice Storm Warning'), null);
});

test('writes a note with the end time in the state timezone', () => {
  assert.strictEqual(buildNote(flood, 'America/New_York', 'ET', NOW), '🌊 Flash Flood Warning in effect until 6:45 PM ET');
  assert.strictEqual(buildNote(skagway, 'America/Anchorage', 'AKT', NOW), '❄️ Winter Storm Warning in effect until 3 PM AKT');
  assert.strictEqual(buildNote(skagway, 'America/Anchorage', 'AKT', new Date('2026-12-13T20:00:00Z')),
    '❄️ Winter Storm Warning in effect until Mon 3 PM AKT');
  const open = { properties: { ...skagway.properties, ends: null } };
  assert.strictEqual(buildNote(open, 'America/Anchorage', 'AKT', NOW), '❄️ Winter Storm Warning in effect');
});

test('matches points against warning polygons and zone outlines', () => {
  assert.ok(pointInGeometry([-81.16, 36.146], flood.geometry), 'Wilkesboro');
  assert.ok(!pointInGeometry([-80.84, 35.22], flood.geometry), 'Charlotte');
  assert.ok(pointInGeometry([-135.3139, 59.4583], zone), 'Skagway');
  assert.ok(!pointInGeometry([-134.42, 58.30], zone), 'Juneau');
  const donut = {
    type: 'MultiPolygon',
    coordinates: [[[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]]],
  };
  assert.ok(pointInGeometry([2, 2], donut));
  assert.ok(!pointInGeometry([5, 5], donut));
  assert.ok(pointInGeometry([5, 5], { type: 'GeometryCollection', geometries: [zone, { type: 'Polygon', coordinates: [[[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] }] }));
});

test('only posts in daylight', () => {
  assert.ok(isDaylight(36.146, -81.16, NC_MIDDAY));
  assert.ok(!isDaylight(36.146, -81.16, NOW), '5pm ET in December');
  assert.ok(!isDaylight(36.146, -81.16, new Date('2026-12-14T21:30:00Z')), 'sun still up but sets within the hour');
});

test('chooses a picked camera, then a video camera, inside the area', () => {
  const cam = (id, lng, lat, extra = {}) => ({ id, name: id, longitude: lng, latitude: lat, ...extra });
  const cameras = [
    cam('outside', -80.84, 35.22, { hasVideo: true }),
    cam('still', -81.15, 36.15, { hasVideo: false }),
    cam('video', -81.14, 36.16, { hasVideo: true }),
    cam('picked', -81.13, 36.15, { hasVideo: false }),
    cam('nocoords', 0, 0, { hasVideo: true }),
  ];
  const base = { geometry: flood.geometry, canUse: () => true, now: NC_MIDDAY };
  assert.strictEqual(chooseCamera(cameras, { ...base, pickedIds: new Set(['picked']) }).id, 'picked');
  assert.strictEqual(chooseCamera(cameras, base).id, 'video');
  assert.strictEqual(chooseCamera(cameras, { ...base, recentIds: ['video', 'picked'] }).id, 'still');
  assert.strictEqual(chooseCamera(cameras, { ...base, canUse: c => c.hasVideo === false, recentIds: ['still'] }).id, 'picked');
  assert.strictEqual(chooseCamera(cameras, { ...base, now: NOW }), null);
});

test('quotes the bot command for the shell', () => {
  const cmd = launchCommand('georgia', 'truist-park', "❄️ Winter Storm Warning in effect until Tue 6 PM ET", 'WinterStorm');
  assert.match(cmd, /run-bot\.sh georgia --lock-key georgia-storm --id truist-park --note '❄️ Winter Storm Warning in effect until Tue 6 PM ET' --tag WinterStorm$/);
  assert.match(launchCommand('x', "it's", 'n', 'T'), /--id 'it'\\''s'/);
});

test('adds the storm hashtag to the post', () => {
  const { buildPost } = require('../postText.js');
  const { text, facets } = buildPost({
    accountName: 'iowa', camera: { name: 'I-80 at Exit 1', latitude: 0, longitude: 0 }, timeLabel: '1 PM - 2 PM CT',
    note: '❄️ Blizzard Warning in effect until 6 PM CT', extraTags: ['Blizzard', 'not a tag'],
  });
  assert.match(text, /#Iowa #Blizzard #TrafficCam$/);
  assert.deepStrictEqual(facets.map(f => f.features[0].tag), ['Iowa', 'Blizzard', 'TrafficCam']);
});
