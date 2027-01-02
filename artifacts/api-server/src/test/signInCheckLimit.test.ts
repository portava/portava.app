/**
 * D32-1 — a sign-in check that gets no answer, and one that gets a refusal
 * while other checks are still in progress.
 *
 *   no answer   4 seconds, then 503 and never 401; what comes later is neither
 *               remembered nor sent
 *   a revoked   refused with 401 after 4 seconds at the latest, also when its
 *   device      session cannot be ended at the sign-in service
 *   a refusal   the refused session's own checks in progress are not
 *               remembered; the checks of everybody else are
 *   the log     one line says why there was no answer (too late, or failed)
 *               and nothing about who asked; an outage does not flood the log
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/signInCheckLimit.test.ts
 */
import { describe, it, before, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { _setTestClient, _clearTestClient, optionalUser, requireUser } from "../lib/http.js";
import { watchAccountRestriction } from "../lib/accountStateGate.js";
import { REVOKED_DEVICE_MESSAGE, REVOKED_SESSIONS_METADATA_KEY, endRevokedSession } from "../lib/deviceSessionGate.js";
import { _hotPathCacheContentsForTest, _markHotPathCacheableForTest, _resetHotPathCachesForTest, tokenCacheKey } from "../lib/hotPathCache.js";
import { SIGN_IN_CHECK_LIMIT_MS, UNANSWERED_LOG_EVERY_MS, _resetUnansweredSignInLogForTest, withinSignInLimit } from "../lib/signInCheckLimit.js";
import { logger } from "../lib/logger.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";

before(async () => { await awaitLoggerTransportReady(); });

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ANNA = "11111111-1111-4111-8111-111111111111", BEN = "22222222-2222-4222-8222-222222222222";
const SESSION = "5a5a5a5a-0000-4000-8000-00000000000a";
const jwt = (sub: string, extra: object = {}) => `x.${Buffer.from(JSON.stringify({ sub, exp: NOW / 1000 + 3600, ...extra })).toString("base64url")}.x`;
const signedIn = (id: string) => ({ data: { user: { id, app_metadata: {} } }, error: null });
const REFUSED = { data: { user: null }, error: { name: "AuthApiError", message: "Session not found", status: 403, code: "session_not_found" } };
const OUTAGE = { data: { user: null }, error: { name: "AuthRetryableFetchError", message: "fetch failed", status: 0 } };

/** One question to the sign-in service or the database, answered when the test says so. */
interface Question { token: string; answer: (value: unknown) => void; fail: (error: Error) => void }
let questions: Question[], states: number, auto: ((token: string) => unknown) | null, state: () => unknown;
const ACTIVE = { data: { account_status: "active", user_account_states: [] }, error: null };
const client: any = {
  auth: { getUser: (token: string) => auto ? Promise.resolve(auto(token)) : new Promise((answer, fail) => questions.push({ token, answer, fail })) },
  from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => { states += 1; return state(); } }; return q; },
};
const settle = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };
const remembered = (token: string) => _hotPathCacheContentsForTest().tokenKeys.includes(tokenCacheKey(token));

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  questions = []; states = 0; auto = null; state = () => ACTIVE;
  _resetHotPathCachesForTest(); _markHotPathCacheableForTest(client); _setTestClient(client, true);
});
afterEach(() => { mock.timers.reset(); _clearTestClient(); });

const LOG = { info() {}, warn() {}, error() {} };
/** One request, and every answer it wrote. */
function ask(token: string, strict = false) {
  const written: Array<{ status: number; error: string; retryable?: boolean }> = [];
  let status = 0, user: string | null | undefined;
  const res: any = { status: (code: number) => { status = code; return res; }, json: (body: any) => { written.push({ status, ...body }); return res; } };
  const req: any = { method: "GET", headers: { authorization: `Bearer ${token}` }, log: LOG, ...(strict ? { route: { path: "/payments/me/entries" } } : {}) };
  const done = requireUser(req, res).then((auth) => { user = auth?.user.id ?? null; });
  return { written, done, get user() { return user; } };
}

