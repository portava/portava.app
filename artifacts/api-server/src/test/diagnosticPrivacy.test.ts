import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// What the server itself gives as a reason, and what an operator reads in the log.
const REASON_WORDS = ["expired", "db_error", "http_503", "fetch_failed", "TRIP_NOT_FOUND", "T107_IDENTITY_COLUMN_ABSENT", "23514 trip_notes_len", "PGRST116",
  "Error status 404", "fetch failed", "upsert_failed:57014", "trip_members: 57014", "trip_members read failed: 57014"];
const REASON_SENTENCES: Array<[sentence: string, file: string]> = [
  ["profiles read returned no result", "lib/accountStateGate.ts"],
  ["user_account_states embed missing from the profiles row", "lib/accountStateGate.ts"],
  ["user_account_states embed is not a row list", "lib/accountStateGate.ts"],
  ["profiles read answered something other than a row list", "lib/contentOwnerAccounts.ts"],
  ["an account came back without its restrictions, or not at all", "lib/contentOwnerAccounts.ts"],
  ["no service client", "lib/contentOwnerAccounts.ts"],
  ["trip not found", "lib/tripTrustGate.ts"],
  ["read threw", "lib/tripTrustGate.ts"],
  ["exclusion table unreadable", "lib/exclusionSet.ts"],
  ["moderation count unreadable", "lib/moderationCounts.ts"],
  ["blocks unreadable", "services/telegraph/identityAcrossBlocks.ts"],
  ["blocks read answered something other than a row list", "lib/exclusionSet.ts"],
  ["a blocks row did not name its counter-party", "lib/exclusionSet.ts"],
  ["a blocks row outside the read's own filter", "lib/exclusionSet.ts"],
  ["a scoped blocks read answered a count that does not match its rows", "lib/exclusionSet.ts"],
  ["a blocks read answered without its count", "lib/exclusionSet.ts"],
  ["a user_mutes row did not name who was muted", "lib/exclusionSet.ts"],
  ["a user_restrictions count read answered without its count", "lib/exclusionSet.ts"],
  ["no client, viewer or direction", "lib/exclusionSet.ts"],
  ["no client or user pair", "lib/exclusionSet.ts"],
  ["a reports count read answered without its count", "lib/moderationCounts.ts"],
  ["geo_zones read returned no rows array", "services/location/GeoZoneService.ts"],
  ["location_sessions read returned no rows array", "services/location/LocationSessionService.ts"],
  ["safe_return_contacts read returned no rows array", "services/safeReturn/SafeReturnService.ts"],
  ["a trip source returned no array", "domain/trips/services/tripCounts.ts"],
  ["trips count returned null", "domain/trips/services/tripCounts.ts"],
];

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

    // The raw text of a database under other names than err and error.
    const raw = 'new row for relation "trip_notes" violates check constraint "trip_notes_len": ' + secret;
    const text = { conversationId: subject, reason: 'write_failed', attempts: 3, ok: false, code: '23514', detail: raw, details: row.details, message: raw, hint: secret };
    logger.error(text, 'text fields');
    req.log.warn({ undoError: raw, errs: [null, raw], outcome: { status: 503, detail: raw, items: [{ message: raw }] }, cause: outer, last: local }, 'text fields below');
    logger.warn({ detail: 'memories unreadable: ' + secret, message: 'schema_missing', messageId: subject, messages: 4, detailCount: 2, details: null, lastError: row }, 'text fields kept');
    if (text.detail !== raw) throw Error('changed the caller\\'s fields');

    // The same text as the reason of a result that failed.
    logger.error({ reason: raw, resetReason: 'asked by ' + secret, delete_reason: 'asked by ' + secret, reasons: ['expired', raw], undo: [{ shareId: subject, reason: 'trips read failed: ' + raw }] }, 'reason text');
    for (const reason of ${JSON.stringify(REASON_WORDS)}) logger.error({ reason }, 'reason word');
    for (const reason of ${JSON.stringify(REASON_SENTENCES.map(([sentence]) => sentence))}) logger.error({ reason }, 'reason sentence');
    const failing = new Proxy({}, { get: (_, name) => name === 'then' ? resolve => resolve({ data: null, error: { ...row, message: raw } }) : () => failing });
    const safeReturn = await import('./src/services/safeReturn/SafeReturnService.ts');
    for (const [step, run] of [
      ['start', () => safeReturn.startSession(failing, subject, subject)], ['extend', () => safeReturn.extendTimer(failing, subject, subject, 20)],
      ['confirm', () => safeReturn.confirmSafe(failing, subject, subject)], ['cancel', () => safeReturn.cancelSession(failing, subject, subject)],
    ]) { const result = await run(); logger.error({ step, outcome: result.outcome, reason: result.reason }, 'safe return step'); }
    const { startPhoneVerification } = await import('./src/services/phoneVerification/PhoneVerificationService.ts');
    await startPhoneVerification(failing, subject, '+10000000000');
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

test("raw text under detail, message, hint and the like is withheld, at any level of the entry", () => {
  const rows = entries.filter(e => /^text fields/.test(e.msg ?? "") || e.reason === "write_failed" || "undoError" in e);
  assert.equal(rows.length, 3);
  assert.equal(JSON.stringify(rows).includes("SYNTHETIC_ROW_CONTENT"), false);
});

test("and what is not personal in such an entry stays useful", () => {
  const [flat, below, kept] = ["text fields", "text fields below", "text fields kept"].map(msg => entries.find(e => e.msg === msg));
  assert.deepEqual([flat.conversationId, flat.reason, flat.attempts, flat.ok, flat.code],
    ["aaaaaaaa-1111-4111-8111-111111111111", "write_failed", 3, false, "23514"]);
  assert.equal(flat.detail, "withheld (relation trip_notes, constraint trip_notes_len)");
  assert.equal(flat.details, "withheld");
  assert.equal(below.outcome.status, 503);
  assert.match(below.outcome.items[0].message, /constraint trip_notes_len/);
  assert.equal(below.errs[0], null);
  assert.equal(below.last.code, "23514");
  assert.equal(kept.detail, "memories unreadable: withheld");
  assert.deepEqual([kept.message, kept.messages, kept.detailCount, kept.details], ["schema_missing", 4, 2, null]);
  assert.equal(kept.messageId, "aaaaaaaa-1111-4111-8111-111111111111");
  assert.equal(kept.lastError.constraint, "trip_notes_len");
});

test("raw text as a reason is withheld, and what the reason names stays", () => {
  const [row] = entries.filter(e => e.msg === "reason text");
  assert.equal(JSON.stringify(row).includes("SYNTHETIC_ROW_CONTENT"), false);
  const withheld = "withheld (relation trip_notes, constraint trip_notes_len)";
  assert.deepEqual([row.reason, row.resetReason, row.delete_reason, row.reasons], [withheld, "withheld", "withheld", ["expired", withheld]]);
  assert.deepEqual(row.undo, [{ shareId: "aaaaaaaa-1111-4111-8111-111111111111", reason: "trips read failed: " + withheld }]);
});

test("the server's own reasons stay readable", () => {
  assert.deepEqual(entries.filter(e => e.msg === "reason word").map(e => e.reason), REASON_WORDS);
  assert.deepEqual(entries.filter(e => e.msg === "reason sentence").map(e => e.reason), REASON_SENTENCES.map(([sentence]) => sentence));
  for (const [sentence, file] of REASON_SENTENCES)
    assert.ok(readFileSync(new URL("../" + file, import.meta.url), "utf8").includes(`"${sentence}"`), `${file} no longer says "${sentence}": take it out of the logger`);
});

test("a Safe Return that could not be started, extended, confirmed or cancelled says the code and the rule, not the row", () => {
  const rows = entries.filter(e => e.msg === "safe return step");
  assert.deepEqual(rows.map(e => [e.step, e.outcome, e.reason]), ["start", "extend", "confirm", "cancel"].map(step => [step, "unavailable", "23514 trip_notes_len"]));
});

test("a provider that is not set up says what is missing", () => {
  const [row] = entries.filter(e => e.msg === "phone verification requested while no SMS provider is operational");
  assert.ok(typeof row.setup === "string" && row.setup.length > 0 && !row.setup.includes("withheld"), JSON.stringify(row));
});

test("manual deletion log path keeps the action without the account or query", () => {
  const row = entries.find(e => e.msg === "manual deletion path");
  assert.equal(row?.path, "/api/admin/deletion-requests/:user/execute");
});
