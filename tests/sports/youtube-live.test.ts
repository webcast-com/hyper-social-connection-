import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getYouTubeBoard,
  getYouTubeDetail,
  getYouTubeSports,
  resetYouTubeCache,
  youTubeEmbedUrl,
  youTubeIsLive,
  youTubeMatchId,
  youTubeTeams,
  youTubeVideoId,
  YOUTUBE_BASKETBALL_CHANNELS,
} from '../../src/lib/youtube-live';

/**
 * Basketball's provider: what is listed, what is not, where the key goes and
 * what each poll costs against the Data API's shared daily allowance.
 */

const ACCOUNT = {
  FIBA: { id: 'UCfiba000000000000000001', video: 'fibaGame001', title: 'Spain vs Türkiye | Final | #FIBAWC' },
  theBAL: { id: 'UCbal0000000000000000002', video: 'balGame0001', title: 'Petro de Luanda vs RSSB Tigers | BAL 2026 Final' },
  nbagleague: { id: 'UCgleague000000000000003', video: 'gleague0001', title: 'Salt Lake City Stars vs Rio Grande Valley Vipers' },
};

type Call = { url: URL; key: string | null };

/** A Data API that answers the three calls the board makes, and nothing else. */
function provider(options: { liveIds?: string[]; titles?: Record<string, string>; failChannels?: boolean; status?: number; body?: unknown } = {}) {
  const calls: Call[] = [];
  const liveIds = options.liveIds ?? Object.values(ACCOUNT).map((entry) => entry.video);
  const titles = options.titles ?? Object.fromEntries(Object.values(ACCOUNT).map((entry) => [entry.video, entry.title]));
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, key: url.searchParams.get('key') });
    const path = url.pathname.replace('/youtube/v3/', '');
    if (options.status && options.status !== 200) {
      return new Response(JSON.stringify(options.body ?? { error: { errors: [{ reason: 'quotaExceeded' }] } }), { status: options.status });
    }
    if (path === 'channels') {
      if (options.failChannels) return new Response(JSON.stringify({ error: { errors: [{ reason: 'keyInvalid' }] } }), { status: 403 });
      const handle = (url.searchParams.get('forHandle') ?? '').replace('@', '');
      const found = ACCOUNT[handle as keyof typeof ACCOUNT];
      return new Response(JSON.stringify({ items: found ? [{ id: found.id }] : [] }), { status: 200 });
    }
    if (path === 'playlistItems') {
      const id = url.searchParams.get('playlistId') ?? '';
      const entry = Object.values(ACCOUNT).find((row) => `UU${row.id.slice(2)}` === id);
      return new Response(JSON.stringify({ items: entry ? [{ contentDetails: { videoId: entry.video } }] : [] }), { status: 200 });
    }
    if (path === 'videos') {
      const ids = (url.searchParams.get('id') ?? '').split(',').filter(Boolean);
      const items = ids.map((id) => ({
        id,
        snippet: { title: titles[id] ?? `video ${id}`, liveBroadcastContent: liveIds.includes(id) ? 'live' : 'none' },
        ...(liveIds.includes(id) ? { liveStreamingDetails: { actualStartTime: '2026-11-28T18:00:00Z' } } : {}),
      }));
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, of: (path: string) => calls.filter((call) => call.url.pathname.endsWith(`/${path}`)), options: { fetchImpl, apiKey: 'yt-key', now: () => Date.UTC(2026, 10, 28, 20, 0, 0) } };
}

beforeEach(() => resetYouTubeCache());
afterEach(() => { delete process.env.YOUTUBE_API_KEY; });

test('without a key nothing is asked and basketball is not offered', async () => {
  const youtube = provider();
  const board = await getYouTubeBoard('basketball', { ...youtube.options, apiKey: '' });
  assert.equal(board.state, 'missing-key');
  assert.deepEqual(board.matches, []);
  assert.equal(youtube.calls.length, 0);
  assert.deepEqual(getYouTubeSports(), [], 'no key: no Basketball tab');
  process.env.YOUTUBE_API_KEY = 'yt-key';
  assert.deepEqual(getYouTubeSports().map((sport) => sport.id), ['basketball']);
});

