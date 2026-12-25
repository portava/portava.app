/**
 * Once the permanent deletion of an account has started, it saves nothing new
 * (lib/accountErasureGate.ts).
 *
 * WHAT IS PROVEN HERE, through the real sign-in helpers
 *   the rule       who is refused, what the answer says, and that asking for a
 *                  deletion alone changes nothing
 *   the cost       an active account, and everybody who only reads, makes exactly
 *                  the calls it made before
 *   no answer      a claim that cannot be read, or not in time, saves nothing and
 *                  can be tried again
 *   both helpers   requireUser and requireUserFromToken answer the same, and with an
 *                  optional sign-in such an account is nobody
 *   the open list  each entry by its exact address, and nothing beside it
 *   gone           an account that another server erased saves nothing with a sign-in
 *                  this server still remembers
 *
 * NOT PROVEN HERE: every route of the app (accountErasureRoutes.test.ts), and a real
 * claim and a real deletion (db/accountDeletionWriteBlock.db.test.ts).
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/accountErasureGate.test.ts
 */
import { readFileSync } from "node:fs";
import { describe, it, before, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { _setTestClient, _clearTestClient, getGatedUser, optionalUser, optionalUserFromToken, requireUser, requireUserFromToken, AccountStatusUnavailableError } from "../lib/http.js";
import { ACCOUNT_DELETION_STARTED, ACCOUNT_DELETION_STARTED_MESSAGE, asksAboutErasure, ERASURE_OPEN_ROUTES, HELP_UNLESS_STARTED, erasureOpenRoute, erasureStarted, mayStillSaveFor, readErasureClaim } from "../lib/accountErasureGate.js";
import { _markHotPathCacheableForTest, _resetHotPathCachesForTest } from "../lib/hotPathCache.js";
import { SIGN_IN_CHECK_LIMIT_MS } from "../lib/signInCheckLimit.js";
import { syncCircleChatMembers as chatFromLib } from "../lib/chatSync.js";
import { syncCircleChatMembers as chatFromService } from "../services/groupChatSync.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
import { makeFakeClient } from "./telegraphCertificationHarness.js";

before(async () => { await awaitLoggerTransportReady(); }); // one test below mocks setTimeout (testTimerLoggerReady)

const USER = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const TOKEN = `x.${Buffer.from(JSON.stringify({ sub: USER, exp: Math.floor(Date.now() / 1000) + 86_400 })).toString("base64url")}.x`;
const WRITES = ["POST", "PUT", "PATCH", "DELETE"], READS = ["GET", "HEAD", "OPTIONS"];
const MESSAGE = "/api/threads/22222222-2222-4222-8222-222222222222/messages";
const STARTED = { status: 403, body: { error: "forbidden", message: ACCOUNT_DELETION_STARTED_MESSAGE, reason: ACCOUNT_DELETION_STARTED } };
const SERVED = { status: 0, body: undefined };

// ── One account, and every question that is asked about it ───────────────────
type Answer = { data?: unknown; error?: unknown };
/** profiles.account_status, or null when there is no profile. */
let account: string | null, bans: object[], claim: (columns: string, where: string) => Answer | Promise<Answer>, signIn: () => Answer | Promise<Answer>;
let calls: string[];
const client: any = {
  auth: { getUser: async () => { calls.push("sign-in"); return signIn(); } },
  from: (table: string) => {
    let columns = "", where = "";
    const q: any = {
      select: (list: string) => { columns = list; return q; },
      eq: (column: string, value: string) => { where += `${column}=${value}`; return q; },
      maybeSingle: async () => {
        calls.push(table);
        if (table === "user_deletion_requests") return claim(columns, where);
        assert.equal(table, "profiles");
        return { data: account === null ? null : { account_status: account, user_account_states: bans }, error: null };
      },
    };
    return q;
  },
};
const request = (status: string | null) => () => ({ data: status === null ? null : { status }, error: null });
const signedIn = () => ({ data: { user: { id: USER, app_metadata: {} } }, error: null });
const SIGNED_OUT = { data: { user: null }, error: { name: "AuthApiError", message: "User from sub claim in JWT does not exist", status: 403, code: "user_not_found" } };
const SILENT = { data: { user: null }, error: { name: "AuthRetryableFetchError", message: "fetch failed", status: 0 } };

beforeEach(() => {
  account = "deactivated"; bans = []; claim = request("executing"); signIn = signedIn; calls = [];
  _resetHotPathCachesForTest(); _markHotPathCacheableForTest(client); _setTestClient(client, true);
});
afterEach(() => { mock.timers.reset(); _clearTestClient(); });

const LOG = { info() {}, warn() {}, error() {} };
const asked = (method: string | undefined, path = MESSAGE, body: unknown = {}): any =>
  ({ ...(method && { method }), originalUrl: path, url: path, body, headers: { authorization: `Bearer ${TOKEN}` }, log: LOG });
/** What one request is answered, and what it cost. */
async function ask(method: string | undefined, path = MESSAGE, body: unknown = {}, helper: "requireUser" | "requireUserFromToken" = "requireUser") {
  calls = [];
  const answer: { status: number; body: any } = { status: 0, body: undefined };
  const res: any = { status: (code: number) => { answer.status = code; return res; }, json: (sent: unknown) => { answer.body = sent; return res; } };
  const req = asked(method, path, body);
  const user = helper === "requireUser" ? (await requireUser(req, res))?.user : await requireUserFromToken(req, res, client, TOKEN);
  assert.equal(user?.id ?? null, answer.status === 0 ? USER : null, "either it is answered, or the route goes on");
  return { answer, calls };
}

describe("an account whose permanent deletion has started", () => {
  it("is refused whatever would save something, with the reason and a plain sentence", async () => {
    for (const status of ["executing", "failed"]) for (const method of [...WRITES, "LOCK", undefined]) {
      claim = request(status);
      const { answer, calls: cost } = await ask(method);
      assert.deepEqual([answer.status, answer.body.error, answer.body.reason, answer.body.message], [403, "forbidden", "account_deletion_started", "This account is being deleted, so nothing new can be saved."], `${status} ${method}`);
      assert.equal(cost.at(-1), "user_deletion_requests");
    }
  });

  it("is refused in every state that is not active, also once the profile says deleted", async () => {
    for (account of ["deactivated", "pending_deletion", "deleted", "a state added later"]) assert.deepEqual((await ask("POST")).answer, STARTED, account!);
  });

  it("still reads everything, and that costs no question more", async () => {
    for (const method of READS) for (account of ["deactivated", "deleted"]) {
      _resetHotPathCachesForTest();
      assert.deepEqual(await ask(method), { answer: SERVED, calls: ["sign-in", "profiles"] }, `${method} ${account}`);
    }
  });

  it("asks for the one row of this account and for nothing else", async () => {
    const seen: string[][] = []; claim = (...question) => { seen.push(question); return { data: { status: "executing" }, error: null }; };
    await ask("POST");
    assert.deepEqual(seen, [["status", `user_id=${USER}`]]);
  });
});

describe("everybody else", () => {
  it("a person who only asked for the deletion, or took it back, notices nothing", async () => {
    for (const status of ["pending", "cancelled", "completed", null]) for (const method of WRITES) {
      claim = request(status);
      assert.deepEqual((await ask(method)).answer, SERVED, `${status} ${method}`);
    }
  });

  it("an active account makes exactly the calls it made before, for every method, and none from memory", async () => {
    account = "active"; claim = () => { throw new Error("an active account is asked about a deletion"); };
    for (const method of [...WRITES, ...READS, undefined]) {
      _resetHotPathCachesForTest();
      assert.deepEqual(await ask(method), { answer: SERVED, calls: ["sign-in", "profiles"] }, String(method));
      // A DELETE always checks the sign-in now (D32-1). Everything else is answered from memory.
      assert.deepEqual(await ask(method), { answer: SERVED, calls: method === "DELETE" ? ["sign-in", "profiles"] : [] }, `${method} again`);
    }
  });

  it("a ban is answered as before, and no question is added to it", async () => {
    account = "active"; bans = [{ state: "banned", expires_at: null }];
    for (account of ["active", "deactivated"]) {
      const { answer, calls: cost } = await ask("POST");
      assert.deepEqual([answer.status, answer.body.reason, cost.includes("user_deletion_requests")], [403, "account_banned", false], account!);
    }
  });

  it("what stays open for a ban is not open for a deletion, unless it is on this list too", async () => {
    bans = [{ state: "banned", expires_at: null }];
    assert.deepEqual((await ask("POST", "/api/appeals")).answer, STARTED);
    claim = request("pending");
    assert.deepEqual((await ask("POST", "/api/appeals")).answer, SERVED);
    claim = request("executing");
    assert.deepEqual((await ask("POST", "/api/moderation/report")).answer, SERVED, "reporting abuse is open in both");
  });
});

const address = (path: string) => path.replace(/:\w+/g, OTHER);
/** The list is kept in sensitiveRouteClassification.test.ts, where a new route waits until somebody decides. */
function classified(heading: string): string[] {
  const text = readFileSync(new URL("./sensitiveRouteClassification.test.ts", import.meta.url), "utf8"), from = text.indexOf(`["${heading}`);
  assert.ok(from >= 0, `the list was found: ${heading}`);
  return (/\[([^\]]*)\]/.exec(text.slice(from + heading.length))?.[1]?.match(/"POST [^"]+"/g) ?? []).map((entry) => `/api${entry.slice(6, -1)}`);
}

describe("a call for help", () => {
  it("is served to somebody who only asked for the deletion when the table does not answer, and refused once it has started", async () => {
    for (const path of HELP_UNLESS_STARTED) {
      claim = () => ({ data: null, error: { message: "synthetic outage" } }); assert.deepEqual((await ask("POST", address(path))).answer, SERVED, path);
      assert.equal((await ask("POST", `${address(path)}/more`)).answer.status, 503, path); assert.equal((await ask("DELETE", address(path))).answer.status, 503, path);
      claim = request("pending"); assert.deepEqual((await ask("POST", address(path))).answer, SERVED, path);
      claim = request("executing"); assert.deepEqual((await ask("POST", address(path))).answer, STARTED, path);
    }
  });
  it("is every route that the classification calls one", () => {
    const listed = classified("A call for help: it must not gain another way to fail"), known = [...ERASURE_OPEN_ROUTES.map(({ path }) => path), ...HELP_UNLESS_STARTED];
    assert.ok(listed.length >= 10, String(listed.length));
    assert.deepEqual(listed.filter((path) => !known.includes(path)), []);
  });
});

describe("an answer that nobody has", () => {
  const no = { status: 503, body: { error: "degraded_unavailable", message: "Could not verify account status. Please try again.", retryable: true } };
  it("saves nothing and says that it can be tried again", async () => {
    for (const [what, reply] of [
      ["an error", () => ({ data: null, error: { message: "synthetic outage" } })], ["an error beside a row", () => ({ data: { status: "pending" }, error: { message: "synthetic outage" } })],
      ["no answer at all", () => { throw new Error("synthetic outage"); }], ["an answer without data", () => ({ error: null })],
      ["a row without a state", () => ({ data: {}, error: null })], ["a list instead of a row", () => ({ data: [{ status: "pending" }], error: null })],
    ] as const) {
      claim = reply as typeof claim;
      for (const helper of ["requireUser", "requireUserFromToken"] as const) assert.deepEqual((await ask("POST", MESSAGE, {}, helper)).answer, no, `${what}, ${helper}`);
      assert.deepEqual((await ask("GET")).answer, SERVED, `${what}: reading does not depend on it`);
    }
  });

  it("does not wait longer than any other sign-in check", async () => {
    await ask("GET");
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    let late: (answer: Answer) => void = () => {};
    claim = () => new Promise((resolve) => { late = resolve; });
    const pending = ask("POST"); let answered = false; void pending.then(() => { answered = true; });
    const settle = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };
    await settle(); mock.timers.tick(SIGN_IN_CHECK_LIMIT_MS - 1); await settle(); assert.equal(answered, false);
    mock.timers.tick(1); await settle(); assert.equal(answered, true);
    assert.deepEqual((await pending).answer, no);
    late({ data: { status: "pending" }, error: null }); await settle();
  });

  it("is not remembered: the next request asks again", async () => {
    claim = () => ({ data: null, error: { message: "synthetic outage" } });
    assert.equal((await ask("POST")).answer.status, 503);
    claim = request("pending"); assert.deepEqual((await ask("POST")).answer, SERVED);
    claim = request("executing"); assert.deepEqual((await ask("POST")).answer, STARTED);
  });
});

