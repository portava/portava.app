/**
 * Tables that the server names and that exist only as a proposal: no migration number yet, so no database has them. The
 * server works without them (test/fixtures/unappliedSchemaReads.json says how). check:write-path-columns reads a hosted
 * database and would stay red for them, whatever else a change does.
 *
 * It lets one of these be absent, and names it in every run. Once the table is there, its columns are checked like all others.
 * When a proposal becomes a numbered migration, its entry goes: schemaColumnProductionScan.test.ts fails until it does.
 */
export const PROPOSED_TABLES: ReadonlyMap<string, string> = new Map([
  // What an administrator decided about a gem is in moderation_actions as well, and is read from there.
  ["hidden_gem_admin_levels", "src/test/db/fixtures/hiddenGemAdminLevelProposal.sql"],
  // Without the notes no recording is cleaned up. Apply it only when the app that knows the answer is out: see the file.
  ["voice_upload_notes", "src/test/db/proposals/voice_upload_notes.sql"],
]);
