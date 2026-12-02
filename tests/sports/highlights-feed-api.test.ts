import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import {
  FEED_CORS_HEADERS, FEED_PATH, FEED_RATE_MAX, FEED_SCHEMA_PATH, FEED_VERSION, buildFeed, feedClientKey,
  parseFeedQuery, resetFeedLimiter, takeFeedToken,
} from '../../src/lib/highlights-feed-api';
import { FEED_SCHEMA } from '../../src/lib/highlights-feed-schema';
import { GET, OPTIONS } from '../../src/app/api/highlights/feed/route';
import { GET as GET_SCHEMA, OPTIONS as OPTIONS_SCHEMA } from '../../src/app/api/highlights/feed/schema/route';
import { highlightsStore, type IndexedHighlights } from '../../src/lib/highlights-index';
import { createFolderStore } from '../../src/lib/highlights-folder';
import { library } from './highlights-library';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SportsHighlightClip } from '../../src/lib/espn-highlights';
import type { SportsVideoNewsClip } from '../../src/lib/espn-video-news';

/**
 * The public highlights feed — `/api/highlights/feed`.
 *
 * The point of this endpoint is that another site can read the stored clips
 * from a browser on its own domain: cross-origin, without a key, without asking
 * ESPN, and without being able to grow or change the stored list. What matters
 * here is exactly that — one versioned envelope, the site's own rows rather than
 * the folder's columns, parameters validated and echoes honest, an unreadable
 * index reported as a fault rather than as "no clips", and no upstream traffic.
 */

const clip = (over: Partial<SportsHighlightClip> = {}): SportsHighlightClip => ({
  id: '50650915',
  title: 'New Orleans Pelicans vs. Sacramento Kings: Game Highlights',
  description: 'Game highlights from Sacramento.',
  duration: 71,
  thumbnail: 'https://espnmedia-cdn.akamaized.net/espn/media/common/wsc/2026/1201/a.jpg',
  mp4: 'https://espnmedia-cdn.akamaized.net/espn/media/16x9/wsc/2026/1201/a.mp4',
  hls: 'https://cmp-espn.media.dssott.com/opp/hls/espn/wsc/2026/1201/a/playlist.m3u8',
  page: 'https://www.espn.com/video/clip/_/id/50650915/game-highlights',
  playable: true,
  eventId: 'espn-nba-401910067',
  eventName: 'Sacramento Kings vs New Orleans Pelicans',
  sport: 'basketball',
  league: 'nba',
  leagueName: 'National Basketball Association',
  home: 'Sacramento Kings',
  away: 'New Orleans Pelicans',
  homeLogo: null,
  awayLogo: null,
  startAt: '2026-12-01T03:00:00.000Z',
  status: 'final',
  ...over,
});

const video = (over: Partial<SportsVideoNewsClip> = {}): SportsVideoNewsClip => ({
  id: 'espn-video-nba-50661052',
  clipId: '50661052',
  title: 'Short-handed Timberwolves take down Trail Blazers',
  description: null,
  league: 'nba',
  leagueName: 'Fantasy NBA',
  sport: 'basketball',
  // An array here, though the folder stores it as a JSON-encoded string.
  teams: ['Trail Blazers', 'Timberwolves'],
  publishedAt: '2026-12-02T06:36:12.000Z',
  page: 'https://www.espn.com/video/clip/_/id/50661052',
  thumbnail: 'https://espnmedia-cdn.akamaized.net/espn/media/common/wsc/2026/1202/b.jpg',
  ...over,
});

const summary = (over: Record<string, unknown> = {}) => ({
  ok: true, clips: 3506, matchClips: 3395, leagueClips: 111, competitions: 12,
  oldestAt: '2026-11-08T23:01:30.000Z', newestAt: '2026-12-02T06:36:12.000Z',
  lastSweepAt: '2026-12-02T10:41:37.542Z', sweptCells: 2429, ...over,
});

/** A stored index as the feed sees it, with the read it was built from recorded. */
const served = (over: Partial<IndexedHighlights> = {}) => {
  const asked: unknown[] = [];
  const read = async (query: unknown) => {
    asked.push(query);
    return {
      ok: true, match: [clip()], league: [video()], remaining: 5,
      byLeague: [], byStatus: [], summary: summary(), store: 'repository' as const, ...over,
    } as IndexedHighlights;
  };
  return { asked, read };
};

const params = (search = '') => new URLSearchParams(search);
const ORIGIN = 'https://hyper.test';

/** No test may reach the network: a feed read is storage only. */
async function withoutFetch<T>(run: () => Promise<T>): Promise<{ value: T; requests: number }> {
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => {
    requests += 1;
    throw new Error('the feed must not call out');
  }) as unknown as typeof fetch;
  try {
    return { value: await run(), requests };
  } finally {
    globalThis.fetch = original;
  }
}

