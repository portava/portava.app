/**
 * Every Rent a Buddy and admin request ends. A read without an answer is a failed read; a change without an answer is
 * neither made nor refused, and is sent once.
 *
 * Run: node --import tsx/esm --test src/services/__tests__/rentABuddy.answerLimit.test.ts
 */
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { changeNotice, findLate, LATE_ARRIVAL_MS, noReply } from '../rentABuddyBookingErrors.ts';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';

const session = { token: 'x.y.z' as string | null, wait: null as Promise<void> | null };
(globalThis as Record<string, unknown>).__limitSession = session;
/** The two modules that need a phone: the sign-in client, and the key store behind the device headers. */
// File-backed ESM works when Node loads a dependency through require()
// as well as when it uses import(). A data URL may be read as a filename.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('/lib/supabase.ts') || specifier.endsWith('/rabDevice.ts')) {
      return { url: new URL('./fixtures/limitPhone.mjs', import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
let rab: typeof import('../rentABuddy.ts');
let admin: typeof import('../adminApi.ts');
let rabAdmin: typeof import('../rentABuddyAdmin.ts');
before(async () => { rab = await import('../rentABuddy.ts'); admin = await import('../adminApi.ts'); rabAdmin = await import('../rentABuddyAdmin.ts'); });

const realFetch = globalThis.fetch;
let sent: Array<{ url: string; signal: AbortSignal }> = [];
const turns = async (until: () => boolean = () => false) => { for (let i = 0; i < 100 && !until(); i += 1) await new Promise((yes) => setImmediate(yes)); };
const silent = () => { globalThis.fetch = ((url: string, init: RequestInit) => { sent.push({ url, signal: init.signal! }); return new Promise(() => {}); }) as never; };
/** `clock`: the server's own time, in its Date header. */
const answer = (status: number, body?: unknown, clock?: number) => { globalThis.fetch = (async () => ({ ok: status < 400, status, headers: new Headers(clock === undefined ? {} : { date: new Date(clock).toUTCString() }), json: async () => { if (body === undefined) throw new Error('not JSON'); return body; } })) as never; };
beforeEach(() => { sent = []; session.token = 'x.y.z'; session.wait = null; });
afterEach(() => { globalThis.fetch = realFetch; mock.timers.reset(); });

/** Waits just under the limit, then up to it. */
async function endsAt<T>(ms: number, run: () => Promise<T>): Promise<T> {
  silent();
  mock.timers.enable({ apis: ['setTimeout'] });
  let ended: { r: T } | null = null;
  void run().then((r) => { ended = { r }; });
  await turns(() => sent.length > 0);
  assert.equal(sent.length, 1);
  mock.timers.tick(ms - 1); await turns();
  assert.equal(ended, null, 'ended too early');
  mock.timers.tick(1); await turns(() => ended !== null);
  assert.ok(ended, 'never ended');
  assert.ok(sent[0]!.signal.aborted, 'the request goes on');
  assert.equal(sent.length, 1, 'sent again');
  mock.timers.reset();
  return (ended as { r: T }).r;
}

const reads: Record<string, () => Promise<{ ok: boolean }>> = {
  'a booking': () => rab.getBooking('b'),
  'the bookings': () => rab.listMyBookings(),
  'a search, which is a POST': () => rab.searchBuddies({ city: 'Lisbon' }),
  'the terms of an offer, which is a POST': () => rab.acceptOffer('o'),
};
for (const [name, run] of Object.entries(reads)) it(`a read ends after 15 seconds: ${name}`, async () => {
  const r = await endsAt(15_000, run);
  assert.equal(r.ok, false);
  assert.ok(isTemporaryFailure(r as never));
  assert.notEqual((r as { error?: string }).error, 'no_answer', 'a read changes nothing');
});

const changes: Array<[string, number, () => Promise<{ ok: boolean }>]> = [
  ['a decline', 30_000, () => rab.declineBooking('b')],
  ['a request to Buddies', 30_000, () => rab.createRequest({ city: 'Lisbon' } as never)],
  ['a profile sent for review', 30_000, () => rab.submitProfileForReview()],
  ['a cancellation, which also asks the payment provider', 60_000, () => rab.cancelBooking('b')],
  ['a refund request', 60_000, () => rab.submitRefundRequest('b', {} as never)],
  ['a settlement', 60_000, () => rab.decideSegmentCase('s', 1, 'r')],
  ['the feel-unsafe alert', 10_000, () => rab.feelUnsafe('b')],
  ['the emergency phrase', 10_000, () => rab.triggerEmergencyPhrase('b')],
];
for (const [name, ms, run] of changes) it(`a change ends after ${ms / 1000} seconds as "may have been made": ${name}`, async () => {
  const r = await endsAt(ms, run) as { ok: boolean; error?: string };
  assert.deepEqual([r.ok, r.error, noReply(r as never)], [false, 'no_answer', true]);
  assert.match(changeNotice(r as never, 'There was a problem').join(': '), /^No reply yet: .*may or may not/);
});

it('ending a session early for safety does not wait half a minute', async () => {
  const r = await endsAt(15_000, () => rab.endBookingEarly('b', 'r'));
  assert.ok(noReply(r as never));
});

it('a broken connection and a gateway that stopped waiting are no answer to a change; a refusal is a refusal', async () => {
  globalThis.fetch = (async () => { throw new TypeError('Network request failed'); }) as never;
  const lost = await rab.declineBooking('b');
  assert.deepEqual([!lost.ok && lost.error, noReply(lost as never)], ['no_answer', true]);
  answer(504);
  const late = await rab.declineBooking('b');
  assert.deepEqual([!late.ok && late.error, noReply(late as never)], ['no_answer', true]);
  answer(409, { error: 'invalid_transition' });
  const refused = await rab.declineBooking('b');
  assert.deepEqual([!refused.ok && refused.error, noReply(refused as never)], ['invalid_transition', false]);
});

const mayBeSaved = { ok: false, error: 'Rumazi did not answer, so this may or may not have been saved. Check it here before you try again.', uncertain: true };
it('an admin read ends after 15 seconds and a change after 30, a refund after 60', async () => {
  assert.deepEqual(await endsAt(15_000, () => admin.adminGet('/x')), { ok: false, error: 'Rumazi did not answer. Please try again.', temporary: true });
  sent = [];
  assert.deepEqual(await endsAt(30_000, () => admin.adminPost('/x', {})), mayBeSaved);
  sent = [];
  assert.deepEqual(await endsAt(120_000, () => admin.adminPost('/x', {}, { limitMs: 120_000 })), mayBeSaved);
});

it('an admin change that waits for the sign-in too long is not sent late', async () => {
  silent();
  let renewed!: () => void;
  session.wait = new Promise((yes) => { renewed = yes; });
  mock.timers.enable({ apis: ['setTimeout'] });
  const open = admin.adminPost('/x', {});
  mock.timers.tick(30_000);
  assert.equal((await open).ok, false);
  renewed(); await turns();
  assert.equal(sent.length, 0);
});

it('an admin change without an answer is uncertain, a refusal is not, and a failed read says whether to keep what is shown', async () => {
  globalThis.fetch = (async () => { throw new TypeError('Network request failed'); }) as never;
  assert.deepEqual(await admin.adminPatch('/x', {}), mayBeSaved);
  answer(502);
  assert.deepEqual(await admin.adminPost('/x'), mayBeSaved);
  answer(409, { error: 'conflict', message: 'Already decided' });
  assert.deepEqual(await admin.adminPost('/x'), { ok: false, error: 'Already decided', conflict: true });
  answer(500, { error: 'db_error', message: 'Down' });
  assert.deepEqual(await admin.adminGet('/x'), { ok: false, error: 'Down', temporary: true });
  answer(403, { error: 'forbidden', message: 'No' });
  assert.deepEqual(await admin.adminGet('/x'), { ok: false, error: 'No' });
});

it('an admin list that could not be read is a failure, not an empty list', async () => {
  answer(500, { error: 'db_error' });
  await assert.rejects(rabAdmin.listAdminBookings({} as never));
  await assert.rejects(rabAdmin.listAdminBuddies({} as never));
  await assert.rejects(rabAdmin.listAdminApplications({} as never));
  await assert.rejects(rabAdmin.listAdminFlags());
  answer(200, {});
  await assert.rejects(rabAdmin.listAdminFlags());
});

it('what was sent before is found again, or is said to be unknown', async () => {
  const at = { buddyId: 'p', bookingDate: '2099-06-01', startTime: '10:00' };
  const row = { id: 'bk-9', buddyId: 'p', bookingDate: '2099-06-01', startTime: '10:00:00', status: 'pending' };
  const now = Date.now(), createdAt = new Date(now).toISOString();
  answer(200, { bookings: [{ ...row, createdAt }] }, now);
  assert.equal(await rab.findSentBooking(at, now), 'bk-9');
  answer(200, { bookings: [{ ...row, status: 'declined', createdAt: new Date(now - 600_000).toISOString() }, { ...row, startTime: '11:00:00' }] }, now);
  assert.equal(await rab.findSentBooking(at, now), null);
  answer(500, { error: 'db_error' });
  assert.equal(await rab.findSentBooking(at, now), undefined);
  answer(404, {}); // a server from before the list of sent requests
  assert.equal(await rab.findSentRequest({ city: 'Lisbon' } as never, now), undefined);
  answer(200, { offers: [{ id: 'o', requestId: 'r', status: 'withdrawn' }] });
  assert.equal(await rab.findSentOffer('r', { proposedPriceUsd: 40 } as never, now), null);
  answer(200, { offers: [{ id: 'o', requestId: 'r', status: 'pending', proposedPriceUsd: 40, createdAt }] }, now);
  assert.equal(await rab.findSentOffer('r', { proposedPriceUsd: 40 } as never, now), 'o');
  answer(500, { error: 'db_error' });
  assert.equal(await rab.findSentOffer('r', { proposedPriceUsd: 40 } as never, now), undefined);
});

it('"not there" is said only once it can no longer arrive', async () => {
  /** What each look answers, from the first on; the last answer stays. Returns when the looks were made and what came out. */
  const run = async (answers: Array<string | null | undefined>, gaveUpBefore = 0, wanted?: () => boolean) => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const looks: number[] = [];
    let out: { found: unknown } | null = null;
    void findLate(async () => { looks.push(Date.now() - 1_000_000); return answers[Math.min(looks.length, answers.length) - 1]; }, 1_000_000 - gaveUpBefore, wanted).then((found) => { out = { found }; });
    for (let second = 0; second < 60; second += 1) { await turns(() => out !== null); if (!out) mock.timers.tick(1_000); }
    mock.timers.reset();
    return [out!.found, looks];
  };
  assert.equal(LATE_ARRIVAL_MS, 15_000);
  assert.deepEqual(await run([null]), [null, [0, 3_000, 6_000, 9_000, 12_000, 15_000]]);
  assert.deepEqual(await run([null, null, 'late']), ['late', [0, 3_000, 6_000]]);
  assert.deepEqual(await run([null, undefined]), [undefined, [0, 3_000]], 'a look that could not be read says so at once');
  assert.deepEqual(await run([null], 7_000), [null, [0, 3_000, 6_000, 9_000]], 'asked again seven seconds later');
  assert.deepEqual(await run([null], 60_000), [null, [0]], 'asked again a minute later');
  assert.deepEqual(await run([null], -60_000), [null, [0, 3_000, 6_000, 9_000, 12_000, 15_000]], 'the clock of the phone was set back');
  let asked = 0;
  assert.deepEqual(await run([null], 0, () => (asked += 1) < 2), [null, [0, 3_000]], 'nobody waits for it any more');
});

/** One of each, as it was sent and as the server gives it back, and a value in which another one differs. */
const kinds: Array<[string, string, Record<string, unknown>, Record<string, unknown>, (sentAt: number) => Promise<unknown>]> = [
  ['booking', 'bookings', { buddyId: 'p', bookingDate: '2099-06-01', startTime: '10:00:00', status: 'pending', durationH: 2, groupSize: 1, category: 'city', packageId: null, tripId: null, notes: 'By the river' }, { notes: 'Old plan' },
    (at) => rab.findSentBooking({ buddyId: 'p', bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1, category: 'city', packageId: null, tripId: null, notes: 'By the river' }, at)],
  ['request', 'requests', { city: 'Lisbon', category: 'food', status: 'open', expiresAt: '2099-06-01T10:00:00Z', durationMinutes: 120, groupSize: 1, lat: null, lng: null, budgetMinUsd: null, budgetMaxUsd: 50, languageNeeded: null, notes: null, desiredDate: null, energyType: null }, { budgetMaxUsd: 100 },
    (at) => rab.findSentRequest({ city: 'Lisbon', category: 'food', durationMinutes: 120, groupSize: 1, budgetMinUsd: 0, budgetMaxUsd: 50 } as never, at)],
  ['offer', 'offers', { requestId: 'r', status: 'pending', proposedPriceUsd: '40.00', proposedStart: '2099-06-01T10:00:00+00:00', meetupLocation: 'Rossio', includedServices: ['food'], message: null, paymentMode: 'full_in_app' }, { proposedPriceUsd: 35 },
    (at) => rab.findSentOffer('r', rab.buddyOfferBody({ priceUsd: 40, proposedDate: '2099-06-01', proposedTime: '10:00', meetupLocation: 'Rossio', includedServices: ['food'] } as never), at)],
];
for (const [name, list, row, other, find] of kinds) {
  it(`${name}: an earlier one is never taken for the one just sent`, async () => {
    const phone = Date.now(), at = (ms: number) => new Date(ms).toISOString();
    // The phone is an hour off: only the server's clock counts.
    for (const server of [phone, phone - 3_600_000, phone + 3_600_000]) {
      const old = { ...row, id: 'old', createdAt: at(server - 600_000) }, made = { ...row, id: 'new', createdAt: at(server) };
      const reads = async (rows: unknown[]) => { answer(200, { [list]: rows }, server); return find(phone - 1_000); };
      assert.equal(await reads([old, made]), 'new');
      assert.equal(await reads([{ ...old, ...other }]), null, 'an earlier, different one');
      assert.deepEqual(await reads([old]), { like: 'old' }, 'an earlier, equal one');
      assert.deepEqual(await reads([{ ...made, ...other }]), { like: 'new' }, 'a new, different one');
    }
    answer(200, { [list]: [{ ...row, id: 'new', createdAt: at(phone) }] }); // no clock to compare with
    assert.deepEqual(await find(phone - 1_000), { like: 'new' });
  });
}

/** Another value for each field that is compared. One that is new and differs in a single one may be another person's try, or an edited form: it is never called sent. */
const differs: Record<string, Record<string, unknown>> = {
  booking: { startTime: '11:00:00', durationH: 3, groupSize: 2, category: 'food', packageId: 'x', tripId: 'x', notes: 'x' },
  request: { durationMinutes: 60, groupSize: 2, lat: 1, lng: 1, budgetMinUsd: 9, budgetMaxUsd: 9, languageNeeded: 'x', notes: 'x', desiredDate: '2099-06-01', energyType: 'x' },
  offer: { proposedPriceUsd: '41.00', depositAmountUsd: '5.00', cashBalanceUsd: '5.00', proposedStart: '2099-06-01T11:00:00+00:00', proposedEnd: '2099-06-01T12:00:00+00:00', meetupLocation: 'x', message: 'x', paymentMode: 'x', includedServices: ['x'] },
};
for (const [name, list, row, , find] of kinds) it(`${name}: one that differs in any field is not called sent`, async () => {
  const now = Date.now(), made = { ...row, id: 'new', createdAt: new Date(now).toISOString() };
  const read = async (over: object) => { answer(200, { [list]: [{ ...made, ...over }] }, now); return find(now - 1_000); };
  assert.equal(await read({}), 'new'); // CONTROL
  for (const [field, value] of Object.entries(differs[name]!)) assert.deepEqual(await read({ [field]: value }), { like: 'new' }, field);
});

/** What can have become of each one before the app looked. */
const over: Array<[string, Record<string, unknown>]> = [
  ...['scheduled', 'declined', 'expired', 'cancelled_by_buddy'].map((status): [string, Record<string, unknown>] => ['booking', { status }]),
  ...['matched', 'expired', 'cancelled'].map((status): [string, Record<string, unknown>] => ['request', { status }]), ['request', { expiresAt: '2020-01-01T00:00:00Z' }],
  ...['accepted', 'declined', 'expired', 'withdrawn'].map((status): [string, Record<string, unknown>] => ['offer', { status }]),
];
for (const [name, became] of over) it(`${name}: one that is ${Object.values(became)[0]} by now did arrive`, async () => {
  const [, list, row, other, find] = kinds.find(([kind]) => kind === name)!, now = Date.now();
  const made = { ...row, ...became, id: 'new', createdAt: new Date(now).toISOString() }, old = { ...made, id: 'old', createdAt: new Date(now - 600_000).toISOString() };
  const reads = async (rows: unknown[], clock?: number) => { answer(200, { [list]: rows }, clock); return find(now - 1_000); };
  assert.equal(await reads([old, made], now), 'new');
  assert.deepEqual(await reads([{ ...made, ...other }], now), { like: 'new' }, 'a new, different one');
  if (became.status !== 'scheduled') assert.equal(await reads([old], now), null, 'an earlier one that is over');
  assert.deepEqual(await reads([{ ...made, createdAt: null }], now), { like: 'new' }, 'nobody knows when it was made');
  assert.deepEqual(await reads([made]), { like: 'new' }, 'without the clock of the server nobody knows which one it is');
});

it('suggested changes: sent only when every changed field is there, equal and new', () => {
  const server = Date.now(), createdAt = new Date(server).toISOString(), old = new Date(server - 600_000).toISOString();
  const sent = { proposedDate: '2099-06-02', proposedTime: '11:00', proposedDurationH: 3, message: 'Later?' };
  const rows = Object.entries({ date: '2099-06-02', start_time: '11:00:00', duration_h: 3 }).map(([changeField, value]) => ({ id: changeField, changeField, proposedValue: { [changeField]: value }, reason: 'Later?', requestedByMe: true, status: 'pending', createdAt }));
  const find = (changeRequests: unknown[]) => rab.sentSuggestion({ data: { changeRequests: changeRequests as never }, serverMs: server }, sent, server);
  assert.equal(find(rows), 'date');
  assert.equal(find([]), null);
  assert.equal(find([{ ...rows[0], proposedValue: { date: '2099-07-01' }, createdAt: old }]), null);
  assert.equal(find(rows.map((r) => ({ ...r, requestedByMe: false }))), null);
  assert.deepEqual(find(rows.map((r) => ({ ...r, createdAt: old }))), { like: 'date' });
  assert.deepEqual(find([{ ...rows[0], reason: 'Other words' }]), { like: 'date' });
  assert.deepEqual(find(rows.map((r, i) => (i === 0 ? r : { ...r, createdAt: old }))), { like: 'date' }, 'only one of the fields is new');
  const answered = rows.map((r) => ({ ...r, status: 'approved' })), before = answered.map((r) => ({ ...r, id: 'before', createdAt: old }));
  assert.equal(find([...before, ...answered]), 'date', 'answered meanwhile');
  assert.equal(find(before), null, 'an earlier one that was answered');
  // Another meeting place is a row of its own: without it that suggestion did not arrive as it was sent.
  const place = { ...rows[0]!, id: 'place', changeField: 'meeting_place', proposedValue: { meeting_place: 'Café A Brasileira' } }, sentWith = { ...sent, proposedLocation: ' Café  A Brasileira ' };
  const findPlace = (changeRequests: unknown[]) => rab.sentSuggestion({ data: { changeRequests: changeRequests as never }, serverMs: server }, sentWith, server);
  assert.equal(findPlace([...rows, place]), 'date');
  assert.deepEqual(findPlace(rows), { like: 'date' });
});
