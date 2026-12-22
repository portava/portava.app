import { readFileSync } from 'node:fs'; const acct = JSON.parse(readFileSync(process.env.LAB_ACCOUNT ?? new URL('./fixture-account.json', import.meta.url)));
const n = (i) => 'af000000-0000-4000-8000-' + String(i).padStart(12, '0'), TRIP = `/trip/${n(4)}`, READY = `/api/trips/${n(4)}/readiness`;
const home = { id: 'pulse-overview' }, scroll = { id: 'trip-detail-scroll' }, book = `/(rent-a-buddy)/checkout?buddyId=${n(60)}&exactDate=2099-06-01&publicPlace=Lab%20Square`;
const title = (r) => ({ text: 'Lab Trip r' + r }), headline = (k) => ({ text: 'Readiness headline ' + k });
const tripMarks = { content: title(1), ready: { id: 'trip-readiness-card' } };
const back = (name) => ({ name: name + ':back', back: 1, quiet: 200 });
// One pass over the six screens in the original order. Every screen is left before the next one opens.
const six = (c, gap = 0) => [
  { name: 'discovery', go: '/(tabs)/discovery?category=food&city=Tokyo', how: 'navigate', marks: { content: { id: 'place-card-lab-food-0' } } },
  { name: 'discovery:back', go: '/(tabs)', how: 'navigate', quiet: 200 },
  { name: 'buddies', go: '/(rent-a-buddy)/search?city=Tokyo&category=city', marks: { content: { text: 'Lab Buddy 01' } } }, back('buddies'),
  { name: 'trail', go: `/trails/${n(40)}`, marks: { content: { text: 'Lab Trail Harbour' }, sections: { id: 'trail-related-' + n(41) } } }, back('trail'),
  { name: 'trip', go: TRIP, marks: tripMarks }, back('trip'),
  { name: 'booking', go: book, marks: { content: { id: 'checkout-confirm-btn' } } },
  { name: 'booking:policy', press: { text: 'I confirm this booking is for' }, quiet: 200 },
  { name: 'booking:submit', press: { id: 'checkout-confirm-btn' }, marks: { content: { id: 'booking-ineligible-banner' } } }, back('booking'),
  { name: 'payer:trip', go: TRIP, marks: { content: { text: 'Review Food walk' } } },
  { name: 'payer:review', press: { text: 'Review Food walk' }, marks: { content: { text: 'Approve my proposed share' } } },
  { name: 'payer:decide', press: { text: 'Approve my proposed share' }, marks: { content: { text: 'Your proposed total USD 0.80' } } },
  { ...back('payer'), quiet: 500, census: 1 },
].map((s) => ({ ...s, cycle: c, gap }));
export const plans = {
  signin: () => ({ home: { text: 'Sign' }, limit: 40000, steps: [{ name: 'signIn', signIn: { email: acct.email, password: acct.password }, quiet: 3000, timeout: 25000 }] }),
  // Once per version: acknowledges the first-booking tutorial, which the app then remembers.
  tutorial: () => ({ home, limit: 60000, steps: [{ name: 'booking', go: book, marks: { c: { id: 'checkout-confirm-btn' } } }, { name: 'policy', press: { text: 'I confirm this booking is for' } }, { name: 'submit', press: { id: 'checkout-confirm-btn' }, marks: { c: { text: 'I understand' } } }, { name: 'ack', press: { text: 'I understand' }, optional: 1, marks: { c: { id: 'booking-ineligible-banner' } } }] }),
  cold: () => ({ home, limit: 45000, steps: [{ name: 'trip', go: TRIP, marks: tripMarks }] }),
  mixed: () => ({ home, limit: 420000, steps: Array.from({ length: 12 }, (_, c) => six(c)).flat() }),
  mixed1: () => ({ home, limit: 90000, steps: [0, 1].flatMap((c) => six(c)) }),
  // Readiness requests per pull, and what the screen says after the backend's facts change.
  pull: ({ round }) => ({ home, limit: 90000, steps: [
    { name: 'open', go: TRIP, marks: tripMarks },
    ...[0, 20, 150, 400].map((ms, i) => ({ name: `pull:${ms}`, fx: { ready: 1 + i, delay: { [READY]: ms } }, pull: scroll, marks: { fresh: headline(1 + i) }, quiet: 700 })),
    { name: 'pull:twice', fx: { ready: 6, delay: { [READY]: 150 } }, pull: scroll, noSettle: 1 }, { name: 'pull:twice2', pull: scroll, marks: { fresh: headline(6) }, quiet: 700 },
    { name: 'stale:reopen-away', back: 1 }, { name: 'stale:reopen', fx: { title: 'Lab Trip r2', ready: 2, delay: {} }, go: TRIP, marks: { content: title(2), ready: headline(2) }, shows: { oldTitle: title(1), oldReady: headline(6) }, quiet: 700 },
    { name: 'stale:pull', fx: { title: 'Lab Trip r3', ready: 3 }, pull: scroll, marks: { content: title(3), ready: headline(3) }, shows: { oldTitle: title(2), oldReady: headline(2) }, quiet: 700 },
    { name: 'fault:pull', fx: { fail: { [READY]: 503 } }, pull: scroll, marks: { said: { id: 'trip-readiness-unavailable' } }, shows: { oldReady: headline(3) }, quiet: 700 },
    { name: 'fault:recover', fx: { fail: {}, ready: 4 }, pull: scroll, marks: { ready: headline(4) }, shows: { stillSaid: { id: 'trip-readiness-unavailable' } }, quiet: 700 } ] }),
  // Warm app open: to Settings and back in the same process, on Trip Detail. The facts change while it is away.
  resume: () => ({ home, limit: 120000, steps: [{ name: 'open', go: TRIP, marks: tripMarks, census: 1 },
    ...[1, 2, 3, 4, 5].map((k) => ({ name: 'resume', fx: { title: 'Lab Trip r' + (k + 1), ready: k }, resume: 1, quiet: 1200, timeout: 45000, census: 1, shows: { newTitle: title(k + 1), newReady: headline(k), anyTrip: { text: 'Lab Trip r' } } })),
    { name: 'after:pull', pull: scroll, marks: { content: title(6), ready: headline(5) }, quiet: 700 } ],
    onReady: async ({ sim, U, id, wait, note }) => { await wait(700); await sim('launch', U, 'com.apple.Preferences'); await wait(2500); const t = Date.now(); await sim('launch', U, id); note({ t, done: Date.now() }); } }),
};