test('one versioned envelope carries the site’s own rows, and never calls out', async () => {
  resetFeedLimiter();
  const { asked, read } = served();
  const { value: result, requests } = await withoutFetch(() => buildFeed(params('limit=2&offset=4'), ORIGIN, { read }));
  assert.equal(requests, 0, 'a stored read costs no ESPN request, and no other one either');
  assert.equal(result.status, 200);
  assert.equal(assertEnvelope(result).version, FEED_VERSION);
  assert.equal((result.body as { store: string }).store, 'repository', 'the Git folder is named as the source');
  // The index was asked for exactly the clamps and the page, not for the world.
  assert.deepEqual(asked, [{ kind: null, league: null, status: null, days: null, limit: 2, offset: 4 }]);

  const body = result.body as import('../../src/lib/highlights-feed-api').FeedEnvelope;
  assert.deepEqual(body.clips.map((entry) => entry.kind), ['match', 'league'], 'each row says which kind it is');
  const match = body.clips[0] as { kind: 'match' } & SportsHighlightClip;
  assert.equal(match.mp4, clip().mp4, 'a match clip carries the rendition the site would play');
  assert.equal(match.eventId, clip().eventId);
  const league = body.clips[1] as { kind: 'league' } & SportsVideoNewsClip & { media: unknown };
  assert.deepEqual(league.teams, ['Trail Blazers', 'Timberwolves'], 'teams arrives parsed, not as a JSON string');
  assert.equal(league.media, null, 'a rendition is only resolved when asked for');

  // Counts: what matched, what is here, what follows.
  assert.equal(body.shown, 2);
  assert.equal(body.remaining, 5);
  assert.equal(body.total, 4 + 2 + 5, 'total is offset + shown + remaining');
  assert.equal(body.summary.clips, 3506, 'the summary is the whole index, not this page');

  // Links point at the public site, never at a preview alias.
  assert.equal(body.links.html, `${ORIGIN}/sports/highlights`);
  assert.equal(body.links.schema, `${ORIGIN}${FEED_SCHEMA_PATH}`);
  assert.match(body.links.self, new RegExp(`^${ORIGIN}${FEED_PATH}\\?limit=2&offset=4$`));
  assert.match(String(body.links.next), /offset=6/, 'the next page continues after what was shown');

  // Cross-origin by construction, and cacheable, with a validator.
  assert.equal(result.headers['Access-Control-Allow-Origin'], '*');
  assert.equal(result.headers['Access-Control-Allow-Methods'], 'GET, OPTIONS');
  assert.match(String(result.headers['Cache-Control']), /max-age=60/);
  assert.match(String(result.headers.ETag), /^"[A-Za-z0-9_-]+"$/);
  assert.equal(JSON.parse(result.json).shown, 2, 'the body and the ETag are made from the same bytes');
});

test('parameters are validated, clamped and echoed; what is dropped is named', async () => {
  const { query, ignored } = parseFeedQuery(params(
    'kind=match&league=ucl&status=final&days=9999&limit=500&offset=3&media=1',
  ));
  assert.deepEqual(query, { kind: 'match', league: 'ucl', status: 'final', days: 365, limit: 60, offset: 3, media: true },
    'a competition from the catalog, and numbers clamped to the index’s own bounds');

  const strict = parseFeedQuery(params('kind=reels&league=neverland&status=maybe&days=0&limit=0&offset=-1'));
  assert.deepEqual(strict.query, { kind: null, league: null, status: null, days: null, limit: 24, offset: 0, media: false },
    'a value this site does not know never becomes a query, and the defaults apply');
  assert.deepEqual(strict.ignored.map((entry) => entry.param),
    ['kind', 'league', 'status', 'days', 'limit', 'offset'], 'and each one is reported back');

  // The envelope echoes the resolved query, so a caller can see what was asked.
  const { read } = served();
  const result = await buildFeed(params('league=neverland&limit=1'), ORIGIN, { read });
  const body = result.body as import('../../src/lib/highlights-feed-api').FeedEnvelope;
  assert.equal(body.query.league, null);
  assert.equal(body.query.limit, 1);
  assert.deepEqual(body.ignored, [{ param: 'league', value: 'neverland' }]);
});

