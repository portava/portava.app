/** Writes the list of requirements from src/lib/markets/requirements.ts into market_activation.sql.
 *   node --import tsx/esm src/scripts/fiveMarketsList.ts          says whether the file is up to date
 *   node --import tsx/esm src/scripts/fiveMarketsList.ts --write  writes it */
import { readFileSync, writeFileSync } from 'node:fs';
import { requirementLines } from '../lib/markets/requirements.js';

const FILE = new URL('../test/db/proposals/market_activation.sql', import.meta.url);
export const listSql = (): string => `INSERT INTO public.market_requirements(requirement_id, feature, market, confirmed_by) VALUES\n${requirementLines().map(line => `  (${line.split('|').map(each => `'${each}'`).join(',')})`).join(',\n')}\nON CONFLICT DO NOTHING;\n`;
const before = readFileSync(FILE, 'utf8'), after = before.replace(/(-- BEGIN LIST[^\n]*\n)[\s\S]*?(-- END LIST)/, (_all, open: string, close: string) => open + listSql() + close);
if (process.argv.includes('--write')) { writeFileSync(FILE, after); console.log('written'); }
else if (process.argv[1]?.endsWith('fiveMarketsList.ts')) { console.log(before === after ? 'up to date' : 'market_activation.sql differs from requirements.ts: run with --write'); process.exitCode = before === after ? 0 : 1; }
