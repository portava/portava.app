import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { VideoSegmentNativeCluster } from "./memoryVideoSegmentsPostgresFixture.js";

const bin = process.env.PORTAVA_TEST_POSTGRES_BIN;
const cluster = bin ? new VideoSegmentNativeCluster(bin) : undefined;
const buddy = "10000000-0000-4000-8000-000000000001";
const pkg = "20000000-0000-4000-8000-000000000001";

async function query(sql: string) {
  const session = cluster!.session();
  try { return await session.query(sql); } finally { await session.close(); }
}

describe("RAB booking terms and occupancy in PostgreSQL", { skip: !bin && "requires PORTAVA_TEST_POSTGRES_BIN" }, () => {
  before(async () => {
    await cluster!.start();
    await query(`
      CREATE TABLE rent_buddy_profiles(id uuid PRIMARY KEY, hourly_rate_usd numeric(10,2));
      CREATE TABLE rent_buddy_packages(id uuid PRIMARY KEY, buddy_id uuid, is_active boolean,
        admin_review_status text, price_usd numeric(10,2), duration_h numeric(4,1), category text, max_group int);
      CREATE TABLE rent_buddy_bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buddy_id uuid NOT NULL,
        booking_date date NOT NULL, start_time time, duration_h numeric(4,1) NOT NULL,
        status text NOT NULL, total_usd numeric(10,2) NOT NULL, package_id uuid, category text, group_size int);
      INSERT INTO rent_buddy_profiles VALUES ('${buddy}',25);
      INSERT INTO rent_buddy_packages VALUES ('${pkg}','${buddy}',true,'approved',80,2,'city',4);
    `);
    await query(readFileSync(new URL("../migrations/4023_rab_booking_terms_and_occupancy.sql", import.meta.url), "utf8"));
  });
  after(async () => { await cluster?.close(); });

  function insert(start: string, status: string, total: number) {
    return `INSERT INTO rent_buddy_bookings(buddy_id,booking_date,start_time,duration_h,
      status,total_usd,package_id,category,group_size,reviewed_total_minor)
      VALUES ('${buddy}','2030-12-10','${start}',2,'${status}',${total},'${pkg}','city',1,${total * 100});`;
  }
  it("rejects a stale reviewed amount at the database write", async () => {
    await assert.rejects(query(insert("12:00", "requested", 50)), /booking_terms_changed/);
    await query(insert("12:00", "requested", 80));
  });
  it("admits one overlapping assignment and permits an adjacent appointment", async () => {
    const results = await Promise.allSettled([
      query(insert("13:00", "scheduled", 80)), query(insert("14:00", "scheduled", 80)),
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected");
    assert.match(String(rejected?.reason), /rab_active_booking_no_overlap/);
    const next = results[0].status === "fulfilled" ? "15:00" : "16:00";
    await query(insert(next, "scheduled", 80));
    assert.equal(await query("SELECT count(*) FROM rent_buddy_bookings WHERE status='scheduled';"), "2");
  });
});
