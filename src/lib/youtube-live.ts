/**
 * YouTube Live, as the live-stream screen reads it — basketball's provider.
 *
 * SportSRC carries football alone, so the other sports come from where those
 * leagues actually broadcast: their own YouTube channels. FIBA, the Basketball
 * Africa League and the NBA G League stream games there, and YouTube's own
 * embed address plays them in a frame, which is what this file turns into the
 * screen's shapes.
 *
 * The rules are the screen's existing ones, kept here:
 *
 *   - nothing is shown when there is nothing live, or when no key is set. No
 *     placeholder, no sample fixture;
 *   - a score is absent, never a zero: YouTube reports none;
 *   - only a broadcast that is live right now is listed — a scheduled or ended
 *     one is not;
 *   - only a broadcast whose title names two teams is listed. `A vs B` is a
 *     game; `BAL Daily Show` is not, and a fixture is not invented for it;
 *   - a player address is `https` and nothing else. The embed is YouTube's own
 *     `youtube-nocookie.com/embed/<id>`;
 *   - the key stays on the server: it is a query parameter here, as YouTube's
 *     API requires, and never reaches the browser.
 *
 * The daily allowance is spent carefully, because the Data API's 10,000 units
 * are shared by the whole site. One poll costs four units for these three
 * channels: one `channels.list` per channel to learn its id (kept 24 h, so
 * normally none at all), one `playlistItems.list` each for the latest uploads
 * (kept 5 min), and one `videos.list` for all of them together (kept a minute).
 * `search.list` is not used at all: since 2026 it has its own bucket of 100
 * calls a day, which one refresh loop would use up.
 */
import {
  DEFAULT_STREAM_SPORT,
  type StreamBoard,
  type StreamDetail,
  type StreamDetailResult,
  type StreamLeague,
  type StreamMatch,
  type StreamSport,
  type StreamState,
  type StreamTeam,
} from './sportsrc';

export const YOUTUBE_BASE_URL = 'https://www.googleapis.com/youtube/v3/';

/** A channel to watch, and what the screen calls the competition it plays. */
export type YouTubeChannel = {
  /** The channel's handle, spelled as YouTube does, without the leading `@`. */
  handle: string;
  /** The competition the card names. */
  league: string;
  /** The country the card names, when it is one country. */
  country: string | null;
};

/**
 * Basketball's channels: the world body's, Africa's league (which streams every
 * game there), and the NBA's development league.
 */
export const YOUTUBE_BASKETBALL_CHANNELS: readonly YouTubeChannel[] = [
  { handle: 'FIBA', league: 'FIBA', country: null },
  { handle: 'theBAL', league: 'Basketball Africa League', country: 'Africa' },
  { handle: 'nbagleague', league: 'NBA G League', country: 'United States' },
];

/** The sports this provider carries. Football stays with SportSRC. */
export const YOUTUBE_STREAM_SPORTS: readonly StreamSport[] = [{ id: 'basketball', name: 'Basketball', total: null }];

const CHANNELS = YOUTUBE_BASKETBALL_CHANNELS;

