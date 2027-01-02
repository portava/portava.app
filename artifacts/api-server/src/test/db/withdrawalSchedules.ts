/**
 * Every way a payer can take a Trail payment back, and the orders in which a
 * capture can meet them. Not a test file: trailWithdrawalFence.db.test.ts runs it.
 *
 * A schedule is a list of steps. A capture leaves its worker and is held at a
 * chosen point; other sessions act meanwhile; then it is let go, or its worker
 * dies. The steps are data, so a failing schedule can be saved and run again.
 */
import assert from "node:assert/strict";
import fc from "fast-check";

import { WorkerGone, type Release, type World } from "./paidChangeWorld.ts";
import type { PersistentPaymentProcessor } from "../helpers/persistentPaymentProcessor.ts";

type Booking = Awaited<ReturnType<Awaited<ReturnType<World["day"]>>["offer"]>>;
type Worker = Awaited<ReturnType<World["worker"]>>;

/** The fare's own withdrawal, the review's two payment decisions, and taking the whole review back. */
export const DOORS = ["fare withdraw", "withdraw_payment", "decline_payment", "withdraw"] as const;
export type Door = typeof DOORS[number];
/** A worker from before 4385, as this revision can imitate one: it does not say what it claims for, and a withdrawal leaves the hold; PAID_CHANGE_OLDER_WORKER names a real one. */
export const UNNAMED = { PAID_CHANGE_CLAIMS_UNNAMED: "1" };

/** `validFor`: the carrier's confirmation runs out after so many seconds, and the time to pay with it. */
type On = { trip?: string; hour?: number; limit?: number; validFor?: number };
/** One payment Ben approved and gave permission for: USD 12.00, on a trip of its own unless one is given. Nothing is held yet. */
export async function approvedPayment(w: World, by: Worker, title: string, on: On = {}) {
  const trip = on.trip ?? await w.newTrip();
  const day = await w.day(title, { currency: "USD", hour: on.hour ?? 1, budget: 5000, crew: ["ana", "ben"], trip });
  const booking = await day.offer({ shares: { ben: 1200 } });
  await booking.share({ ben: on.limit ?? 1200 }); await booking.agree();
  booking.confirm(title.toLowerCase().replaceAll(" ", "-"), on.validFor ? { valid_until: Math.floor(Date.now() / 1000) + on.validFor } : {});
  return { ...payment(w, booking, await w.authorize(by, booking, "ben"), trip), day };
}
/** The same, and the processor holds the money. */
export async function heldPayment(w: World, by: Worker, title: string, on: On = {}) {
  const p = await approvedPayment(w, by, title, on);
  assert.deepEqual(await p.act("place_hold", by), { state: "held" });
  return p;
}
/** What a payer reads when a withdrawal is refused because the capture may still land. */
export const BEING_TAKEN = /^This payment is already being taken\./;
/** The same once it was taken, with 4395: money that was charged is refunded, never withdrawn. */
export const CHARGED = /^This payment was already charged, so it can't be withdrawn\./;

export function payment(w: World, booking: Booking, instruction: string, trip: string) {
  const base = `/trips/${trip}/plan/whole-trails/${booking.request}`;
  const act = (action: string, by: Worker) => by.call("decide", booking.scope("ben"), { action, instruction });
  /** What Ben is told when he asks through `door`, by the real route in that worker's own session. */
  const ask = async (door: Door, by: Worker, terms: { version: string; quote: string } = booking): Promise<{ confirmed: boolean; status: number; body: any }> => {
    let path = `${base}/fare-payments`, body: Record<string, unknown> = { action: "withdraw", instruction };
    if (door !== "fare withdraw") {
      const mine = await booking.read("ben");
      path = `${base}/responses`;
      body = { action: door, version: terms.version, expected: mine.revision, ...(door === "withdraw" ? {} : { quote: terms.quote, generation: mine.generation }) };
    }
    const r = await by.call("http", w.id.ben, "POST", path, body);
    return { ...r, confirmed: r.status === 200 && r.body?.withdrawn !== false && !r.body?.error };
  };
  return {
    trip, booking, instruction, act, ask,
    /** Ben's own payment history. */
    row: async (by: Worker) => (await by.call("history", w.id.ben, trip)).find((r: { id: string }) => r.id === instruction),
    /** What this database has on record about the processor's answer, without asking the processor. */
    recorded: async () => (await w.all<{ captured: boolean; canceled: boolean }>(
      "SELECT coalesce(bool_or(captured>0),false) AS captured, coalesce(bool_or(state='canceled'),false) AS canceled FROM public.trail_fare_observations WHERE instruction=$1", [instruction]))[0]!,
    marked: () => w.one<boolean>("SELECT capture_claimed_at IS NOT NULL FROM public.trail_fare_instructions WHERE id=$1", [instruction]),
    pending: () => w.one<boolean>("SELECT public.trail_fare_capture_pending($1,$2,$3,$4)", [w.id.ben, trip, booking.request, instruction]),
    /** The carrier lets the booking go, and the payment is canceled at the processor if it still can be. */
    release: (by: Worker) => { booking.cancel("released"); return act("request_void", by); },
    journal: async () => (await w.receipts(instruction)).journal,
  };
}
export type Payment = ReturnType<typeof payment>;

