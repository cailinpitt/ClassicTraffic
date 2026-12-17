const test = require('node:test');
const assert = require('node:assert');
const { buildIndex, matchRecord, fillCameraIds } = require('../cameraMatch.js');

const catalog = {
  ohio: [
    { id: 'a1', name: 'I-71 at Broad St', lat: 39.96, lng: -83.0 },
    { id: 'a2', name: 'Main St', lat: 40.0, lng: -83.1 },
    { id: 'a3', name: 'Main St', lat: 41.0, lng: -81.0 },
    { id: 'a4', name: 'Pole Cam', lat: 39.5, lng: -82.5 },
    { id: 'a5', name: 'Pole Cam 2', lat: 39.5, lng: -82.5 },
  ],
  texas: [{ id: 7, name: 'IH 35 at Rundberg', lat: 30.36, lng: -97.7 }],
};
const index = buildIndex(catalog);
const rec = (state, name, lat = null, lng = null) => ({ state, name, lat, lng, cameraId: null });

test('a unique name matches, with or without coordinates', () => {
  assert.strictEqual(matchRecord(rec('ohio', 'I-71 at Broad St'), index), 'a1');
  assert.strictEqual(matchRecord(rec('ohio', 'I-71 at Broad St', 39.96, -83.0), index), 'a1');
  assert.strictEqual(matchRecord(rec('texas', 'IH 35 at Rundberg'), index), '7');
});

test('a shared name is settled by coordinates, otherwise left alone', () => {
  assert.strictEqual(matchRecord(rec('ohio', 'Main St', 41.0001, -81.0), index), 'a3');
  assert.strictEqual(matchRecord(rec('ohio', 'Main St'), index), null);
  assert.strictEqual(matchRecord(rec('ohio', 'Main St', 35, -90), index), null);
});

test('a name shared with a camera far away is not a match', () => {
  assert.strictEqual(matchRecord(rec('ohio', 'I-71 at Broad St', 41.5, -81.5), index), null);
});

test('a renamed camera is found by its spot only when it is alone there', () => {
  assert.strictEqual(matchRecord(rec('ohio', 'Old name', 39.96, -83.0), index), 'a1');
  assert.strictEqual(matchRecord(rec('ohio', 'Old name', 39.5, -82.5), index), null);
});

test('unknown states and names give null', () => {
  assert.strictEqual(matchRecord(rec('utah', 'x'), index), null);
  assert.strictEqual(matchRecord(rec('ohio', 'I-75 through Ohio'), index), null);
});

test('records that already have an id are kept, and recent records extend the index', () => {
  const withKnown = buildIndex(catalog, [{ state: 'ohio', name: 'Gone Cam', cameraId: 'z9', lat: null, lng: null }]);
  const records = [rec('ohio', 'Gone Cam'), { ...rec('ohio', 'I-71 at Broad St'), cameraId: 'keep' }, rec('ohio', 'nope')];
  assert.deepStrictEqual(fillCameraIds(records, withKnown), { matched: 1, total: 2 });
  assert.deepStrictEqual(records.map(r => r.cameraId), ['z9', 'keep', null]);
});

test('a name cut short with an ellipsis matches when only one camera starts that way', () => {
  const idx = buildIndex({ ohio: [
    { id: 'l1', name: 'I-270 Outerbelt at Cleveland Avenue Interchange' },
    { id: 'l2', name: 'I-270 Outerbelt at Sawmill Road Interchange' },
  ] });
  assert.strictEqual(matchRecord(rec('ohio', 'I-270 Outerbelt at Cleveland…'), idx), 'l1');
  assert.strictEqual(matchRecord(rec('ohio', 'I-270 Outerbelt at…'), idx), null);
  assert.strictEqual(matchRecord(rec('ohio', 'I-27…'), idx), null);
});

test('FAA cameras match by their name and ids, and road trips stay null', () => {
  const idx = buildIndex({ montana: [{ id: 'faa-12-34', name: 'Kalispell City, looking north', lat: 48.2, lng: -114.3 }] });
  assert.strictEqual(matchRecord(rec('montana', 'Kalispell City, looking north', 48.2, -114.3), idx), 'faa-12-34');
  assert.strictEqual(matchRecord(rec('roadtrip', 'Columbus to Denver'), idx), null);
});
