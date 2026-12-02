import { NextRequest, NextResponse } from 'next/server';
import { getSiteUrl } from '@/lib/site-url';
import {
  FEED_CORS_HEADERS, buildFeed, feedClientKey, feedFailure, takeFeedToken,
} from '@/lib/highlights-feed-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The public highlights feed — the stored index, for another site.
 *
 * `GET /api/highlights/feed` answers with every stored clip that matches the
 * filters, in the versioned envelope described by `/api/highlights/feed/schema`
 * (see `src/lib/highlights-feed-api.ts` for the rules it keeps).
 *
 * Three things it deliberately does not do, each of which the page's own
 * endpoint does:
 *
 *   - it never asks ESPN for anything, so an outside caller costs this site no
 *     upstream traffic and cannot reach the provider through it;
 *   - it never sweeps or writes, so the stored list cannot be grown or changed
 *     by a consumer;
 *   - it is cross-origin (`Access-Control-Allow-Origin: *`) and revalidates
 *     with an ETag, because it is meant to be read from a browser on someone
 *     else's domain, where `/api/sports/highlights` would be blocked.
 *
 * A read that cannot be answered is a `503` with a code, never an empty list.
 */
export async function GET(req: NextRequest) {
  const key = feedClientKey(req.headers);
  const token = takeFeedToken(key);
  if (!token.ok) {
    const refused = feedFailure(429, {
      code: 'rate-limited',
      message: 'Too many requests from this address. Ask again after the delay in Retry-After.',
    }, { 'Retry-After': String(token.retryAfter) });
    return new NextResponse(refused.json, { status: refused.status, headers: refused.headers });
  }

  const result = await buildFeed(req.nextUrl.searchParams, getSiteUrl());

  // A caller that already holds this answer is told so with no body at all.
  const sent = req.headers.get('if-none-match');
  if (sent && sent.split(',').some((tag) => tag.trim() === result.headers.ETag)) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ...FEED_CORS_HEADERS,
        ETag: result.headers.ETag,
        'Cache-Control': result.headers['Cache-Control'],
      },
    });
  }

  return new NextResponse(result.json, { status: result.status, headers: result.headers });
}

/** The preflight a cross-origin `fetch` sends before it reads an answer. */
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: FEED_CORS_HEADERS });
}
