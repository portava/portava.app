/**
 * financeCommands.test.ts: settle-dispute, write-off-debt, write-off-fare-loss, repeat-refund and give-up-refund (src/scripts) as a Finance operator
 * runs them, against a stand-in API that records what it was asked. What the API does with it is
 * test/disputeReconciliation.test.ts and test/db/rabDisputeReconciliation.db.test.ts.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

type Json = Record<string, any>;
const ID = "3f0c6c6e-1111-4222-8333-444455556666", PAYMENT = "7a1b2c3d-1111-4222-8333-444455556666", TOKEN = "fixture-operator-token", WHY = "Reported twice. Case 130";
const script = (name: string) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

describe("the Finance commands", () => {
  let server: Server, base: string, asked: Json[], answer: { status: number; body: unknown };
  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d; }).on("end", () => {
        asked.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
        res.writeHead(answer.status, { "content-type": "application/json", ...(answer.status === 302 ? { location: `${base}/elsewhere` } : {}) }).end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((up) => { server.listen(0, "127.0.0.1", () => up()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(() => { server.close(); });
  beforeEach(() => { asked = []; });
  const run = (name: string, args: string[], env: Json = {}) => new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile(process.execPath, [script(name), ...args], { env: { PATH: process.env["PATH"], RAB_API_URL: base, RAB_ADMIN_TOKEN: TOKEN, ...env } }, (e, out, err) => {
      assert.ok(!(out + err).includes(TOKEN), "the token is never printed");
      done({ code: e ? Number((e as Json)["code"]) : 0, out, err });
    });
  });
  const settled = (over: Json = {}) => ({ status: 200, body: { paymentId: ID, disputeRef: "dp_1", outcome: "lost", state: "reversed", decisionId: "d1", feeGivenUpMinor: 0, writeOffTakenBackMinor: 0, ...over } });

  it("settle-dispute sends the reason and nothing about the outcome, and prints the decision", async () => {
    answer = settled();
    const r = await run("settle-dispute", [ID, "dp_1", "--reason", WHY]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(r.out), answer.body);
    assert.deepEqual(asked, [{ method: "POST", url: `/api/admin/rent-a-buddy/payments/${ID}/disputes/dp_1/settle`, auth: `Bearer ${TOKEN}`, body: { reason: WHY } }]);
  });

  it("settle-dispute names the fee to give up, and sends it only when the operator accepts that amount", async () => {
    answer = { status: 409, body: { error: "fee_given_up", message: "Run this again naming that exact amount.", feeGivenUpMinor: 800, currency: "USD" } };
    const no = await run("settle-dispute", [ID, "dp_1", "--reason", WHY]);
    assert.equal(no.code, 1);
    assert.match(no.err, /HTTP 409, fee_given_up.* feeGivenUpMinor=800/);
    answer = settled({ outcome: "won", state: "succeeded", feeGivenUpMinor: 800 });
    assert.equal((await run("settle-dispute", [ID, "dp_1", "--accept-fee-loss", "800", "--reason", WHY])).code, 0);
    assert.deepEqual(asked.map((a) => a["body"]), [{ reason: WHY }, { reason: WHY, acceptFeeLossMinor: 800 }]);
  });

  it("settle-dispute does not call a dispute settled that the provider has not closed, or that is not the one asked about", async () => {
    answer = settled({ outcome: "under_review", state: "disputed", decisionId: null });
    const open = await run("settle-dispute", [ID, "dp_1", "--reason", WHY]);
    assert.deepEqual([open.code, /has not closed/.test(open.err)], [1, true]);
    answer = settled({ disputeRef: "dp_2" });
    const other = await run("settle-dispute", [ID, "dp_1", "--reason", WHY]);
    assert.deepEqual([other.code, other.out], [1, ""]);
  });

  it("write-off-debt only looks, unless an amount and the debt that was shown are both given", async () => {
    const debt = { debtMinor: 3600, journalDebtMinor: 3600, writtenOffMinor: 0, unusedWriteOffMinor: 0, charges: [{ paymentId: PAYMENT, shortMinor: 3600 }] };
    answer = { status: 200, body: { partyId: ID, currency: "USD", ...debt } };
    const looked = await run("write-off-debt", [ID, "USD"]);
    assert.deepEqual([looked.code, JSON.parse(looked.out)], [0, { partyId: ID, currency: "USD", ...debt }]);
    answer = { status: 200, body: { partyId: ID, currency: "USD", ...debt, debtMinor: 0, writtenOffMinor: 3600, decisionId: "d1", writtenOffNowMinor: 3600 } };
    assert.equal((await run("write-off-debt", [ID, "USD", "--payment", PAYMENT, "--amount", "3600", "--seen", "3600", "--reason", WHY])).code, 0);
    answer = { status: 200, body: { partyId: ID, currency: "USD", ...debt, takenBackMinor: 3600 } };
    assert.equal((await run("write-off-debt", [ID, "USD", "--take-back", "3600", "--reason", WHY])).code, 0);
    assert.deepEqual(asked.map((a) => [a["method"], a["url"], a["body"]]), [
      ["GET", `/api/admin/rent-a-buddy/debts/${ID}/USD`, null],
      ["POST", `/api/admin/rent-a-buddy/debts/${ID}/USD/write-off`, { paymentId: PAYMENT, amountMinor: 3600, seenMinor: 3600, reason: WHY }],
      ["POST", `/api/admin/rent-a-buddy/debts/${ID}/USD/write-off`, { takeBack: true, seenMinor: 3600, reason: WHY }]]);
    answer = { status: 409, body: { error: "debt_changed", message: "Look at it again.", debtMinor: 1200 } };
    const changed = await run("write-off-debt", [ID, "USD", "--payment", PAYMENT, "--amount", "3600", "--seen", "3600", "--reason", WHY]);
    assert.deepEqual([changed.code, / debtMinor=1200/.test(changed.err)], [1, true], "the debt as it is now");
  });

  it("write-off-fare-loss names the fare, the dispute and the amount", async () => {
    answer = { status: 200, body: { fareId: ID, disputeRef: "dp_1", decisionId: "d1", writtenOffNowMinor: 60, currency: "USD", replayed: false } };
    const r = await run("write-off-fare-loss", [ID, "dp_1", "--amount", "60", "--reason", WHY]);
    assert.deepEqual([r.code, JSON.parse(r.out)], [0, answer.body]);
    assert.deepEqual(asked.map((a) => [a["url"], a["body"]]), [[`/api/admin/trail-fares/${ID}/disputes/dp_1/write-off`, { amountMinor: 60, reason: WHY }]]);
  });

  it("an answer about something else, or for another amount, is never a success", async () => {
    const fare = { fareId: ID, disputeRef: "dp_1", decisionId: "d1", writtenOffNowMinor: 60, currency: "USD", replayed: false };
    for (const over of [{ fareId: PAYMENT }, { disputeRef: "dp_2" }, { decisionId: null }, { writtenOffNowMinor: 59 }]) {
      answer = { status: 200, body: { ...fare, ...over } };
      const r = await run("write-off-fare-loss", [ID, "dp_1", "--amount", "60", "--reason", WHY]);
      assert.deepEqual([r.code, r.out, /No confirmation/.test(r.err)], [1, "", true], JSON.stringify(over));
    }
    const debt = { partyId: ID, currency: "USD", debtMinor: 0, journalDebtMinor: 0, writtenOffMinor: 60, unusedWriteOffMinor: 0, charges: [], decisionId: "d1", writtenOffNowMinor: 60 };
    for (const over of [{ partyId: PAYMENT }, { currency: "EUR" }, { decisionId: undefined }, { writtenOffNowMinor: 0 }, { debtMinor: "0" }]) {
      answer = { status: 200, body: { ...debt, ...over } };
      const r = await run("write-off-debt", [ID, "USD", "--payment", PAYMENT, "--amount", "60", "--seen", "60", "--reason", WHY]);
      assert.deepEqual([r.code, r.out], [1, ""], JSON.stringify(over));
    }
    answer = { status: 200, body: { ...debt, takenBackMinor: 0 } };
    assert.equal((await run("write-off-debt", [ID, "USD", "--take-back", "60", "--reason", WHY])).code, 1);
  });

  it("repeat-refund and give-up-refund name one refund, and print what was recorded", async () => {
    const sent = { refundId: PAYMENT, state: "pending", amount: { amountMinor: 1100, currency: "USD" } }, given = { refundId: ID, decisionId: "d1", state: "succeeded", releasedMinor: 1100, paidOutsideMinor: 400, currency: "USD", replayed: false };
    answer = { status: 200, body: sent };
    const again = await run("repeat-refund", [ID]);
    assert.deepEqual([again.code, JSON.parse(again.out)], [0, sent]);
    answer = { status: 200, body: given };
    const up = await run("give-up-refund", [ID.toUpperCase(), "--owed", "1100", "--paid-outside", "400", "--reason", WHY]);
    assert.deepEqual([up.code, JSON.parse(up.out)], [0, given], up.err);
    answer = { status: 200, body: { ...given, releasedMinor: 0, paidOutsideMinor: 0 } };
    assert.equal((await run("give-up-refund", [ID, "--owed", "0", "--paid-outside", "0", "--reason", WHY])).code, 0, "nothing is owed for it any more");
    assert.deepEqual(asked.map((a) => [a["method"], a["url"].toLowerCase(), a["body"]]), [["POST", `/api/admin/rent-a-buddy/refunds/${ID}/repeat`, {}],
      ["POST", `/api/admin/rent-a-buddy/refunds/${ID}/give-up`, { amountMinor: 1100, paidOutsideMinor: 400, reason: WHY }], ["POST", `/api/admin/rent-a-buddy/refunds/${ID}/give-up`, { amountMinor: 0, paidOutsideMinor: 0, reason: WHY }]]);
    for (const [name, args, body] of [["repeat-refund", [ID], { ...sent, state: "failed" }], ["repeat-refund", [ID], { state: "pending" }],
      ...[{ refundId: PAYMENT }, { decisionId: null }, { paidOutsideMinor: 0 }, { paidOutsideMinor: undefined }].map((over) => ["give-up-refund", [ID, "--owed", "1100", "--paid-outside", "400", "--reason", WHY], { ...given, ...over }])] as Array<[string, string[], Json]>) {
      answer = { status: 200, body };
      const r = await run(name, args);
      assert.deepEqual([r.code, r.out], [1, ""], `${name} ${JSON.stringify(body)}`);
    }
  });

  it("a refund that was given up and is owed again: the same command says so and fails, and --after names the decision on record", async () => {
    const decision = PAYMENT, given = { refundId: ID, decisionId: decision, state: "failed", releasedMinor: 1100, paidOutsideMinor: 0, currency: "USD", replayed: true, owedAgainMinor: 1100 };
    const args = [ID, "--owed", "1100", "--paid-outside", "0", "--reason", WHY];
    answer = { status: 200, body: given };
    const same = await run("give-up-refund", args);
    assert.deepEqual([same.code, JSON.parse(same.out), same.err.includes(`--after ${decision}`)], [1, given, true], same.err);
    answer = { status: 200, body: { ...given, decisionId: ID, replayed: false, owedAgainMinor: undefined } };
    assert.equal((await run("give-up-refund", [...args, "--after", decision])).code, 0);
    assert.deepEqual(asked.map((a) => a["body"]["afterDecisionId"]), [undefined, decision]);
  });

  it("wrong arguments or settings ask nothing and exit 2", async () => {
    answer = settled();
    const bad: Array<[string, string[], Json?]> = [
      ["settle-dispute", []], ["settle-dispute", [ID, "dp_1"]], ["settle-dispute", ["not-a-uuid", "dp_1", "--reason", WHY]], ["settle-dispute", [ID, "dp/../x", "--reason", WHY]],
      ["settle-dispute", [ID, "dp_1", "--reason", "why"]], ["settle-dispute", [ID, "dp_1", "--reason", WHY, "--outcome", "won"]], ["settle-dispute", [ID, "dp_1", "--reason", WHY, "--reason", WHY]],
      ["settle-dispute", [ID, "dp_1", "--reason", WHY, "--accept-fee-loss", "-1"]], ["settle-dispute", [ID, "dp_1", "extra", "--reason", WHY]],
      ["repeat-refund", []], ["repeat-refund", [ID, "--reason", WHY]], ["repeat-refund", [ID, ID]], ["give-up-refund", [ID]], ["give-up-refund", [ID, "--owed", "1100"]], ["give-up-refund", [ID, "--owed", "11.00", "--paid-outside", "0", "--reason", WHY]],
      ["give-up-refund", [ID, "--owed", "1100", "--reason", WHY]], ["give-up-refund", [ID, "--paid-outside", "0", "--reason", WHY]], ["give-up-refund", [ID, "--owed", "1100", "--paid-outside", "1101", "--reason", WHY]],
      ["give-up-refund", [ID, "--owed", "1100", "--paid-outside", "0", "--reason", WHY, "--after", "the last one"]],
      ["write-off-debt", [ID, "usd"]], ["write-off-debt", [ID, "USD", "--amount", "3600", "--reason", WHY]], ["write-off-debt", [ID, "USD", "--amount", "3600", "--seen", "3600", "--reason", WHY]],
      ["write-off-debt", [ID, "USD", "--payment", "not-a-uuid", "--amount", "3600", "--seen", "3600", "--reason", WHY]], ["write-off-debt", [ID, "USD", "--amount", "36.00", "--seen", "3600", "--reason", WHY]],
      ["write-off-debt", [ID, "USD", "--amount", "1", "--seen", "1", "--take-back", "1", "--reason", WHY]], ["write-off-fare-loss", [ID, "dp_1", "--reason", WHY]], ["write-off-fare-loss", [ID, "dp_1", "--amount", "60"]],
      ["settle-dispute", [ID, "dp_1", "--reason", WHY], { RAB_ADMIN_TOKEN: " " }], ["settle-dispute", [ID, "dp_1", "--reason", WHY], { RAB_API_URL: "http://example.com/api" }],
      ["settle-dispute", [ID, "dp_1", "--reason", WHY], { RAB_API_URL: "https://user:secret@example.com/api" }], ["settle-dispute", [ID, "dp_1", "--reason", WHY], { RAB_API_URL: "" }],
    ];
    const results = await Promise.all(bad.map(([name, args, env]) => run(name, args, env)));
    assert.deepEqual(results.map((r) => [r.code, r.out]), bad.map(() => [2, ""]));
    assert.deepEqual(asked, []);
  });

  it("an answer that cannot be read, a redirect and no answer are never a success", async () => {
    for (const a of [{ status: 200, body: "not json" }, { status: 302, body: {} }, { status: 500, body: "broken" }]) {
      answer = a;
      const r = await run("write-off-debt", [ID, "USD"]);
      assert.deepEqual([r.code, r.out], [1, ""], JSON.stringify(a));
    }
    assert.equal(asked.length, 3, "the redirect was not followed");
    const gone = await run("write-off-debt", [ID, "USD"], { RAB_API_URL: "http://127.0.0.1:9/api" });
    assert.deepEqual([gone.code, /No confirmation/.test(gone.err)], [1, true]);
  });
});
