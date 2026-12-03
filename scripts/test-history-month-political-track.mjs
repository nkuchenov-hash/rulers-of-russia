import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {geoArea, geoContains} from 'd3-geo';
import {decodeMonthIndex} from '../src/app/territory/monthIndexPayload.mjs';
const coverage = JSON.parse(readFileSync(new URL(
  '../public/data/history-core/coverage-periods.json', import.meta.url,
), 'utf8'));
const index = JSON.parse(readFileSync(new URL(
  '../public/data/history-core/generated/month-index.json', import.meta.url,
), 'utf8'));

assert.equal(index.monthCount, 13980);
assert.equal(index.months.length, 13980);
const browserIndex = JSON.parse(readFileSync(new URL(
  '../public/data/history-core/generated/month-index-browser.json', import.meta.url,
), 'utf8'));
assert.deepEqual(decodeMonthIndex(browserIndex), index, 'Browser data must preserve every month and field');
assert.throws(() => decodeMonthIndex({...browserIndex,ranges:browserIndex.ranges.slice(1)}),
  /Invalid historical month index range/);

const seen = new Set();
for (const month of index.months) {
  assert.ok(!seen.has(month.month), `Duplicate month ${month.month}`);
  seen.add(month.month);
  const matches = coverage.periods.filter(period =>
    month.month >= period.startMonth && month.month <= period.endMonth);
  assert.equal(matches.length, 1, `Invalid coverage for ${month.month}`);
  const period = matches[0];
  assert.equal(month.polityId, period.polityId,
    `Geometry lineage changed unexpectedly for ${month.month}`);
  assert.equal(month.politicalPolityId, period.politicalPolityId ?? period.polityId,
    `Political polity disagrees with coverage for ${month.month}`);
  assert.equal(month.label, period.label, `Political label disagrees for ${month.month}`);
}

// Historical title date: 22 October 1721 Julian = 2 November Gregorian.
// The political title changes, but the pre-existing geometry lineage does not.
for (let m = 1; m <= 12; m++) {
  const key = `1721-${String(m).padStart(2, '0')}`;
  const month = index.months.find(item => item.month === key);
  assert.ok(month, `Missing ${key}`);
  assert.equal(month.polityId, 'russian-empire',
    `${key}: title transition must not switch territory geometry lineage`);
  assert.equal(month.politicalPolityId, m <= 10 ? 'russian-tsardom' : 'russian-empire',
    `${key}: incorrect Gregorian month-end political title`);
}

console.log('All 13980 History Core months preserve geometry lineage and explicit political titles; 1721 transition verified.');

// Article I and Article IV make cession effective at ratification exchange.
// The October transfer ceremony cannot move the June legal-border transition.
function containsLand(monthKey, point) {
  const state = index.months.find(item => item.month === monthKey);
  const path = state.displayGeometryFile ?? state.geometryFile;
  const collection = JSON.parse(readFileSync(new URL('../public/' + path, import.meta.url), 'utf8'));
  return collection.features.some(feature => {
    const {geometry} = feature;
    if (geoArea(feature) <= 2 * Math.PI) return geoContains(feature, point);
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const coordinates = polygons.map(polygon => polygon.map(ring => [...ring].reverse()));
    return geoContains({type:'MultiPolygon',coordinates}, point);
  });
}

const sitka = [-135.33, 57.05];
assert.ok(containsLand('1867-05', sitka), 'Sitka must remain inside the May imperial outline');
for (let month = 6; month <= 12; month++) {
  const key = '1867-' + String(month).padStart(2, '0');
  assert.equal(containsLand(key, sitka), false, key + ' still places Sitka inside the imperial outline');
  assert.ok(containsLand(key, [166.08, 55.07]), key + ' dropped Bering Island with the Aleutians');
  assert.ok(containsLand(key, [24.94, 60.17]), key + ' dropped Finland with Alaska');
}
console.log('Alaska cession applied to the June–December 1867 month-end outline with Russian-side and Finland controls.');
