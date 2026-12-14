const test = require('node:test');
const assert = require('node:assert');
const { cleanName, nearestTown, buildPost, STATE_NAMES } = require('../postText.js');

const graphemes = text => [...new Intl.Segmenter('en').segment(text)].length;

const sliceBytes = (text, { byteStart, byteEnd }) => Buffer.from(text).subarray(byteStart, byteEnd).toString();

test('cleanName applies state rules', () => {
  const cases = [
    ['indiana', '1-070-059-4-1 SR 39', 'I-70 at SR 39 (MM 59)'],
    ['northcarolina', 'CCTV07-I40-219E_US29', 'I-40 at US29 (MM 219)'],
    ['massachusetts', 'I-93: I-93-NB-MM16.5-Boston-over Broadway Br: NORTH', 'I-93 NB Boston: over Broadway Br (MM 16.5)'],
    ['florida', '0950_95_S/O_Glades_Rd_M48', 'I-95 south of Glades Rd (MM 48)'],
    ['ohio', 'I-71 at Main St, 12345', 'I-71 at Main St'],
    ['utah', 'I-15 Milepost 300, SLC', 'I-15 MM 300'],
    ['nebraska', 'I-80: Looking East', 'I-80, looking East'],
    ['connecticut', 'CAM 12 I-95 at Exit 3', 'I-95 at Exit 3'],
  ];
  for (const [state, raw, expected] of cases) {
    assert.strictEqual(cleanName(state, raw), expected, `${state}: ${raw}`);
  }
});

test('cleanName re-cases shouting names but keeps codes', () => {
  assert.strictEqual(cleanName('alabama', 'MAIN ST AT 5TH AVE'), 'Main St at 5th Ave');
  assert.strictEqual(cleanName('alabama', 'I-65 @ EXIT 10 NB'), 'I-65 at Exit 10 NB');
  assert.strictEqual(cleanName('alabama', 'US 31 AND SR 3'), 'US 31 and SR 3');
});

test('cleanName leaves New Hampshire road codes alone', () => {
  assert.strictEqual(cleanName('newhampshire', '95 MS'), '95 MS');
});

test('cleanName tidies separators', () => {
  assert.strictEqual(cleanName('texas', 'Loop_410_-_Broadway'), 'Loop 410 - Broadway');
  assert.strictEqual(cleanName('texas', 'IH 35 @ Rundberg'), 'IH 35 at Rundberg');
  assert.strictEqual(cleanName('texas', ''), '');
  assert.strictEqual(cleanName('texas', null), '');
});

test('nearestTown finds the town and ignores missing coordinates', () => {
  assert.strictEqual(nearestTown(39.9612, -82.9988), 'Columbus, OH');
  assert.strictEqual(nearestTown(0, 0), null);
  assert.strictEqual(nearestTown(null, -82.9), null);
});

test('nearestTown returns null far from any town', () => {
  assert.strictEqual(nearestTown(30, -140), null);
});

test('STATE_NAMES covers every state including the Dakotas', () => {
  assert.strictEqual(Object.keys(STATE_NAMES).length, 50);
  assert.strictEqual(STATE_NAMES.northdakota, 'North Dakota');
  assert.strictEqual(STATE_NAMES.southdakota, 'South Dakota');
});

const baseOptions = {
  accountName: 'ohio',
  camera: { name: 'I-71 at Main St', latitude: 39.96, longitude: -83 },
  timeLabel: '7:14 PM - 7:15 PM ET (3x speed)',
  weatherStart: { tempF: 40, description: 'Clear' },
  night: true,
};

test('buildPost lays out heading, place, time, weather and tags', () => {
  const { text } = buildPost(baseOptions);
  assert.strictEqual(text, [
    'I-71 at Main St\n📍 Near Columbus, OH',
    '🕒 7:14 PM - 7:15 PM ET (3x speed)\n🌙 40°F, Clear',
    '#Ohio #TrafficCam',
  ].join('\n\n'));
});

test('buildPost shows weather changes and sunset tags', () => {
  const { text } = buildPost({
    ...baseOptions,
    accountName: 'newyork',
    sunEvent: 'sunset',
    weatherEnd: { tempF: 33, description: 'Snow' },
  });
  assert.match(text, /🌇 7:14 PM/);
  assert.match(text, /❄️ 40→33°F, Clear→Snow/);
  assert.match(text, /#NewYork #Sunset #TrafficCam$/);
});

test('buildPost trims long headings to fit 300 graphemes', () => {
  const { text } = buildPost({ ...baseOptions, camera: { ...baseOptions.camera, name: 'Long Name '.repeat(50) } });
  assert.ok(graphemes(text) <= 300, `post is ${graphemes(text)} graphemes`);
  assert.match(text.split('\n')[0], /…$/);
  assert.match(text, /#Ohio #TrafficCam$/);
});

test('buildPost facets point at the right bytes after emoji', () => {
  const { text, facets } = buildPost({ ...baseOptions, camera: { ...baseOptions.camera, name: '🚗 Ünïcödé Rd' } });
  const [link, ...tags] = facets;
  assert.strictEqual(sliceBytes(text, link.index), 'Near Columbus, OH');
  assert.strictEqual(link.features[0].uri, 'https://www.google.com/maps?q=39.960000,-83.000000');
  assert.deepStrictEqual(tags.map(f => sliceBytes(text, f.index)), ['#Ohio', '#TrafficCam']);
  assert.deepStrictEqual(tags.map(f => f.features[0].tag), ['Ohio', 'TrafficCam']);
});

test('buildPost facets stay correct after trimming', () => {
  const { text, facets } = buildPost({ ...baseOptions, camera: { ...baseOptions.camera, name: '🌉'.repeat(400) } });
  assert.ok(graphemes(text) <= 300);
  assert.strictEqual(sliceBytes(text, facets[0].index), 'Near Columbus, OH');
  assert.strictEqual(sliceBytes(text, facets.at(-1).index), '#TrafficCam');
});

test('buildPost without coordinates has no place or link', () => {
  const { text, facets } = buildPost({ ...baseOptions, camera: { name: 'Somewhere', latitude: 0, longitude: 0 } });
  assert.doesNotMatch(text, /📍/);
  assert.ok(facets.every(f => f.features[0].$type.endsWith('#tag')));
});

test('buildPost uses a title override and note', () => {
  const { text } = buildPost({ ...baseOptions, title: 'I-75 through Ohio 🛣️', note: '⚾ Game day' });
  assert.ok(text.startsWith('I-75 through Ohio 🛣️\n⚾ Game day\n📍 Near Columbus, OH'));
});
