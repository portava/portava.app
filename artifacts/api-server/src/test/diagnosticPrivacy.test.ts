import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Read the JSON written by the installed Pino in an isolated process. This
// also covers Pino's automatic message and pino-http's wrapped err serializer.
function capture() {
  const child = spawnSync(process.execPath, ["--import", "tsx/esm", "--input-type=module", "-e", `
    import pinoHttp from 'pino-http';
    import { logger, requestLogPath } from './src/lib/logger.ts';
    import { EventEmitter } from 'node:events';
    const secret = 'SYNTHETIC_ROW_CONTENT';
    const row = { code: '23514', message: 'violates check constraint "trip_notes_len"',
      hint: 'shorten it', details: 'Failing row contains (' + secret + ')' };
    const local = Object.assign(new Error(row.message), row);
    const outer = new Error('Database error ' + secret, {cause: local});
    logger.error({ err: row, status: 409, count: 7 }, 'profile write');
    logger.warn({ error: row }, 'owner write');
    logger.error({ err: local }, 'class error');
    logger.warn({ err: { ...row, details: null, detail: secret } }, 'native detail');
    logger.error(outer);
    logger.error({err: new AggregateError([local, new Error(secret)], 'wrapped')}, 'group write');
    logger.error({err: { ...row, message: secret, hint: secret, constraint: 'trip_notes_len', toJSON: () => ({unsafe: secret}) }}, 'custom serialization');
    const req = Object.assign(new EventEmitter(), { method:'GET', url:'/api/example', headers:{}, socket:{} });
    const res = new EventEmitter();
    pinoHttp({ logger, autoLogging:false })(req, res);
    req.log.warn({err: {...row, message: 'duplicate ' + secret, hint: secret}}, 'request warning');
    req.log.error({err: outer}, 'nested cause');
    logger.error({err: new Error('failed to fetch https://invalid.local/query?q=' + secret)}, 'search failed');
    logger.warn({err: {code:'ETIMEDOUT', status:503, retryable:true, message:secret}}, 'retry');
    logger.info({req:{headers:{authorization:secret},body:{code:secret}}}, 'legacy redactions');
    if (!row.details.includes(secret) || local.details !== row.details) throw Error('changed the original error');
    const { currentWorldReading } = await import('./src/services/memory/historicalTruth.ts');
    if (currentWorldReading(secret, 'historical').available) throw Error('invalid source accepted');
    const { sendPushNotification, _setTestFetch } = await import('./src/lib/push.ts');
    const token = 'ExponentPushToken[' + secret + ']';
    _setTestFetch(async () => new Response(JSON.stringify({ data: [
      {status:'error', message: 'Provider rejected destination ' + secret, details:{ error: secret }},
    ]})));
    const delivery = await sendPushNotification([token], {title:'Fixture', body: 'Test'});
    if (delivery.errors[0]?.token !== token || delivery.errors[0]?.error !== secret) throw Error('cleanup data changed');
    globalThis.fetch = async () => new Response(JSON.stringify({error: {
      message:secret, details:[{reason:secret, metadata:{activationUrl:'https://example.invalid/?q=' + secret}}]
    }}), {status:403});
    const { default: places } = await import('./src/routes/places.ts');
    const lookup = places.stack.find(layer => layer.route?.path === '/places/google-autocomplete');
    if (!lookup) throw Error('missing search route');
    const response = { status(){return this}, json(data){this.result=data;return this} };
    await lookup.route.stack[0].handle({query:{input:secret}, headers:{},ip:'192.0.2.1'},response);
    if (response.result?.places?.length !== 0 || !response.result?.reason) throw Error('missing provider refusal');

    const subject = 'aaaaaaaa-1111-4111-8111-111111111111';
    logger.info({path:requestLogPath('/api/admin/deletion-requests/' + subject + '/execute?reason=' + secret)}, 'manual deletion path');
    const { _setTestServiceClient } = await import('./src/lib/supabase.ts');
    const { processDueDeletions } = await import('./src/lib/accountDeletionScheduler.ts');
    const { cycle, workerReply } = await import('./src/test/helpers/deletionTransitionFixture.ts');
    const pending = { ...cycle, user_id:subject, status:'pending', scheduled_at:'2020-01-01T00:00:00Z' };
    _setTestServiceClient({ rpc(name,args) {
      if (name === 'account_deletion_auth_due') return {data:{checks:[],needs_review:false}};
      if (name !== 'account_deletion_transition' && name !== 'account_deletion_auth_checkpoint') throw new Error(secret);
      return workerReply(pending,args);
    }, from(table) {
      if (!['feature_flags','user_deletion_requests'].includes(table)) throw new Error(secret);
      return {
        select(){return this}, eq(){return this}, lte(){return this}, order(){return this},
        maybeSingle(){return {data:{enabled:true}}},
        limit(){return {data:[{...pending}]}},
      };
    } });
    const run = await processDueDeletions();
    if (run.failed !== 1 || run.executed !== 0) throw Error('missing simulated cleanup failure');
  `], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    env: { NODE_ENV: "production", PATH: process.env.PATH, GOOGLE_MAPS_API_KEY: "synthetic-key" }, encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout.trim().split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
}

const entries = capture();
test("Pino writes each event and preserves the status, constraint and operation", () => {
  assert.ok(entries.length >= 15);
  assert.equal(entries[0].msg, "profile write");
  assert.equal(entries[0].status, 409);
  assert.equal(entries[0].count, 7);
  for (const row of entries.slice(0, 3)) {
    assert.equal((row.err ?? row.error).code, "23514");
    assert.match(JSON.stringify(row), /trip_notes_len/);
  }
  assert.equal(entries[7].msg, "request warning");
  assert.equal(entries[7].err.code, "23514");
  assert.equal(entries[10].err.code, "ETIMEDOUT");
  assert.equal(entries[10].err.status, 503);
  assert.equal(entries[10].err.retryable, true);
});
for (const [i, name] of [
  "PostgREST err", "PostgREST error", "Error details", "native detail",
  "implicit message", "aggregate", "toJSON", "pino-http", "nested cause",
  "search exception", "retry", "headers and access codes",
].entries()) {
  test("serialized output excludes private values from " + name, () => {
    assert.ok(entries[i]);
    assert.equal(JSON.stringify(entries[i]).includes("SYNTHETIC_ROW_CONTENT"), false);
  });
}

test("a refused memory claim keeps the source class without the personal statement", () => {
  const rows = entries.filter(e => e.mod === "memoryHistoricalTruth");
  assert.equal(rows.length,1);
  assert.equal(rows[0].sourceClass,"historical");
  assert.equal(JSON.stringify(rows).includes("SYNTHETIC_ROW_CONTENT"),false);
});

test("refused push tickets still return the cleanup token but never log provider text or arbitrary codes", () => {
  const tickets = entries.filter(e => e.msg === "expo push: per-token error");
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].ticketIndex, 0);
  assert.equal(tickets[0].errCode, "unknown");
  assert.equal(JSON.stringify(tickets).includes("SYNTHETIC_ROW_CONTENT"), false);
});

test("autocomplete logs the upstream status without the provider echo or activation URL", () => {
  const reports = entries.filter(e => e.msg === "Google Places (New) Autocomplete failed");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].httpStatus, 403);
  assert.equal(JSON.stringify(reports).toUpperCase().includes("SYNTHETIC_ROW_CONTENT"), false);
});

test("manual deletion log path keeps the action without the account or query", () => {
  const row = entries.find(e => e.msg === "manual deletion path");
  assert.equal(row?.path, "/api/admin/deletion-requests/:user/execute");
});

test("the scheduled worker logs failed step names without subject, error text or private content", () => {
  const rows = entries.filter(e => e.job === "AccountDeletionScheduler");
  const failed = rows.find(e => Array.isArray(e.failedSteps));
  assert.deepEqual(failed?.failedSteps, ["erase_canonical_account_media"]);
  assert.doesNotMatch(JSON.stringify(rows), /aaaaaaaa-1111-4111-8111-111111111111|SYNTHETIC_ROW_CONTENT|cleanup unconfirmed/);
});
