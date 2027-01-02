/**
 * The two printed lines at the foot of an identity page, in the pattern of a real passport: `<` stands for a space and
 * fills the line. They repeat what the page already says (the name, the username, the place) and nothing else, so
 * the lines are hidden from a screen reader and nothing in the app reads them back.
 */
import { LATIN_LETTER_FOLD } from '../../lib/latinLetterFold.ts';
import { countryFlag } from '../../theme/passportTokens.ts';

/**
 * Only capitals and the filler are printed here. Letters of other scripts have no place on the line, and neither has a
 * digit: at the head of the second line a real passport carries its number, and a username such as "4820193377" or
 * "ab1234567" would read as one.
 */
function printable(text: string | null | undefined): string {
  return Array.from((text ?? '').normalize('NFD').replace(/[\u0300-\u036f'’]/g, ''))
    .map(letter => LATIN_LETTER_FOLD[letter] ?? letter).join('')
    .toUpperCase().replace(/\d/g, '').replace(/[^A-Z]+/g, '<').replace(/^<|<$/g, '');
}

/** Two letters where the place is a country that has them on file, else its name. */
function placePrint(place: string | null | undefined): string {
  const name = place?.trim();
  if (!name) return '';
  return countryFlag(name)?.code ?? printable(name);
}

export function machineReadable(
  { name, username, place }: { name?: string | null; username?: string | null; place?: string | null },
  columns = 36,
): string[] {
  const words = printable(name).split('<').filter(Boolean);
  const last = words.length > 1 ? words.pop() : undefined;
  const person = [last, words.join('<')].filter(Boolean).join('<<');
  const details = [printable(username), placePrint(place)].filter(Boolean).join('<<<');
  const fill = (line: string) => line.slice(0, columns).padEnd(columns, '<');
  return [`P<RMZ${person}`, details].filter((line, at) => at === 0 || line).map(fill);
}
