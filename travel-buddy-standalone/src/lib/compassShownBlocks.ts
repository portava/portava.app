/**
 * The cards of a Compass answer without those that were hidden after it was
 * asked for. A person who asks for bars after hiding nightlife gets bars; what
 * they hide from one of those goes. Every block leaves out the same items, and
 * one that has none left is gone with its heading, map and frame.
 */
import type { CompassUiBlock } from '../services/compass.ts';
import { fromFeedback, leaveHidden, type HiddenSets } from '../services/hiddenChoices.ts';

export function shownBlocks(blocks: CompassUiBlock[] | undefined, now: HiddenSets, atAsking: HiddenSets | undefined): CompassUiBlock[] {
  const left = <T extends { feedback?: Parameters<typeof fromFeedback>[0] }>(items: T[]) => leaveHidden(items, (one) => fromFeedback(one.feedback), now, atAsking);
  return (blocks ?? []).flatMap((block): CompassUiBlock[] => {
    switch (block.type) {
      case 'place_cards':
      case 'map': {
        const places = left(block.places);
        return places.length ? [places === block.places ? block : { ...block, places }] : [];
      }
      case 'event_cards': {
        const events = left(block.events);
        return events.length ? [events === block.events ? block : { ...block, events }] : [];
      }
      case 'comparison': {
        const rows = leaveHidden(block.rows, (row) => fromFeedback((row.kind === 'event' ? row.event : row.place)?.feedback), now, atAsking);
        return rows.length ? [rows === block.rows ? block : { ...block, rows }] : [];
      }
      default:
        return [block]; // A person is never hidden here.
    }
  });
}