test('media=1 resolves a league video’s stored rendition, and a missing one is null', async () => {
  const { read } = served();
  const asked: string[] = [];
  const findMedia = async (clipId: string) => {
    asked.push(clipId);
    return clipId === video().clipId
      ? { mp4: 'https://example.test/504.mp4', hls: null, page: null, thumbnail: null, duration: 66 }
      : null;
  };
  const result = await buildFeed(params('media=1'), ORIGIN, { read, findMedia });
  const body = result.body as import('../../src/lib/highlights-feed-api').FeedEnvelope;
  assert.deepEqual(asked, [video().clipId], 'one look-up per league row, and only for a league row');
  assert.equal((body.clips[1] as { media: { mp4: string } }).media.mp4, 'https://example.test/504.mp4');
  assert.equal(body.query.media, true);

  const broke = await buildFeed(params('media=1'), ORIGIN, {
    read: served().read,
    findMedia: async () => { throw new Error('storage is down'); },
  });
  assert.equal(broke.status, 200, 'a rendition that cannot be read does not fail the page');
  const broken = (broke.body as import('../../src/lib/highlights-feed-api').FeedEnvelope).clips[1] as { kind: string; media: unknown };
  assert.equal(broken.kind, 'league', 'the clip is still listed');
  assert.equal(broken.media, null, 'with no rendition rather than a broken one');
});

test('an index that cannot be read is a 503 with a code, never an empty list', async () => {
  const absent = await buildFeed(params('limit=5'), ORIGIN, {
    read: async () => ({
      ok: false, reason: 'no-database', match: [], league: [], remaining: 0,
      byLeague: [], byStatus: [], summary: summary({ ok: false, reason: 'no-database', clips: 0 }),
    }) as IndexedHighlights,
  });
  assert.equal(absent.status, 503);
  assert.equal((absent.body as { error: { code: string } }).error.code, 'index-unavailable');
  assert.equal((absent.body as { error: { reason: string } }).error.reason, 'no-database');
  assert.equal(absent.headers['Access-Control-Allow-Origin'], '*', 'even a refusal is readable cross-origin');
  assert.equal(absent.headers['Cache-Control'], 'no-store', 'and is never cached as if it were a list');
  assert.equal(absent.headers['Retry-After'], '300');

  const threw = await buildFeed(params(''), ORIGIN, {
    read: async () => { throw new Error('storage is down'); },
  });
  assert.equal(threw.status, 503);
  assert.equal((threw.body as { error: { reason: string } }).error.reason, 'query-failed');

  // Nothing matched, but the index was read: that is an answer, not a fault.
  const empty = await buildFeed(params('league=ucl'), ORIGIN, {
    read: async () => ({
      ok: true, match: [], league: [], remaining: 0, byLeague: [], byStatus: [],
      summary: summary(), store: 'repository',
    }) as IndexedHighlights,
  });
  assert.equal(empty.status, 200);
  assert.deepEqual((empty.body as { clips: unknown[] }).clips, []);
  assert.equal((empty.body as { links: { next: string | null } }).links.next, null, 'and there is no next page');
});

test('the route answers cross-origin, revalidates with its ETag, and preflights', async () => {
  resetFeedLimiter();
  const realRead = highlightsStore.read;
  // The route builds from the deployment's own store; this test supplies one.
  highlightsStore.read = (async () => ({
    ok: true, match: [clip()], league: [], remaining: 0, byLeague: [], byStatus: [],
    summary: summary(), store: 'repository',
  })) as typeof highlightsStore.read;
  try {
    const first = await GET(new NextRequest('https://hyper.test/api/highlights/feed?limit=1'));
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('Access-Control-Allow-Origin'), '*');
    const etag = first.headers.get('ETag');
    assert.ok(etag);
    const body = await first.json();
    assert.equal(body.version, FEED_VERSION);
    assert.equal(body.shown, 1);

    const again = await GET(new NextRequest('https://hyper.test/api/highlights/feed?limit=1', {
      headers: { 'If-None-Match': String(etag) },
    }));
    assert.equal(again.status, 304, 'the same answer is not sent twice');
    assert.equal(await again.text(), '');
    assert.equal(again.headers.get('ETag'), etag);
    assert.equal(again.headers.get('Access-Control-Allow-Origin'), '*');

    const other = await GET(new NextRequest('https://hyper.test/api/highlights/feed?limit=1&offset=1', {
      headers: { 'If-None-Match': String(etag) },
    }));
    assert.equal(other.status, 200, 'a different question is a different answer');

    const preflight = await OPTIONS();
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
    assert.match(String(preflight.headers.get('Access-Control-Allow-Methods')), /GET/);
  } finally {
    highlightsStore.read = realRead;
  }
});

