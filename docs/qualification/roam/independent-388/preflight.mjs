// Inventory the fixture and command inputs only. This does not run or score Roam.
import { commandGap } from './admission.mjs';
import { loadExpected } from '../../roam-independent-oracle-388/tools/execute.mjs';
for (const seeded of [false,true]) {
  const batch = loadExpected({seeded}).map(x=>x.expected);
  const early = batch.filter(x=>x.steps.some(s=>(s.cmds ?? [s.cmd]).some(cmd=>cmd?.op === 'request' &&
    s.at < x.fixture.occurrences.find(o=>o.id === cmd.occ).start)));
  const gaps=[];
  for (const {journey,steps} of batch) {
    const missing=new Map();
    for (const step of steps) for (const cmd of step.cmds ?? [step.cmd]) {
      const gap=cmd && commandGap(cmd);
      if (gap) missing.set(cmd.op,gap);
    }
    if (missing.size) gaps.push({journey,commands:Object.fromEntries(missing)});
  }
  console.log(JSON.stringify({seeded,total:batch.length,knownInputGaps:gaps,
    cohosts:batch.filter(x=>x.fixture.occurrences.some(o=>o.hosts.length>1)).length,
    topLevelPreStartRequests:early.length,
    withoutTopLevelPreStartRequest:batch.filter(x=>!early.includes(x)).map(x=>x.journey)}));
}
