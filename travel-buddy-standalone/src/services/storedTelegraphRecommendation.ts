import type { PostCategory, TelegraphActivityRecommendation, TelegraphPriceLevel } from '../types/models.ts';

const categories = new Set<string>(['hotel', 'food', 'nightlife', 'beach', 'activity', 'transport', 'airport', 'visa', 'safety', 'tip', 'question']);
const prices = new Set<string>(['free', '$', '$$', '$$$', '$$$$']);

/** Stored chat JSON can predate viewer-specific projection. Strip its sender's
 * annotations before painting, saving offline or sharing the card. */
export function readStoredTelegraphRecommendation(body: string | null): TelegraphActivityRecommendation | null {
  try {
    const card = JSON.parse(body ?? '');
    if (!card || typeof card.title !== 'string') return null;
    const safe = (field: string): string => typeof card[field] === 'string'
      ? card[field].replace(/(^|[^\w@])(@[a-z0-9_]{1,64})(?!\w)/gi, (_: string, prefix: string, token: string) => prefix + '•'.repeat(token.length))
      : '';
    const reason: string = safe('reason');
    const hashtagSpans = Array.isArray(card.hashtagSpans) ? card.hashtagSpans.flatMap((span: any) => {
      if (!span || typeof span.slug !== 'string' || !/^[a-z0-9_]+$/i.test(span.slug) ||
        !Number.isInteger(span.startChar) || !Number.isInteger(span.endChar) || span.startChar < 0 || span.endChar > reason.length ||
        reason.slice(span.startChar, span.endChar).toLowerCase() !== '#' + span.slug.toLowerCase()) return [];
      return [{ slug: span.slug, startChar: span.startChar, endChar: span.endChar, isBlocked: span.isBlocked === true }];
    }) : [];
    const category = safe('category');
    const price = safe('priceLevel');
    return {
      id: safe('id'), title: safe('title'), reason,
      category: categories.has(category) ? category as PostCategory : 'activity',
      priceLevel: prices.has(price) ? price as TelegraphPriceLevel : '$',
      locationContext: safe('locationContext'), estimatedTime: safe('estimatedTime'),
      imageUrl: safe('imageUrl') || null, tripId: safe('tripId') || undefined,
      activityId: safe('activityId') || undefined, hashtagSpans,
    };
  } catch { return null; }
}