export type Step =
  | { do: "capture"; held: "before the claim" | "before the processor" }
  | { do: "finish"; how: Release }
  | { do: "withdraw"; door: Door }
  /** The carrier lets the booking go and Ben asks for his money's release. `reaches`: the processor hears of it. */
  | { do: "release"; reaches: boolean }
  /** Everybody states their limits again, or the fares are quoted again, and then everybody approves again. */
  | { do: "change"; what: "limits" | "quote" }
  | { do: "look" } | { do: "restart" }
  /** 4395: the payer or an operator asks to cancel. The asking worker may die before or after the processor hears of it. */
  | { do: "cancel"; by: "the payer" | "an operator"; lost: "no" | "before" | "after" }
  /** 4395: everything whose permission ended is tried again, by one worker or by two at once. */
  | { do: "sweep"; workers: 1 | 2 }
  | { do: "deliver"; duplicates: number; reverse: boolean };
/** `older`: the capturing worker does not say what it claims for. */
export interface Schedule { readonly older: boolean; readonly steps: readonly Step[] }

const of = <T extends Step>(shape: { [K in keyof T]: fc.Arbitrary<T[K]> }) => fc.record(shape) as unknown as fc.Arbitrary<Step>;
const inTheAir: Step = { do: "capture", held: "before the processor" };
const withdrawal = of<Step & { do: "withdraw" }>({ do: fc.constant("withdraw"), door: fc.constantFrom(...DOORS) });
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: of<Step & { do: "capture" }>({ do: fc.constant("capture"), held: fc.constantFrom("before the processor", "before the claim") }) },
  { weight: 4, arbitrary: withdrawal },
  { weight: 2, arbitrary: of<Step & { do: "finish" }>({ do: fc.constant("finish"), how: fc.constantFrom("answer", "never sent", "reply lost") }) },
  { weight: 2, arbitrary: of<Step & { do: "deliver" }>({ do: fc.constant("deliver"), duplicates: fc.nat({ max: 2 }), reverse: fc.boolean() }) },
  { weight: 2, arbitrary: of<Step & { do: "release" }>({ do: fc.constant("release"), reaches: fc.boolean() }) },
  { weight: 1, arbitrary: of<Step & { do: "change" }>({ do: fc.constant("change"), what: fc.constantFrom("limits", "quote") }) },
  { weight: 1, arbitrary: of<Step & { do: "look" }>({ do: fc.constant("look") }) },
  { weight: 1, arbitrary: of<Step & { do: "restart" }>({ do: fc.constant("restart") }) },
);
/** Most have a withdrawal after a capture has left, with anything around and between. The rest are any steps at all. */
export const schedules: fc.Arbitrary<Schedule> = fc.record({
  older: fc.boolean(),
  steps: fc.oneof(
    { weight: 3, arbitrary: fc.tuple(fc.array(step, { maxLength: 1 }), fc.array(step, { maxLength: 2 }), withdrawal, fc.array(step, { maxLength: 4 }))
      .map(([first, between, asked, then]) => [...first, inTheAir, ...between, asked, ...then]) },
    { weight: 1, arbitrary: fc.array(step, { minLength: 1, maxLength: 7 }) },
  ),
});