test('one address cannot turn the feed into a loop: a bounded number a minute, per process', async () => {
  resetFeedLimiter();
  const now = 1_800_000_000_000;
  let last = { ok: true, retryAfter: 0 };
  for (let at = 0; at < FEED_RATE_MAX; at += 1) last = takeFeedToken('203.0.113.7', now);
  assert.equal(last.ok, true, 'the allowance is generous');
  const refused = takeFeedToken('203.0.113.7', now);
  assert.equal(refused.ok, false);
  assert.ok(refused.retryAfter > 0, 'and says how long to wait');
  assert.equal(takeFeedToken('198.51.100.9', now).ok, true, 'another address is unaffected');
  assert.equal(takeFeedToken('203.0.113.7', now + 60_001).ok, true, 'a new minute is a new allowance');

  assert.equal(feedClientKey(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })), '203.0.113.7');
  assert.equal(feedClientKey(new Headers({ 'x-real-ip': '198.51.100.9' })), '198.51.100.9');
  assert.equal(feedClientKey(new Headers()), 'unknown');
});

test('the feed reads a real folder of stored files, newest first, and pages through it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'highlights-feed-'));
  try {
    // The same writer the scheduled job uses, over the same awkward clips the
    // folder tests use: real files, real layout, no database and no network.
    const folder = createFolderStore(dir);
    const stored = library(3).slice(0, 140);
    assert.ok(await folder.store(stored) > 0);
    const read = (query: Parameters<typeof folder.read>[0]) => folder.read(query);

    const first = await buildFeed(params('limit=5'), ORIGIN, { read });
    const page = first.body as import('../../src/lib/highlights-feed-api').FeedEnvelope;
    assert.equal(page.store, 'repository', 'the folder names itself as the source');
    assert.equal(page.shown, 5);
    assert.equal(page.total, page.summary.clips, 'an unfiltered read covers the whole index');
    assert.equal(page.total, page.shown + page.remaining);
    assert.ok(page.clips.every((entry) => entry.kind === 'match' || entry.kind === 'league'));

    // The order is the index's own: newest first, by when the match happened.
    const at = page.clips.map((entry) => (entry.kind === 'match' ? entry.startAt : entry.publishedAt));
    const times = at.filter(Boolean).map((value) => Date.parse(String(value)));
    assert.deepEqual([...times].sort((a, b) => b - a), times, 'newest first, as the index orders rows');

    // The next page continues where this one stopped, with nothing repeated.
    const next = await buildFeed(params(`limit=5&offset=${page.shown}`), ORIGIN, { read });
    const second = next.body as import('../../src/lib/highlights-feed-api').FeedEnvelope;
    const ids = new Set(page.clips.map((entry) => entry.id));
    assert.ok(second.clips.every((entry) => !ids.has(entry.id)), 'a page does not repeat the one before it');
    assert.equal(second.total, page.total);

    // A filter reaches storage, and only that competition comes back.
    const one = await buildFeed(params('league=epl&limit=60'), ORIGIN, { read });
    const filtered = one.body as import('../../src/lib/highlights-feed-api').FeedEnvelope;
    assert.ok(filtered.shown > 0, 'the library holds Premier League clips');
    assert.ok(filtered.clips.every((entry) => entry.league === 'epl'));
    assert.ok(filtered.total <= page.total);

    // And its ETag is the same tag for the same data, so a caller can revalidate.
    const again = await buildFeed(params('league=epl&limit=60'), ORIGIN, { read });
    assert.equal(again.headers.ETag, one.headers.ETag);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the schema says what the feed actually sends, and is served cross-origin', async () => {
  const { read } = served();
  const body = (await buildFeed(params('limit=2'), ORIGIN, { read })).body as Record<string, unknown>;
  const required: readonly string[] = (FEED_SCHEMA.$defs.feed as { required: readonly string[] }).required;
  for (const key of required) assert.ok(key in body, `the schema requires "${key}", which the feed sends`);
  assert.deepEqual(Object.keys(body).sort(), [...required].sort(),
    'and the feed sends nothing the schema does not describe');
  assert.equal((FEED_SCHEMA.$defs.feed.properties.version as { const: number }).const, FEED_VERSION);
  assert.equal((FEED_SCHEMA.$defs.failure.properties.version as { const: number }).const, FEED_VERSION);

  const response = await GET_SCHEMA();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(String(response.headers.get('Content-Type')), /schema\+json/);
  const served_schema = await response.json();
  assert.equal(served_schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.ok(served_schema.$defs.matchClip, 'both kinds of clip are described');
  assert.equal((await OPTIONS_SCHEMA()).status, 204);
  assert.equal(FEED_CORS_HEADERS['Access-Control-Allow-Origin'], '*');
});

/** The envelope, typed, without losing the assertion that it is one. */
function assertEnvelope(result: { status: number; body: unknown }) {
  assert.equal(result.status, 200);
  const body = result.body as Record<string, unknown>;
  for (const key of ['version', 'generatedAt', 'store', 'query', 'ignored', 'total', 'shown', 'remaining', 'clips', 'summary', 'links']) {
    assert.ok(key in body, `the envelope carries "${key}"`);
  }
  return body as { version: number };
}
