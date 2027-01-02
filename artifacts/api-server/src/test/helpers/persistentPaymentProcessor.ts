/**
 * The synthetic card processor, kept on disk. Not a test file.
 *
 * FakePaymentProvider is deterministic: the same calls in the same order give
 * the same answers. So its records are the calls themselves. Every one, reads
 * and controls included, is appended to a journal and synced before anybody is
 * told the answer. `restart()` throws the running provider away and builds the
 * next one from that file alone, checking each recorded answer on the way.
 *
 * It belongs to no worker: a worker that dies takes nothing with it, and what
 * was captured is counted from the file, never from what a worker reports.
 */
import assert from "node:assert/strict";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

import { createFakePaymentProvider, type FakePaymentProvider } from "../../services/payments/FakePaymentProvider.ts";

export interface ProcessorCall {
  readonly n: number;
  /** `capturePaymentIntent`, or a control as `control.webhooks.deliver`. */
  readonly call: string;
  readonly args: readonly any[];
  readonly answer: any;
  /** The processor's own clock before and after. It moves only when its records change. */
  readonly clock: readonly [number, number];
}
/** One request to take money, as the processor received it. */
export interface CaptureAttempt { readonly n: number; readonly key: string; readonly intent: string; readonly outcome: string; readonly effect: boolean }

/** A call that left an optional argument out is repeated without it: in a file it would come back as null. */
const given = (args: readonly unknown[]): readonly unknown[] => args.length > 0 && args[args.length - 1] === undefined ? given(args.slice(0, -1)) : args;
const plain = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

export function persistentPaymentProcessor(path: string) {
  let live!: FakePaymentProvider;
  let count = 0;
  let pending = 0;
  const file = openSync(path, "a+");
  const journal = (): ProcessorCall[] => readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const target = (provider: FakePaymentProvider, call: string) => {
    const names = call.split("."), own = names.pop()!;
    return { own, on: names.reduce((o: any, name) => o[name], provider) };
  };
  const record = (call: string, args: readonly unknown[], before: number, after: number, answer: unknown) => {
    writeSync(file, JSON.stringify({ n: ++count, call, args: plain(given(args)), answer: plain(answer), clock: [before, after] }) + "\n");
    fsyncSync(file);
  };
  /** One call against the running provider. The fake never waits inside an operation, so its effect is complete when the call returns. */
  const invoke = (call: string, args: readonly unknown[]): unknown => {
    const { on, own } = target(live, call), before = live.control.nowMs();
    const answer = on[own](...args), after = live.control.nowMs();
    if (!(answer instanceof Promise)) {
      assert.equal(pending, 0, `${call}: an operation has not been recorded yet`);
      record(call, args, before, after, answer);
      return answer;
    }
    pending++;
    return answer.then((value) => { pending--; record(call, args, before, after, value); return value; });
  };
  /** Build the provider again from the file. Anything it cannot repeat exactly stops here. */
  const restart = async (): Promise<number> => {
    assert.equal(pending, 0, "an operation is still running");
    live = createFakePaymentProvider();
    const calls = journal();
    for (const [i, c] of calls.entries()) {
      assert.equal(c.n, i + 1, "the journal is complete and in order");
      const { on, own } = target(live, c.call), before = live.control.nowMs();
      const answer = plain(await on[own](...c.args));
      assert.deepEqual({ answer, clock: [before, live.control.nowMs()] }, { answer: c.answer, clock: c.clock }, `call ${c.n} (${c.call}) repeats its recorded answer`);
    }
    count = calls.length;
    return count;
  };
  /** The provider's own shape. Each function found on it is a recorded call; reading a plain value is not. */
  const facade = (names: readonly string[]): any => new Proxy({}, {
    get: (_none, key) => {
      if (typeof key !== "string" || key === "then") return undefined;
      const call = [...names, key].join("."), { on, own } = target(live, call), value = on[own];
      if (typeof value === "function") return (...args: unknown[]) => (call === "control.nowMs" ? live.control.nowMs() : invoke(call, args));
      return value !== null && typeof value === "object" && (call === "control" || names[0] === "control") ? facade([...names, key]) : value;
    },
  });
  const attempts = (instruction: string): CaptureAttempt[] => journal()
    .filter((c) => c.call === "capturePaymentIntent" && String(c.args[0]?.idempotencyKey).endsWith(instruction))
    .map((c) => ({ n: c.n, key: c.args[0].idempotencyKey, intent: c.args[0].intent.intentRef, effect: c.clock[1] !== c.clock[0],
      outcome: c.answer.status === "ok" ? `ok:${c.answer.value.state}` : `${c.answer.status}:${c.answer.reason ?? ""}` }));

  live = createFakePaymentProvider();
  return {
    path, provider: facade([]) as FakePaymentProvider, restart, journal, attempts,
    /** How many calls are on file: a moment two events can be compared by. */
    now: () => count,
    close: () => closeSync(file),
  };
}
export type PersistentPaymentProcessor = ReturnType<typeof persistentPaymentProcessor>;
