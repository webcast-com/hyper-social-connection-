/**
 * The JSON Schema of one highlights feed answer — version 1.
 *
 * Served at `/api/highlights/feed/schema` and linked from every answer, so a
 * consumer can check what it is reading instead of trusting a `version` number
 * that only this repository knows the meaning of. It describes both shapes the
 * endpoint returns: the envelope (`200`) and the failure (`503`, `429`).
 *
 * Written as plain data with no imports, so the route that serves it stays a
 * one-liner and a test can validate the schema itself.
 */

const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const nullableStringArray = { type: ['array', 'null'], items: { type: 'string' } };

/** The fields a stored match clip has. */
const matchClip = {
  type: 'object',
  required: ['kind', 'id', 'title', 'eventId', 'eventName', 'sport', 'league', 'leagueName', 'home', 'away', 'status'],
  properties: {
    kind: { const: 'match' },
    id: { type: 'string', description: "ESPN's clip id, or a value derived from the fixture when ESPN reports none." },
    title: { type: 'string' },
    description: nullableString,
    duration: nullableNumber,
    thumbnail: nullableString,
    mp4: nullableString,
    hls: nullableString,
    page: nullableString,
    playable: { type: 'boolean' },
    eventId: { type: 'string' },
    eventName: { type: 'string' },
    sport: { type: 'string' },
    league: { type: 'string', description: 'This site’s competition slug (`epl`, `ucl`, `nba`).' },
    leagueName: { type: 'string' },
    home: { type: 'string' },
    away: { type: 'string' },
    homeLogo: nullableString,
    awayLogo: nullableString,
    startAt: nullableString,
    status: { enum: ['live', 'upcoming', 'final'] },
  },
};

/** The fields a stored league video has. It has no fixture, so no home or away. */
const leagueClip = {
  type: 'object',
  required: ['kind', 'id', 'clipId', 'title', 'league', 'leagueName', 'sport', 'teams', 'page'],
  properties: {
    kind: { const: 'league' },
    id: { type: 'string', description: 'Namespaced: `espn-video-{league}-{clipId}`.' },
    clipId: { type: 'string' },
    title: { type: 'string' },
    description: nullableString,
    league: { type: 'string' },
    leagueName: { type: 'string' },
    sport: { type: 'string' },
    teams: nullableStringArray,
    publishedAt: nullableString,
    page: { type: 'string' },
    thumbnail: nullableString,
    media: {
      description: 'The stored rendition. Only filled when the caller asked for `media=1`; null otherwise.',
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          properties: {
            mp4: nullableString,
            hls: nullableString,
            page: nullableString,
            thumbnail: nullableString,
            duration: nullableNumber,
          },
        },
      ],
    },
  },
};

const summary = {
  type: 'object',
  description: 'Unfiltered totals for the whole stored index, not for this page.',
  properties: {
    ok: { type: 'boolean' },
    reason: { type: 'string' },
    clips: { type: 'number' },
    matchClips: { type: 'number' },
    leagueClips: { type: 'number' },
    competitions: { type: 'number' },
    oldestAt: nullableString,
    newestAt: nullableString,
    lastSweepAt: nullableString,
    sweptCells: { type: 'number' },
  },
};

export const FEED_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://hyper.co.ke/api/highlights/feed/schema',
  title: 'Hyper highlights feed, version 1',
  description:
    'Every highlight clip this site has stored from ESPN, read from its stored index alone: no ESPN request is made to serve this feed, and a cross-origin caller needs no key.',
  oneOf: [{ $ref: '#/$defs/feed' }, { $ref: '#/$defs/failure' }],
  $defs: {
    feed: {
      type: 'object',
      required: ['version', 'generatedAt', 'store', 'query', 'ignored', 'total', 'shown', 'remaining', 'clips', 'summary', 'links'],
      properties: {
        version: { const: 1 },
        generatedAt: { type: 'string', format: 'date-time' },
        store: {
          enum: ['repository', 'database'],
          description: '`repository` is the JSON folder on the `highlights-data` branch; `database` is this deployment’s Postgres.',
        },
        query: {
          type: 'object',
          description: 'The filters actually applied, after validation and clamping.',
          properties: {
            kind: { oneOf: [{ enum: ['match', 'league'] }, { type: 'null' }] },
            league: nullableString,
            status: { oneOf: [{ enum: ['live', 'upcoming', 'final'] }, { type: 'null' }] },
            days: nullableNumber,
            limit: { type: 'number', minimum: 1, maximum: 60 },
            offset: { type: 'number', minimum: 0 },
            media: { type: 'boolean' },
          },
        },
        ignored: {
          type: 'array',
          description: 'Parameters that were sent but could not be honoured, and the values that were dropped.',
          items: {
            type: 'object',
            required: ['param', 'value'],
            properties: { param: { type: 'string' }, value: { type: 'string' } },
          },
        },
        total: { type: 'number', description: 'Rows matching the filters: `offset + shown + remaining`.' },
        shown: { type: 'number' },
        remaining: { type: 'number' },
        clips: { type: 'array', items: { oneOf: [{ $ref: '#/$defs/matchClip' }, { $ref: '#/$defs/leagueClip' }] } },
        summary: { $ref: '#/$defs/summary' },
        links: {
          type: 'object',
          required: ['self', 'next', 'html', 'schema'],
          properties: {
            self: { type: 'string', format: 'uri' },
            next: { ...nullableString, format: 'uri', description: 'The next page under the same filters, or null at the end.' },
            html: { type: 'string', format: 'uri' },
            schema: { type: 'string', format: 'uri' },
          },
        },
      },
    },
    failure: {
      type: 'object',
      required: ['version', 'generatedAt', 'error'],
      properties: {
        version: { const: 1 },
        generatedAt: { type: 'string', format: 'date-time' },
        error: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { enum: ['index-unavailable', 'rate-limited'] },
            reason: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
    },
    matchClip,
    leagueClip,
    summary,
  },
} as const;

export type FeedSchema = typeof FEED_SCHEMA;
