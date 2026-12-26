/** How long a record has to stay, by country and kind of record. Planning brief, pages 4 and 5.
 *
 * A rule here is NOT YET CONFIRMED: which record of which company falls under which law is for counsel to say
 * (requirement `retention_schedule`). So nothing here says "delete". `keepUntil` answers with a day, or with what is missing,
 * and whoever gets the second answer keeps the record.
 *
 * `basis` says how the number was checked on 26 December 2026. No original page could be opened from here:
 *   excerpt     a search result with words of the official text agrees
 *   secondary   only a translation, a law firm or a news page agrees
 *   proposal    the brief proposes it, no law says it */
import type { Market } from './markets.js';

export const START_EVENTS = ['fiscal_year_end', 'return_due', 'return_filed', 'created', 'contract_signed', 'service_ended', 'transaction', 'order_received', 'order_renewed', 'submitted', 'closed'] as const;
export type StartEvent = (typeof START_EVENTS)[number];
export const RECORD_KINDS = ['company_return', 'internal_affairs', 'information_return', 'accounting_voucher', 'administrative_record', 'online_contract', 'tax_books', 'vat_document', 'system_log', 'traffic_data', 'subscriber_identity',
  'ordered_content', 'preservation_request', 'drug_content', 'privacy_request_log', 'alert_excerpt', 'alert_decision', 'child_safety_report'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export interface Condition { withholding?: boolean; lossYear?: boolean; ordered7Years?: boolean; orderedMonths?: number }
export interface RetentionRule {
  readonly id: string; readonly market: Market | 'any'; readonly record: RecordKind;
  /** The later of these begins the period. All that are named have to be known, except after `or`. */
  readonly from: readonly StartEvent[]; readonly or?: true;
  /** The longer of the two counts: 90 days, or the months of an order. */
  readonly months: (condition: Condition) => number; readonly days?: number;
  /** The period begins on the day after. */
  readonly dayAfter?: true;
  readonly basis: 'excerpt' | 'secondary' | 'proposal'; readonly source: string; readonly note?: string;
}
const years = (count: number) => () => count * 12, months = (count: number) => () => count, none = () => 0;
export const RETENTION_RULES: readonly RetentionRule[] = Object.freeze([
  { id: 'us_ca_company_return', market: 'US', record: 'company_return', from: ['fiscal_year_end'], months: years(6), basis: 'secondary', source: 'California Corporations Code 17701.13(d)', note: 'Returns, information reports and financial statements of the six latest fiscal years.' },
  { id: 'us_ca_internal_affairs', market: 'US', record: 'internal_affairs', from: ['fiscal_year_end'], months: years(4), basis: 'secondary', source: 'California Corporations Code 17701.13(d)', note: 'The current and the four earlier fiscal years.' },
  { id: 'us_information_return', market: 'US', record: 'information_return', from: ['return_due'], months: ({ withholding }) => (withholding ? 48 : 36), basis: 'excerpt', source: 'IRS Publication 1099', note: 'Four years when any federal tax was withheld.' },
  { id: 'vn_voucher', market: 'VN', record: 'accounting_voucher', from: ['fiscal_year_end'], months: years(10), basis: 'secondary', source: 'Decree 174/2016, Article 13' },
  { id: 'vn_administrative', market: 'VN', record: 'administrative_record', from: ['fiscal_year_end'], months: years(5), basis: 'secondary', source: 'Decree 174/2016, Article 12' },
  { id: 'vn_online_contract', market: 'VN', record: 'online_contract', from: ['contract_signed'], months: years(3), basis: 'secondary', source: 'E-commerce law 122/2025', note: 'A seller whose shop was suspended or closed may load the contracts down for three years from that day.' },
  { id: 'vn_online_contract_closed', market: 'VN', record: 'online_contract', from: ['service_ended'], or: true, months: years(3), basis: 'secondary', source: 'E-commerce law 122/2025' },
  { id: 'vn_system_log', market: 'VN', record: 'system_log', from: ['created'], months: months(12), basis: 'secondary', source: 'Decree 333/2026, Article 17', note: 'Who is covered was not checked.' },
  { id: 'jp_tax_books', market: 'JP', record: 'tax_books', from: ['return_due'], dayAfter: true, months: ({ lossYear }) => (lossYear ? 120 : 84), basis: 'excerpt', source: 'National Tax Agency, Tax Answer 5930' },
  { id: 'ph_tax_books', market: 'PH', record: 'tax_books', from: ['return_due', 'return_filed'], or: true, dayAfter: true, months: years(5), basis: 'secondary', source: 'RA 11976, section 235 of the tax code', note: 'From the deadline, or from the later day on which it was really filed.' },
  { id: 'ph_traffic', market: 'PH', record: 'traffic_data', from: ['transaction'], months: months(6), basis: 'secondary', source: 'RA 10175, section 13', note: 'It may also be a maximum. Counsel has to say.' },
  { id: 'ph_subscriber', market: 'PH', record: 'subscriber_identity', from: ['transaction'], months: months(6), basis: 'secondary', source: 'RA 10175, section 13' },
  { id: 'ph_ordered_content', market: 'PH', record: 'ordered_content', from: ['order_received'], months: months(6), basis: 'secondary', source: 'RA 10175, section 13' },
  { id: 'ph_ordered_content_again', market: 'PH', record: 'ordered_content', from: ['order_renewed'], or: true, months: months(6), basis: 'secondary', source: 'RA 10175, section 13', note: 'One extension.' },
  { id: 'th_vat', market: 'TH', record: 'vat_document', from: ['return_filed', 'created'], or: true, months: ({ ordered7Years }) => (ordered7Years ? 84 : 60), basis: 'excerpt', source: 'Revenue Code, section 87/3' },
  { id: 'th_traffic', market: 'TH', record: 'traffic_data', from: ['created'], months: ({ orderedMonths = 0 }) => Math.min(orderedMonths, 24), days: 90, basis: 'secondary', source: 'Computer Crime Act, section 26', note: 'An order can make it up to two years.' },
  { id: 'th_subscriber', market: 'TH', record: 'subscriber_identity', from: ['service_ended'], months: none, days: 90, basis: 'secondary', source: 'Computer Crime Act, section 26' },
  { id: 'us_preservation', market: 'US', record: 'preservation_request', from: ['order_received'], months: none, days: 90, basis: 'excerpt', source: '18 USC 2703(f)', note: 'It says keep, and not hand over.' },
  { id: 'us_preservation_again', market: 'US', record: 'preservation_request', from: ['order_renewed'], or: true, months: none, days: 90, basis: 'excerpt', source: '18 USC 2703(f)' },
  { id: 'us_drug_content', market: 'US', record: 'drug_content', from: ['closed'], months: none, days: 90, basis: 'secondary', source: 'California Business and Professions Code 22945', note: 'Content and username, with exceptions.' },
  { id: 'us_privacy_log', market: 'US', record: 'privacy_request_log', from: ['closed'], months: months(24), basis: 'secondary', source: '11 CCR 7101' },
  { id: 'us_child_safety', market: 'US', record: 'child_safety_report', from: ['submitted'], months: years(1), basis: 'excerpt', source: '18 USC 2258A(h)' },
  { id: 'alert_excerpt', market: 'any', record: 'alert_excerpt', from: ['closed'], months: none, days: 30, basis: 'proposal', source: 'Planning brief, page 5' },
  { id: 'alert_decision', market: 'any', record: 'alert_decision', from: ['closed'], months: none, days: 180, basis: 'proposal', source: 'Planning brief, page 5' },
]);

export type KeepAnswer = { until: Date; rules: string[] } | { until: null; missing: string[] };
const added = (start: Date, count: number, days: number): Date => {
  const day = start.getUTCDate(), at = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + count, 1, start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds()));
  at.setUTCDate(Math.min(day, new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate())); // 29 February ends on the 28th, 31 August on the last day
  return new Date(Math.max(at.getTime(), start.getTime() + days * 86_400_000));
};
/** The last day on which any rule still wants the record. `assigned`: which country and kind it was assigned to, and there can be
 * several. Without one, with an unknown one, or without the day on which a period begins, there is no answer. */
