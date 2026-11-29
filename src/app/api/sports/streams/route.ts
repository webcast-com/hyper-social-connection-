import { NextRequest, NextResponse } from 'next/server';
import { streamBoard } from '@/lib/stream-providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The fixtures a provider has a stream for: `?sport=football&date=YYYY-MM-DD`.
 *
 * `sport` is settled against the sports actually on offer before anything is
 * asked: SportSRC for football, YouTube for basketball, football for a sport
 * nobody carries. That keeps a made-up id from spending a request. The answer is
 * the same for every visitor, so a good one may be held by the CDN for a minute;
 * a failure is never cached, so the screen recovers as soon as the provider does.
 */
export async function GET(req: NextRequest) {
  const board = await streamBoard({
    sport: req.nextUrl.searchParams.get('sport'),
    date: req.nextUrl.searchParams.get('date'),
  });
  return NextResponse.json(board, {
    headers: { 'Cache-Control': board.state === 'ok' && !board.stale ? 'public, max-age=30, s-maxage=60, stale-while-revalidate=120' : 'no-store' },
  });
}
