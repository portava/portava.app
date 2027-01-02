/**
 * PAY-03 at dispatch: a Trail claim is refused when the budget it was computed
 * from no longer counts the payer's booked services, and when the remaining
 * budget (after service exposure) cannot cover the payer's other open claims.
 *
 * Runs the production trail_claim_funded_fare (4305) on PGlite. The reviewed read
 * models are stubbed to hold the plan constant; trail_service_evidence reads a
 * table so a test can book a service between the budget read and the claim.
 *
 * Run: node --import tsx/esm --test src/test/trailFundingServiceEvidence.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

async function migrationFunction(file: string, name: string): Promise<string> {
  const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8');
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${file} defines ${name}`);
  const end = sql.indexOf('END; $$;', start);
  assert.ok(end > start, `${file}: ${name} has a body`);
  return sql.slice(start, end + 'END; $$;'.length);
}

// Keep one WASM instance for this file. Run 51239637962 crashed in V8
// unregistering WASM code between the second and third instance.
const db = new PGlite();
after(async () => { await db.close(); });
before(async () => {
  await db.exec(`CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE trail_itinerary_requests(id uuid PRIMARY KEY,active boolean,binding jsonb);
    CREATE TABLE trail_itinerary_quotes(id uuid PRIMARY KEY,request uuid,current boolean);
    CREATE TABLE trail_itinerary_contributions(version uuid,approved int);
    CREATE TABLE trail_itinerary_versions(id uuid PRIMARY KEY,quote uuid,current boolean,generation int,plan jsonb);
    CREATE TABLE trail_fare_intent_links(instruction uuid,processor text,intent text,charge_model text,recipient text);
    CREATE TABLE trail_fare_instructions(id uuid,payer uuid,trip_id uuid);
    CREATE FUNCTION trail_fare_plan(actor uuid,target uuid,request_id uuid,version_id uuid) RETURNS jsonb LANGUAGE sql AS
    'SELECT plan FROM trail_itinerary_versions v JOIN trail_itinerary_quotes q ON q.id=v.quote WHERE v.id=version_id AND q.request=request_id AND v.current AND q.current';
    CREATE FUNCTION trail_fare_instruction(actor uuid,target uuid,request_id uuid,op text,p jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT jsonb_build_object(''prior'',0)';
    CREATE FUNCTION trail_review_action(actor uuid,device uuid,target uuid,request_id uuid,op text,p jsonb) RETURNS jsonb LANGUAGE sql AS
    'SELECT jsonb_build_object(''payment_approved'',true,''version'',v.id,''generation'',v.generation,''currency'',''USD'',''my_amount'',v.plan #> ARRAY[''allocations'',''0'',actor::text])
    FROM trail_itinerary_versions v JOIN trail_itinerary_quotes q ON q.id=v.quote WHERE q.request=request_id';`);
  await db.exec(await readFile(new URL('../migrations/4281_trail_party_funding.sql', import.meta.url), 'utf8'));
  // The payer's booked services, as the service owners report them. Replaces 4281's reader.
  await db.exec(`CREATE TABLE fixture_service_exposure(payer uuid,currency text,known bigint,selected bigint);
    CREATE OR REPLACE FUNCTION public.trail_service_evidence(actor uuid,target uuid,version_id uuid,generation_id bigint,c text) RETURNS jsonb
    LANGUAGE sql AS $f$ SELECT jsonb_build_object('known',coalesce(sum(known),0)::text,'selected',coalesce(sum(selected),0)::text)
      FROM fixture_service_exposure WHERE payer=actor AND currency=c $f$;`);
  await db.exec(await migrationFunction('4305_trail_private_fares.sql', 'trail_claim_funded_fare'));
});

// Node runs these top-level tests serially. Roll back even a failed assertion,
// and check isolation independently of the randomly generated payer IDs.
async function isolated(run: () => Promise<void>) {
  await db.exec('BEGIN');
  try {
    const dirty = await db.query('SELECT 1 FROM trail_party_funding UNION ALL SELECT 1 FROM fixture_service_exposure LIMIT 1');
    assert.equal(dirty.rows.length, 0, 'a prior case left funding or service evidence behind');
    await run();
  } finally {
    await db.exec('ROLLBACK');
  }
}

async function request(db: PGlite, payer: string, cost: number) {
  const request = randomUUID(), quote = randomUUID(), version = randomUUID();
  const plan = { generation: 1, binding: { until: Math.floor(Date.now() / 1000) + 1000 }, allocations: [{ [payer]: cost }] };
  await db.query("INSERT INTO trail_itinerary_requests VALUES($1,true,jsonb_build_object('until',floor(extract(epoch FROM now()))+1000))", [request]);
  await db.query('INSERT INTO trail_itinerary_quotes VALUES($1,$2,true)', [quote, request]);
  await db.query('INSERT INTO trail_itinerary_versions VALUES($1,$2,true,1,$3)', [version, quote, plan]);
  return { request, version, plan };
}

/** The budget the TypeScript owner sends: remaining already net of service exposure (trailFareAuthority). */
function budget(available: number, cost: number, service: { known: number; selected: number }) {
  const remaining = available - service.known + service.selected - cost;
  return { snapshot: { prior: 0 }, service: { known: String(service.known), selected: String(service.selected) },
    extra: String(cost), remaining: String(remaining), currency: 'USD' };
}

