// One JSON line per finished test, so runs on different databases can be compared by name.
import { basename } from 'node:path';
// Node names the module that defines a test, and discoveryAudience.http defines its tests in another
// one. The runner starts one suite at a time, so its results belong to the file it was asked for.
const asked = process.argv.slice(1);
export default async function* report(source) {
  // Long lines are cut in the middle, and what names an error is kept however much was written before and after it.
  const first = [], last = [], named = [], short = t => t.length > 1200 ? `${t.slice(0, 900)} … ${t.slice(-200)}` : t;
  let failed = false, end = '';
  for await (const { type, data } of source) {
    // An error after the file has told its results reaches the runner only as what the process wrote before it ended, and
    // not at all as an event of its own when a test had failed before. Node writes the message first and its details after.
    if (type === 'test:stderr') {
      const line = short(data.message);
      if (first.length < 20) first.push(line); else { last.push(line); if (last.length > 40) named.push(last.shift()); }
      for (let n = named.length - 1; n >= 0; n--) if (!/^\W*(Uncaught\s+)?(\w*(Error|Exception)|fatal)\b.*:/i.test(named[n])) named.splice(n, 1);
      if (named.length > 20) named.shift();
    }
    if (type === 'test:fail') {
      const { exitCode, signal } = data.details?.error ?? {};
      failed = true; if (exitCode || signal) end = `: ${signal ? `ended by ${signal}` : `exit ${exitCode}`}`;
    }
    // An error after the last test fails the file and names no test. Keep its text in the shard's log.
    if (type === 'test:diagnostic' && /asynchronous activity/.test(data.message)) console.error(`${asked.join(' ')}: ${data.message}`);
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const e = data.details?.error;
    const cause = e?.cause ?? e;
    yield JSON.stringify({
      file: basename(asked.length === 1 ? asked[0] : data.file ?? ''), name: data.name, nesting: data.nesting, kind: data.details?.type ?? 'test',
      status: data.todo !== undefined ? 'todo' : data.skip !== undefined ? 'skip' : type === 'test:pass' ? 'pass' : 'fail', failure: e?.failureType,
      exitCode: Number.isInteger(e?.exitCode) ? e.exitCode : undefined,
      signal: typeof e?.signal === 'string' ? e.signal : undefined,
      error: type === 'test:fail' ? String(cause?.message ?? cause ?? '').replace(/\n--- script ---[\s\S]*/, '').slice(0, 600) : undefined,
      // A todo test still runs. Without a failure its checks passed.
      reason: data.todo === undefined ? undefined : String(data.todo),
    }) + '\n';
  }
  const part = lines => lines.length ? [lines.join('')] : [];
  if (failed && first.length) console.error(`${asked.join(' ')}${end}, its error output:\n${[...part(first), ...part(named), ...part(last)].join('\n…\n')}`);
}