const cancel = of<Step & { do: "cancel" }>({ do: fc.constant("cancel"), by: fc.constantFrom("the payer", "an operator"), lost: fc.constantFrom("no", "no", "before", "after") });
const sweep = of<Step & { do: "sweep" }>({ do: fc.constant("sweep"), workers: fc.constantFrom(1, 2) });
const withCancel: fc.Arbitrary<Step> = fc.oneof({ weight: 5, arbitrary: step }, { weight: 3, arbitrary: cancel }, { weight: 2, arbitrary: sweep });
/** The same orders with a cancellation among them, most of them while a capture is on its way. Kept apart: `schedules` and its saved counterexample stay as they are. */
export const cancellations: fc.Arbitrary<Schedule> = fc.record({
  older: fc.boolean(),
  steps: fc.oneof(
    { weight: 3, arbitrary: fc.tuple(fc.array(withCancel, { maxLength: 1 }), fc.array(withCancel, { maxLength: 1 }), cancel, fc.array(withCancel, { maxLength: 4 }))
      .map(([first, between, asked, then]) => [...first, inTheAir, ...between, asked, ...then]) },
    // The asking worker is gone before the processor heard of it, so that only a sweep or another request can end it.
    { weight: 2, arbitrary: fc.tuple(fc.constantFrom<Step>(inTheAir, { do: "look" }), fc.constantFrom("the payer" as const, "an operator" as const), fc.array(withCancel, { maxLength: 1 }), sweep, fc.array(withCancel, { maxLength: 2 }))
      .map(([first, by, between, swept, then]): Step[] => [first, { do: "cancel", by, lost: "before" }, ...between, swept, ...then]) },
    { weight: 1, arbitrary: fc.array(withCancel, { minLength: 1, maxLength: 7 }) },
  ),
});

