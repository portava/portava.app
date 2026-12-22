// planner-command.mjs: run the planner's own command, scripts/src/apply-migrations.ts, from a tree
// that holds both histories, against the disposable database in LOCAL_DB_URL.
//
// The other orders call the planner's functions. This one starts the program, so everything in its
// main() counts too: the target guard, the order check, the release hold and the trial fee rule.
// Two things differ from a real run:
//  1. The connection. fetch() is replaced, and each query goes to PostgreSQL as one simple query
//     message, which is how the Management API sends it. The project ref and token do not exist.
//  2. The release hold. A merged tree is held everywhere, so the committed program is first shown to
//     refuse. The apply then uses a temporary copy without the hold's two calls, as the commit that
//     lifts it will leave them. The committed program is not changed and has no switch for this.
//     The copy's first line loads the connection from point 1, so the copy can reach 127.0.0.1 only,
//     whoever starts it and with whatever settings. Its folder is removed at the end, after an error
//     and when this program is interrupted.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildApplyStatement, guardAgainstSecondPlanner, LEDGER_TABLE } from '../../../scripts/src/apply-migrations.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const PLANNER = 'scripts/src/apply-migrations.ts';
const MIGRATIONS = 'artifacts/api-server/src/migrations';
const HOLD = /^ *await stopIfHeld\(.*\n/gm;

const CONNECTION = `
import { connect } from 'node:net';
const { CROSSWALK_PORT: port, CROSSWALK_USER: user, CROSSWALK_DATABASE: database } = process.env;
const query = (sql) => new Promise((done, fail) => {
  const socket = connect({ host: '127.0.0.1', port: Number(port) });
  let buffer = Buffer.alloc(0), columns = [], rows = [], error = null, sent = false;
  const message = (type, body) => { const head = Buffer.alloc(type ? 5 : 4); if (type) head.write(type); head.writeInt32BE(body.length + 4, type ? 1 : 0); socket.write(Buffer.concat([head, body])); };
  socket.on('connect', () => message('', Buffer.concat([Buffer.from([0, 3, 0, 0]), Buffer.from(['user', user, 'database', database, 'client_encoding', 'UTF8', '', ''].join('\\0'))])));
  socket.on('error', fail);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5 && buffer.length >= 1 + buffer.readInt32BE(1)) {
      const type = String.fromCharCode(buffer[0]), end = 1 + buffer.readInt32BE(1), body = buffer.subarray(5, end);
      buffer = buffer.subarray(end);
      if (type === 'R' && body.readInt32BE(0) !== 0) { socket.destroy(); return fail(new Error('this server asks for a password; disposable local databases only')); }
      if (type === 'T') { columns = []; rows = []; for (let i = 0, at = 2; i < body.readInt16BE(0); i++) { const stop = body.indexOf(0, at); columns.push([body.toString('utf8', at, stop), body.readInt32BE(stop + 7)]); at = stop + 19; } }
      if (type === 'D') { const row = {}; let at = 2; for (const [name, oid] of columns) { const n = body.readInt32BE(at); at += 4; const text = n < 0 ? null : body.toString('utf8', at, at + n); at += Math.max(n, 0); row[name] = oid === 16 && text !== null ? text === 't' : text; } rows.push(row); }
      if (type === 'E' && !error) error = Object.fromEntries(body.toString('utf8').split('\\0').filter(Boolean).map((f) => [f[0], f.slice(1)]));
      if (type === 'Z') {
        if (!sent) { if (error) { socket.destroy(); return fail(new Error(error.M)); } sent = true; message('Q', Buffer.from(sql + '\\0')); } else { socket.end(Buffer.from([88, 0, 0, 0, 4])); done({ rows, error }); }
      }
    }
  });
  socket.on('close', () => { if (!sent) fail(new Error(error?.M ?? 'the server closed the connection')); });
});
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://api.supabase.com/v1/projects/aaaaaaaaaaaaaaaaaaaa/database/query') throw new Error('unexpected request to ' + url);
  const { rows, error } = await query(JSON.parse(init.body).query);
  return error ? new Response('ERROR: ' + error.C + ': ' + error.M + (error.W ? ' CONTEXT: ' + error.W : ''), { status: 400 }) : new Response(JSON.stringify(rows), { status: 200 });
};
`;

/**
 * A tree with both histories in a temporary folder. `lift` leaves out the release hold's calls.
 * Nothing here blocks while the planner runs, or a signal would wait until it had finished.
 */
export function mergedTree(trees) {
  const planner = readFileSync(join(ROOT, PLANNER), 'utf8');
  const calls = planner.match(HOLD) ?? [];
  // Two calls while the hold is there, none once it is lifted. Anything else needs a person to look.
  if (calls.length !== 2 && (calls.length || /RELEASE HOLD/.test(planner))) throw new Error(`expected the two calls of the release hold in ${PLANNER}, found ${calls.length}`);

  let root = null, child = null;
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const remove = () => {
    for (const signal of signals) process.off(signal, interrupted);
    if (root) rmSync(root, { recursive: true, force: true });
  };
  function interrupted(signal) {
    child?.kill('SIGKILL');
    remove();
    process.kill(process.pid, signal); // the handler is gone, so this ends the program as usual
  }
  for (const signal of signals) process.on(signal, interrupted);
  try {
    root = realpathSync(mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'crosswalk-merged-'))); // the program compares its own path
    for (const f of ['.github/scripts/assert-nonprod-supabase.sh', 'artifacts/api-server/src/lib/ciSupabaseGuard.mjs', 'artifacts/api-server/src/lib/supabaseTargetPolicy.mjs', `${MIGRATIONS}/ORDER_OVERRIDES.json`, `${MIGRATIONS}/SHARED_PREFIXES.json`, PLANNER]) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      copyFileSync(join(ROOT, f), join(root, f));
    }
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'connection.mjs'), CONNECTION);
    for (const f of trees.merged) writeFileSync(join(root, MIGRATIONS, f), trees.read(f));
  } catch (e) { remove(); throw e; }

  return {
    root,
    held: calls.length === 2,
    lift: () => writeFileSync(join(root, PLANNER), `import '../../connection.mjs';\n${planner.replace(HOLD, '')}`),
    add: (name, sql) => { writeFileSync(join(root, MIGRATIONS, name), sql); return () => rmSync(join(root, MIGRATIONS, name)); },
    remove,
    run: (target, ...args) => new Promise((done, fail) => {
      child = spawn(process.execPath, ['--import', pathToFileURL(join(root, 'connection.mjs')).href, join(root, PLANNER), ...args], {
        cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_ACTIONS: 'true', // as in CI, so that receipts say 'ci'
          SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co', SUPABASE_PROJECT_TOKEN: 'not-a-token', CI_SUPABASE_PROJECT_REF: 'aaaaaaaaaaaaaaaaaaaa', KNOWN_PROD_PROJECT_REF: 'bbbbbbbbbbbbbbbbbbbb',
          CROSSWALK_PORT: target.port, CROSSWALK_USER: target.user, CROSSWALK_DATABASE: target.database,
        },
      });
      const out = [], err = [];
      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', fail);
      child.on('close', (status) => { child = null; done({ status, text: Buffer.concat(out).toString('utf8') + Buffer.concat(err).toString('utf8') }); });
    }),
  };
}

