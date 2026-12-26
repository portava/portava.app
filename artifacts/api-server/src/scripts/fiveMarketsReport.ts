/** Writes the generated parts of docs/qualification/five-markets/README.md from the register: what is open, for each question and
 * country. It can only say "open", because the register knows no other word (lib/markets/requirements.ts).
 *   node --import tsx/esm src/scripts/fiveMarketsReport.ts          says whether the report is up to date
 *   node --import tsx/esm src/scripts/fiveMarketsReport.ts --write  writes it */
import { readFileSync, writeFileSync } from 'node:fs';
import { MARKET, MARKETS } from '../lib/markets/markets.js';
import { CONFIRMED_BY, REQUIREMENTS, type ConfirmedBy, type Question } from '../lib/markets/requirements.js';

export const REPORT = new URL('../../../../docs/qualification/five-markets/README.md', import.meta.url);
const WHO: Record<ConfirmedBy, string> = { legal: 'lawyer', provider: 'payment provider', registration: 'authority', operations: 'our team' };
export const QUESTIONS: Readonly<Record<Question, string>> = {
  1: 'What a safety check may do', 2: 'How long a ban may be matched', 3: 'No automatic lower score', 4: 'Closing or restricting an account', 5: 'Older bans', 6: 'Privacy notice and risk assessment',
  7: 'Which money records to keep', 8: 'Tax identity and forms', 9: 'Reports, alerts and messages', 10: 'Child safety', 11: 'Open cases and deletion', 12: 'Which employee approved a payment',
};
/** How far the code is, for all five countries alike, because it is one code with the rules of each country as data. A small letter:
 * only in part, and the notes of the report say what is missing. Written by hand after the tests and the review, never by the code. */
export const CODE: Readonly<Record<Question, string>> = { 1: 'I T v', 2: 'I T v', 3: 'I T v', 4: 'I T v', 5: 'I T v', 6: 'i t v', 7: 'i t v', 8: 'i t v', 9: 'i t v', 10: 'I T v', 11: 'I T v', 12: 'I T v' };
const openFor = (question: Question, market: (typeof MARKETS)[number], who: readonly ConfirmedBy[]) => REQUIREMENTS.filter(each => each.questions.includes(question) && each.markets.includes(market) && who.includes(each.by)).length;
export function openTable(): string {
  const letter = { L: ['legal'], P: ['provider'], B: ['registration', 'operations'] } as const;
  const rows = (Object.keys(QUESTIONS).map(Number) as Question[]).map(question => `| ${question}. ${QUESTIONS[question]} | ${MARKETS.map(market => {
    const open = Object.entries(letter).flatMap(([name, who]) => { const count = openFor(question, market, who); return count ? [`${name}${count}`] : []; });
    return `${CODE[question]} · ${open.join(' ') || 'nothing registered'}`;
  }).join(' | ')} |`);
  return [`| Question | ${MARKETS.map(market => MARKET[market].name).join(' | ')} |`, `| --- |${' --- |'.repeat(MARKETS.length)}`, ...rows].join('\n');
}
export const openList = (): string => CONFIRMED_BY.map(by => `**${WHO[by][0]!.toUpperCase()}${WHO[by].slice(1)}**\n\n${REQUIREMENTS.filter(each => each.by === by).map(each => `- \`${each.id}\` (${each.markets.length === MARKETS.length ? 'all five' : each.markets.map(market => MARKET[market].name).join(', ')}; ${each.questions.length === 1 ? 'question' : 'questions'} ${each.questions.join(', ')}): ${each.what}`).join('\n')}`).join('\n\n');
const put = (text: string, name: string, block: string): string => text.replace(new RegExp(`(<!-- BEGIN ${name} -->\\n)[\\s\\S]*?(<!-- END ${name} -->)`), (_all, open: string, close: string) => `${open}${block}\n${close}`);
export const withLists = (text: string): string => put(put(text, 'OPEN TABLE', openTable()), 'OPEN LIST', openList());
if (process.argv[1]?.endsWith('fiveMarketsReport.ts')) {
  const before = readFileSync(REPORT, 'utf8'), after = withLists(before);
  if (process.argv.includes('--write')) { writeFileSync(REPORT, after); console.log('written'); } else { console.log(before === after ? 'up to date' : 'the report differs from the register: run with --write'); process.exitCode = before === after ? 0 : 1; }
}