describe("a sign-in check has a time limit", () => {
  it("a sensitive route: 503 to try again after 4 seconds and not before, never 401", async () => {
    const request = ask(jwt(ANNA), true);
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS - 1); await settle();
    assert.deepEqual([request.user, request.written], [undefined, []]);
    mock.timers.tick(1); await settle();
    assert.equal(SIGN_IN_CHECK_LIMIT_MS, 4_000);
    assert.equal(request.user, null);
    assert.deepEqual(request.written.map((w) => [w.status, w.error, w.retryable]), [[503, "degraded_unavailable", true]]);
  });

  it("a late answer is neither remembered nor sent, and a late failure disturbs nobody", async () => {
    const token = jwt(ANNA);
    const first = ask(token, true), second = ask(token, true);
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    questions[0]!.answer(signedIn(ANNA)); questions[1]!.fail(new Error("socket hang up"));
    await settle();
    assert.equal(first.written.length, 1); assert.equal(second.written.length, 1);
    assert.equal(states, 0, "nothing goes on after the answer was given");
    assert.equal(remembered(token), false);
    ask(token); await settle();
    assert.equal(questions.length, 3, "the next request asks again");
  });

  it("what is remembered stays: an ordinary request asks nobody while the service is silent", async () => {
    const token = jwt(ANNA);
    auto = () => signedIn(ANNA); await ask(token).done; auto = null;
    ask(token, true); mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    const ordinary = ask(token); await settle();
    assert.equal(ordinary.user, ANNA);
  });

  it("an ordinary request with nothing remembered waits no longer, and is answered as in any other outage", async () => {
    const silent = ask(jwt(ANNA));
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    auto = () => OUTAGE;
    const outage = ask(jwt(BEN)); await outage.done;
    assert.equal(silent.user, null);
    assert.deepEqual(silent.written.map((w) => w.status), outage.written.map((w) => w.status));
  });

  it("a silent database: 503, and its late answer is not remembered", async () => {
    let late!: (value: unknown) => void;
    auto = () => signedIn(ANNA); state = () => new Promise((resolve) => { late = resolve; });
    const token = jwt(ANNA), request = ask(token, true);
    await settle();
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    assert.deepEqual(request.written.map((w) => w.status), [503]);
    late(ACTIVE); await settle();
    assert.deepEqual(_hotPathCacheContentsForTest().accountUserIds, []);
    assert.equal(request.written.length, 1);
  });

  it("an optional sign-in does not wait for ever either", async () => {
    let settled = false;
    void optionalUser({ headers: { authorization: `Bearer ${jwt(ANNA)}` }, log: LOG } as any).then(() => { settled = true; }, () => { settled = true; });
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    assert.equal(settled, true);
  });

  it("the notification stream's account check ends as unreadable instead of never", async () => {
    state = () => new Promise(() => {});
    const ends: number[] = [];
    const stop = watchAccountRestriction(client, ANNA, (end) => ends.push(end.status), { intervalMs: 60_000, log: LOG });
    mock.timers.tick(60_000); await settle();
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    assert.deepEqual(ends, [503]);
    stop();
  });

  it("the timer does not hold the process open, and is gone once the answer is there", async () => {
    mock.timers.reset();
    const real = globalThis.setTimeout, made: NodeJS.Timeout[] = [], cleared: unknown[] = [];
    const set = mock.method(globalThis, "setTimeout", ((...args: Parameters<typeof real>) => { const t = real(...args); made.push(t); return t; }) as any);
    const clear = mock.method(globalThis, "clearTimeout", (t: any) => { cleared.push(t); t?.[Symbol.dispose]?.(); });
    try {
      let answer!: (value: string) => void;
      const waiting = withinSignInLimit(new Promise<string>((resolve) => { answer = resolve; }), "silence");
      assert.deepEqual(made.map((t) => t.hasRef()), [false]);
      answer("answer");
      assert.equal(await waiting, "answer");
      assert.deepEqual(cleared, made);
    } finally { set.mock.restore(); clear.mock.restore(); }
  });
});

describe("a revoked device, whose session is ended at the sign-in service as well", () => {
  const token = jwt(ANNA, { session_id: SESSION });
  const ending = (signOut?: () => unknown): any => ({ ...client, auth: { getUser: async () => ({ data: { user: { id: ANNA, app_metadata: { [REVOKED_SESSIONS_METADATA_KEY]: [SESSION] } } }, error: null }), admin: { signOut } } });

  it("silence there delays the refusal by 4 seconds at most", async () => {
    for (const strict of [false, true]) {
      _setTestClient(ending(() => new Promise(() => {})), true);
      const request = ask(token, strict);
      mock.timers.tick(0); await settle();
      mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS - 1); await settle();
      assert.deepEqual(request.written, []);
      mock.timers.tick(1); await settle();
      assert.equal(request.user, null);
      assert.deepEqual(request.written.map((w: any) => [w.status, w.error, w.message]), [[401, "unauthenticated", REVOKED_DEVICE_MESSAGE]]);
    }
  });

  it("a delayed identity read and a silent session close share the same four seconds", async () => {
    const service = ending(() => new Promise(() => {}));
    const answer = service.auth.getUser;
    service.auth.getUser = async () => {
      await new Promise(resolve => setTimeout(resolve, 3000));
      return answer();
    };
    _setTestClient(service, true);
    const request = ask(token, true);
    mock.timers.tick(0); await settle();
    mock.timers.tick(3000); await settle();
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS - 3001); await settle();
    assert.deepEqual(request.written, []);
    mock.timers.tick(1); await settle();
    assert.deepEqual(request.written.map((w: any) => w.status), [401]);
  });

  it("only a confirmed end counts as done", async () => {
    const done = (signOut?: () => unknown) => endRevokedSession(ending(signOut), token);
    assert.equal(await done(async () => ({ data: null, error: null })), true);
    assert.equal(await done(async () => ({ data: null, error: { message: "unavailable", status: 503 } })), false);
    assert.equal(await done(async () => { throw new Error("socket hang up"); }), false);
    assert.equal(await done(), false);
    let late!: (error: Error) => void;
    const silent = done(() => new Promise((_, fail) => { late = fail; }));
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS);
    assert.equal(await silent, false);
    late(new Error("too late")); await settle(); // disturbs nobody
  });
});

