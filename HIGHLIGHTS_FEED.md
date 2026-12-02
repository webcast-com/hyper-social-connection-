# The public highlights feed

`GET /api/highlights/feed` — every highlight clip this site has stored from
ESPN, for another site to read.

The stored list was already in the open: a folder of JSON on this repository's
`highlights-data` branch, read over HTTP by this site itself
([SPORTS_HIGHLIGHTS_INDEX.md](SPORTS_HIGHLIGHTS_INDEX.md)). What it did not have
was an address another site could use safely. The JSON files are a storage
format — their paths, their `version` and their snake_case columns are this
repository's business. And `/api/sports/highlights?index=1` is the *page's*
endpoint: it carries the live ESPN board, sets no CORS header, nudges the
sweeper and, in a browser on another domain, is blocked outright.

So the feed is a separate, small contract:

| | |
| --- | --- |
| Endpoint | `GET /api/highlights/feed` |
| Schema | `GET /api/highlights/feed/schema` (JSON Schema 2020-12) |
| Version | `1` — in every body as `version`, in every response as `X-Highlights-Version` |
| Cross-origin | `Access-Control-Allow-Origin: *`; `OPTIONS` answers a preflight |
| Auth | none — no key, no token, no cookie |
| Upstream | **none** — a read is answered from the stored index alone |
| Code | [`src/lib/highlights-feed-api.ts`](src/lib/highlights-feed-api.ts), [`highlights-feed-schema.ts`](src/lib/highlights-feed-schema.ts) |

## Request

Every parameter is optional. Nothing invalid is ever turned into a query: an
unknown competition, match state or kind is dropped and reported back in
`ignored`.

| Parameter | Takes | Default | Notes |
| --- | --- | --- | --- |
| `league` | a competition slug this site covers (`epl`, `ucl`, `nba`, …) | all | The catalog is `ESPN_LEAGUES` in `src/lib/sports-catalog.ts` |
| `status` | `live`, `upcoming`, `final` | all | A league video has no match state, so this excludes them |
| `kind` | `match`, `league` | both | `match` is a clip of one fixture; `league` is competition video news |
| `days` | 1–365 | all stored | Clips whose match or publication is this recent |
| `limit` | 1–60 | 24 | Clamped, not refused: `limit=500` is served 60, and `query.limit` says so |
| `offset` | 0 or more | 0 | Where the page starts |
| `media` | `1` | off | Fill each league video's stored rendition (`mp4`/`hls`). One storage look-up per league row, so ask for it on the page you are about to play, not while crawling |

## Response

```jsonc
{
  "version": 1,
  "generatedAt": "2026-12-02T22:57:00.000Z",   // when this answer was written
  "store": "repository",                        // the Git folder, or "database"
  "query": { "kind": null, "league": "nba", "status": null, "days": null,
             "limit": 3, "offset": 0, "media": false },
  "ignored": [],                                // [{ "param": "league", "value": "neverland" }]
  "total": 796,                                 // offset + shown + remaining
  "shown": 3,
  "remaining": 793,
  "clips": [ /* one per row, each labelled by kind */ ],
  "summary": { "clips": 3506, "matchClips": 3395, "leagueClips": 111,
               "competitions": 12, "oldestAt": "…", "newestAt": "…",
               "lastSweepAt": "…", "sweptCells": 2429 },
  "links": {
    "self":   "https://hyper.co.ke/api/highlights/feed?league=nba&limit=3",
    "next":   "https://hyper.co.ke/api/highlights/feed?league=nba&limit=3&offset=3",
    "html":   "https://hyper.co.ke/sports/highlights",
    "schema": "https://hyper.co.ke/api/highlights/feed/schema"
  }
}
```

Two kinds of clip, and each says which it is:

```jsonc
// kind: "match" — a fixture's clip, with the rendition this site would play
{ "kind": "match", "id": "50650915", "title": "…", "description": "…",
  "duration": 71, "thumbnail": "https://…jpg", "mp4": "https://…mp4", "hls": null,
  "page": "https://www.espn.com/video/clip/_/id/50650915", "playable": true,
  "eventId": "espn-nba-401910067", "eventName": "Sacramento Kings vs New Orleans Pelicans",
  "sport": "basketball", "league": "nba", "leagueName": "National Basketball Association",
  "home": "Sacramento Kings", "away": "New Orleans Pelicans",
  "homeLogo": "https://…png", "awayLogo": "https://…png",
  "startAt": "2026-12-01T03:00:00.000Z", "status": "final" }

// kind: "league" — competition video news: no fixture, so no score and no teams' logos
{ "kind": "league", "id": "espn-video-nba-50661052", "clipId": "50661052",
  "title": "…", "description": null, "league": "nba", "leagueName": "Fantasy NBA",
  "sport": "basketball", "teams": ["Trail Blazers", "Timberwolves"],
  "publishedAt": "2026-12-02T06:36:12.000Z", "page": "https://…",
  "thumbnail": "https://…jpg", "media": null }
```

`teams` arrives as a real array. The folder stores it as a JSON-encoded string;
that wrinkle stops at this endpoint. A consumer that reads the Git folder
directly still has to parse it.

## Caching, revalidation, and the limits

| | |
| --- | --- |
| `Cache-Control` | `public, max-age=60, stale-while-revalidate=300` on a list; `no-store` on a failure |
| `ETag` | a tag for the **data**, not the clock: `generatedAt` is excluded from the hash, so `If-None-Match` answers `304` with no body while the list is unchanged |
| Rate limit | 240 requests a minute per address, per process. Over it: `429` with `Retry-After`. A site walking the whole index asks ~59 times |
| Freshness | `summary.lastSweepAt` and `summary.newestAt`. The scheduled sweeper runs every 20 minutes |

