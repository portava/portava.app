import type { CanonicalPlace } from '../../types/canonicalPlace.ts';

/** "night_club" as a person says it: "Night club". */
export function kindInWords(category: string | null | undefined): string | null {
  const words = (category ?? '').replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

/** "Restaurant in Ebisu, Tokyo", of whatever is known of it. */
export function placeLine({ category, neighborhood, city }: Partial<Pick<CanonicalPlace, 'category' | 'neighborhood' | 'city'>>): string | null {
  const kind = kindInWords(category), where = [neighborhood, city].filter((part, i, all) => part && all.indexOf(part) === i).join(', ');
  return kind && where ? `${kind} in ${where}` : kind ?? (where || null);
}
