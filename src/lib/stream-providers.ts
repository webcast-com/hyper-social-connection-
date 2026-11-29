/**
 * Who answers for which sport.
 *
 * Two providers, one board shape. SportSRC carries football; YouTube carries
 * basketball (see `youtube-live.ts`). Everything above this file — the API
 * routes, the live-stream screen, the homepage card, the structured data —
 * speaks `StreamBoard` and does not care which of them answered.
 *
 * The sport is settled here, once, against the list of sports that are actually
 * offered on this deployment: SportSRC's own list, plus basketball when a
 * YouTube key is set. A sport nobody carries falls back to football, so a URL
 * like `?sport=tennis` cannot spend a request on either provider.
 */
import {
  DEFAULT_STREAM_SPORT,
  pickStreamSport,
  streamDate,
  streamSportId,
  type StreamBoard,
  type StreamDetailResult,
  type StreamSport,
} from './sportsrc';
import { getStreamBoard as getSportsrcBoard, getStreamDetail as getSportsrcDetail, getStreamSports } from './sportsrc-feed';
import { getYouTubeBoard, getYouTubeDetail, getYouTubeSports, youTubeVideoId, YOUTUBE_STREAM_SPORTS } from './youtube-live';

export type StreamProvider = 'sportsrc' | 'youtube';

/** Which provider carries a sport. Pure: it reads the provider's own list. */
export function streamProviderForSport(sport: string | null | undefined): StreamProvider {
  return YOUTUBE_STREAM_SPORTS.some((entry) => entry.id === sport) ? 'youtube' : 'sportsrc';
}

/**
 * The sports on offer: SportSRC's list, then any this site adds itself. Football
 * is always there (SportSRC's list guarantees it), and basketball appears only
 * once a YouTube key is set.
 */
export function mergeStreamSports(sportsrc: readonly StreamSport[], youtube: readonly StreamSport[]): StreamSport[] {
  const merged = sportsrc.map((sport) => ({ ...sport }));
  for (const sport of youtube) {
    if (!merged.some((entry) => entry.id === sport.id)) merged.push({ ...sport });
  }
  if (!merged.some((sport) => sport.id === DEFAULT_STREAM_SPORT)) {
    merged.unshift({ id: DEFAULT_STREAM_SPORT, name: 'Football', total: null });
  }
  return merged;
}

/** Every sport on offer right now. */
export async function streamSports(): Promise<StreamSport[]> {
  const [football, youtube] = await Promise.all([getStreamSports(), Promise.resolve(getYouTubeSports())]);
  return mergeStreamSports(football, youtube);
}

/** The sport a request is answered for: one on offer, else football. */
export async function streamSportFor(requested: unknown): Promise<string> {
  return pickStreamSport(requested, await streamSports());
}

/** The board for a sport and (for SportSRC) a day. */
export async function streamBoard(input: { sport?: string | null; date?: string | null } = {}): Promise<StreamBoard> {
  const sport = await streamSportFor(input.sport);
  const day = streamDate(input.date);
  const sports = await streamSports();
  if (streamProviderForSport(sport) === 'youtube') {
    // YouTube is "now": a broadcast that is live. A day the reader picked is a
    // day there is nothing to know about, and asking would spend four units to
    // learn nothing.
    if (day) {
      return { state: 'ok', sport, date: day, leagues: [], matches: [], sports, fetchedAt: new Date().toISOString() };
    }
    return { ...(await getYouTubeBoard(sport)), sports };
  }
  return { ...(await getSportsrcBoard({ sport, date: input.date })), sports };
}

/** The board for a page render: whatever arrives inside the budget, else empty. */
export async function streamBoardForRender(
  input: { sport?: string | null; date?: string | null } = {},
  budgetMs = 2_500,
): Promise<StreamBoard> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<StreamBoard>((resolve) => {
    timer = setTimeout(() => resolve({
      state: 'unavailable',
      sport: streamSportId(input.sport) ?? DEFAULT_STREAM_SPORT,
      date: streamDate(input.date) ?? '',
      leagues: [],
      matches: [],
      sports: [{ id: DEFAULT_STREAM_SPORT, name: 'Football', total: null }],
      fetchedAt: new Date().toISOString(),
    }), budgetMs);
  });
  try {
    return await Promise.race([streamBoard(input), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** One stream's player, from whichever provider issued the id. */
export async function streamDetail(id: unknown): Promise<StreamDetailResult> {
  return youTubeVideoId(id) ? getYouTubeDetail(id) : getSportsrcDetail(typeof id === 'string' ? id : null);
}
