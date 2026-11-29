import type { Metadata } from 'next';
import './stream.css';
import SportsStreamDashboard, { type StreamHighlightItem, type StreamNewsItem } from '@/components/SportsStreamDashboard';
import { getPageMetadata } from '@/lib/seo';
import { getViewer } from '@/lib/viewer';
import { streamBoardForRender, streamSportFor } from '@/lib/stream-providers';
import { getSportsVideoNewsForRender } from '@/lib/espn-video-news-feed';
import { getHighlightsBoardForRender } from '@/lib/highlights-board';
import { clipHref, clockDuration } from '@/lib/highlight-clip';
import { streamMatchId, streamSportId } from '@/lib/sportsrc';
import { streamBroadcastsStructuredData } from '@/lib/stream-seo';
import { getSiteUrl } from '@/lib/site-url';

export const metadata: Metadata = getPageMetadata({
  title: 'Live Sports Streams — Football & Basketball',
  description: 'Watch live football and basketball: matches streaming now, upcoming and finished fixtures by league, with the latest sports news and match highlights alongside.',
  path: '/sports/live',
});

export const dynamic = 'force-dynamic';

/** How many rail items are sent to the browser. The rail shows four until "See All". */
const NEWS_ITEMS = 12;
const HIGHLIGHT_ITEMS = 4;

/**
 * The live-stream dashboard. Three independent reads, started together so the
 * slowest sets the wait: the streamed fixtures (SportSRC for football, YouTube
 * for basketball), the league video news the home feed already shows, and the
 * stored match highlights. Each has its own time budget and resolves to
 * "nothing" rather than failing the page.
 */
export default async function SportsLivePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  // `?match=<id>`: the homepage's floating card links to one match. Anything
  // that is not a SportSRC id is ignored and the page opens as usual.
  const initialMatchId = streamMatchId(first(params.match));
  // `?sport=<id>`: a link to one category. It is settled against the sports on
  // offer (SportSRC for football, YouTube for basketball), so one nobody carries
  // opens the football screen instead of costing a request.
  const askedSport = streamSportId(first(params.sport));
  const initialSport = askedSport ? await streamSportFor(askedSport) : null;
  const [viewer, board, newsBoard, highlightsBoard] = await Promise.all([
    getViewer().catch(() => null),
    streamBoardForRender(initialSport ? { sport: initialSport } : {}),
    getSportsVideoNewsForRender(),
    getHighlightsBoardForRender(),
  ]);

  const news: StreamNewsItem[] = newsBoard.clips.slice(0, NEWS_ITEMS).map((clip) => ({
    id: clip.id,
    title: clip.title,
    href: clip.page,
    thumbnail: clip.thumbnail,
    date: clip.publishedAt,
    sport: clip.sport,
  }));

  // A board ESPN did not answer holds sample clips; a sample is not a highlight.
  const realClips = highlightsBoard.status === 'live' || highlightsBoard.status === 'partial' ? highlightsBoard.clips : [];
  const highlights: StreamHighlightItem[] = realClips.slice(0, HIGHLIGHT_ITEMS).map((clip) => ({
    id: clip.id,
    title: clip.title,
    thumbnail: clip.thumbnail,
    duration: clockDuration(clip.duration),
    href: clipHref(clip),
    // Played in the rail itself; a clip with no progressive file stays a link.
    mp4: clip.mp4,
  }));

  // The streamed fixtures as schema.org broadcasts, from the same board the
  // page renders. Nothing is emitted when there is nothing live or to come.
  const structured = streamBroadcastsStructuredData(board, getSiteUrl());

  return (
    <>
      {structured && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(structured).replace(/</g, '\\u003c') }}
        />
      )}
      <SportsStreamDashboard
        initial={board}
        initialMatchId={initialMatchId}
        news={news}
        highlights={highlights}
        viewer={viewer ? { id: viewer.id, name: viewer.name ?? null, avatar: viewer.avatar ?? null } : null}
      />
    </>
  );
}
