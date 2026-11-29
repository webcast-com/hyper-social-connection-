/**
 * Starting a stream without a press.
 *
 * Browsers do not start a player with sound unless the reader asked for it, so
 * an automatic start is a muted one and the player's own controls unmute. Two
 * rules follow from that, and both are decided here rather than in a component:
 *
 *   - which stream starts. A link that named a match (`?match=`) starts that one,
 *     and only if it can be watched; no link starts the first match in play.
 *     Nothing else does — a fixture that has finished, or one hours away, is not
 *     started by a page load;
 *   - whose address may be shaped. YouTube's embed takes `autoplay`, `mute` and
 *     `playsinline`, so the basketball streams start silently on their own. A
 *     provider's own player address is left exactly as it was issued: adding
 *     parameters to somebody else's embed is a guess that can break playback, so
 *     the frame is loaded and its own player decides.
 *
 * A reader who presses stop ends it for the rest of the visit, which is what
 * `AUTOPLAY_OFF_KEY` remembers.
 */
import { isWatchable, type StreamMatch } from './sportsrc';

/** Set when the reader stops a stream, so it is not started again that visit. */
export const AUTOPLAY_OFF_KEY = 'hyper:streams:autoplay-off';

/** An address we may shape: YouTube's own embed, over https. */
const YOUTUBE_EMBED = /^https:\/\/(?:[a-z0-9-]+\.)?youtube(?:-nocookie)?\.com\/embed\/[A-Za-z0-9_-]+/i;

/**
 * The address to frame when the stream was started automatically: YouTube's
 * embed asks to play, muted, inline. Anything else is returned untouched.
 */
export function autoPlayEmbedUrl(embedUrl: string): string {
  if (!YOUTUBE_EMBED.test(embedUrl)) return embedUrl;
  try {
    const url = new URL(embedUrl);
    url.searchParams.set('autoplay', '1');
    url.searchParams.set('mute', '1');
    url.searchParams.set('playsinline', '1');
    return url.toString();
  } catch {
    return embedUrl;
  }
}

/**
 * The stream a page load may start by itself, or null.
 *
 * `askedId` is `?match=`. When a link named one, it is the only candidate: a
 * link that names a match which cannot be watched opens the ordinary screen
 * rather than playing something else. Without a link, the first match in play
 * starts — never a fixture that has finished or one that has not begun.
 */
export function autoPlayTarget(
  matches: readonly StreamMatch[],
  askedId?: string | null,
  now: Date = new Date(),
): StreamMatch | null {
  if (askedId) {
    const named = matches.find((match) => match.id === askedId);
    return named && isWatchable(named, now) ? named : null;
  }
  return matches.find((match) => match.status === 'live' && isWatchable(match, now)) ?? null;
}
