/** Requests about one's own personal data, each with the deadlines of the country (lib/markets/clocks.ts, records_and_requests.sql).
 * A report about the person, a case or a hold never stops the clock. It can only change what is kept, and then the answer says
 * what, why and until when. */
import { randomBytes } from 'node:crypto';
import { requestDue, type RequestKind } from '../../lib/markets/clocks.js';
import { marketOf } from '../../lib/markets/markets.js';
import { marketFeatureState } from './activation.js';

export type Opened = { ok: true; reference: string; answerBy: string; doneBy: string; note: string } | { ok: false; why: 'off' | 'unknown_country' | 'open_already' | 'failed'; message: string };
export async function openRequest(sc: any, { userId, kind, statement, thirdParty = false }: { userId: string; kind: RequestKind; statement: string | null; thirdParty?: boolean }, now: Date = new Date()): Promise<Opened> {
  if (await marketFeatureState(sc, 'privacy_requests') !== 'on') return { ok: false, why: 'off', message: 'This form is not available yet. The privacy page says how to reach us.' };
  const { data: person, error } = await sc.from('profiles').select('country_code, home_country, country').eq('id', userId).maybeSingle();
  if (error || !person) return { ok: false, why: 'failed', message: 'It could not be stored. Try again.' };
  const market = marketOf(person); if (!market) return { ok: false, why: 'unknown_country', message: 'We do not know your country. Add it to your profile, or write to us. The privacy page says how.' };
  const due = requestDue(kind, market, now, { thirdParty }), reference = `PR-${randomBytes(5).toString('hex').toUpperCase()}`;
  const { error: failed } = await sc.from('privacy_requests').insert({ reference, user_id: userId, kind, market, statement, third_party: thirdParty, received_at: now.toISOString(), answer_due_at: due.answer.toISOString(), done_due_at: due.done.toISOString(), longest_extension_days: due.longestExtensionDays });
  if (failed?.code === '23505') return { ok: false, why: 'open_already', message: 'You have such a request already, and we are working on it.' };
  return failed ? { ok: false, why: 'failed', message: 'It could not be stored. Try again.' } : { ok: true, reference, answerBy: due.answer.toISOString(), doneBy: due.done.toISOString(), note: due.note };
}
