/**
 * The public highlights feed: the stored index, shaped for another site.
 *
 * The stored list already lives in the open — a folder of JSON on this
 * repository's `highlights-data` branch, read over HTTP by this site itself
 * (`highlights-github.ts`). What it did not have is a stable, cross-origin,
 * documented address: the JSON files are a storage format whose paths and
 * `version` are an implementation detail, and `/api/sports/highlights?index=1`
 * is the page's endpoint — it carries the live ESPN board, sets no CORS header
 * and nudges the sweeper, so another site calling it would both fail in a
 * browser and cause ESPN traffic this site never intended.
 *
 * This module is the contract instead, and the rules it keeps are deliberate:
 *
 *   - **Reads only, and no upstream.** Every answer comes from the stored index
 *     — the Git folder or Postgres, whichever this deployment uses. A feed read
 *     never asks ESPN for anything, never sweeps, and never writes. A consumer
 *     with heavy traffic costs this site file reads and nothing else.
 *   - **Cross-origin by construction.** `Access-Control-Allow-Origin: *`, a
 *     preflight answer, and no credentials: a page on another domain can call
 *     it with `fetch`.
 *   - **One versioned envelope.** `version` is data, not a comment, and the
 *     same number is served as JSON Schema at `/api/highlights/feed/schema`, so
 *     "version 1" is checkable rather than claimed (`highlights-feed-schema.ts`).
 *   - **Honest failure.** Storage that cannot be read is `503` with a code, not
 *     an empty list: a consumer must be able to tell "no clips match" from "the
 *     index is down". An empty answer is `200` with `clips: []`.
 *   - **Nothing is invented.** Unknown parameters are ignored and reported back
 *     in `ignored`; numbers are clamped to the index's own bounds; the resolved
 *     query is echoed so a caller can see what was actually asked.
 *
 * The rows are the site's own clips — a match clip carries its renditions, a
 * league video carries its page and poster. They are already camelCase, already
 * validated, and already what the page renders, so a consumer does not inherit
 * the folder's snake_case columns or its JSON-encoded `teams` string.
 */
import { createHash } from 'node:crypto';
import { ESPN_LEAGUES } from './sports-catalog';
import {
  DEFAULT_INDEX_LIMIT, MAX_INDEX_DAYS, MAX_INDEX_LIMIT, highlightsStore,
  type HighlightsIndexQuery, type HighlightsIndexSummary, type IndexedClipKind, type IndexedHighlights,
} from './highlights-index';
import type { SportsHighlightClip, SportsHighlightStatus } from './espn-highlights';
import type { SportsVideoNewsClip, SportsVideoNewsMedia } from './espn-video-news';

/** The contract's number. Bumped only when a consumer would have to change. */
export const FEED_VERSION = 1;
export const FEED_PATH = '/api/highlights/feed';
export const FEED_SCHEMA_PATH = '/api/highlights/feed/schema';

const STATUSES: readonly SportsHighlightStatus[] = ['live', 'upcoming', 'final'];

/** Headers every answer carries, including the preflight and the 304. */
export const FEED_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Accept, If-None-Match',
  'Access-Control-Max-Age': '86400',
  // A shared cache may keep an answer for a minute; a consumer that wants the
  // newest list asks again. The index itself is at most a sweep behind.
  'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
  'X-Highlights-Version': String(FEED_VERSION),
};

/** What a caller asked for, and what was actually honoured. */
export type FeedQuery = {
  kind: IndexedClipKind | null;
  league: string | null;
  status: SportsHighlightStatus | null;
  days: number | null;
  limit: number;
  offset: number;
  /** League video renditions, resolved from storage. Off unless asked for. */
  media: boolean;
};

/** A parameter that was sent and could not be honoured, said out loud. */
export type FeedIgnored = { param: string; value: string };

/** One clip, labelled with which of the two kinds of row it is. */
export type FeedClip =
  | ({ kind: 'match' } & SportsHighlightClip)
  | ({ kind: 'league' } & SportsVideoNewsClip & { media: SportsVideoNewsMedia | null });

export type FeedEnvelope = {
  version: typeof FEED_VERSION;
  generatedAt: string;
  /** Where the rows came from: the Git folder, or this deployment's Postgres. */
  store: 'repository' | 'database';
  query: FeedQuery;
  ignored: FeedIgnored[];
  /** Rows matching the filters, of which `shown` are here and `remaining` follow. */
  total: number;
  shown: number;
  remaining: number;
  clips: FeedClip[];
  /** Unfiltered totals for the whole stored index. */
  summary: HighlightsIndexSummary;
  links: { self: string; next: string | null; html: string; schema: string };
};

export type FeedFailure = {
  version: typeof FEED_VERSION;
  generatedAt: string;
  error: { code: 'index-unavailable' | 'rate-limited'; reason?: string; message: string };
};

