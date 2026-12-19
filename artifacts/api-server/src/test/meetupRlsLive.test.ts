/**
 * meetupRlsLive.test.ts — no client reads or writes a meetup except through the API.
 *
 * Needs migration 4399 on the target database. This suite used to measure the access matrix of the
 * policies of 2460, 2461 and 2462 (creator, invitee, outsider, anon). Those policies are still
 * there, without a client right to work on: the API decides who may make, see and answer a meetup.
 * So a read or write by anybody, the creator included, is refused with 42501, and the service role
 * does both.
 *
 * Live-DB suite: kept out of the curated npm test list; run by the live-DB job.
 * Run: node --import tsx/esm --env-file-if-exists=.env --test src/test/meetupRlsLive.test.ts
 */
import "../lib/ciSupabaseGuard.mjs";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { purgeFixtureUsers, purgeFixtureRowsDetailed, fixtureEmail, fixtureLabel } from "./liveFixtureUsers.js";

const SUPABASE_URL = process.env.SUPABASE_URL ?? "";
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? "";
const CREDS_AVAILABLE = Boolean(SUPABASE_URL && SERVICE_ROLE_KEY && ANON_KEY);
if (!CREDS_AVAILABLE) console.warn("\n[meetupRlsLive] SKIPPING — no live credentials.\n");