test('a live game on each watched channel is listed, with its teams and its embed', async () => {
  const youtube = provider();
  const board = await getYouTubeBoard('basketball', youtube.options);
  assert.equal(board.state, 'ok');
  assert.equal(board.sport, 'basketball');
  assert.deepEqual(board.matches.map((match) => match.home.name), ['Spain', 'Petro de Luanda', 'Salt Lake City Stars']);
  assert.deepEqual(board.matches.map((match) => match.away.name), ['Türkiye', 'RSSB Tigers', 'Rio Grande Valley Vipers']);
  assert.deepEqual(board.matches.map((match) => match.league), YOUTUBE_BASKETBALL_CHANNELS.map((channel) => channel.league));
  assert.ok(board.matches.every((match) => match.status === 'live' && match.hasStream));
  assert.ok(board.matches.every((match) => match.score.home === null && match.score.away === null), 'no score is invented');
  assert.deepEqual(board.sports.map((sport) => sport.id), ['basketball']);
  assert.deepEqual(board.leagues.map((league) => league.matches), [1, 1, 1]);

  const beforeDetail = youtube.calls.length;
  const detail = await getYouTubeDetail(board.matches[0].id);
  assert.equal(detail.state, 'ok');
  assert.equal(detail.detail?.sources.length, 1);
  assert.equal(detail.detail?.sources[0].embedUrl, 'https://www.youtube-nocookie.com/embed/fibaGame001');
  assert.match(detail.detail?.sources[0].embedUrl ?? '', /^https:\/\//);
  assert.equal(youtube.calls.length, beforeDetail, 'the player address needs no request');
});

test('one poll costs four units for three channels, and the key never leaves the query', async () => {
  const youtube = provider();
  await getYouTubeBoard('basketball', youtube.options);
  assert.equal(youtube.of('channels').length, 3);
  assert.equal(youtube.of('playlistItems').length, 3);
  assert.equal(youtube.of('videos').length, 1);
  assert.equal(youtube.calls.length, 7);
  assert.ok(youtube.calls.every((call) => call.key === 'yt-key'));
  assert.equal(youtube.of('search').length, 0, 'search.list is never used; it has its own 100-a-day bucket');
});

test('the answers are kept: channel ids a day, uploads five minutes, live status a minute', async () => {
  let clock = Date.UTC(2026, 10, 28, 20, 0, 0);
  const youtube = provider();
  const options = { ...youtube.options, now: () => clock };
  await getYouTubeBoard('basketball', options);
  await getYouTubeBoard('basketball', options);
  assert.equal(youtube.calls.length, 7, 'a second reader costs nothing');
  clock += 61_000;
  await getYouTubeBoard('basketball', options);
  assert.equal(youtube.of('channels').length, 3, 'the channel ids are still held');
  assert.equal(youtube.of('playlistItems').length, 3, 'the uploads are still held');
  assert.equal(youtube.of('videos').length, 2, 'only the live status is read again');
});

test('only a broadcast that is live now is listed, and only when its title names two teams', async () => {
  const youtube = provider({
    liveIds: ['balGame0001'],
    titles: { balGame0001: 'BAL Daily Show', fibaGame001: 'Spain vs Türkiye | Final', gleague0001: 'Salt Lake City Stars vs Rio Grande Valley Vipers' },
  });
  const board = await getYouTubeBoard('basketball', youtube.options);
  assert.equal(board.state, 'ok');
  assert.deepEqual(board.matches, [], 'a show is not a fixture, and the games are not live');

  resetYouTubeCache();
  const both = provider({ liveIds: ['balGame0001'], titles: { balGame0001: 'Al Ahly vs Zamalek | BAL' } });
  const listed = await getYouTubeBoard('basketball', both.options);
  assert.equal(listed.matches.length, 1);
  assert.equal(listed.matches[0].league, 'Basketball Africa League');
});

test('a refused key and a spent allowance are told apart', async () => {
  const refused = await getYouTubeBoard('basketball', provider({ failChannels: true }).options);
  assert.equal(refused.state, 'unauthorized');
  const spent = await getYouTubeBoard('basketball', provider({ status: 403 }).options);
  assert.equal(spent.state, 'rate-limited');
});

test('a game title splits into two teams; anything else does not', () => {
  assert.deepEqual(youTubeTeams('Spain vs Türkiye | Final | #FIBAWC')?.away.name, 'Türkiye');
  assert.deepEqual(youTubeTeams('Petro de Luanda v RSSB Tigers')?.home.code, 'PDL');
  assert.equal(youTubeTeams('BAL Daily Show'), null);
  assert.equal(youTubeTeams('Highlights: the best of round 3'), null);
});

test('live means live: not scheduled, not ended', () => {
  assert.equal(youTubeIsLive({ snippet: { liveBroadcastContent: 'live' }, liveStreamingDetails: {} }), true);
  assert.equal(youTubeIsLive({ snippet: { liveBroadcastContent: 'upcoming' }, liveStreamingDetails: { scheduledStartTime: '2026-11-28T20:00:00Z', scheduledEndTime: '2026-11-28T22:00:00Z' } }), false);
  assert.equal(youTubeIsLive({ snippet: { liveBroadcastContent: 'live' }, liveStreamingDetails: { actualStartTime: '2026-11-28T18:00:00Z', actualEndTime: '2026-11-28T20:00:00Z' } }), false);
  assert.equal(youTubeIsLive({ snippet: { liveBroadcastContent: 'none' } }), false);
});

test('ids are the screen\'s own, and nothing else is', () => {
  assert.equal(youTubeMatchId('fibaGame001'), 'yt-fibaGame001');
  assert.equal(youTubeVideoId('yt-fibaGame001'), 'fibaGame001');
  for (const bad of ['fibaGame001', 'yt-', 'yt-../etc', 'yt-short', 'x'.repeat(30), null]) assert.equal(youTubeVideoId(bad), null, String(bad));
  assert.equal(youTubeEmbedUrl('fibaGame001'), 'https://www.youtube-nocookie.com/embed/fibaGame001');
});
