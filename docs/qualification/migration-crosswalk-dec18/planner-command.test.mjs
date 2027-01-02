import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { mergedTree } from './planner-command.mjs';

// Every file the order overrides name, or the planner stops before its first query.
const named = [...readFileSync(new URL('../../../artifacts/api-server/src/migrations/ORDER_OVERRIDES.json', import.meta.url), 'utf8').matchAll(/"(\d+_[^"/ ]+\.sql)"/g)].map((m) => m[1]);
const trees = { merged: [...new Set([...named, '4044_rent_buddy_package_itineraries.sql'])], read: () => 'select 1;\n' };
const start = (tree, ...before) => spawnSync(process.execPath, [...before, join(tree.root, 'scripts/src/apply-migrations.ts')], {
  cwd: tree.root, encoding: 'utf8',
  // Settings of another invented project, as if someone had started the copy by hand with real ones.
  env: { PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: 'https://cccccccccccccccccccc.supabase.co', SUPABASE_PROJECT_TOKEN: 'not-a-token', CI_SUPABASE_PROJECT_REF: 'cccccccccccccccccccc', KNOWN_PROD_PROJECT_REF: 'bbbbbbbbbbbbbbbbbbbb' },
});

test('the copy without the hold reaches no hosted project, whoever starts it', () => {
  const tree = mergedTree(trees);
  try {
    // Stands in for the network, so that nothing leaves this computer even if the copy were wrong.
    const network = join(tree.root, 'network.mjs');
    writeFileSync(network, "globalThis.fetch = async (url) => { console.log('SENT ' + url); return new Response('[]', { status: 200 }); };");
    const load = ['--import', pathToFileURL(network).href];
    assert.match(start(tree, ...load).stdout, /SENT https:\/\/api\.supabase\.com\/v1\/projects\/c{20}\//, 'premise: the committed program asks the project it is given');
    tree.lift();
    const copy = readFileSync(join(tree.root, 'scripts/src/apply-migrations.ts'), 'utf8');
    assert.equal(copy.split('\n')[0], "import '../../connection.mjs';");
    assert.doesNotMatch(copy, /await stopIfHeld\(/);
    const r = start(tree, ...load);
    assert.doesNotMatch(r.stdout, /SENT /);
    assert.match(r.stderr, /unexpected request to https:\/\/api\.supabase\.com\/v1\/projects\/c{20}\//);
    assert.equal(r.status, 2, r.stderr);
    rmSync(join(tree.root, 'connection.mjs'));
    assert.match(start(tree, ...load).stderr, /ERR_MODULE_NOT_FOUND/, 'and it does not start without that connection');
  } finally { tree.remove(); }
  assert.equal(existsSync(tree.root), false);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  test(`${signal} during a run ends the planner and removes the copy`, { timeout: 30_000 }, async () => {
    // A database that accepts the connection and never answers, so the planner is still running.
    const server = createServer(), work = mkdtempSync(join(tmpdir(), 'crosswalk-signal-'));
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    let gone;
    const connected = new Promise((yes) => server.once('connection', (socket) => {
      gone = new Promise((closed) => socket.once('close', closed));
      socket.on('error', () => {}).resume();
      yes();
    }));
    const script = join(work, 'run.mjs');
    writeFileSync(script, `
      import { mergedTree } from ${JSON.stringify(new URL('./planner-command.mjs', import.meta.url).href)};
      const tree = mergedTree({ merged: ${JSON.stringify(trees.merged)}, read: () => 'select 1;' });
      tree.lift();
      console.log(tree.root);
      try { console.log('finished', await tree.run({ port: ${server.address().port}, user: 'u', database: 'd' })); } finally { tree.remove(); }`);
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    const ended = new Promise((done) => child.once('close', (status, by) => done({ status, by })));
    try {
      await Promise.race([connected, ended.then((e) => { throw new Error(`ended early: ${JSON.stringify(e)}`); })]);
      const root = out.trim();
      assert.ok(existsSync(join(root, 'scripts/src/apply-migrations.ts')), `premise: the copy is there (${root})`);
      child.kill(signal);
      assert.deepEqual(await ended, { status: null, by: signal });
      await gone; // its connection closed, so the planner is gone too
      assert.equal(out.trim(), root, 'it did not finish');
      assert.equal(existsSync(root), false, 'the copy is gone');
    } finally { child.kill('SIGKILL'); server.close(); rmSync(work, { recursive: true, force: true }); }
  });
}