The rate limit is a courtesy, not a security boundary: each instance keeps its
own count and the platform may run several. It exists so one caller in a loop
cannot turn GitHub raw reads into this site's problem.

## Status codes

| Code | Means | Body |
| --- | --- | --- |
| `200` | answered — including "nothing matched", which is `clips: []` | the envelope |
| `204` | the `OPTIONS` preflight | empty |
| `304` | `If-None-Match` matched: the list has not changed | empty |
| `429` | over the limit | `{ error: { code: "rate-limited" } }` + `Retry-After` |
| `503` | the stored index could not be read | `{ error: { code: "index-unavailable", reason } }` + `Retry-After: 300` |

An unreadable index is deliberately **not** an empty list: a consumer has to be
able to tell "no clips match" from "storage is down".

## What it will not do

- **It never asks ESPN for anything.** No feed read reaches the provider, so an
  outside caller costs this site no upstream traffic and cannot use it as a
  proxy. Coverage is exactly what the sweeper has already stored.
- **It never writes.** No sweeps, no storage, no side effects: the stored list
  cannot be grown or changed from outside.
- **It does not serve the live board.** That is `/api/sports/highlights` (no
  CORS, no key, meant for this site's pages). The feed is the stored half only.
- **It stores no video.** Every `mp4`, `hls` and `thumbnail` is ESPN's own CDN
  address. Some renditions are geo-restricted per competition — this site's own
  cards fall back to the thumbnail and a labelled "Watch on ESPN" link — and any
  consumer inherits that, along with ESPN's terms. The list is a set of links; it
  is not a licence to republish the video.

## Using it

From a page on any other domain — no key, no proxy:

```js
const feed = await fetch('https://hyper.co.ke/api/highlights/feed?league=ucl&limit=24')
  .then((response) => response.json());

for (const clip of feed.clips) {
  if (clip.kind === 'match') renderMatchClip(clip);   // clip.mp4 / clip.page
  else renderLeagueVideo(clip);                       // clip.page, clip.thumbnail
}
if (feed.links.next) loadNext(feed.links.next);       // 24 at a time, up to `total`
```

Walking everything, politely — the whole stored index is `total` rows, so
`Math.ceil(total / 60)` requests:

```js
let url = 'https://hyper.co.ke/api/highlights/feed?limit=60';
while (url) {
  const page = await fetch(url, { headers: { Accept: 'application/json' } }).then((r) => r.json());
  store(page.clips);
  url = page.links.next;
  await new Promise((done) => setTimeout(done, 1_000));   // well under the limit
}
```

Checking a copy against the contract, once, at build time:

```js
const schema = await fetch('https://hyper.co.ke/api/highlights/feed/schema').then((r) => r.json());
// `schema.$defs.feed.required` lists what every answer carries;
// `schema.$defs.matchClip` and `schema.$defs.leagueClip` describe the rows.
```

## The Git folder, if you want the raw rows

The feed is built from the same files `data/highlights/` on the
`highlights-data` branch holds, so a consumer that wants the folder's own shape —
`seq`, `source_url`, `discovered_at`, the `cube` of counts, and a rendition on
*every* row including league videos — can still read it directly:

```
https://raw.githubusercontent.com/webcast-com/hyper-social-connection-/highlights-data/data/highlights/index.json
```

Three rules apply there, and the feed exists partly to avoid them: read the
branch head rather than a commit id (the branch is force-pushed when its history
is folded), check `index.json`'s `version`, and remember that a day file keeps
changing for a couple of days before it settles. The layout is documented in the
header of [`src/lib/highlights-files.ts`](src/lib/highlights-files.ts).

## Verified

`npm run typecheck` 0 · `npm run test:sports` **744** (741 pass, 3 skipped, 0
fail; 8 new in `tests/sports/highlights-feed-api.test.ts`) · `npx eslint` 0 on
every touched file · `npm run build` 0, `/api/highlights/feed` and
`/api/highlights/feed/schema` dynamic.

The new spec covers: one envelope carrying the site's own rows and calling
nothing out; parameters validated, clamped and echoed with what was dropped
named; `media=1` resolving a league rendition (and a lookup that fails leaving
`media: null` rather than a broken row); an unreadable index as `503` with a code
while an empty result stays `200`; the route's CORS headers, `If-None-Match` →
`304`, and `OPTIONS` preflight; the per-address limit and its `Retry-After`; and
**a real folder of stored files** written by the same store the sweeper uses
(140 clips through `createFolderStore`), read back newest-first, paged without
repeats, filtered by competition, with a stable ETag.

Live smoke, on a dev server pointed at a generated data folder over HTTP
(`HIGHLIGHTS_DATA_URL` → a local `http.server` holding 180 stored clips — this
sandbox has no egress to `raw.githubusercontent.com`): `200` with `store:
"repository"`, `total 180`, pages disjoint and `links.next` advancing,
`league=nba` returning only NBA (`total 36`), `league=neverland&kind=reels`
reported in `ignored` while `limit=500` was served 60, `304` with no body for a
repeated ETag, `OPTIONS` `204`, and `429` with `Retry-After` once the allowance
was spent. On the deployment without a stored index (no database, no data URL)
the same route answers `503 index-unavailable` with `Access-Control-Allow-Origin:
*`, which is the intended "storage is down" answer.

**Not verified here:** the production address itself and the real 3,506-clip
index over it — this sandbox cannot reach `hyper.co.ke` or
`raw.githubusercontent.com`. The data those reads would return was checked
through the GitHub API instead (see the repository's `highlights-data` branch).
