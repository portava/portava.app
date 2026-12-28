// One JSON line per finished test, so runs on different databases can be compared by name.
import { basename } from 'node:path';
// Node names the module that defines a test, and discoveryAudience.http defines its tests in another
// one. The runner starts one suite at a time, so its results belong to the file it was asked for.
const asked = process.argv.slice(1);
export default async function* report(source) {
  for await (const { type, data } of source) {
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
}