export type YouTubeOptions = {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

const CHANNEL_TTL_MS = 24 * 60 * 60_000;
const UPLOADS_TTL_MS = 5 * 60_000;
const LIVE_TTL_MS = 60_000;
const FAILURE_TTL_MS = 30_000;
/** How many recent uploads per channel are checked. One unit, whatever it is. */
const UPLOADS_PER_CHANNEL = 10;
/** `videos.list` takes 50 ids in one call, which is one unit. */
const IDS_PER_CALL = 50;

type Entry = { at: number; ttl: number; value: unknown };
const cache = new Map<string, Entry>();

/** For tests: forget every held answer. */
export function resetYouTubeCache(): void {
  cache.clear();
}

function held<T>(key: string, now: number): T | null {
  const entry = cache.get(key);
  if (!entry || now - entry.at >= entry.ttl) return null;
  return entry.value as T;
}

function remember<T>(key: string, value: T, ttl: number, now: number): T {
  cache.set(key, { at: now, ttl, value });
  return value;
}

export function youtubeKey(): string {
  return (process.env.YOUTUBE_API_KEY ?? '').trim();
}

export function youtubeConfigured(): boolean {
  return youtubeKey() !== '';
}

/** The sports this provider offers on this deployment: basketball with a key. */
export function getYouTubeSports(): StreamSport[] {
  return youtubeConfigured() ? YOUTUBE_STREAM_SPORTS.map((sport) => ({ ...sport })) : [];
}

export const YOUTUBE_MATCH_PREFIX = 'yt-';

/** The screen's id for a YouTube broadcast. */
export function youTubeMatchId(videoId: string): string {
  return `${YOUTUBE_MATCH_PREFIX}${videoId}`;
}

/** The video id behind a screen id, or null for anything else. */
export function youTubeVideoId(id: unknown): string | null {
  const match = /^yt-([A-Za-z0-9_-]{11})$/.exec(typeof id === 'string' ? id : '');
  return match ? match[1] : null;
}

/** YouTube's own embed address. `nocookie` because there is no reason to set one. */
export function youTubeEmbedUrl(videoId: string): string {
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}`;
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function iso(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A name as the card writes it, with its initials as a code. */
function teamFromName(raw: string): StreamTeam {
  const name = raw.replace(/#[\w-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const initials = name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .slice(0, 3)
    .toUpperCase();
  return { name, code: initials || name.slice(0, 3).toUpperCase(), badge: null, color: null };
}

/**
 * The two teams a broadcast's title names, or null when it names none.
 *
 * Leagues title their games `A vs B`, `A v B` or `A x B`, with the round, the
 * hashtag and the sponsor after a bar. Everything after the first bar is dropped
 * before the split, so `Spain vs Türkiye | Final | #FIBAWC` is two names.
 */
export function youTubeTeams(title: string): { home: StreamTeam; away: StreamTeam } | null {
  const head = title.split('|')[0] ?? '';
  const parts = head.split(/\s+(?:vs\.?|v\.?|x|–|—|-)\s+/i);
  if (parts.length < 2) return null;
  const home = teamFromName(parts[0]);
  const away = teamFromName(parts[1]);
  if (!home.name || !away.name) return null;
  return { home, away };
}

/** Why a YouTube answer could not be used, in the screen's own vocabulary. */
function stateFor(payload: unknown, status: number): StreamState {
  if (status === 429) return 'rate-limited';
  if (isRecord(payload) && isRecord(payload.error)) {
    const errors = Array.isArray(payload.error.errors) ? payload.error.errors : [];
    const reason = errors.map((entry) => (isRecord(entry) ? text(entry.reason) : '')).find(Boolean) ?? '';
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded' || reason === 'rateLimitExceeded') return 'rate-limited';
    if (status === 400 || status === 401 || status === 403) return 'unauthorized';
  }
  if (status === 401 || status === 403) return 'unauthorized';
  return 'unavailable';
}

/**
 * One GET against the Data API. Never throws: a failure is a state and no rows.
 */
type Endpoint = 'channels' | 'playlistItems' | 'videos';

async function get(endpoint: Endpoint, params: Record<string, string>, key: string, options: YouTubeOptions): Promise<{ state: StreamState; payload: Json | null }> {
  const url = new URL(endpoint, YOUTUBE_BASE_URL);
  for (const [name, value] of Object.entries(params)) if (value) url.searchParams.set(name, value);
  url.searchParams.set('key', key);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await (options.fetchImpl ?? fetch)(url, { headers: { Accept: 'application/json' }, signal: controller.signal, cache: 'no-store' });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      return { state: 'unavailable', payload: null };
    }
    if (!response.ok) return { state: stateFor(payload, response.status), payload: null };
    return { state: 'ok', payload: isRecord(payload) ? payload : null };
  } catch {
    return { state: 'unavailable', payload: null };
  } finally {
    clearTimeout(timer);
  }
}

