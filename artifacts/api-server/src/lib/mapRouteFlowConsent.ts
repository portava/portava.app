import { z } from 'zod';
import { readFlagState } from './capability/schemaCapability.js'; import { SOURCE_LOCALE, type ServerLocale } from '../i18n/index.js';
const wording = { title: z.string().min(1).max(100), what: z.string().min(1).max(1500), who: z.string().min(1).max(1500), retention: z.string().min(1).max(1500), off: z.string().min(1).max(1500) }; const reviewed = z.object(wording).strict(); const disclosure = z.object({ version: z.string().min(1).max(64), ...wording, translations: z.object({ vi: reviewed, ar: reviewed, ko: reviewed, zh: reviewed, es: reviewed, pt: reviewed, fr: reviewed, ja: reviewed, th: reviewed }).partial().strict().optional() }).strict();
/** Deliberately no built-in grant wording: operator supplies reviewed, versioned text, and its reviewed translations. A reader without one gets the text itself. */
export function routeFlowDisclosure(locale: ServerLocale = SOURCE_LOCALE): Omit<z.infer<typeof disclosure>, 'translations'> | null {
  try { const result = disclosure.safeParse(JSON.parse(process.env.MAP_ROUTE_FLOW_REVIEWED_DISCLOSURE ?? 'null')); if (!result.success) return null; const { translations, ...own } = result.data; return { ...own, ...(locale === SOURCE_LOCALE ? {} : translations?.[locale]) }; } catch { return null; }
}
export async function readRouteFlowConsent(db: any, userId: string, locale?: ServerLocale) {
  const words = routeFlowDisclosure(locale);
  const [flag, read] = await Promise.all([readFlagState(db, 'map_route_flow_consent_enabled'), db.from('route_flow_contribution_consent').select('enabled,consent_version,withdrawn_at').eq('user_id', userId).maybeSingle()]);
  if (flag === 'unreadable' || read.error) throw new Error('route_flow_consent_unreadable');
  return { available: flag === 'on' && words !== null, granted: read.data?.enabled === true && read.data?.withdrawn_at == null, current: words !== null && read.data?.consent_version === words.version, disclosure: words };
}
