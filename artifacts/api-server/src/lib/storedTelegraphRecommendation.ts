/** The reader of a stored AI card has no fresh model result or authority for
 * the original viewer's mention annotations. Return its public presentation
 * fields only. Equal-length masking keeps legitimate hashtag offsets intact. */
export function storedRecommendationBody(kind: string | null | undefined, body: string | null | undefined): string | undefined {
  if (kind !== 'ai_recommendation') return undefined;
  try {
    const card = JSON.parse(body ?? '');
    if (!card || typeof card.title !== 'string') return '';
    const safe: Record<string, unknown> = {};
    for (const field of ['id','title','category','reason','locationContext','estimatedTime','priceLevel','imageUrl','tripId','activityId']) {
      const value = card[field];
      if (typeof value === 'string') safe[field] = value.replace(/(?<![\w@])@[a-z0-9_]{1,64}(?!\w)/gi, token => '•'.repeat(token.length));
    }
    if (!safe.category) safe.category = 'activity';
    if (!safe.priceLevel) safe.priceLevel = '$';
    if (typeof safe.reason === 'string' && Array.isArray(card.hashtagSpans)) {
      const reason = safe.reason;
      safe.hashtagSpans = card.hashtagSpans.flatMap((h: {slug?: unknown;startChar?: unknown;endChar?: unknown;isBlocked?: unknown} | null) => {
        if (!h || typeof h.slug !== 'string' || !/^[a-z0-9_]+$/i.test(h.slug) ||
          typeof h.startChar !== 'number' || !Number.isInteger(h.startChar) || h.startChar < 0 ||
          typeof h.endChar !== 'number' || !Number.isInteger(h.endChar) || h.endChar > reason.length ||
          reason.slice(h.startChar,h.endChar).toLowerCase() !== '#' + h.slug.toLowerCase()) return [];
        return [{ slug: h.slug, startChar: h.startChar, endChar: h.endChar, isBlocked: h.isBlocked === true }];
      });
    }
    return JSON.stringify(safe);
  } catch { return ''; }
}