/** A channel's id, from its handle. Kept a day: it does not change. */
async function channelLookup(channel: YouTubeChannel, key: string, options: YouTubeOptions): Promise<{ id: string | null; state: StreamState }> {
  const now = (options.now ?? Date.now)();
  const cacheKey = `channel:${channel.handle.toLowerCase()}`;
  const heldId = held<string>(cacheKey, now);
  if (heldId) return { id: heldId, state: 'ok' };
  const { state, payload } = await get('channels', { part: 'id', forHandle: `@${channel.handle}` }, key, options);
  if (state !== 'ok' || !payload || !Array.isArray(payload.items)) {
    remember(cacheKey, '', FAILURE_TTL_MS, now);
    return { id: null, state: state === 'ok' ? 'unavailable' : state };
  }
  const first = payload.items.find(isRecord);
  const id = first && isRecord(first) ? text(first.id) : '';
  if (!/^UC[A-Za-z0-9_-]{20,}$/.test(id)) {
    remember(cacheKey, '', FAILURE_TTL_MS, now);
    return { id: null, state: 'unavailable' };
  }
  return { id: remember(cacheKey, id, CHANNEL_TTL_MS, now), state: 'ok' };
}

/** The ids of a channel's latest uploads. Kept five minutes. */
async function recentUploads(id: string, key: string, options: YouTubeOptions): Promise<{ ids: string[]; state: StreamState }> {
  const now = (options.now ?? Date.now)();
  const cacheKey = `uploads:${id}`;
  const kept = held<string[]>(cacheKey, now);
  if (kept) return { ids: kept, state: 'ok' };
  // A channel's uploads playlist is its id with UC changed to UU.
  const playlistId = `UU${id.slice(2)}`;
  const { state, payload } = await get('playlistItems', { part: 'contentDetails', playlistId, maxResults: String(UPLOADS_PER_CHANNEL) }, key, options);
  if (state !== 'ok' || !payload || !Array.isArray(payload.items)) {
    remember(cacheKey, [], FAILURE_TTL_MS, now);
    return { ids: [], state: state === 'ok' ? 'unavailable' : state };
  }
  const ids = payload.items
    .filter(isRecord)
    .map((item) => (isRecord(item.contentDetails) ? text(item.contentDetails.videoId) : ''))
    .filter((videoId) => /^[A-Za-z0-9_-]{11}$/.test(videoId));
  return { ids: remember(cacheKey, ids, UPLOADS_TTL_MS, now), state: 'ok' };
}

/** Whether a `videos.list` row is a broadcast that is live right now. */
export function youTubeIsLive(video: unknown): boolean {
  if (!isRecord(video) || !isRecord(video.snippet)) return false;
  const snippet = video.snippet;
  const details = isRecord(video.liveStreamingDetails) ? video.liveStreamingDetails : null;
  // Ended or not started: the details say so even when the snippet lags.
  if (details && (details.actualEndTime || details.scheduledEndTime && !details.actualStartTime)) return false;
  if (text(snippet.liveBroadcastContent) === 'live') return true;
  return Boolean(details && details.actualStartTime && !details.actualEndTime);
}

type LiveVideo = { id: string; title: string; startAt: string | null };

/** The rows among `ids` that are live, from one cached call. */
async function liveVideos(ids: string[], key: string, options: YouTubeOptions): Promise<LiveVideo[]> {
  if (ids.length === 0) return [];
  const now = (options.now ?? Date.now)();
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += IDS_PER_CALL) chunks.push(ids.slice(index, index + IDS_PER_CALL));
  const found: LiveVideo[] = [];
  for (const chunk of chunks) {
    const cacheKey = `live:${[...chunk].sort().join(',')}`;
    const kept = held<LiveVideo[]>(cacheKey, now);
    if (kept) {
      found.push(...kept);
      continue;
    }
    const { state, payload } = await get('videos', { part: 'snippet,liveStreamingDetails', id: chunk.join(',') }, key, options);
    if (state !== 'ok' || !payload || !Array.isArray(payload.items)) {
      remember(cacheKey, [], FAILURE_TTL_MS, now);
      continue;
    }
    const live = payload.items.filter(youTubeIsLive).map((video) => {
      const row = video as Json;
      const snippet = row.snippet as Json;
      const details = isRecord(row.liveStreamingDetails) ? row.liveStreamingDetails : {};
      return {
        id: text(row.id),
        title: text(snippet.title),
        startAt: iso(details.actualStartTime) ?? iso(details.scheduledStartTime) ?? iso(snippet.publishedAt),
      };
    }).filter((video) => /^[A-Za-z0-9_-]{11}$/.test(video.id));
    remember(cacheKey, live, LIVE_TTL_MS, now);
    found.push(...live);
  }
  return found;
}

