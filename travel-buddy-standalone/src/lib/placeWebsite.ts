/**
 * The website or booking page of a place, as it may be handed to Linking.openURL, or null when there is none.
 *
 * The value is somebody's typing: OpenStreetMap's `website` tag, a partner's row, a traveller's edit. "www.example.com"
 * is common there and opens nothing without a scheme, so https is put in front. Anything that is not a web address
 * (another scheme, words) is no website: no button is drawn for it.
 */
export function openablePlaceWebsite(stored: string | null | undefined): string | null {
  if (typeof stored !== 'string') return null;
  // OpenStreetMap writes several values as "one; two". A ";" inside one address is left alone.
  const link = stored.split(/;\s*(?=https?:\/\/|www\.)/i)[0].trim();
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(link)) return null;
  if (/^https?:\/\/[^/?#]/i.test(link)) return link;
  return /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?(?:[/?#]|$)/u.test(link) ? `https://${link}` : null;
}
