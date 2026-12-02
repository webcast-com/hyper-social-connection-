import { NextResponse } from 'next/server';
import { FEED_CORS_HEADERS, FEED_VERSION } from '@/lib/highlights-feed-api';
import { FEED_SCHEMA } from '@/lib/highlights-feed-schema';

/**
 * The schema of the feed's own answers, version 1.
 *
 * A consumer fetches this once, keeps it beside its parser, and can tell what
 * `version: 1` means without reading this repository. It is data, so it is
 * cached for an hour and needs no computation.
 */
export async function GET() {
  return NextResponse.json(FEED_SCHEMA, {
    headers: {
      ...FEED_CORS_HEADERS,
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
      'Content-Type': 'application/schema+json; charset=utf-8',
      'X-Highlights-Version': String(FEED_VERSION),
    },
  });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: FEED_CORS_HEADERS });
}