/**
 * Basketball's board: one row per live broadcast on the watched channels.
 *
 * A broadcast whose title does not name two teams is not listed (see
 * `youTubeTeams`): the screen draws fixtures, and inventing one would be worse
 * than leaving it out.
 */
export async function getYouTubeBoard(sport: string | null | undefined, options: YouTubeOptions = {}): Promise<StreamBoard> {
  const id = sport === 'basketball' ? 'basketball' : DEFAULT_STREAM_SPORT;
  const empty = (state: StreamState, from: string = id): StreamBoard => ({
    state,
    sport: from,
    date: '',
    leagues: [],
    matches: [],
    sports: YOUTUBE_STREAM_SPORTS.map((entry) => ({ ...entry })),
    fetchedAt: new Date((options.now ?? Date.now)()).toISOString(),
  });
  if (id !== 'basketball') return empty('unavailable');
  const key = (options.apiKey ?? youtubeKey()).trim();
  if (!key) return empty('missing-key');

  const channels = await Promise.all(CHANNELS.map(async (channel) => ({ channel, ...(await channelLookup(channel, key, options)) })));
  const reachable = channels.filter((entry): entry is { channel: YouTubeChannel; id: string; state: StreamState } => Boolean(entry.id));
  if (reachable.length === 0) return empty(channels.find((entry) => entry.state !== 'ok')?.state ?? 'unauthorized');

  const uploads = await Promise.all(reachable.map(async (entry) => ({ ...entry, ...(await recentUploads(entry.id, key, options)) })));
  // Every channel refused for the same reason: say it, rather than "nothing live".
  const refused = uploads.filter((entry) => entry.state !== 'ok');
  if (refused.length === uploads.length && refused.length > 0) return empty(refused[0].state);
  const allIds = [...new Set(uploads.flatMap((entry) => entry.ids))];
  const live = await liveVideos(allIds, key, options);
  const byVideoId = new Map(live.map((video) => [video.id, video]));

  const matches: StreamMatch[] = [];
  const leagues: StreamLeague[] = [];
  for (const entry of uploads) {
    const rows: StreamMatch[] = [];
    for (const videoId of entry.ids) {
      const video = byVideoId.get(videoId);
      if (!video) continue;
      const teams = youTubeTeams(video.title);
      if (!teams) continue;
      rows.push({
        id: youTubeMatchId(video.id),
        title: video.title,
        startAt: video.startAt,
        status: 'live',
        rawStatus: 'live',
        statusDetail: 'Live on YouTube',
        timer: '',
        round: null,
        league: entry.channel.league,
        leagueKey: entry.channel.league.toLowerCase(),
        country: entry.channel.country,
        leagueLogo: null,
        home: teams.home,
        away: teams.away,
        score: { home: null, away: null },
        hasStream: true,
      });
    }
    if (rows.length === 0) continue;
    matches.push(...rows);
    leagues.push({ key: entry.channel.league.toLowerCase(), name: entry.channel.league, country: entry.channel.country, logo: null, matches: rows.length });
  }

  return {
    state: 'ok',
    sport: 'basketball',
    date: '',
    leagues,
    matches,
    sports: YOUTUBE_STREAM_SPORTS.map((entry) => ({ ...entry })),
    fetchedAt: new Date((options.now ?? Date.now)()).toISOString(),
  };
}

/**
 * One broadcast's player. The embed address is YouTube's and needs no request:
 * the video id is the whole answer.
 */
export async function getYouTubeDetail(id: unknown): Promise<StreamDetailResult> {
  const videoId = youTubeVideoId(id);
  if (!videoId) return { state: 'unavailable', detail: null, reason: 'bad-id' };
  const detail: StreamDetail = {
    id: youTubeMatchId(videoId),
    title: '',
    sources: [{ id: 'youtube', label: 'YOUTUBE', embedUrl: youTubeEmbedUrl(videoId), hd: true, language: null }],
    venue: null,
    referee: null,
    managers: { home: null, away: null },
    season: null,
    round: null,
    status: 'live',
  };
  return { state: 'ok', detail };
}