/** Runs schedules on one world. Workers are kept between runs and replaced when one dies. */
export function scheduleRunner(w: World, processor: PersistentPaymentProcessor, opts: { fenced: boolean; settledBy?: "the payer" }) {
  const seats = new Map<string, Worker>();
  const seat = async (name: "capturing" | "capturing, older" | "other") => {
    const now = seats.get(name);
    if (now && now.child.exitCode === null && now.child.signalCode === null) return now;
    const next = name !== "capturing, older" ? await w.worker(undefined, opts.fenced ? {} : UNNAMED)
      : process.env["PAID_CHANGE_OLDER_WORKER"] ? await w.worker(process.env["PAID_CHANGE_OLDER_WORKER"]) : await w.worker(undefined, UNNAMED);
    seats.set(name, next);
    return next;
  };
  let runs = 0;
  let repaired: boolean | undefined;
  /** Whether this database refuses to call a charged payment withdrawn. 4385 alone does not. */
  const refusesCharged = async () => repaired ??= !!await w.one("SELECT to_regprocedure('public.trail_fare_due_credits(integer)') IS NOT NULL");

  /** Throws with the whole story when the rule is broken. */
  return async function run(schedule: Schedule): Promise<string[]> {
    const log: string[] = [], told: Array<{ by: string; at: number; capturedOnRecord: boolean }> = [];
    const capturing = schedule.older ? "capturing, older" : "capturing";
    const p = await heldPayment(w, await seat("other"), `Run ${++runs}`);
    const effects = () => processor.attempts(p.instruction).filter((a) => a.effect);
    let flying: { slow: Promise<unknown>; release: (how?: Release) => void } | null = null;
    let terms: Pick<Booking, "read" | "version" | "quote" | "requote" | "share" | "agree"> = p.booking;
    /**
     * A capture was claimed and nothing on record says how it ended. Worked out here, from what this schedule did and
     * from the recorded outcomes, so that the database's own answer (`pending`) is compared with something else.
     */
    let claimed = false;
    const unresolved = async () => {
      const { captured, canceled } = await p.recorded(), open = claimed && !captured && !canceled;
      if (opts.fenced) assert.equal(await p.pending(), open, `the database says otherwise\n${JSON.stringify(schedule)}\n${log.join("\n")}`);
      return open;
    };
    const say = (line: string) => log.push(line);
    const land = async (how: Release) => {
      if (!flying) return;
      const { slow, release } = flying; flying = null;
      release(how);
      say(`capture ${how}: ${JSON.stringify(await slow.catch((e) => { if (e instanceof WorkerGone && how !== "answer") return "worker gone"; throw e; }))}`);
    };
    /** Ben is told his payment is withdrawn. Nothing but a capture already on record may make that false later. */
    const confirmed = async (by: string) => { told.push({ by, at: log.length, capturedOnRecord: (await p.recorded()).captured }); };

    for (const step of schedule.steps) {
      const other = await seat("other");
      if (step.do === "capture" && flying) say(`second worker captures: ${JSON.stringify(await p.act("capture", other))}`);
      else if (step.do === "capture") {
        const held = w.stall(step.held === "before the claim" ? "getPaymentIntent" : "capturePaymentIntent"), slow = p.act("capture", await seat(capturing));
        slow.catch(() => {});
        const reached = await Promise.race([held.arrived.then(() => true), slow.then(() => false)]);
        if (reached) flying = { slow, release: held.release }; else held.cancel();
        if (reached && step.held === "before the processor") claimed = true;
        say(`capture ${reached ? `held ${step.held}` : `answered ${JSON.stringify(await slow)}`}`);
      } else if (step.do === "finish") await land(step.how);
      else if (step.do === "withdraw") {
        const pending = await unresolved(), charged = (await p.recorded()).captured && await refusesCharged(), r = await p.ask(step.door, other, terms);
        assert.ok(r.status < 500, `${step.door}: ${r.status} ${JSON.stringify(r.body)}\n${log.join("\n")}`);
        say(`${step.door}: ${r.status} ${r.confirmed ? "confirmed" : "not confirmed"}`);
        if (r.confirmed) await confirmed(step.door);
        if (opts.fenced) {
          assert.ok(!(pending && r.confirmed), `${step.door} was confirmed over an unresolved capture\n${log.join("\n")}`);
          // The payment is the only reason to keep somebody from withdrawing it, and only while it is unresolved.
          const refusedForIt = r.body?.payment === "capture_started" || BEING_TAKEN.test(r.body?.message);
          if (step.door === "fare withdraw" && charged) assert.deepEqual([r.confirmed, CHARGED.test(r.body?.message)], [false, true], `charged, and ${JSON.stringify(r.body)}\n${log.join("\n")}`);
          else if (refusedForIt || (step.door === "fare withdraw" && !r.confirmed)) assert.ok(pending, `${step.door} was refused without an unresolved capture\n${log.join("\n")}`);
          if (pending) assert.ok(refusedForIt, `${step.door} does not say why: ${r.status} ${JSON.stringify(r.body)}\n${log.join("\n")}`);
        }
      } else if (step.do === "release" && step.reaches) say(`released by the carrier: ${JSON.stringify(await p.release(other))}`);
      else if (step.do === "release") {
        const takeBack = w.loseReply("cancelPaymentIntent", "before");
        const gone = await p.release(other).then(() => false, (e) => { if (e instanceof WorkerGone) return true; throw e; });
        assert.equal(takeBack(), !gone, "the worker dies if, and only if, it had a release to send");
        say(`released by the carrier${gone ? ", and the worker that asked is gone before the processor heard of it" : ": nothing left to send"}`);
      } else if (step.do === "change") {
        if (step.what === "quote") terms = await terms.requote();
        await terms.share({ ben: 1200 });
        // With 4395, fares whose payment has ended cannot be approved again. Other fares can.
        if ((await terms.read("ben")).payment_ended) { await assert.rejects(terms.agree(), /payment_ended/); say(`${step.what} changed, and the payment for these fares stays ended`); }
        else { await terms.agree(); say(`${step.what} changed, approved again`); }
      }
      else if (step.do === "look") {
        const r = await p.row(other);
        say(`history: ${r.state}${r.withdrawn ? ", withdrawn" : ""}${r.capture_pending ? ", capture pending" : ""}`);
        if (r.withdrawn || r.state === "canceled") await confirmed("history");
        if (opts.settledBy) {
          const { state, capturable } = (await w.standing(p.instruction))!;
          if (r.hold === "released") assert.deepEqual([state, capturable], ["canceled", 0], `called released\n${log.join("\n")}`);
          if (capturable) assert.ok(r.hold === "held" || r.hold === "releasing", `${r.hold}, and USD 12.00 is still held\n${log.join("\n")}`);
        }
      } else if (step.do === "cancel") {
        const open = await unresolved(), takeBack = step.lost === "no" ? () => false : w.loseReply("cancelPaymentIntent", step.lost), by = step.lost === "no" ? other : await w.worker();
        const asked = step.by === "the payer" ? p.act("request_cancel", by) : by.call("operator", w.id.admin, p.instruction, `RUN-${runs}`);
        const r = await asked.catch((e: unknown) => { if (e instanceof WorkerGone && step.lost !== "no") return null; throw e; });
        takeBack();
        say(`${step.by} asks to cancel, ${open ? "unresolved" : "nothing unresolved"}: ${r ? JSON.stringify(r) : "the cancellation's worker is gone"}`);
        if (r?.state === "canceled" || r?.state === "withdrawn") await confirmed(`${step.by}'s cancellation`);
        if (r && open) assert.ok(["canceled", "captured", "reconciling"].includes(r.state), `${JSON.stringify(r)}\n${log.join("\n")}`);
        if (step.lost !== "no" && by.child.exitCode === null && by.child.signalCode === null) await by.stop();
      } else if (step.do === "sweep") {
        await w.all("UPDATE public.trail_fare_instructions SET release_tried_at=NULL WHERE release_tried_at IS NOT NULL");
        const runs = await Promise.all((step.workers === 1 ? [other] : [other, await seat("capturing")]).map((by) => by.call("sweep")));
        say(`sweep: ${JSON.stringify(runs)}`);
        // Every hold whose permission has ended is now released, or was captured first.
        const row = await w.all<{ ended: boolean }>("SELECT withdrawn_at IS NOT NULL AS ended FROM public.trail_fare_instructions WHERE id=$1", [p.instruction]);
        if (row[0]!.ended) assert.equal((await w.standing(p.instruction))!.capturable, 0, `still held after a sweep\n${log.join("\n")}`);
      } else if (step.do === "restart") say(`processor restarted from ${await processor.restart()} recorded calls`);
      else {
        const waiting = processor.provider.control.webhooks.pending().map((e) => e.index);
        const answers = await w.deliver(other, { order: step.reverse ? waiting.reverse() : waiting, duplicates: step.duplicates });
        say(`webhooks: ${answers.map((a) => a["httpStatus"]).join(" ") || "none"}`);
      }
    }
    await land("answer");
    const other = await seat("other"), story = () => JSON.stringify(schedule) + "\n" + log.join("\n");

    const taken = effects(), broken = told.filter((t) => taken.length > 0 && !t.capturedOnRecord);
    assert.deepEqual(broken.map((t) => t.by), [], `confirmed as withdrawn, then captured:\n${story()}`);
    assert.ok(taken.length <= 1, `captured ${taken.length} times:\n${story()}`);
    if (!opts.fenced) return log;

    // Whatever happened, a fresh look can always settle it: capture again, or have the carrier let it go.
    if (await unresolved()) {
      // Where the processor still holds the money, looking settles nothing, and what the payer is offered is what he gets.
      // Anywhere else a look would settle it, so there the retry comes first.
      const seen = (await w.standing(p.instruction))?.state === "requires_capture" ? await p.row(other) : null;
      const again = await p.act("capture", other);
      say(`capture again: ${JSON.stringify(again)}`);
      if (seen) assert.equal(again?.state === "captured", seen.can_capture, `offered ${seen.can_capture}, ${seen.capture_blocked ?? "not blocked"}:\n${story()}`);
    }
    if (await unresolved() && opts.settledBy) say(`the payer asks to cancel at the end: ${JSON.stringify(await p.act("request_cancel", other))}`);
    if (opts.settledBy) assert.equal(await unresolved(), false, `the payer alone did not settle it:\n${story()}`);
    if (await unresolved()) say(`released by the carrier: ${JSON.stringify(await p.release(other))}`);
    assert.equal(await unresolved(), false, `still unresolved:\n${story()}`);
    await w.deliver(other, { duplicates: 1 });
    const captured = effects().length;
    assert.ok(captured <= 1, story());
    assert.deepEqual((await p.journal()).map((t) => t.kind).length, captured, `one journal entry per capture:\n${story()}`);
    const last = await p.ask("fare withdraw", other);
    if (captured && await refusesCharged()) assert.deepEqual([last.confirmed, CHARGED.test(last.body?.message)], [false, true], `it was charged:\n${story()}`);
    else assert.equal(last.confirmed, true, `nothing is in the way any more:\n${story()}`);
    assert.equal(await p.act("capture", other).then(() => effects().length), captured, `nothing more can be taken:\n${story()}`);
    if (opts.settledBy) assert.equal((await w.standing(p.instruction))!.capturable, 0, `nothing is held after the withdrawal:\n${story()}`);
    return log;
  };
}
