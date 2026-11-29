import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStreamMatches, type StreamMatch } from '../../src/lib/sportsrc';
import { autoPlayEmbedUrl, autoPlayTarget } from '../../src/lib/stream-autoplay';
import { ARSENAL_ID, BARCA_ID, DONE_ID, LATER_ID, NOW, OFF_ID, SOON_ID, matchesPayload } from './sportsrc-fixture';

/**
 * Which stream a page load may start, and what it may do to the address it
 * frames. Both answers have to hold for players the page does not control.
 */
const now = new Date(NOW);
const matches = (): StreamMatch[] => parseStreamMatches(matchesPayload()).matches;
const byId = (id: string): StreamMatch => {
  const match = matches().find((item) => item.id === id);
  assert.ok(match, `the fixture lists ${id}`);
  return match;
};

test('the address of a YouTube embed is asked to play, muted, inline', () => {
  const url = new URL(autoPlayEmbedUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'));
  assert.equal(url.origin + url.pathname, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(url.searchParams.get('autoplay'), '1');
  assert.equal(url.searchParams.get('mute'), '1');
  assert.equal(url.searchParams.get('playsinline'), '1');

  // The ordinary youtube.com player and an existing query are both kept.
  const plain = new URL(autoPlayEmbedUrl('https://www.youtube.com/embed/dQw4w9WgXcQ?start=30&mute=0'));
  assert.equal(plain.host, 'www.youtube.com');
  assert.equal(plain.searchParams.get('start'), '30');
  assert.equal(plain.searchParams.get('mute'), '1', 'a silent start is not negotiable');
  assert.equal(plain.searchParams.get('autoplay'), '1');
});

test('somebody else’s player address is framed exactly as it was issued', () => {
  // SportSRC's addresses are complete: adding parameters would be a guess.
  for (const embedUrl of [
    'https://embed.example.com/?id=abc&source=lola',
    'https://cdn.streamhost.tv/player/live-9',
    'https://player.example.com/embed#fragment',
    'http://embed.example.com/insecure',
  ]) {
    assert.equal(autoPlayEmbedUrl(embedUrl), embedUrl);
  }
});

test('the page starts the first match in play, and only ever a match in play', () => {
  assert.equal(autoPlayTarget(matches(), null, now)?.id, ARSENAL_ID);
  // Finished, postponed and still-to-come fixtures are nobody's page start.
  assert.equal(autoPlayTarget([byId(DONE_ID)], null, now), null);
  assert.equal(autoPlayTarget([byId(OFF_ID)], null, now), null);
  assert.equal(autoPlayTarget([byId(SOON_ID)], null, now), null, 'a kickoff in 20 minutes waits for a press');
  assert.equal(autoPlayTarget([byId(LATER_ID)], null, now), null);
  // A live fixture without a source cannot be watched, so it is skipped.
  assert.equal(autoPlayTarget([{ ...byId(ARSENAL_ID), hasStream: false }], null, now), null);
  // Nothing listed, nothing started.
  assert.equal(autoPlayTarget([], null, now), null);
});

test('a link that named a match decides on its own, even when nothing is in play', () => {
  // A named match starts even when it is not the first one, or not in play yet.
  assert.equal(autoPlayTarget(matches(), BARCA_ID, now)?.id, BARCA_ID);
  assert.equal(autoPlayTarget([byId(SOON_ID)], SOON_ID, now)?.id, SOON_ID);
  // A named match that cannot be watched starts nothing at all: the link is not
  // an excuse to play something else.
  assert.equal(autoPlayTarget(matches(), LATER_ID, now), null);
  assert.equal(autoPlayTarget(matches(), 'no-such-match-Zjox', now), null);
});
