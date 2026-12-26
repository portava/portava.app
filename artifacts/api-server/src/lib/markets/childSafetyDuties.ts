/** What has to be done, by when, and towards whom, when something points to the abuse of a child. Planning brief, page 6, and
 * the conditions that the check of its sources added.
 *
 * Nothing here sends anything. A trained person makes each report in the channel of the authority and writes down its number.
 * `ours`: the law says "promptly" or "as soon as reasonably possible", and the hours are our own target. */
import type { Market } from './markets.js';
import { addHours } from './clocks.js';

export type DutyStart = 'opened' | 'reported_by_user' | 'known' | 'blocked' | 'submitted' | 'transaction' | 'order_received';
export interface Duty {
  readonly id: string;
  readonly markets: readonly Market[] | 'all';
  readonly from: DutyStart;
  readonly hours: number;
  readonly ours: boolean;
  /** `do`: somebody has to act by then. `keep`: evidence may not go before then. */
  readonly kind: 'do' | 'keep';
  /** Only for what a member reported, and only from this day on. */
  readonly onlyUserReports?: true;
  readonly since?: string;
  readonly what: string;
}
/** 366 days, so that it is never shorter than a year of the calendar. */
const YEAR = 366 * 24, HALF_YEAR = 184 * 24;
export const DUTIES: readonly Duty[] = Object.freeze([
  { id: 'block', markets: 'all', from: 'opened', hours: 0, ours: true, kind: 'do', what: 'Block access to it at once.' },
  { id: 'triage', markets: 'all', from: 'opened', hours: 1, ours: true, kind: 'do', what: 'A trained person decides what it is. If a child is in danger now, call the emergency services first.' },
  // The company is in California. So its duty as a provider is taken to apply wherever an incident happened, until counsel says otherwise.
  { id: 'us_report', markets: 'all', from: 'known', hours: 4, ours: true, kind: 'do', what: 'Report to the CyberTipline of NCMEC in the channel for providers, as soon as reasonably possible (18 USC 2258A).' },
  { id: 'us_keep', markets: 'all', from: 'submitted', hours: YEAR, ours: false, kind: 'keep', what: 'Preserve the report and related material for one year from the day it was sent (18 USC 2258A(h)).' },
  { id: 'us_ca_block', markets: ['US'], from: 'reported_by_user', hours: 48, ours: false, kind: 'do', onlyUserReports: true, since: '2027-01-01', what: 'California AB 1946: block within 48 hours of the report. If that is impossible for reasons beyond our control, ten days, with written notice.' },
  { id: 'us_ca_confirm', markets: ['US'], from: 'reported_by_user', hours: 72, ours: false, kind: 'do', onlyUserReports: true, since: '2027-01-01', what: 'California AB 1946: confirm to the person who reported it within 72 hours.' },
  { id: 'us_ca_decide', markets: ['US'], from: 'reported_by_user', hours: 168, ours: false, kind: 'do', onlyUserReports: true, since: '2027-01-01', what: 'California AB 1946: tell them the decision within seven days.' },
  { id: 'ph_block', markets: ['PH'], from: 'known', hours: 24, ours: false, kind: 'do', what: 'Philippines RA 11930: block within 24 hours of sufficient notice.' },
  { id: 'ph_report_early', markets: ['PH'], from: 'blocked', hours: 24, ours: false, kind: 'do', what: 'Philippines RA 11930: report within 24 hours of blocking, for the protection of good faith.' },
  { id: 'ph_report', markets: ['PH'], from: 'blocked', hours: 72, ours: false, kind: 'do', what: 'Philippines RA 11930: report to the DOJ Office of Cybercrime and the NCC-OSAEC-CSAEM within three days, with copies to DICT and NTC. A report abroad does not replace it.' },
  { id: 'ph_keep_traffic', markets: ['PH'], from: 'transaction', hours: HALF_YEAR, ours: false, kind: 'keep', what: 'Philippines: keep subscriber and traffic data for six months.' },
  // The rules name two beginnings, the transaction and the order. Both are kept, so the later one counts.
  { id: 'ph_keep_content', markets: ['PH'], from: 'transaction', hours: YEAR, ours: false, kind: 'keep', what: 'Philippines: keep the content for one year from the transaction.' },
  { id: 'ph_keep_ordered', markets: ['PH'], from: 'order_received', hours: YEAR, ours: false, kind: 'keep', what: 'Philippines: keep the content for one year from the order of an authority.' },
  { id: 'vn_notify', markets: ['VN'], from: 'known', hours: 24, ours: true, kind: 'do', what: 'Vietnam: notify the cybersecurity force of the Ministry of Public Security promptly. For a child at risk, the helpline 111.' },
  { id: 'jp_police', markets: ['JP'], from: 'known', hours: 24, ours: true, kind: 'do', what: 'Japan: report an incident that is not public to the police. For a child who needs protection, 189.' },
  { id: 'th_report', markets: ['TH'], from: 'known', hours: 24, ours: true, kind: 'do', what: 'Thailand: report promptly to the competent officials under section 41, and to child protection or the police.' },
]);

export type DutyTimes = Partial<Record<DutyStart, Date>>;
export interface DutyDue { id: string; kind: 'do' | 'keep'; due: Date; ours: boolean; what: string }
/** The duties that apply now. One whose beginning has not happened yet is not in the list, and comes when it has.
 * Without a country all duties of all five count: where an incident belongs is found out later, and nothing may be late by then. */
export function dutiesOf(markets: readonly Market[], times: DutyTimes, { byUser }: { byUser: boolean }): DutyDue[] {
  return DUTIES.flatMap(duty => {
    const begun = times[duty.from];
    if (!begun || (duty.markets !== 'all' && markets.length > 0 && !duty.markets.some(market => markets.includes(market)))) return [];
    if (duty.onlyUserReports && !byUser) return [];
    if (duty.since && begun.getTime() < Date.parse(`${duty.since}T08:00:00Z`)) return []; // midnight in California
    return [{ id: duty.id, kind: duty.kind, due: addHours(begun, duty.hours), ours: duty.ours, what: duty.what }];
  });
}
