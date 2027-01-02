/** What was pressed last: a step at an outing, or a new outing that was sent. */
export type Pressed = { outing: string | null; action: string };

/**
 * Where the answer to it stands on the card of this outing. A list of outings is longer than the screen, so an answer above
 * the list is not seen by who pressed below. The host answers parties further up on the card than the rest of the buttons.
 */
export function answerPlace(pressed: Pressed | null, outing: string): 'parties' | 'foot' | null {
  if (!pressed || pressed.outing !== outing) return null;
  return pressed.action === 'approve' || pressed.action === 'offer' ? 'parties' : 'foot';
}
