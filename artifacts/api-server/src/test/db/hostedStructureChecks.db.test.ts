/**
 * The checks that otherwise run only against the hosted CI database, against a replayed one: the
 * client rights contract, the columns and tables the server names, the columns the migrations declare
 * and the probe of the rank events. The programs are the real ones and only their connection is a
 * stand-in (helpers/managementApiStub.mjs). The database is a copy, because each program reads through
 * its own connection. Synthetic rows, no real project.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { runHostedCheck } from "../helpers/runSchemaAudit.ts";
import { PROPOSED_TABLES } from "../../scripts/lib/proposedTables.js";
import { HAVE_DB, exec } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

/** PostgreSQL 16 replay omits the optional vector migration. Unnumbered proposals are checked separately. */
const WAITING = ["media_visual_embeddings", "media_visual_index_consents"];

describe("the hosted structure checks on a replayed database", { skip: !HAVE_DB }, () => {
  it("agree with what the migrations build", () => onOwnCopy("hosted_checks", async (url) => {
    const run = (script: string) => runHostedCheck(script, { STUB_PSQL_URL: url });

    const rights = run("checkAuthorizationContract.ts");
    assert.equal(rights.status, 0, rights.text.slice(-3000));
    // The read rule of the earlier review design may be there, in exactly its own form.
    exec(`ALTER TABLE public.rent_buddy_reviews ADD COLUMN IF NOT EXISTS anonymous_public_id uuid;
      DROP POLICY IF EXISTS rb_anonymous_review_read ON public.rent_buddy_reviews;
      CREATE POLICY rb_anonymous_review_read ON public.rent_buddy_reviews AS RESTRICTIVE FOR SELECT TO anon, authenticated
        USING (anonymous_public_id IS NULL OR reviewer_id = (SELECT auth.uid()));`);
    const earlier = run("checkAuthorizationContract.ts");
    assert.equal(earlier.status, 0, earlier.text.slice(-3000));
    // CONTROL: one right given back, one policy more, and the earlier rule with another expression.
    exec(`GRANT UPDATE (caption) ON public.post_media TO authenticated;
      ALTER POLICY rb_anonymous_review_read ON public.rent_buddy_reviews USING (true);
      CREATE POLICY control_open ON public.trip_join_requests FOR DELETE TO authenticated USING (true);`);
    const opened = run("checkAuthorizationContract.ts");
    assert.equal(opened.status, 1);
    assert.match(opened.text, /\[post_media\][^\n]*caption/);
    assert.match(opened.text, /\[trip_join_requests\][^\n]*control_open/);
    assert.match(opened.text, /\[rent_buddy_reviews\][^\n]*rb_anonymous_review_read/);

    const declared = run("checkMissingLiveColumns.ts");
    assert.equal(declared.status, 0, declared.text.slice(-3000));

    const absent = (text: string) => [...text.matchAll(/^ {2}([a-z_]+)\n {6}src\//gm)].map((m) => m[1]);
    // 4463 is part of the joined chain. Check the table directly even if a reader moves.
    exec("SELECT user_stamp_id, style, revision FROM public.passport_stamp_styles LIMIT 0;");
    const written = run("checkWritePathColumns.ts");
    assert.deepEqual(absent(written.text), WAITING, written.text.slice(-3000));
    for (const [table, proposal] of PROPOSED_TABLES) assert.ok(written.text.includes(`⚠ ${table} is not in this database: a proposal without a migration number (${proposal}).`), table);
    assert.doesNotMatch(written.text, /unresolvable write\/read sites \(not in|Stale UNRESOLVED_ALLOWLIST|COLUMNS missing/i);
    // CONTROL: a column the server reads by name, and a proposed table that is there and lacks one.
    exec("ALTER TABLE public.user_location_state RENAME COLUMN last_known_at TO control_renamed; CREATE TABLE public.voice_upload_notes (path text);");
    const changed = run("checkWritePathColumns.ts").text;
    assert.match(changed, /user_location_state\.last_known_at/);
    assert.match(changed, /voice_upload_notes\.owner_id/);
    assert.doesNotMatch(changed, /⚠ voice_upload_notes/);

    exec("INSERT INTO auth.users(id, email) VALUES ('00000000-0000-4000-8000-00000000c4ec', 'hosted-checks@example.test');");
    const surfaces = run("checkRankEventsSurfaces.ts");
    assert.equal(surfaces.status, 0, surfaces.text.slice(-3000));
  }));
});