describe("the other ways to know who is asking", () => {
  it("requireUserFromToken answers what requireUser answers, and asks what it asks", async () => {
    for (account of ["active", "deactivated", "deleted"]) for (const status of ["pending", "executing", "failed", null]) for (const method of [...WRITES, ...READS]) {
      claim = request(status); const both = [];
      for (const helper of ["requireUser", "requireUserFromToken"] as const) { _resetHotPathCachesForTest(); both.push(await ask(method, MESSAGE, {}, helper)); }
      assert.deepEqual(both[1], both[0], `${account} ${status} ${method}`);
    }
  });

  it("with an optional sign-in such an account is nobody where something would be saved, and somebody where it reads", async () => {
    const who = async (method: string) => {
      const req = asked(method);
      return [(await optionalUser(req))?.user.id ?? null, (await optionalUserFromToken(client, TOKEN, { req }))?.id ?? null, (await getGatedUser(client, TOKEN, { req })).data.user?.id ?? null];
    };
    assert.deepEqual([await who("POST"), await who("GET")], [[null, null, null], [USER, USER, USER]]);
    claim = request("pending"); assert.deepEqual(await who("POST"), [USER, USER, USER]);
    account = "active"; claim = () => { throw new Error("an active account is asked about a deletion"); }; assert.deepEqual(await who("POST"), [USER, USER, USER]);
    _resetHotPathCachesForTest(); account = "deactivated"; claim = () => ({ data: null, error: { message: "synthetic outage" } });
    for (const read of [() => optionalUser(asked("POST")), () => optionalUserFromToken(client, TOKEN, { req: asked("POST") }), () => getGatedUser(client, TOKEN, { req: asked("POST") })]) await assert.rejects(read, AccountStatusUnavailableError);
  });

  it("a caller that gives no request reads, and nothing is asked", async () => {
    assert.equal((await optionalUserFromToken(client, TOKEN))?.id, USER); assert.equal((await getGatedUser(client, TOKEN)).data.user?.id, USER);
    assert.equal(calls.includes("user_deletion_requests"), false);
  });
});