export type FeedResult = {
  status: number;
  body: FeedEnvelope | FeedFailure;
  /** Serialised once, so the ETag and the body cannot disagree. */
  json: string;
  headers: Record<string, string>;
};

/**
 * A whole number inside its bounds, or null.
 *
 * Above the ceiling is clamped rather than refused (a caller asking for 500
 * rows gets the most this endpoint serves, and sees `query.limit` say so);
 * below the floor or not a number at all is refused and reported.
 */
function intIn(text: string, min: number, max: number): number | null {
  if (!text) return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return null;
  const whole = Math.trunc(parsed);
  if (whole < min) return null;
  return Math.min(whole, max);
}

/** The query the parameters describe, with anything unusable dropped and named. */
export function parseFeedQuery(params: URLSearchParams): { query: FeedQuery; ignored: FeedIgnored[] } {
  const ignored: FeedIgnored[] = [];
  const read = (name: string) => (params.get(name) ?? '').trim();
  const reject = (param: string) => ignored.push({ param, value: read(param) });

  const kindText = read('kind');
  const kind: IndexedClipKind | null = kindText === 'match' || kindText === 'league' ? kindText : null;
  if (kindText && !kind) reject('kind');

  // An arbitrary slug is never turned into a query: the catalog is the list of
  // competitions this site covers, and the index clamps `league` again itself.
  const leagueText = read('league');
  const league = leagueText && ESPN_LEAGUES.some((entry) => entry.slug === leagueText) ? leagueText : null;
  if (leagueText && !league) reject('league');

  const statusText = read('status');
  const status = (STATUSES as readonly string[]).includes(statusText) ? (statusText as SportsHighlightStatus) : null;
  if (statusText && !status) reject('status');

  const daysText = read('days');
  const days = intIn(daysText, 1, MAX_INDEX_DAYS);
  if (daysText && days === null) reject('days');

  const limitText = read('limit');
  const limit = intIn(limitText, 1, MAX_INDEX_LIMIT);
  if (limitText && limit === null) reject('limit');

  const offsetText = read('offset');
  const offset = intIn(offsetText, 0, Number.MAX_SAFE_INTEGER);
  if (offsetText && offset === null) reject('offset');

  const media = ['1', 'true', 'yes'].includes(read('media').toLowerCase());

  return {
    query: {
      kind, league, status, days,
      limit: limit ?? DEFAULT_INDEX_LIMIT,
      offset: offset ?? 0,
      media,
    },
    ignored,
  };
}

/** The link a caller follows for the next page, or null when this was the last. */
function nextLink(base: string, query: FeedQuery, shown: number, remaining: number): string | null {
  if (remaining <= 0) return null;
  const params = new URLSearchParams();
  if (query.kind) params.set('kind', query.kind);
  if (query.league) params.set('league', query.league);
  if (query.status) params.set('status', query.status);
  if (query.days) params.set('days', String(query.days));
  if (query.media) params.set('media', '1');
  params.set('limit', String(query.limit));
  params.set('offset', String(query.offset + shown));
  return `${base}?${params.toString()}`;
}

/** The clip as the feed carries it: the stored row, labelled by its kind. */
const asFeedClip = (clip: SportsHighlightClip): FeedClip => ({ kind: 'match', ...clip });
const asFeedVideo = (clip: SportsVideoNewsClip, media: SportsVideoNewsMedia | null): FeedClip => ({
  ...clip,
  kind: 'league',
  media,
});

/**
 * A tag for the *data* in one answer, so a caller can revalidate.
 *
 * `generatedAt` is deliberately not part of it: it is the clock time this
 * response was written, and hashing it would mint a new tag on every request,
 * which would make `If-None-Match` useless and charge every consumer the whole
 * body each time. Everything a consumer would act on — the filters, the counts,
 * the clips, the summary — is in the hash, so a 304 means "the list has not
 * changed, keep your copy". The freshness of that list is `summary.lastSweepAt`
 * and `summary.newestAt`, both of which are in the body.
 */
const tagOf = (body: unknown) => `"${createHash('sha1')
  .update(JSON.stringify({ ...(body as Record<string, unknown>), generatedAt: undefined }))
  .digest('base64url').slice(0, 27)}"`;

const failure = (
  status: number,
  error: FeedFailure['error'],
  headers: Record<string, string> = {},
): FeedResult => {
  const body: FeedFailure = { version: FEED_VERSION, generatedAt: new Date().toISOString(), error };
  const json = JSON.stringify(body);
  return {
    status,
    body,
    json,
    headers: {
      ...FEED_CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      // A failed read is not a list, so nothing downstream may cache it as one.
      'Cache-Control': 'no-store',
      ETag: tagOf(body),
      ...headers,
    },
  };
};