describe("a refused token while other checks are in progress", () => {
  /** A strict check of `token` that the service refuses. */
  async function refuse(token: string) {
    const from = questions.length, request = ask(token, true);
    await settle();
    questions[from]!.answer(REFUSED);
    await request.done;
    assert.equal(request.written[0]!.status, 401);
  }

  it("a token nobody knows, also one that names somebody else: everybody else's check is remembered", async () => {
    for (const stranger of ["nonsense", jwt(BEN), jwt(ANNA)]) {
      _resetHotPathCachesForTest(); questions = [];
      const token = jwt(ANNA, { session_id: SESSION }), check = ask(token);
      await settle();
      await refuse(stranger);
      questions[0]!.answer(signedIn(ANNA)); await check.done;
      assert.equal(remembered(token), true, stranger);
      assert.deepEqual(_hotPathCacheContentsForTest().accountUserIds, [ANNA]);
    }
  });

  it("the refused token's own check, answered before the sign-out and arriving after it, is not remembered", async () => {
    const token = jwt(ANNA), check = ask(token);
    await settle();
    await refuse(token);
    questions[0]!.answer(signedIn(ANNA)); await check.done;
    assert.equal(remembered(token), false);
  });

  it("nor is another token of the same session", async () => {
    const token = jwt(ANNA, { session_id: SESSION }), refreshed = jwt(ANNA, { session_id: SESSION, iat: 1 });
    const check = ask(refreshed);
    await settle();
    await refuse(token);
    questions[0]!.answer(signedIn(ANNA)); await check.done;
    assert.equal(remembered(refreshed), false);
  });

  it("a token that was verified here names its user: all of that user's checks in progress are dropped", async () => {
    const known = jwt(ANNA), other = jwt(ANNA, { iat: 2 });
    auto = () => signedIn(ANNA); await ask(known).done; auto = null;
    const check = ask(other);
    await settle();
    await refuse(known);
    questions[0]!.answer(signedIn(ANNA)); await check.done;
    assert.deepEqual([remembered(known), remembered(other)], [false, false]);
  });

  it("the refusal is kept longer than any check can last, and then ends", async () => {
    const token = jwt(ANNA);
    await refuse(token);
    auto = () => signedIn(ANNA);
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await ask(token).done;
    assert.equal(remembered(token), false);
    mock.timers.tick(1_000); await ask(token).done;
    assert.equal(remembered(token), true);
  });
});