describe("what stays open", () => {
  /** For an address that carries more than one thing: what is open there, and what is not. */
  const BODIES: Readonly<Record<string, { open: unknown[]; closed: unknown[] }>> = {
    "/api/threads/:threadId/coordination": { open: [{ kind: "COORDINATION", payload: { state: "NEED_HELP" } }], closed: [undefined, {}, { kind: "COORDINATION" }, { kind: "COORDINATION", payload: { state: "ON_MY_WAY" } }, { kind: "LOCATION", payload: { state: "NEED_HELP" } }] },
    "/api/threads/:threadId/typed-messages": { open: [{ kind: "SAFETY" }], closed: [undefined, {}, { kind: "TEXT" }, { kind: "safety" }] },
    "/api/telegraph/commands": { open: [{ type: "SET_COORDINATION_STATUS", params: { state: "NEED_HELP" } }], closed: [undefined, {}, { type: "SET_COORDINATION_STATUS" }, { type: "SET_COORDINATION_STATUS", params: { state: "ARRIVED" } }, { type: "SEND", params: { state: "NEED_HELP" } }] },
    "/api/airport/sessions/:id/checkpoints": { open: [{ type: "AIRPORT_REENTRY", operationId: "x" }], closed: [undefined, {}, { type: "airport_reentry" }, { type: "SECURITY_CLEARED" }] },
    "/api/me/location-preferences": { open: [{ sharingPaused: true }, { locationMode: "off" }, { sharingPaused: true, locationMode: "off" }], closed: [undefined, null, {}, [], "off", { sharingPaused: false }, { sharingPaused: "true" }, { locationMode: "nearby" }, { sharingPaused: false, locationMode: "off" }, { sharingPaused: true, locationMode: "nearby" },
      { sharingPaused: true, trustedCircleShare: true }, { locationMode: "off", discoveryVisibility: "everyone" }, { sharingPaused: true, hotelBlurEnabled: true }, { discoveryVisibility: "nobody" }, { trustedCircleShare: false }] },
    "/api/reports": { open: [undefined, {}, { context_type: null }], closed: [{ context_type: "thread" }, { context_type: "" }] },
  };

  it("each of them is served to such an account by its exact address, without asking about the deletion", async () => {
    assert.ok(ERASURE_OPEN_ROUTES.length > 25);
    for (const { method, path, only } of ERASURE_OPEN_ROUTES) for (const body of only ? BODIES[path]!.open : [{}]) {
      for (const suffix of ["", "/", "?tab=1"]) {
        const { answer, calls: cost } = await ask(method, address(path) + suffix, body);
        assert.deepEqual([answer, cost.includes("user_deletion_requests")], [SERVED, false], `${method} ${path}${suffix}`);
      }
    }
  });

  it("nothing beside them is: another method, a longer, shorter or similar address, another content", async () => {
    let tried = 0;
    for (const { method, path, only } of ERASURE_OPEN_ROUTES) {
      const body = only ? BODIES[path]!.open[0] : {}, real = address(path);
      const wrong: Array<[string, string, unknown]> = [
        ...["POST", "PUT", "PATCH", "DELETE"].filter((other) => other !== method && !ERASURE_OPEN_ROUTES.some((route) => route.method === other && route.path === path)).map((other) => [other, real, body] as [string, string, unknown]),
        [method, `${real}/more`, body], ...(/:\w+$/.test(path) ? [] : [[method, `${real}s`, body]] as Array<[string, string, unknown]>), [method, `/v2${real}`, body], [method, real.replace("/api/", "/api//"), body], [method, real.replace("/api/", "/"), body],
        ...(path.includes(":") ? [[method, path.replace(/:\w+/, ""), body], [method, path.replace(/:\w+/, "a/b").replace(/:\w+/g, OTHER), body]] as Array<[string, string, unknown]> : []),
        ...(only ? BODIES[path]!.closed.map((closed) => [method, real, closed] as [string, string, unknown]) : []),
      ];
      for (const [verb, url, content] of wrong) { tried += 1; assert.deepEqual((await ask(verb, url, content)).answer, STARTED, `${verb} ${url} ${JSON.stringify(content)}`); }
    }
    assert.ok(tried > 200, String(tried));
  });

  it("whatever stops or delays a false alarm is open", () => {
    const listed = classified("Stops or delays a Safe Return alarm");
    assert.ok(listed.length >= 3, String(listed.length));
    const open = ERASURE_OPEN_ROUTES.map(({ path }) => path);
    assert.deepEqual(listed.filter((path) => !open.includes(path)), []);
  });

  it("the address is the one the route is found by, also when an old one was rewritten", () => {
    const rewritten = { method: "POST", originalUrl: `/api/buddy-bookings/${OTHER}/feel-unsafe?x=1`, baseUrl: "/api", url: `/rent-a-buddy/bookings/${OTHER}/safety/feel-unsafe?x=1`, body: {} };
    assert.equal(erasureOpenRoute(rewritten)?.path, "/api/rent-a-buddy/bookings/:bookingId/safety/feel-unsafe");
    assert.equal(erasureOpenRoute({ ...rewritten, originalUrl: "/api/me/reactivate", url: "/threads/1/messages" }), undefined, "what was asked for does not open what is served");
  });

  it("every entry gives its reason once, and nobody can change the list", () => {
    const keys = ERASURE_OPEN_ROUTES.map(({ method, path }) => `${method} ${path}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(ERASURE_OPEN_ROUTES.filter(({ path, why }) => !path.startsWith("/api/") || why.length < 20), []);
    assert.ok(Object.isFrozen(ERASURE_OPEN_ROUTES) && ERASURE_OPEN_ROUTES.every((route) => Object.isFrozen(route)));
    assert.deepEqual(Object.keys(BODIES).sort(), ERASURE_OPEN_ROUTES.filter(({ only }) => only).map(({ path }) => path).sort());
  });
});

describe("an account that is gone", () => {
  it("saves nothing with a sign-in that is only remembered here: the sign-in service is asked now", async () => {
    for (const helper of ["requireUser", "requireUserFromToken"] as const) {
      _resetHotPathCachesForTest(); signIn = signedIn; account = null; await ask("GET"); signIn = () => SIGNED_OUT;
      const { answer, calls: cost } = await ask("POST", MESSAGE, {}, helper);
      assert.deepEqual([answer.status, cost], [401, ["profiles", "sign-in"]], helper);
      assert.deepEqual((await ask("POST", MESSAGE, {}, helper)).calls, ["sign-in"], "and what was remembered is forgotten");
    }
  });

  it("is told to try again when the sign-in service does not answer, and is never signed out for that", async () => {
    account = null; await ask("GET"); signIn = () => SILENT;
    const { answer } = await ask("POST");
    assert.deepEqual([answer.status, answer.body.reason, answer.body.retryable], [503, "sign_in_unchecked", true]);
  });

  it("still gets a call for help through while the sign-in service is silent, and not once it says no", async () => {
    for (const path of ["/api/rent-a-buddy/bookings/:bookingId/safety/feel-unsafe", "/api/me/safe-return/sessions/:id/confirm", ...HELP_UNLESS_STARTED]) {
      _resetHotPathCachesForTest(); account = null; signIn = signedIn; await ask("GET");
      signIn = () => SILENT; assert.deepEqual((await ask("POST", address(path))).answer, SERVED, path);
      signIn = () => SIGNED_OUT; assert.equal((await ask("POST", address(path))).answer.status, 401, path);
    }
  });

  it("is nobody where the sign-in is optional", async () => {
    account = null; await ask("GET"); signIn = () => SIGNED_OUT;
    assert.equal(await optionalUserFromToken(client, TOKEN, { req: asked("POST") }), null);
    _resetHotPathCachesForTest(); signIn = signedIn; await ask("GET"); signIn = () => SIGNED_OUT;
    assert.equal((await getGatedUser(client, TOKEN, { req: asked("POST") })).data.user, null);
  });

  it("a sign-up that has no profile yet is served, and reading asks nothing more", async () => {
    account = null;
    assert.deepEqual(await ask("POST"), { answer: SERVED, calls: ["sign-in", "profiles"] }, "a sign-in that was just checked is not checked twice");
    assert.deepEqual(await ask("POST"), { answer: SERVED, calls: ["profiles", "sign-in"] });
    assert.deepEqual(await ask("GET"), { answer: SERVED, calls: ["profiles"] });
    account = "active";
    assert.deepEqual(await ask("POST"), { answer: SERVED, calls: ["profiles"] }, "with a profile it is like everybody else");
    assert.deepEqual(await ask("POST"), { answer: SERVED, calls: [] });
  });

  it("is never remembered as active: without a profile it is read every time", async () => {
    account = null; await ask("GET");
    for (let i = 0; i < 3; i += 1) assert.deepEqual((await ask("GET")).calls, ["profiles"]);
  });
});

describe("what is done in somebody's name without a request of theirs", () => {
  it("asks about the deletion only for an account that is not active", async () => {
    for (const [state, status, started, cost] of [["active", "executing", false, 0], [null, "executing", false, 0], [undefined, "executing", false, 0], ["deactivated", "executing", true, 1], ["deactivated", "failed", true, 1], ["deleted", "executing", true, 1], ["deactivated", "pending", false, 1], ["deactivated", null, false, 1]] as const) {
      calls = []; claim = request(status);
      assert.deepEqual([await erasureStarted(client, USER, state), calls.length], [started, cost], `${state} ${status}`);
    }
    claim = () => ({ data: null, error: { message: "synthetic outage" } });
    assert.equal(await erasureStarted(client, USER, "deactivated"), true, "not knowing is a reason to wait");
  });

  it("saves only for an account that is there", async () => {
    for (const [state, status, may] of [["active", "executing", true], ["deactivated", "pending", true], ["deactivated", "executing", false], ["deactivated", "failed", false], [null, null, false]] as const) {
      account = state; claim = request(status); assert.equal(await mayStillSaveFor(client, USER), may, `${state} ${status}`);
    }
    account = "deactivated"; claim = () => ({ data: null, error: { message: "synthetic outage" } }); assert.equal(await mayStillSaveFor(client, USER), false);
    for (const profile of [async () => ({ data: { account_status: "active" }, error: { message: "synthetic outage" } }), async () => { throw new Error("synthetic outage"); }]) {
      const q: any = { select: () => q, eq: () => q, maybeSingle: profile };
      assert.equal(await mayStillSaveFor({ from: () => q } as any, USER), false);
    }
  });

  it("opening the chat of a circle does not create one for an owner whose deletion has started", async () => {
    // Such a chat is a record that stops the deletion (erasureHolds.ts, circle_chat), and anybody in the circle can open it.
    const world = (state: string, status: string | null) => makeFakeClient({
      profiles: [{ id: USER, handle: "ann", name: "Ann", account_status: state }, { id: OTHER, handle: "ben", name: "Ben", account_status: "active" }],
      circle_memberships: [{ user_id: USER, other_id: OTHER }], user_deletion_requests: status ? [{ user_id: USER, status }] : [],
      message_threads: [], message_thread_members: [], blocks: [], feature_flags: [], profile_privacy_settings: [],
    });
    const quiet = mock.method(console, "error", () => {});
    try {
      for (const [state, status, made] of [["active", null, 1], ["deactivated", "pending", 1], ["deactivated", "executing", 0], ["deactivated", "failed", 0], ["deleted", "failed", 0]] as const) {
        const one = world(state, status), two = world(state, status);
        const opened = [await chatFromLib(USER, one as any, OTHER), await chatFromService(two as any, USER, OTHER).catch(() => null)];
        assert.deepEqual([one._store.message_threads.length, two._store.message_threads.length, opened.map(Boolean)], [made, made, [made === 1, made === 1]], `${state} ${status}`);
      }
    } finally { quiet.mock.restore(); }
  });
});

describe("the question itself", () => {
  it("never comes up for an active account, for reading, or without a request", () => {
    for (const method of [...WRITES, ...READS, undefined]) assert.equal(asksAboutErasure({ method, originalUrl: MESSAGE }, "active"), false);
    for (const method of [...READS, "get", "head"]) assert.equal(asksAboutErasure({ method, originalUrl: MESSAGE }, "deactivated"), false);
    assert.equal(asksAboutErasure(undefined, "deactivated"), false);
    for (const method of [...WRITES, "post", undefined]) assert.equal(asksAboutErasure({ method, originalUrl: MESSAGE }, "deactivated"), true);
  });

  it("takes only a clear answer for a no", async () => {
    const read = (reply: unknown) => { claim = async () => reply as Answer; return readErasureClaim(client, USER); };
    assert.deepEqual([await read({ data: { status: "executing" }, error: null }), await read({ data: { status: "failed" }, error: null })], ["claimed", "claimed"]);
    for (const status of ["pending", "cancelled", "completed", "executed"]) assert.equal(await read({ data: { status }, error: null }), "free", status);
    assert.equal(await read({ data: null, error: null }), "free");
    for (const reply of [{ error: null }, { data: {}, error: null }, { data: { status: null }, error: null }, { data: null, error: {} }, { data: { status: "pending" }, error: { code: "x" } }, null]) assert.equal(await read(reply), "unread", JSON.stringify(reply));
  });
});
