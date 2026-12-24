/**
 * Telegraph §18.2 / census T242 — what an inbox row says about a translated
 * last message.
 *
 * The server decides (`buildDisplayFields`, the same helper both thread
 * readers use) and sends `translated` and `showOriginalAlongside` on the
 * preview. This only words it: a translation is MARKED as one, and when the
 * server cannot call it certain the original rides along, as it does in both
 * chat screens. An older server sends neither field and gets the preview it
 * always got — the client does not invent a translation state it was not told.
 */
const translatedLine = (shown: string): string => `${tr('telegraph.translated')} · ${isolate(shown)}`;
const originalLine = (original: string): string => tr('telegraph.originalWas', { original });

export interface TranslatedPreviewInput {
  body: string;
  displayBody: string | null;
  translated?: boolean;
  showOriginalAlongside?: boolean;
}

export function translatedPreviewText(p: TranslatedPreviewInput): string {
  return translatedPreviewLines(p).join(' · ');
}

export function translatedPreviewLines(p: TranslatedPreviewInput): string[] {
  const shown = p.displayBody ?? p.body;
  if (p.translated !== true) return [shown];
  const original = (p.body ?? '').trim();
  if (p.showOriginalAlongside === true && original !== '' && original !== shown.trim()) {
    return [translatedLine(shown), originalLine(original)];
  }
  return [translatedLine(shown)];
}

import { isolate, tr } from '../../../i18n/index.ts';