export function keepUntil(assigned: readonly { market: Market | 'any'; record: RecordKind }[], days: Partial<Record<StartEvent, Date | null>>, condition: Condition = {}, rules: readonly RetentionRule[] = RETENTION_RULES): KeepAnswer {
  const missing: string[] = [], found: { id: string; until: Date }[] = [];
  if (assigned.length === 0) missing.push('no rule was assigned to this record');
  for (const { market, record } of assigned) {
    const own = rules.filter(rule => rule.record === record && (rule.market === market || rule.market === 'any'));
    if (own.length === 0) { missing.push(`no rule for ${record} in ${market}`); continue; }
    const before = found.length;
    for (const rule of own) {
      const known = rule.from.map(event => days[event]).filter((day): day is Date => day instanceof Date && !Number.isNaN(day.getTime()));
      if (rule.or ? known.length === 0 : known.length < rule.from.length) { if (!rule.or) missing.push(`${rule.id}: ${rule.from.filter(event => !(days[event] instanceof Date)).join(', ')}`); continue; }
      const start = new Date(Math.max(...known.map(day => day.getTime())) + (rule.dayAfter ? 86_400_000 : 0));
      found.push({ id: rule.id, until: added(start, rule.months(condition), rule.days ?? 0) });
    }
    if (found.length === before && missing.length === 0) missing.push(`${record} in ${market}: ${own.flatMap(rule => rule.from).join(' or ')}`);
  }
  if (missing.length > 0) return { until: null, missing };
  return { until: new Date(Math.max(...found.map(({ until }) => until.getTime()))), rules: found.map(({ id }) => id) };
}
