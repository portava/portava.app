/** Page 1 of the planning brief on a real database (market_sellers.sql, services/markets/sellers.ts and the two booking gates).
 * Everybody is synthetic. No provider is called. */
import { after, before, beforeEach, describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import guideRouter from '../../routes/guideEligibility.js';
import { MARKET, MARKETS, type Market } from '../../lib/markets/markets.js';
import { checkBookingKycGate, MARKET_DECIDED_LATER } from '../../lib/rentBuddyKycGate.js';
import { checkBookingParties } from '../../lib/rentBuddyIdentityEligibility.js';
import { _markPostgrestBackedForTest } from '../../lib/supabase.js';
import { marketWorld, proposalFile } from '../helpers/marketWorld.js';
import { HAVE_DB } from './localDb.js';
import { refused, type Json } from './tableRulingsWorld.js';

const it = (name: string, run: () => Promise<void>) => test(name, { timeout: 60_000 }, run);
const REASON = 'SYNTHETIC check of a synthetic document', later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
describe('PROPOSED: nobody is booked in the five countries without the country and the person being checked', { skip: !HAVE_DB }, () => {
  const w = marketWorld(['market_activation', 'market_sellers']), { owner, one, call, signUp, staff, send } = w;
  before(async () => { await w.open([guideRouter]); _markPostgrestBackedForTest(w.it.bridge.client as object); }); after(() => w.close()); beforeEach(() => w.fresh(...Object.values(staff)));
  const services = ['city_guide', 'food_tour', 'photography'];
  /** A Buddy in this country who offers two services. */
  async function buddy(market: Market | 'FR', offers = services.slice(0, 2)) { const id = await signUp({ country: market }); await owner.query('INSERT INTO public.rent_buddy_profiles(user_id,city,country,categories) VALUES($1,$2,$3,$4)', [id, 'Synthetic', market === 'FR' ? 'France' : MARKET[market].name, offers]); return id; }
  const check = (userId: string, market: Market, over: Json = {}, as = 'first') => call('POST', '/admin/guide-eligibility', { userId, market, decision: 'eligible', services: services.slice(0, 2), basis: { TH: 'thai_national_licence', VN: 'vn_guide_card' }[market as string] ?? 'work_permission', validUntil: later(300), reason: REASON, ...over }, as);
  const verified = { state: 'verified', adult: true } as never, free = { canHost: true, canJoinPrivatePlans: true } as never;
  /** The real gate at the end of every booking door. The identity and the payout account are not what is tested. */
  const parties = async (buddyUserId: string) => { const answer = await checkBookingParties(w.it.bridge.client, { travelerId: staff.first!, buddyUserId }, { readVerification: async () => verified, readRestrictions: async () => free, readPaymentReadiness: async () => ({ state: 'ready' }) as never }); return answer.allowed ? 'yes' : answer.code; };

  for (const market of MARKETS) it(`${market}: a Buddy is booked only when somebody has checked every service they offer there, and only as long as that holds`, async () => {
    const id = await buddy(market), other = MARKETS[(MARKETS.indexOf(market) + 1) % 5]!; assert.equal(await parties(id), 'buddy_unavailable', 'nobody has looked');
    assert.equal((await check(id, market, { services: [services[0]] })).status, 201); assert.equal(await parties(id), 'buddy_unavailable', 'one of two services'); assert.equal((await check(id, other)).status, 201); assert.equal(await parties(id), 'buddy_unavailable', 'another country');
    const done = await check(id, market); assert.equal(done.status, 201, JSON.stringify(done.body)); assert.equal(await parties(id), 'yes'); await owner.query('UPDATE public.rent_buddy_profiles SET categories=$2 WHERE user_id=$1', [id, services.slice(0, 3)]); assert.equal(await parties(id), 'buddy_unavailable', 'a new service was not checked');
    await owner.query('UPDATE public.rent_buddy_profiles SET categories=$2 WHERE user_id=$1', [id, services.slice(0, 2)]); await owner.query("UPDATE public.guide_eligibility SET valid_until=current_date-1 WHERE user_id=$1 AND market=$2", [id, market]); assert.equal(await parties(id), 'buddy_unavailable', 'it has run out');
    await check(id, market); assert.equal(await parties(id), 'yes'); await check(id, market, { decision: 'withdrawn', services: [services[1]] }); assert.equal(await parties(id), 'buddy_unavailable', 'one was withdrawn'); assert.equal((await call('GET', `/admin/guide-eligibility/${id}`)).body.mayWork, false);
  });
  it('guiding is for Thai nationals in Thailand and needs the card in Vietnam, whatever the service is called', async () => {
    const thai = await buddy('TH'), viet = await buddy('VN'), jp = await buddy('JP'); for (const [id, market, over] of [[thai, 'TH', { basis: 'work_permission' }], [viet, 'VN', { basis: 'work_permission' }], [jp, 'JP', { basis: 'thai_national_licence' }], [thai, 'TH', { basis: 'vn_guide_card' }]] as const) { const answer = await check(id, market, over); assert.equal(answer.status, 409, JSON.stringify([market, over])); assert.match(answer.body.message, /Thai nationals/); }
    assert.equal((await check(thai, 'TH', { basis: 'work_permission', guiding: false })).status, 409, 'and saying that it is none changes nothing'); assert.equal(await parties(thai), 'buddy_unavailable');
    await refused(() => send("INSERT INTO public.guide_free_services(market,service,said_by,said_on) VALUES('TH','photography','the server',current_date)"), /permission denied/); await owner.query("INSERT INTO public.guide_free_services(market,service,said_by,said_on) VALUES('TH','photography','SYNTHETIC adviser',current_date)"); const camera = await buddy('TH', ['photography']);
    assert.equal((await check(camera, 'TH', { basis: 'work_permission', services: ['photography'] })).status, 201, 'an adviser said that this one is no guiding'); assert.equal(await parties(camera), 'yes'); assert.equal((await check(camera, 'TH', { basis: 'work_permission', services: ['photography', 'city_guide'] })).status, 409, 'not together with one that is'); assert.equal((await check(thai, 'TH', { basis: 'work_permission', decision: 'not_eligible' })).status, 201);
  });
  it('is decided by somebody else, for a year at most, without the number of a document', async () => {
    const id = await buddy('US'); assert.equal((await check(staff.first!, 'US')).status, 409); assert.equal((await check(id, 'US', { validUntil: later(400) })).status, 409); assert.equal((await check(id, 'US', { reason: 'Passport number 123456789 was seen by me' })).status, 409); assert.equal((await check(id, 'US', { reason: 'short' })).status, 400); assert.equal((await check(id, 'US', {}, await signUp())).status, 403);
    assert.equal((await one('SELECT count(*)::int AS n FROM public.guide_eligibility WHERE user_id=$1', [id]))!.n, 0); assert.equal(await parties(await buddy('FR')), 'yes', 'another country has its own locks'); assert.equal(await parties(await buddy('US', [])), 'buddy_unavailable', 'nothing is offered');
  });
  it('and the country itself stays closed at every booking door until everything is confirmed and commanded', async () => {
    const probes = { status: () => ({ operational: true, provider: 'mock' }) as never, marketAvailability: () => ({ available: true }) as never }, before = process.env.IDENTITY_PROVIDER; process.env.IDENTITY_PROVIDER = 'mock';
    const gate = async (market: string) => { const answer = await checkBookingKycGate(w.it.bridge.client, market, probes); return answer.allowed ? 'open' : answer.code; };
    try {
      if (!(await checkBookingKycGate(w.it.bridge.client, MARKET_DECIDED_LATER, probes)).allowed) assert.fail('the identity half is closed, so this test says nothing');
      for (const market of MARKETS) assert.equal(await gate(market), 'market_not_launched', market); assert.equal(await gate('FR'), 'open'); for (const typed of ['th', ' th ', 'Th', 'thailand', 'Viet Nam', 'usa', 'Atlantis', '']) assert.notEqual(await gate(typed), 'open', JSON.stringify(typed)); await w.confirm('payments', { id: 'provider_agreement', market: 'JP' }); await w.command('payments'); for (const market of MARKETS) assert.equal(await gate(market), 'market_not_launched', `${market}: Japan has no agreement`);
      await w.confirm('payments'); await w.flag('payments', true); for (const market of MARKETS) assert.equal(await gate(market), 'open', market); await w.command('payments', 'stop'); for (const market of MARKETS) assert.equal(await gate(market), 'market_not_launched', `${market}: stopped`);
    } finally { if (before === undefined) delete process.env.IDENTITY_PROVIDER; else process.env.IDENTITY_PROVIDER = before; }
  });
  it('is for the server alone, applies twice without a change, and leaves nothing when it is taken back', async () => {
    for (const role of ['anon', 'authenticated']) { await refused(() => send('SELECT count(*) FROM public.guide_eligibility', [], role), /permission denied/); await refused(() => send("SELECT public.guide_eligible(gen_random_uuid(),'TH')", [], role), /permission denied/); } await refused(() => send('DELETE FROM public.guide_eligibility'), /permission denied/);
    const was = await w.catalog(); await owner.query(proposalFile('market_sellers')); assert.deepEqual(await w.catalog(), was); const id = await buddy('TH'); await check(id, 'TH'); assert.equal(await parties(id), 'yes'); await owner.query(proposalFile('market_sellers.rollback')); assert.equal(await parties(id), 'buddy_unavailable', 'without the list nobody is booked');
    assert.deepEqual((await w.catalog()).filter(line => /guide_(elig|free)/.test(line)), []);
  });
});
