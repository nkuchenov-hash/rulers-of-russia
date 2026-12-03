import assert from 'node:assert/strict';
import {parseTerritoryQueryDate, territoryDateUrl, territoryMonthEnd} from '../src/app/territory/territoryQueryDate.ts';

const parse = search => parseTerritoryQueryDate(search, 862, 2026);
assert.deepEqual(parse(''), {valid:true, year:2026, month:null});
assert.deepEqual(parse('?year=0862&month=01'), {valid:true, year:862, month:1});
assert.deepEqual(parse('?year=1721&month=11'), {valid:true, year:1721, month:11});
assert.deepEqual(parse('?year=1922&month=12'), {valid:true, year:1922, month:12});
assert.deepEqual(parse('?year=2026&month=7'), {valid:true, year:2026, month:7});
for (const query of [
  '?month=7', '?month=11', '?year=1', '?year=2027', '?year=0', '?year=', '?year=NaN',
  '?year=1721.5', '?year=-1', '?year=9007199254740993',
  '?year=1721&year=1922', '?year=1721&month=0',
  '?year=1721&month=13', '?year=1721&month=',
  '?year=1721&month=1.5', '?year=1721&month=2&month=11',
]) {
  const result = parse(query);
  assert.equal(result.valid, false, query + ' must not silently render another date');
  assert.ok(result.error, query + ' must display a diagnostic');
}
console.log('Territory deep links reject unsupported, malformed and ambiguous dates instead of clamping them to another historical state.');

const updated = territoryDateUrl('https://example.test/territory/?year=2026&test=keep#source', 862, 1);
assert.equal(updated.href, 'https://example.test/territory/?year=862&test=keep&month=1#source');
assert.deepEqual(parse(updated.search), {valid:true, year:862, month:1});
assert.equal(territoryMonthEnd(862, 2), '0862-02-28');
assert.equal(territoryMonthEnd(2000, 2), '2000-02-29');
assert.equal(territoryMonthEnd(1867, 6), '1867-06-30');
