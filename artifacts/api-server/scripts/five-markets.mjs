/** Writes the list of requirements from src/lib/markets/requirements.ts into market_activation.sql.
 *   node --import tsx/esm scripts/five-markets.mjs          says whether the file is up to date
 *   node --import tsx/esm scripts/five-markets.mjs --write  writes it */
import { readFileSync, writeFileSync } from 'node:fs';
import { requirementLines } from '../src/lib/markets/requirements.ts';

const FILE = new URL('../src/test/db/proposals/market_activation.sql', import.meta.url);
export const listSql = () => `INSERT INTO public.market_requirements(requirement_id, feature, market, confirmed_by) VALUES\n${requirementLines().map(line => `  (${line.split('|').map(each => `'${each}'`).join(',')})`).join(',\n')}\nON CONFLICT DO NOTHING;\n`;
const before = readFileSync(FILE, 'utf8'), after = before.replace(/(-- BEGIN LIST[^\n]*\n)[\s\S]*?(-- END LIST)/, (_, open, close) => open + listSql() + close);
if (process.argv.includes('--write')) { writeFileSync(FILE, after); console.log('written'); }
else if (process.argv[1]?.endsWith('five-markets.mjs')) { console.log(before === after ? 'up to date' : 'market_activation.sql differs from requirements.ts: run with --write'); process.exitCode = before === after ? 0 : 1; }