describe("why a sign-in could not be checked is in the log", () => {
  let lines: any[][];
  beforeEach(() => { _resetUnansweredSignInLogForTest(); lines = []; mock.method(logger, "warn", (...args: any[]) => { lines.push(args); }); });
  afterEach(() => { (logger.warn as any).mock.restore(); });
  const reason = (request: { written: any[] }) => request.written.map((w) => [w.status, w.reason]);

  it("too late: the cause and how long it took", async () => {
    const request = ask(jwt(ANNA), true);
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await settle();
    assert.deepEqual(reason(request), [[503, "sign_in_unchecked"]]);
    assert.deepEqual(lines.map(([fields]) => fields), [{ event: "sign_in_unanswered", cause: "timed_out", elapsedMs: SIGN_IN_CHECK_LIMIT_MS, suppressedSinceLast: 0 }]);
  });

  it("failed: the name, code and status of the error, whether it is answered or thrown", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), { code: "ECONNREFUSED" }) });
    for (const [end, expected] of [
      [(q: Question) => q.fail(refused), { errorName: "TypeError", errorCode: "ECONNREFUSED" }],
      [(q: Question) => q.answer(OUTAGE), { errorName: "AuthRetryableFetchError", status: 0 }],
      [(q: Question) => q.answer({ data: { user: null }, error: { name: "AuthApiError", status: 429, code: "over_request_rate_limit", message: "slow down" } }), { errorName: "AuthApiError", errorCode: "over_request_rate_limit", status: 429 }],
    ] as const) {
      _resetUnansweredSignInLogForTest(); lines.length = 0; questions = [];
      const request = ask(jwt(ANNA), true);
      mock.timers.tick(250); end(questions[0]!); await request.done;
      assert.deepEqual(reason(request), [[503, "sign_in_unchecked"]]);
      assert.deepEqual(lines.map(([fields]) => JSON.parse(JSON.stringify(fields))), [{ event: "sign_in_unanswered", cause: "call_failed", elapsedMs: 250, ...expected, suppressedSinceLast: 0 }]);
    }
  });

  it("the line that is really written names the cause: the log's filter does not take it for an error's text", () => {
    const child = spawnSync(process.execPath, ["--import", "tsx/esm", "--input-type=module", "-e", `
      import { noteUnansweredSignIn } from './src/lib/signInCheckLimit.ts';
      noteUnansweredSignIn('timed_out', Date.now());
      const token = 'x.' + Buffer.from(JSON.stringify({ sub: '${ANNA}', exp: Date.now() / 1000 + 3600 })).toString('base64url') + '.x';
      const { optionalUser, _setTestClient } = await import('./src/lib/http.ts');
      _setTestClient({ auth: { getUser: async () => ({ data: { user: null }, error: { name: 'AuthRetryableFetchError', message: 'fetch failed for ' + token, status: 0 } }) } }, true);
      await optionalUser({ headers: { authorization: 'Bearer ' + token } }).catch(() => {});
      process.exit(0);
    `], { cwd: fileURLToPath(new URL("../..", import.meta.url)), encoding: "utf8",
      env: { NODE_ENV: "production", PATH: process.env.PATH } });
    const written = child.stdout.split("\n").filter((line) => line.includes("sign_in_unanswered")).map((line) => JSON.parse(line));
    assert.deepEqual(written.map((line) => [line.cause, line.errorName]), [["timed_out", undefined], ["call_failed", "AuthRetryableFetchError"]], child.stderr);
  });

  it("a connection that is really refused is told apart from a stall", async () => {
    mock.timers.reset();
    const quiet = mock.method(console, "error", () => {}); // the sign-in library prints the failure itself
    try {
      _setTestClient(null, true); // the real client, whose SUPABASE_URL is a port nobody can reach
      const request = ask(jwt(ANNA), true); await request.done;
      assert.deepEqual(reason(request), [[503, "sign_in_unchecked"]]);
      assert.deepEqual(lines.map(([f]) => [f.cause, f.errorName, f.status]), [["call_failed", "AuthRetryableFetchError", 0]]);
    } finally { quiet.mock.restore(); }
  });

  it("nothing about the person, and nothing the service wrote, is in the line", async () => {
    const token = jwt(ANNA, { email: "anna@example.com" }), personal = `${ANNA} anna@example.com ${token}`;
    const error = { name: personal, code: "anna@example.com", status: 503, message: personal, stack: personal, cause: { code: token, message: personal } };
    for (const end of [(q: Question) => q.answer({ data: { user: null }, error }), (q: Question) => q.fail(Object.assign(new Error(personal), error)), () => mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS)]) {
      _resetUnansweredSignInLogForTest(); lines.length = 0; questions = [];
      const request = ask(token, true);
      end(questions[0]!); await request.done;
      assert.equal(lines.length, 1);
      const line = JSON.stringify(lines);
      for (const secret of [token, ANNA, "anna", "example.com", SESSION]) assert.equal(line.includes(secret), false, line);
    }
  });

  it("an outage writes one line per cause in ten seconds, and counts the rest", async () => {
    auto = () => OUTAGE;
    for (let i = 0; i < 50; i += 1) await ask(jwt(ANNA), true).done;
    assert.equal(lines.length, 1);
    auto = null; const silent = ask(jwt(BEN), true);
    mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS); await silent.done;
    assert.deepEqual(lines.map(([f]) => f.cause), ["call_failed", "timed_out"]);
    auto = () => OUTAGE; mock.timers.tick(UNANSWERED_LOG_EVERY_MS - SIGN_IN_CHECK_LIMIT_MS);
    await ask(jwt(ANNA), true).done;
    assert.deepEqual(lines.slice(2).map(([f]) => [f.cause, f.suppressedSinceLast]), [["call_failed", 49]]);
  });

  it("an answer is not a failure: a signed-in person and a refused token write nothing", async () => {
    auto = () => signedIn(ANNA); await ask(jwt(ANNA), true).done;
    auto = () => REFUSED; await ask(jwt(BEN), true).done;
    assert.deepEqual(lines, []);
  });
});
