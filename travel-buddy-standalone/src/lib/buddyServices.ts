/** The names people read for the services the server keeps as short codes. */
const NAMES: Record<string, string> = {
  city: 'City Explorer', nightlife: 'Nightlife Guide', language: 'Language Bridge', shopping: 'Shopping Helper',
  arrival: 'Airport Arrival', content: 'Content Creator', adventure: 'Group Adventures', other: 'Custom Request',
};

export function buddyServiceName(code: string | null | undefined): string {
  if (!code) return '';
  const words = code.replaceAll('_', ' ').trim();
  return NAMES[code] ?? words.charAt(0).toUpperCase() + words.slice(1);
}