const claim = async (db: PGlite, payer: string, trip: string, r: { request: string; version: string; plan: unknown }, b: unknown) =>
  (await db.query<{ v: Record<string, unknown> }>('SELECT trail_claim_funded_fare($1,$2,$3,$4,$5,$6) v',
    [payer, trip, r.request, { version: r.version, generation: 1 }, r.plan, { [payer]: b }])).rows[0]!.v;

test('a service booked after the budget was read makes the claim stale, and the fresh budget counts it', () => isolated(async () => {
    const payer = randomUUID(), trip = randomUUID();
    const r = await request(db, payer, 80);
    const before = budget(1000, 80, { known: 0, selected: 0 });
    // A 450 stay is booked for this payer between the budget read and the claim.
    await db.query("INSERT INTO fixture_service_exposure VALUES($1,'USD',450,0)", [payer]);
    assert.deepEqual(await claim(db, payer, trip, r, before), { error: 'stale' }, 'a budget that does not count the new service cannot dispatch');
    assert.equal((await db.query('SELECT 1 FROM trail_party_funding')).rows.length, 0, 'nothing was reserved');
    const after = budget(1000, 80, { known: 450, selected: 0 });
    assert.equal(after.remaining, '470');
    const ok = await claim(db, payer, trip, r, after);
    assert.equal(ok.reserved, true, JSON.stringify(ok));
}));

test('service exposure that leaves too little for the payer\'s other open claims refuses with budget', () => isolated(async () => {
    const payer = randomUUID(), trip = randomUUID();
    const first = await request(db, payer, 300);
    assert.equal((await claim(db, payer, trip, first, budget(1000, 300, { known: 0, selected: 0 }))).reserved, true);
    // A 450 flight is then booked; the second claim's budget counts it.
    await db.query("INSERT INTO fixture_service_exposure VALUES($1,'USD',450,0)", [payer]);
    const second = await request(db, payer, 200);
    // 1000 - 450 - 200 = 350 remaining, which must also cover the first claim's 300 uncovered: fits.
    assert.equal((await claim(db, payer, trip, second, budget(1000, 200, { known: 450, selected: 0 }))).reserved, true);
    // A further 100 service tips it: 1000 - 550 - 200 = 250 < 300 still open.
    await db.query("UPDATE fixture_service_exposure SET known=550 WHERE payer=$1", [payer]);
    const third = await request(db, payer, 200);
    assert.deepEqual(await claim(db, payer, trip, third, budget(1000, 200, { known: 550, selected: 0 })), { error: 'budget' });
    // The boundary, one minor unit either side: open claims total 500 uncovered (300 + 200).
    await db.query("UPDATE fixture_service_exposure SET known=300 WHERE payer=$1", [payer]);
    assert.deepEqual(await claim(db, payer, trip, third, budget(1000, 200, { known: 301, selected: 0 })), { error: 'stale' });
    assert.deepEqual(await claim(db, payer, trip, await request(db, payer, 201), budget(1000, 201, { known: 300, selected: 0 })), { error: 'budget' }, '1000 - 300 - 201 = 499 < 500');
    const open = async () => (await db.query<{ n: string }>("SELECT sum(uncovered)::text n FROM trail_party_funding WHERE payer=$1 AND closed_at IS NULL", [payer])).rows[0]!.n;
    assert.equal(await open(), '500', 'the refused claims reserved nothing');
    assert.equal((await claim(db, payer, trip, await request(db, payer, 200), budget(1000, 200, { known: 300, selected: 0 }))).reserved, true, '1000 - 300 - 200 = 500 covers exactly 500');
    assert.equal(await open(), '700');
}));

test('credit already selected against a booked service is returned to the budget, not double counted', () => isolated(async () => {
    const payer = randomUUID(), trip = randomUUID();
    const held = await request(db, payer, 400);
    assert.equal((await claim(db, payer, trip, held, budget(1000, 400, { known: 0, selected: 0 }))).reserved, true);
    // 600 of services, of which this review already selected 300 as credit: net exposure 300.
    await db.query("INSERT INTO fixture_service_exposure VALUES($1,'USD',600,300)", [payer]);
    const next = await request(db, payer, 250);
    // 1000 - 600 + 300 - 250 = 450 >= 400 open: fits. Without the selected credit it would be 150 and refuse.
    const b = budget(1000, 250, { known: 600, selected: 300 });
    assert.equal(b.remaining, '450');
    assert.equal((await claim(db, payer, trip, next, b)).reserved, true);
    const wrong = { ...b, service: { known: '600', selected: '0' } };
    const third = await request(db, payer, 10);
    assert.deepEqual(await claim(db, payer, trip, third, { ...wrong, extra: '10' }), { error: 'stale' }, 'a budget that ignores the selected credit is not the current evidence');
}));