/**
 * The whole rehearsal. `facts` are the few things it needs from the database, so that this file
 * never opens one itself. Returns the steps, each with what it showed. Throws on the first surprise.
 */
export async function rehearse({ trees, target, pending, receipts, setFeeRule, clearFeeRule, sql, whileOpen }) {
  const tree = mergedTree(trees);
  const steps = [];
  const listed = (text) => [...(/IN THIS ORDER:\n([\s\S]*?)\n\s*\n/.exec(text)?.[1] ?? '').matchAll(/(\d{4}_\S+?\.sql)/g)].map((m) => m[1]);
  const step = async (name, args, status, pattern, unchanged) => {
    const before = receipts();
    const r = await tree.run(target, ...args);
    if (r.status !== status || !pattern.test(r.text)) throw new Error(`${name}: exit ${r.status}, expected ${status} and ${pattern}\n${r.text.slice(-3000)}`);
    if (unchanged && receipts() !== before) throw new Error(`${name}: it changed the ledger`);
    steps.push({ name, exit: r.status });
    return r.text;
  };
  try {
    if (tree.held) {
      const text = await step('the committed command, dry run: lists every file, then the release hold stops it', ['--dry-run'], 1, /RELEASE HOLD/, true);
      if (JSON.stringify([...new Set(listed(text))]) !== JSON.stringify(pending)) throw new Error(`the dry run lists another order:\n${listed(text).join('\n')}`);
      await step('the committed command: the release hold stops it before its first write', [], 1, /RELEASE HOLD/, true);
      tree.lift();
    }
    const undo = tree.add('4075_third.sql', 'select 1;\n');
    try { await step('a third file numbered 4075: refused', [], 1, /prefix 4075 belongs to [\s\S]*4075_third\.sql has it too/, true); } finally { undo(); }
    // The real query on the real table: on, and neither on nor off. The runs below have no row, then one that is off.
    for (const value of ['true', 'NULL']) {
      setFeeRule(value);
      try { await step(`the trial fee rule ${value === 'true' ? 'on' : 'without a value'}: refused`, [], 1, /the switch rab_verified_booking_commission is on here\. Nothing was applied\./, true); } finally { clearFeeRule(); }
    }
    // A second session holds the lock, as another planner does while it applies a file. The receipts of the
    // skipped files are written before that, so the ledger may grow, but no pending file may be in it.
    await whileOpen(`SELECT pg_advisory_xact_lock(hashtextextended('${LEDGER_TABLE}', 0));`, () => step('another planner at work: stopped at the first file', [], 1, new RegExp(`STOPPED at ${pending[0]} \\(failed\\)[\\s\\S]*another apply-migrations run is applying a file`), false));
    if (JSON.parse(receipts()).some((r) => pending.includes(r.filename))) throw new Error('a pending file was recorded although another planner held the lock');
    const applied = await step(`without the hold: applies all ${pending.length} files, both pairs in one batch`, [], 0, new RegExp(`apply-migrations PASSED \\S+ ${pending.length} migration`), false);
    const order = [...applied.matchAll(/→ (\S+\.sql): applied \+ recorded/g)].map((m) => m[1]);
    if (JSON.stringify(order) !== JSON.stringify(pending)) throw new Error(`it applied another order:\n${order.join('\n')}`);
    await step('the same command again: nothing left to apply', [], 0, /NOTHING TO DO/, true);
    // What a planner with an older plan would send now. The file's own SQL must not run.
    const late = sql(guardAgainstSecondPlanner(pending[0], buildApplyStatement({ filename: pending[0], body: 'create table public.crosswalk_applied_twice ();', checksum: '0'.repeat(64), appliedBy: 'ci', notes: 'second planner' })));
    if (late.ok || !/another run applied this file after this run had made its plan/.test(late.text)) throw new Error(`a second planner could apply ${pending[0]} again:\n${late.text}`);
    if (sql("select to_regclass('public.crosswalk_applied_twice') is null").text.trim() !== 't') throw new Error('the second planner left a table behind');
    steps.push({ name: 'a planner with an older plan: the file is not applied twice', exit: 1 });
    return { steps, order };
  } finally {
    tree.remove();
  }
}