function adminClient(): SupabaseClient { return createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } }); }
function anonClient(): SupabaseClient { return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } }); }
function userClient(t: string): SupabaseClient {
  return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${t}` } } });
}

const PREFIX = "meetup_rls_test_";
const PASSWORD = "test-password-123";
const TITLE_BASES = [`${PREFIX}m1`, `${PREFIX}m2`];
const T_M1 = fixtureLabel(`${PREFIX}m1`);
const T_M2 = fixtureLabel(`${PREFIX}m2`);
const USER_TAGS = ["creator", "going", "pending", "outsider"] as const;
type Tag = (typeof USER_TAGS)[number];

const users: Record<Tag, { id: string; token: string }> = {} as any;
let M1 = "", M2 = "", OPT = "";

async function makeUser(tag: string): Promise<{ id: string; token: string }> {
  const sc = adminClient();
  const email = fixtureEmail(`${PREFIX}${tag}@example.com`);
  const { data: c, error: cErr } = await sc.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (cErr || !c?.user) throw new Error(`createUser(${tag}): ${cErr?.message}`);
  const id = c.user.id;
  const { error: pErr } = await sc.from("profiles").upsert({ id, handle: fixtureLabel(`${PREFIX}${tag}`), username: fixtureLabel(`${PREFIX}${tag}`), name: `mrls ${tag}` }, { onConflict: "id" });
  if (pErr) throw new Error(`profile(${tag}): ${pErr.message}`);
  const { data: s, error: sErr } = await anonClient().auth.signInWithPassword({ email, password: PASSWORD });
  if (sErr || !s?.session) throw new Error(`signIn(${tag}): ${sErr?.message}`);
  return { id, token: s.session.access_token };
}

before(async () => {
  if (!CREDS_AVAILABLE) return;
  const sc = adminClient();
  await purgeFixtureUsers(sc, USER_TAGS.map((t) => fixtureEmail(`${PREFIX}${t}@example.com`)));
  for (const t of USER_TAGS) users[t] = await makeUser(t);
  const { data: m1, error: e1 } = await sc.from("meetups").insert({ creator_id: users.creator.id, title: T_M1, visibility: "invitees", status: "active" }).select("id").single();
  if (e1) throw new Error(`fixture meetup 1: ${e1.message}`);
  M1 = (m1 as any).id;
  const { data: m2, error: e2 } = await sc.from("meetups").insert({ creator_id: users.creator.id, title: T_M2, visibility: "invitees", status: "active" }).select("id").single();
  if (e2) throw new Error(`fixture meetup 2: ${e2.message}`);
  M2 = (m2 as any).id;
  const { error: iErr } = await sc.from("meetup_invites").insert([
    { meetup_id: M1, user_id: users.going.id, status: "going" },
    { meetup_id: M1, user_id: users.pending.id, status: "pending" },
  ]);
  if (iErr) throw new Error(`fixture invites: ${iErr.message}`);
  const { data: opt, error: oErr } = await sc.from("meetup_time_options").insert({ meetup_id: M1, proposed_date: "2026-10-01", time_block: "evening" }).select("id").single();
  if (oErr) throw new Error(`fixture option: ${oErr.message}`);
  OPT = (opt as any).id;
});

after(async () => {
  if (!CREDS_AVAILABLE) return;
  const sc = adminClient();
  for (const id of [M1, M2]) if (id) await sc.from("meetups").delete().eq("id", id); // invites + options cascade
  await purgeFixtureRowsDetailed(sc, "meetups", "title", TITLE_BASES);
  await purgeFixtureUsers(sc, USER_TAGS.map((t) => fixtureEmail(`${PREFIX}${t}@example.com`)));
});

function assertDenied(error: any, what: string): void {
  assert.ok(error, `${what}: expected an RLS refusal, got success — the boundary is open`);
  const code = String(error.code ?? ""); const msg = String(error.message ?? "").toLowerCase();
  assert.ok(code === "42501" || msg.includes("row-level security"), `${what}: expected 42501, got code=${code} msg=${error.message}`);
}

describe("meetups are closed to clients (4399)", { skip: !CREDS_AVAILABLE }, () => {
  it("nobody reads meetups, invitations, options or votes directly: the API does (4399)", async () => {
    for (const client of [...USER_TAGS.map((t) => userClient(users[t].token)), anonClient()]) {
      for (const table of ["meetups", "meetup_invites", "meetup_time_options", "meetup_time_votes"]) {
        assertDenied((await client.from(table).select("id").limit(1)).error, `${table} read`);
      }
    }
  });

  it("nobody writes an invitation: not the outsider for themselves, not the creator", async () => {
    for (const t of ["outsider", "creator"] as const) {
      const { error } = await userClient(users[t].token).from("meetup_invites").insert({ meetup_id: M1, user_id: users.outsider.id });
      assertDenied(error, `invite by ${t}`);
    }
    const { data } = await adminClient().from("meetup_invites").select("id").eq("meetup_id", M1).eq("user_id", users.outsider.id);
    assert.equal((data ?? []).length, 0, "no client-made row may exist");
  });

  it("an invitee cannot re-point their invitation at another meetup", async () => {
    const { error } = await userClient(users.going.token).from("meetup_invites").update({ meetup_id: M2 }).eq("meetup_id", M1).eq("user_id", users.going.id);
    assertDenied(error, "re-point");
    const { data } = await adminClient().from("meetup_invites").select("meetup_id").eq("user_id", users.going.id);
    assert.deepEqual((data ?? []).map((r: any) => r.meetup_id), [M1]);
  });

  it("an invitee neither answers nor removes their invitation directly", async () => {
    const mine = () => userClient(users.pending.token).from("meetup_invites");
    assertDenied((await mine().update({ status: "maybe" }).eq("meetup_id", M1).eq("user_id", users.pending.id)).error, "answer");
    assertDenied((await mine().delete().eq("meetup_id", M1).eq("user_id", users.pending.id)).error, "remove");
    const { data } = await adminClient().from("meetup_invites").select("status").eq("meetup_id", M1).eq("user_id", users.pending.id);
    assert.deepEqual((data ?? []).map((r: any) => r.status), ["pending"]);
  });

  it("nobody votes directly; the service role can record the same vote", async () => {
    const sc = adminClient();
    for (const t of USER_TAGS) {
      const row = { option_id: OPT, user_id: users[t].id, vote: "yes" };
      assertDenied((await userClient(users[t].token).from("meetup_time_votes").insert(row)).error, `vote by ${t}`);
      const { data: twin, error: twinErr } = await sc.from("meetup_time_votes").insert(row).select("id").single();
      assert.ifError(twinErr);
      await sc.from("meetup_time_votes").delete().eq("id", (twin as any).id);
    }
    const { data } = await sc.from("meetup_time_votes").select("id").eq("option_id", OPT);
    assert.equal((data ?? []).length, 0);
  });
});
