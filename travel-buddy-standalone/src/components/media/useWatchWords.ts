/** Which of the words over a video of Watch stand there now, and how large. The counting itself is in watchWords.ts. */
import type { MediaFeedItem } from '../../types/media.ts';
import { formatLocationLabel } from '../../lib/formatPlaceLabel.ts';
import { creatorFit, isCut, planBesideCaptions, planWords, TEXT_LINE, useTall, type WordsAsk, type WordsPart } from './watchWords.ts';

/** While captions are on, an open text has to show at least so many lines below them. Otherwise they wait for "Show less". */
const LINES_BESIDE_CAPTIONS = 4.5;

export function useWatchWords({ item, person, follow, open, width, room, cue, low, fontScale, oneRow }: {
  item: MediaFeedItem;
  /** The name and the handle as they are shown. */
  person: { name: string; handle: string | null };
  /** "Follow" stands beside the handle. */
  follow: boolean;
  /** Somebody has opened the text. */
  open: boolean;
  /** Of the column. */
  width: number;
  /** Between the bars and the foot of the words, and what the captions need of it. 0: they are off. */
  room: number; cue: number;
  low: boolean; fontScale: number;
  /** A button of the rail stands in the row of the buttons. */
  oneRow: boolean;
}) {
  const { tall, tell, round } = useTall(fontScale, width, item.caption), { place } = item;
  const creator = creatorFit({ ...person, verified: item.creator.verified, follow, width: width - 46, fontScale });
  const city = !!place && !!place.city && formatLocationLabel(place.name, place.city) !== place.name;
  const has: WordsAsk['has'] = {
    stamp: !!item.locationVerified && !!place?.name, place: !!place, recording: !!item.videoUrl, creator: true, featured: !!item.featuredByPortava, text: !!item.caption,
    tags: item.hashtags.length > 0, entity: !!item.linkedEntity, audio: !!item.audioLabel, controls: true,
  };
  const ask: WordsAsk = {
    room: room - cue, low, fontScale, has, open, oneRow, city, handle: creator.tall, second: creator.second, oneLine: creator.alone.tall, name: place ? { text: place.name, width } : undefined,
    tall: place && !place.id && !city ? { ...tall, under: 0 } : tall,
  };
  let { plan, wait } = cue > 0 && !open ? planBesideCaptions(ask) : { plan: planWords(ask), wait: [] as readonly WordsPart[] }, cueWaits = false;
  if (open && cue > 0 && plan.textRoom < Math.min(tall.whole ?? Infinity, LINES_BESIDE_CAPTIONS * TEXT_LINE * Math.max(1, fontScale))) {
    cueWaits = true;
    plan = planWords({ ...ask, room });
  }
  const shows = (part: WordsPart) => !!has[part] && !plan.away.has(part) && !wait.includes(part);
  return { plan, creator, tall, tell, round, cueWaits, shows, cut: tall.whole === undefined ? 'unmeasured' as const : isCut(tall.whole, plan.lines, fontScale), scrolls: (tall.whole ?? 0) > plan.textRoom };
}
