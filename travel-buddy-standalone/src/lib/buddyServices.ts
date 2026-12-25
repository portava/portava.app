import { codeLabel, tr } from '../i18n/index.ts';
/** The names people read for the services the server keeps as short codes. */
const NAMES: Record<string, string> = {
  city: tr('buddy.cityExplorer'), nightlife: tr('buddy.nightlifeGuide'), language: tr('buddy.languageBridge'), shopping: tr('buddy.shoppingHelper'),
  arrival: tr('buddy.airportArrival'), content: tr('buddy.contentCreator'), adventure: tr('buddy.groupAdventures'), other: tr('buddy.customRequest'),
};

export function buddyServiceName(code: string | null | undefined): string {
  if (!code) return '';
  return NAMES[code] ?? codeLabel(code.trim());
}