export type FeedDeps = {
  /** The stored index. Injected so a test needs no database and no Git folder. */
  read?: (query: HighlightsIndexQuery) => Promise<IndexedHighlights>;
  /** A league video's stored rendition, for `media=1`. */
  findMedia?: (clipId: string) => Promise<SportsVideoNewsMedia | null>;
};

/**
 * One feed answer, or the failure that says why there is none.
 *
 * `origin` is the deployment's own public address (`getSiteUrl()`), used for the
 * links a consumer follows; nothing here is derived from the request host, so a
 * preview alias never ends up in another site's config.
 */
export async function buildFeed(
  params: URLSearchParams,
  origin: string,
  deps: FeedDeps = {},
): Promise<FeedResult> {
  const { query, ignored } = parseFeedQuery(params);
  const read = deps.read ?? ((next: HighlightsIndexQuery) => highlightsStore.read(next));
  const findMedia = deps.findMedia ?? ((clipId: string) => highlightsStore.findNewsMedia(clipId));

  let index: IndexedHighlights;
  try {
    index = await read({
      kind: query.kind,
      league: query.league,
      status: query.status,
      days: query.days,
      limit: query.limit,
      offset: query.offset,
    });
  } catch {
    return failure(503, {
      code: 'index-unavailable',
      reason: 'query-failed',
      message: 'The stored clip index could not be read. Nothing is deleted; ask again later.',
    }, { 'Retry-After': '300' });
  }

  if (!index.ok) {
    return failure(503, {
      code: 'index-unavailable',
      reason: index.reason,
      message: index.reason === 'no-database'
        ? 'This deployment has no stored clip index configured. The live board is on /sports/highlights; this feed reads only stored clips.'
        : 'The stored clip index could not be read. Nothing is deleted; ask again later.',
    }, { 'Retry-After': '300' });
  }

  // Only the league videos need a look-up, and only when asked: a match clip's
  // rendition is already on its row. One failure leaves `media: null` rather
  // than failing the page.
  const media = query.media
    ? await Promise.all(index.league.map((clip) => findMedia(clip.clipId).catch(() => null)))
    : index.league.map(() => null);

  const clips: FeedClip[] = [
    ...index.match.map(asFeedClip),
    ...index.league.map((clip, at) => asFeedVideo(clip, media[at] ?? null)),
  ];
  const shown = clips.length;
  const summary = index.summary;
  const total = query.offset + shown + index.remaining;

  const body: FeedEnvelope = {
    version: FEED_VERSION,
    generatedAt: new Date().toISOString(),
    store: index.store === 'repository' ? 'repository' : 'database',
    query,
    ignored,
    total,
    shown,
    remaining: index.remaining,
    clips,
    summary,
    links: {
      self: `${origin}${FEED_PATH}${params.toString() ? `?${params.toString()}` : ''}`,
      next: nextLink(`${origin}${FEED_PATH}`, query, shown, index.remaining),
      html: `${origin}/sports/highlights`,
      schema: `${origin}${FEED_SCHEMA_PATH}`,
    },
  };
  const json = JSON.stringify(body);

  return {
    status: 200,
    body,
    json,
    headers: {
      ...FEED_CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ETag: tagOf(body),
    },
  };
}

/* ── A courtesy limit ───────────────────────────────────────────────────── */

/**
 * Requests per address per minute, per process.
 *
 * Not a security boundary — an instance keeps its own count, and the platform
 * may run several — but enough that one caller in a loop cannot turn GitHub raw
 * reads into this site's problem. Well above any real consumer: a site that
 * walks the whole index a page at a time asks 59 times, and 240 a minute is four
 * a second sustained. A crawler behind one address that exceeds it is told when
 * to come back rather than being dropped.
 */
const RATE_WINDOW_MS = 60_000;
export const FEED_RATE_MAX = 240;
/** Addresses remembered at once; the oldest are dropped past this. */
const RATE_MEMORY = 5_000;

const seen = new Map<string, { count: number; resetAt: number }>();

/** The address a request came from, as the platform reported it. */
export function feedClientKey(headers: { get(name: string): string | null }): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown';
}

/** Take one token, or learn how long to wait. */
export function takeFeedToken(key: string, now = Date.now()): { ok: boolean; retryAfter: number } {
  const held = seen.get(key);
  if (!held || now >= held.resetAt) {
    if (seen.size >= RATE_MEMORY) {
      for (const [oldest, entry] of seen) {
        if (now >= entry.resetAt) seen.delete(oldest);
        if (seen.size < RATE_MEMORY) break;
      }
    }
    seen.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { ok: true, retryAfter: 0 };
  }
  if (held.count >= FEED_RATE_MAX) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((held.resetAt - now) / 1000)) };
  }
  held.count += 1;
  return { ok: true, retryAfter: 0 };
}

/** For tests: forget every count. */
export function resetFeedLimiter(): void {
  seen.clear();
}

export { failure as feedFailure };
