/**
 * CHANGE-05 for the carrier and service owners: a fee-free native release of an
 * original booking races the payer's dispatch claim on the same booking.
 *
 * The release reports `unsubmitted` only when no claim exists. That is the
 * signal that lets central funds go without waiting for a processor outcome, so it
 * must never be true while a claim on the same booking also succeeded. Exactly
 * one side wins: either the claim is refused (conflict) and the release reports
 * unsubmitted, or the claim lands and the release reports it as submitted.
 *
 * Production functions from 4278 (trail_fare_instruction, whose claim path 4281
 * renames to trail_fare_instruction_internal unchanged, and trail_record_fare_release).
 * Only the reviewed context read (trail_fare_context) is stubbed, so the plan
 * stays constant while the race varies.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { openRaceFixture, raceDatabaseConfigured, RACE_ROLES_SQL } from './helpers/nativeTrailFixture.js';

const configured = raceDatabaseConfigured();
test('a native release and a dispatch claim on one booking never both succeed', { skip: !configured }, async () => {
  const db = await openRaceFixture();
  try {
    await db.exec(RACE_ROLES_SQL);
    await db.exec(`CREATE TABLE trail_itinerary_requests(id uuid PRIMARY KEY,trip uuid,payers uuid[],binding jsonb,active boolean);
      CREATE TABLE trail_itinerary_quotes(id uuid PRIMARY KEY,request uuid,current boolean,legs jsonb);
      CREATE TABLE trail_itinerary_versions(id uuid PRIMARY KEY,quote uuid,current boolean,generation int,plan jsonb);
      CREATE TABLE trail_itinerary_contributions(version uuid,person uuid,approved int);`);
    // The tables, the release and the claim command; 4278's other readers need the wider schema.
    const authority = await readFile(new URL('../migrations/4278_trail_fare_authority.sql', import.meta.url), 'utf8');
    const between = (from: string, to: string) => {
      const a = authority.indexOf(from), b = authority.indexOf(to, a + from.length);
      assert.ok(a >= 0 && b > a, `4278 still contains ${from} … ${to}`);
      return authority.slice(a, b);
    };
    await db.exec(between('CREATE TABLE public.trail_fare_bookings', 'CREATE FUNCTION public.trail_fare_context('));
    await db.exec(between('CREATE FUNCTION public.trail_fare_instruction(', '-- A known outcome may arrive after withdrawal.'));
    await db.exec(`CREATE TABLE fixture_context(target uuid PRIMARY KEY, ctx jsonb);
      CREATE OR REPLACE FUNCTION public.trail_fare_context(actor uuid,target uuid,request_id uuid) RETURNS jsonb
      LANGUAGE sql AS 'SELECT ctx FROM fixture_context f WHERE f.target=trail_fare_context.target';
      -- lead: act at once, then keep the transaction (and its row lock) open, so the
      -- other side must block on the booking and decide after this one commits.
      -- follow: start a moment later. neither: a plain race.
      CREATE FUNCTION fixture_compete(release boolean, mode text, actor uuid, target uuid, request uuid, claim jsonb, proof jsonb) RETURNS jsonb
      LANGUAGE plpgsql AS $$
      DECLARE result jsonb;
      BEGIN
        IF mode='follow' THEN PERFORM pg_sleep(0.05); END IF;
        IF release THEN result:=coalesce(trail_record_fare_release(actor,target,proof),'{"release":"refused"}');
        ELSE result:=trail_fare_instruction(actor,target,request,'claim',claim); END IF;
        IF mode='lead' THEN PERFORM pg_sleep(0.25); END IF;
        RETURN result;
      END $$;`);

    const now = Math.floor(Date.now() / 1000);
    let claimedWins = 0, releaseWins = 0;
    for (let i = 0; i < 12; i++) {
      const payer = randomUUID(), trip = randomUUID(), request = randomUUID(), version = randomUUID(), quote = randomUUID();
      const allocation = { amount_minor: 100, currency: 'USD', revision_digest: 'r'.repeat(64), quote_digest: 'q'.repeat(64) };
      const locator = { trip, line: 0, receipt: 'reviewed-leg' };
      await db.query('INSERT INTO fixture_context VALUES($1,$2)', [trip, {
        can_authorize: true, version, quote, generation: 1, revision: 1, valid_until: now + 1000,
        lines: [{ line: 0, provider: 'carrier', allocation, shares: { [payer]: 100 }, locator }],
      }]);
      const base = { version, quote, generation: 1, revision: 1, line: 0, issuer: 'carrier', allocation,
        booking: 'booking-' + i, receipt: 'native-receipt-' + i, until: now + 500, settlement: { processor: 'fake', chargeModel: 'platform' } };
      const authorized = (await db.query<{ v: { id?: string; error?: string } }>(
        "SELECT trail_fare_instruction($1,$2,$3,'authorize',$4) v", [payer, trip, request, base])).rows[0]!.v;
      assert.ok(authorized.id, JSON.stringify(authorized));
      const claim = { ...base, instruction: authorized.id, checkout_digest: 'c'.repeat(64) };
      const proof = { issuer: 'carrier', booking: base.booking, locator, native_receipt: base.receipt,
        state: 'canceled', billing: 'void_uncaptured', retained_minor: 0, void_receipt: 'void-' + i };
      // i%3: 0 = claim leads, 1 = release leads, 2 = a plain race; session order alternates.
      const leader = i % 3 === 0 ? false : i % 3 === 1 ? true : null;
      const order = i % 2 === 0 ? [true, false] : [false, true];
      const mode = (release: boolean) => leader === null ? 'race' : release === leader ? 'lead' : 'follow';
      const rows = await db.concurrent('SELECT fixture_compete($1,$2,$3,$4,$5,$6,$7) v',
        order.map(release => [release, mode(release), payer, trip, request, claim, proof]));
      const released = rows[order.indexOf(true)]!.v as { unsubmitted?: boolean };
      const claimed = rows[order.indexOf(false)]!.v as { claimed?: boolean; error?: string };
      const landed = claimed.claimed === true;
      assert.equal(typeof released.unsubmitted, 'boolean', 'the release itself always records: ' + JSON.stringify(released));
      if (leader !== null) assert.equal(landed, leader === false, 'the leading side wins after the follower waits on its lock');
      if (landed) {
        claimedWins++;
        assert.equal(released.unsubmitted, false, 'a landed claim cannot be reported as unsubmitted');
      } else {
        releaseWins++;
        assert.deepEqual(claimed, { error: 'conflict' });
        assert.equal(released.unsubmitted, true);
      }
      // Either way the booking is now released and no later claim can land.
      const after = (await db.query<{ v: { error?: string } }>("SELECT trail_fare_instruction($1,$2,$3,'claim',$4) v",
        [payer, trip, request, { ...claim, checkout_digest: 'd'.repeat(64) }])).rows[0]!.v;
      assert.deepEqual(after, { error: 'conflict' });
      const state = (await db.query<{ receipt: string; claimed: boolean }>(
        `SELECT b.cancellation_receipt receipt, g.claimed_at IS NOT NULL claimed FROM trail_fare_bookings b
         JOIN trail_fare_instructions g USING(issuer,booking) WHERE b.booking=$1`, [base.booking])).rows;
      assert.deepEqual(state, [{ receipt: 'void-' + i, claimed: landed }]);
    }
    assert.equal(claimedWins + releaseWins, 12);
    assert.ok(claimedWins >= 4 && releaseWins >= 4, `both interleavings ran: claim ${claimedWins}, release ${releaseWins}`);
  } finally { await db.close(); }
});
