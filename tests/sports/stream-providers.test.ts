import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeStreamSports, streamProviderForSport } from '../../src/lib/stream-providers';
import { parseStreamSports } from '../../src/lib/sportsrc';
import { sportsPayload } from './sportsrc-fixture';

/**
 * Which provider answers for which sport, and the list the tabs are drawn from.
 */

test('football stays with SportSRC and basketball goes to YouTube', () => {
  assert.equal(streamProviderForSport('football'), 'sportsrc');
  assert.equal(streamProviderForSport('basketball'), 'youtube');
  // A sport nobody carries falls back to SportSRC, whose list settles it.
  assert.equal(streamProviderForSport('tennis'), 'sportsrc');
  assert.equal(streamProviderForSport(null), 'sportsrc');
});

test('the sports on offer are the union, football first and never twice', () => {
  const football = parseStreamSports(sportsPayload());
  const merged = mergeStreamSports(football, [{ id: 'basketball', name: 'Basketball', total: null }]);
  assert.deepEqual(merged.map((sport) => sport.id), ['football', 'basketball']);
  assert.deepEqual(merged.map((sport) => sport.name), ['Football', 'Basketball']);

  // A provider that lists football again does not duplicate the tab.
  const twice = mergeStreamSports(football, [{ id: 'football', name: 'Football', total: 7 }]);
  assert.deepEqual(twice.map((sport) => sport.id), ['football']);

  // With no YouTube key, basketball is simply not on offer.
  assert.deepEqual(mergeStreamSports(football, []).map((sport) => sport.id), ['football']);

  // Football is guaranteed even when SportSRC's list could not be read.
  assert.deepEqual(mergeStreamSports([], []).map((sport) => sport.id), ['football']);
});
