/**
 * paymentDrafts: the drafts of the booking payments that are in the database a release suite runs on.
 * Not a test file.
 *
 * They have no migration numbers yet (fixtures/*Proposal.sql), so the release is tested without them. It has to hold with them
 * as well, and then two things that its suites do by themselves are refused: taking 4394 or 4393 back while a draft stands on it,
 * and writing one more payment row past checkout. Both helpers look at what is installed, and do nothing where no draft is.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";

/** Those that stand on Finance's migrations, in the order in which they go in, each with something that it alone brings. */
const ON_FINANCE = {
  rabDuplicateDecisions: "to_regprocedure('public.rab_duplicate_standing(uuid)')",
  rabChangeFinance: "to_regclass('public.rab_finance_obligations')",
  bookingSupplementaryCapture: "to_regclass('public.rab_supplementary_charges')",
  bookingMaterialChangeFinanceLink: "to_regclass('public.rab_material_change_payment_state')",
};
/** Their rules about a new payment row: no second attempt while another one can still be charged, and what each capture is. */
const ON_A_PAYMENT = ["rab_one_open_attempt", "zz_rab_classify_capture"];

type Db = Pick<pg.Client, "query">;
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");

/** What takes the drafts off that stand on 4393 and 4394, the last one first, and what puts them back on. Null where none is installed. */
export async function draftsOnFinance(db: Db): Promise<{ readonly off: string; readonly on: string } | null> {
  const marks = Object.entries(ON_FINANCE).map(([name, mark]) => `${mark} IS NOT NULL AS "${name}"`), there = (await db.query(`SELECT ${marks.join()}`)).rows[0] as Record<string, boolean>;
  const installed = Object.keys(ON_FINANCE).filter((name) => there[name]);
  if (installed.length === 0) return null;
  return { off: [...installed].reverse().map((name) => text(`${name}RollbackProposal`)).join("\n"), on: installed.map((name) => text(`${name}Proposal`)).join("\n") };
}

/** Write a payment row that an older server could have left beside another attempt of its booking. Only the drafts' own rules rest meanwhile: every rule of the release is asked, as without them. */
export async function besideTheDrafts<T>(db: Db, write: () => Promise<T>): Promise<T> {
  const { rows } = await db.query("SELECT tgname FROM pg_trigger WHERE tgrelid='public.rent_buddy_booking_payments'::regclass AND tgname=ANY($1)", [ON_A_PAYMENT]);
  const all = (how: "DISABLE" | "ENABLE") => rows.map((r) => `ALTER TABLE public.rent_buddy_booking_payments ${how} TRIGGER ${r.tgname as string};`).join("");
  await db.query(`BEGIN;${all("DISABLE")}`);
  try {
    const done = await write();
    await db.query(`${all("ENABLE")}COMMIT`);
    return done;
  } catch (e) { await db.query("ROLLBACK"); throw e; }
}
