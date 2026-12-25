/** The rows "Hide this category" and "Mute #topic" for a card's ⋯ menu. Each menu draws them as its own rows. */
import { useEffect, useState } from 'react';
import { choiceName, choiceSlug, hideableCategory } from '../../lib/compassPreferenceOptions.ts';
import { hideChoice, type HideableCard } from '../../services/hiddenChoices.ts'; import { tr } from '../../i18n/index.ts';

export interface HideRow {
  key: string;
  label: string;
  /** Hides the cards at once; the menu closes. */
  hide?: () => Promise<boolean>;
  /** Shows the topics of this card in the same menu; it stays open. */
  choose?: () => void;
}

export function useHideRows(card: HideableCard, menuOpen: boolean): { rows: HideRow[]; choosing: boolean } {
  const [asked, setAsked] = useState(false);
  useEffect(() => { if (!menuOpen) setAsked(false); }, [menuOpen]);
  const topics = [...new Set((card.topics ?? []).map(choiceSlug).filter(Boolean))];
  const mute = topics.map((slug): HideRow => ({ key: `mute-${slug}`, label: tr('compass.muteTopic', { topic: `#${slug}` }), hide: () => hideChoice('topic', slug) }));
  if (asked && topics.length > 1) return { rows: mute, choosing: true };
  const category = hideableCategory(card.category);
  return {
    choosing: false,
    rows: [
      ...(category ? [{ key: 'hide-category', label: tr('compass.hideThisCategory', { category: choiceName(category) }), hide: () => hideChoice('category', category) }] : []),
      ...(topics.length > 1 ? [{ key: 'mute-choose', label: tr('compass.muteATopicMore'), choose: () => setAsked(true) }] : mute),
    ],
  };
}
