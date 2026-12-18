// Inventory the fixture and command inputs only. This does not run or score Roam.
import { loadExpected } from '../../roam-independent-oracle-388/tools/execute.mjs';
for (const seeded of [false,true]) {
  const batch = loadExpected({seeded}).map(x=>x.expected);
  const early = batch.filter(x=>x.steps.some(s=>(s.cmds ?? [s.cmd]).some(cmd=>cmd?.op === 'request' &&
    s.at < x.fixture.occurrences.find(o=>o.id === cmd.occ).start)));
  console.log(JSON.stringify({seeded,total:batch.length,
    cohosts:batch.filter(x=>x.fixture.occurrences.some(o=>o.hosts.length>1)).length,
    topLevelPreStartRequests:early.length,
    withoutTopLevelPreStartRequest:batch.filter(x=>!early.includes(x)).map(x=>x.journey)}));
}
