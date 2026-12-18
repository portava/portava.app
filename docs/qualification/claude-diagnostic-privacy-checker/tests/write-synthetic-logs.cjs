'use strict';
/** Saves every synthetic line the cases produced, frozen and patched. Canaries only; machine paths removed. */
const fs = require('node:fs'); const path = require('node:path');
const { defects, clean } = require('./cases/table.cjs');
const { FROZEN } = require('./lib/harness.cjs');
const work = path.resolve(__dirname, '..');
// Stack frames point at this lab, not at the app, so they are cut.
const tidy = (s) => s.replace(/(\\n|\n)\s+at (?:(?!\\n|\n|").)*/g, '').split(path.dirname(work)).join('<lab>');
(async () => {
  for (const [name, root] of [['before', FROZEN], ['after', path.join(work, 'build/patched')]]) {
    const out = [];
    for (const c of [...defects, ...clean]) {
      const r = await c.run(root);
      for (const [sink, lines] of Object.entries(r.sinks)) for (const l of lines) out.push(JSON.stringify({ finding: c.finding, case: c.name, sink, canaryReachedSink: c.leaks(r), line: tidy(l).slice(0, 600) }));
    }
    fs.writeFileSync(path.join(work, `logs/synthetic-${name}.jsonl`), out.join('\n') + '\n');
    console.log(`recorded ${out.length} ${name} lines`);
  }
})();
