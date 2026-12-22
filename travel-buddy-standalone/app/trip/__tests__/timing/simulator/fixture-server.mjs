// Local fixture backend for the simulator benchmark. 127.0.0.1 unless LAB_BIND says otherwise, synthetic facts, no real data.
// Every reply waits the same LATENCY ms. Unknown routes answer 404 feature_disabled, the server's own
// word for a feature that is off. Counts of what was asked come from here as well as from the probe.
import http from 'node:http';
import { appendFileSync, readFileSync, createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
const [,, port = 47321, log = '/dev/null', latency = 20] = process.argv;
const acct = JSON.parse(readFileSync(process.env.LAB_ACCOUNT ?? new URL('./fixture-account.json', import.meta.url)));
const U = acct.userId, uid = (n) => 'af000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const TRIP = uid(4), TRAIL = uid(40), BUDDY = uid(60);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), DAY = 86400;
const user = { id: U, aud: 'authenticated', role: 'authenticated', email: acct.email, email_confirmed_at: '2026-01-01T00:00:00Z', phone: '', confirmed_at: '2026-01-01T00:00:00Z',
  last_sign_in_at: '2026-12-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: { name: 'Lab Traveler' }, identities: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', is_anonymous: false };
const session = () => { const iat = Math.floor(Date.now() / 1000), exp = iat + 30 * DAY; // no refresh inside a run
  const access_token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ aud: 'authenticated', exp, iat, iss: `http://127.0.0.1:${port}/auth/v1`, sub: U, email: acct.email, role: 'authenticated', aal: 'aal1', session_id: uid(11), app_metadata: user.app_metadata, user_metadata: user.user_metadata })}.fixture-signature`;
  return { access_token, token_type: 'bearer', expires_in: 30 * DAY, expires_at: exp, refresh_token: randomUUID(), user }; };
const profile = { id: U, handle: 'lab_traveler', name: 'Lab Traveler', displayName: 'Lab Traveler', username: 'lab_traveler', bio: null, avatarUrl: null, homeCity: null, homeCountry: null, currentCity: null, travelStyle: null, interests: [], verified: false, verificationStatus: 'unverified', verifiedAt: null, openToMeet: false, isPrivate: false, passportVisibility: 'public', coverPhotoUrl: null, usernameUpdatedAt: null, createdAt: '2026-01-01T00:00:00Z', spokenLanguages: [], defaultLanguage: null, travelStyles: [], travelPace: null, ageGateRequired: false };
// State the runner may change: revision of the trip (stale-content check), faults, payer conflict.
const S = { title: 'Lab Trip r1', ready: 5, fail: {}, writes: { booking: 0, payer: 0 }, version: 2, amount: 101, booking: 'refuse' };
const CATS = ['plan', 'stay', 'transport', 'budget', 'entry', 'documents', 'reservations'];
const trip = () => ({ id: TRIP, owner_id: U, title: S.title, destination_city: 'Tokyo', destination_country: 'Japan', neighborhoods: [], start_date: '2027-03-01', end_date: '2027-03-10', status: 'planning', visibility: 'public', travel_style: 'balanced', open_to_meet: true, cover_url: null, cover_media_type: null, progress: 0, trip_type: null, timezone: 'Asia/Tokyo', destination_lat: 35.68, destination_lng: 139.69, destination_place_id: null, trip_notes: null });
const readiness = () => { const items = CATS.map((category, i) => ({ category, status: i < S.ready ? 'ready' : 'incomplete', severity: 'normal', title: `${category} check`, detail: null, dueAt: null, actionRef: null }));
  return { computedAt: new Date().toISOString(), score: null, previousScore: null, counts: {}, unmeasuredCategories: [], criticalItems: [], categories: Object.fromEntries(items.map((i) => [i.category, i.status])), items,
    explanation: { headline: `Readiness headline ${S.ready}`, measured: 7, ready: S.ready, byCategory: items.map((i) => ({ category: i.category, status: i.status, because: i.status === 'ready' ? 'Nothing outstanding' : 'Not added yet', nextAction: null })) } }; };
const buddy = (i) => ({ id: uid(60 + i), userId: uid(160 + i), displayName: `Lab Buddy ${String(i + 1).padStart(2, '0')}`, tagline: 'City walks', bio: 'Synthetic profile', languages: ['English'], city: 'Tokyo', country: 'JP', categories: ['city'], hourlyRateUsd: 25 + i, status: 'active', verified: true, verifiedAt: '2026-01-01T00:00:00Z', averageRating: 4.5, reviewCount: 12, responseTimeH: 2, coverPhotoUrl: null, galleryUrls: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
const place = (i, category) => ({ id: `lab-${category}-${i}`, canonicalPlaceId: null, name: `Lab Place ${String(i + 1).padStart(2, '0')}`, category, type: 'restaurant', description: 'Synthetic place', distanceKm: 0.3 * (i + 1), lat: 35.68 + i / 1000, lng: 139.69, tags: [], address: `${i + 1} Lab Street`, website: null, phone: null, openingHours: null, rating: 4.2, isOpenNow: null });
const trail = (id, title) => ({ id, slug: null, title, description: 'Synthetic Trail', destination: 'Tokyo', parentTrailId: null, lifecycle: 'active', createdAt: '2026-01-01T00:00:00Z' });
const T = Math.floor(Date.now() / 1000) + 60 * DAY;
const review = () => ({ request: uid(1), version: uid(S.version), quote: uid(3), scope: 'whole_trail', deadline: T + 1000, ready: T, currency: 'USD', revision: 1, generation: 3, attending: false, paying: true, approved: false, facts_shared: true, can_approve: true, attendance_decision: null, payment_decision: null, attendance_approved: false, payment_approved: false, session_budget: 2000, session_requirements: [], my_facts: null, my_amount: S.amount, my_shares: [101, 0, 0, 0, 0],
  stops: [7, 8].map((n, i) => ({ stop: uid(n), name: ['Market', 'Garden'][i], start: T + 100 + n, duration: 10, price: i ? 0 : 101 })),
  legs: [9, 7, 8].map((n, i) => ({ from_stop: uid(n), to_stop: uid([7, 8, 10][i]), fare: 0, mode: 'walk', provider: 'fixture', seconds: 10, depart_from: T, depart_until: T + 900, until: T + 1000, party: 2 })), allocation_editor: null });
function route(m, p, q, body, accept) {
  if (p === '/auth/v1/token') return q.get('grant_type') === 'password' && (body.email !== acct.email || body.password !== acct.password) ? [400, { error: 'invalid_grant', code: 'invalid_credentials' }] : [200, session()];
  if (p === '/auth/v1/user') return [200, user];
  if (p === '/auth/v1/settings') return [200, { external: { email: true, google: false, apple: false } }];
  if (p === '/auth/v1/logout') return [204, null];
  if (p.startsWith('/rest/v1/')) {
    const one = (row) => accept.includes('pgrst.object') ? [200, row] : [200, [row]];
    if (m === 'GET' && p === '/rest/v1/trips' && q.get('id') === 'eq.' + TRIP) return one(trip());
    if (m === 'GET' && p === '/rest/v1/trip_members' && q.get('select') === 'role') return one({ role: 'owner' });
    return accept.includes('pgrst.object') ? [406, { code: 'PGRST116', message: 'no rows', details: 'The result contains 0 rows' }] : [200, []];
  }
  if (p === '/api/feature-flags') return [200, { flags: { ...(acct.flags ?? {}), rent_buddy_enabled: true } }];
  if (p === '/api/me/profile') return [200, profile];
  if (p === '/api/profile/ensure') return [200, { ok: true }];
  if (p === '/api/me/account-status') return [200, { accountStatus: 'active', deletionScheduledAt: null }];
  if (p === '/api/pulse/live') return [200, { items: [] }];
  if (p === '/api/trips/me') return [200, { trips: [] }];
  if (p === `/api/trips/${TRIP}/readiness`) return [200, readiness()];
  if (p === `/api/trips/${TRIP}/plan/whole-trails`) { S.amount = 101; S.version = 2; } // each opening starts from the same terms
  if (p === `/api/trips/${TRIP}/plan/whole-trails`) return [200, { requests: [{ request: uid(1), current: true, title: 'Food walk' }] }];
  if (m === 'GET' && p.endsWith('/' + uid(1))) return [200, review()];
  if (m === 'POST' && p.endsWith('/' + uid(1) + '/responses')) { S.writes.payer++; if (S.amount === 101) { S.amount = 80; S.version = 12; return [409, { error: 'conflict', message: 'conflict' }]; } return [200, { revision: 2 }]; }
  const t = p.match(/^\/api\/v1\/discovery\/trails\/([^/]+)(?:\/(\w+))?$/);
  if (t && m === 'GET') return t[2] === 'modules' ? [200, { modules: [{ key: 'local_picks', objective: 'Local picks', horizonMs: null, items: Array.from({ length: 12 }, (_, i) => ({ id: `item-${i}`, sourceType: 'post', sourceId: `post-${i}` })), moreFromThisPlace: {}, explorationSlots: [] }] }]
    : t[2] === 'related' ? [200, { related: Array.from({ length: 4 }, (_, i) => ({ trail: trail(uid(41 + i), `Related Trail ${i}`), edgeType: 'related', direction: 'out' })) }]
    : t[2] === 'follow' ? [200, { following: false }] : t[2] ? [404, { error: 'feature_disabled' }] : [200, { trail: trail(TRAIL, 'Lab Trail Harbour'), status: 'growing', memberCount: 12 }];
  if (p === '/api/discovery') { const page = Number(q.get('page') ?? 1), c = q.get('category') ?? 'food'; return [200, { places: page > 1 ? [] : Array.from({ length: 20 }, (_, i) => place(i, c)), total: 20, destination: 'Tokyo', cached: false, pageWalk: null }]; }
  if (p === '/api/rent-a-buddy/search') return [200, { buddies: Array.from({ length: 10 }, (_, i) => buddy(i)), total: 10, page: 1, perPage: 20 }];
  if (/^\/api\/rent-a-buddy\/buddies\/[^/]+$/.test(p)) return [200, { buddy: buddy(0), packages: [], addons: [], reviews: [], availability: [], savedByMe: false }];
  if (p.endsWith('/blocked-dates')) return [200, { blocked: [] }];
  if (m === 'POST' && p === '/api/rent-a-buddy/bookings') { S.writes.booking++; return [403, { error: S.refusal ?? 'age_requirement', message: 'refused' }]; }
  return [404, { error: 'feature_disabled' }];
}
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => { let body = {}; try { body = JSON.parse(Buffer.concat(chunks)); } catch {}
    if (url.pathname === '/__state') { Object.assign(S, body); if (body.reset) Object.assign(S, { title: 'Lab Trip r1', ready: 5, fail: {}, writes: { booking: 0, payer: 0 }, version: 2, amount: 101, delay: {} }); return res.end(JSON.stringify(S)); }
    const down = S.fail[url.pathname]; let [status, out] = down ? [down, { error: 'fixture_fault' }] : route(req.method, url.pathname, url.searchParams, body, req.headers.accept ?? '');
    appendFileSync(log, JSON.stringify({ t: Date.now(), m: req.method, p: url.pathname, q: url.search, s: status }) + '\n');
    const slow = S.delay?.[url.pathname] ?? Number(latency);
    setTimeout(() => { res.writeHead(status, { 'content-type': 'application/json', ...(Array.isArray(out) ? { 'content-range': `0-${Math.max(0, out.length - 1)}/${out.length}` } : {}) }); res.end(out === null ? '' : JSON.stringify(out)); }, slow); });
}).listen(Number(port), process.env.LAB_BIND ?? '127.0.0.1', () => console.log('fixture on', port));
