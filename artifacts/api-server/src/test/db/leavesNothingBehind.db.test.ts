/**
 * The database suites share one database. A clean-up that stops halfway must not leave an account or a changed
 * switch to the next suite: some refuse to start while an account is there, and a database may have switches on.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { HAVE_DB, exec, idList, rows, scalar } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const API = fileURLToPath(new URL("../../../", import.meta.url));

/** Runs the suite as a program of its own on the copy. It must end, fail for `why`, and leave accounts and switches as they were. */
function failsAndLeavesNothing(url: string, file: string, why: RegExp, only?: string): string {
  const switches = () => rows("SELECT flag, enabled, metadata, md5(description) AS words FROM public.feature_flags ORDER BY flag");
  const people = () => rows("SELECT email FROM auth.users ORDER BY email");
  const found = switches(), before = people();
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const asOwnGroup = { cwd: API, encoding: "utf8", env: { ...env, LOCAL_DB_URL: url }, detached: true, timeout: 180_000 } as const;
  const run = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", "--test-reporter=tap", ...(only ? [`--test-name-pattern=${only}`] : []), `src/test/db/${file}`], asOwnGroup);
  if (run.error) try { process.kill(-run.pid, "SIGKILL"); } catch { /* all of it has ended */ }
  assert.ifError(run.error); // a server or another program that the suite left running keeps it from ending
  assert.match(run.stdout, why);
  assert.notEqual(run.status, 0, "the failed clean-up still shows");
  assert.deepEqual(people(), before, "an account stayed behind");
  assert.deepEqual(switches(), found);
  return run.stdout;
}

it("a suite whose clean-up stops leaves no account and every switch as it found it, and stays red", { skip: !HAVE_DB }, () =>
  onOwnCopy("leaves_nothing", async (url) => {
    exec(`INSERT INTO public.feature_flags (flag, enabled, description) VALUES ('kept_on', true, 'a'), ('kept_off', false, 'b'), ('kept_removed', true, 'c');
      ALTER TABLE public.profiles ADD CONSTRAINT no_profile_for_refused CHECK (name <> 'refused') NOT VALID;`);
    const guards = () => scalar("SELECT md5(string_agg(tgrelid::text || tgname::text || tgenabled::text, ',' ORDER BY oid)) FROM pg_trigger");
    const armed = guards();
    const said = failsAndLeavesNothing(url, "fixtures/stoppedCleanUp.ts", /column "no_such_column" does not exist/);
    assert.match(said, /^ok 1 - does its work/m);
    assert.equal(guards(), armed, "every guard is armed again");
  }));

for (const [suite, table, only, switches, result = "ok"] of [
  ["withdrawnAcrossProcesses", "posts", "a post that its author takes off the event", ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED"]],
  ["safeReturnAccess", "message_threads", "a suspended contact is refused", ["safe_return_enabled", "safe_return_live_share_enabled", "safe_return_trusted_circle_alerts_enabled"]],
  ["mediaDerivativeQueue", "media_assets", "SKIP LOCKED claims", ["media_derivative_jobs_enabled"]],
  ["guardedLiveSuites.http", "compass_memories", "Compass memories", []],
  ["rentBuddySafetyExitParity", "message_threads", "pressing both buttons, from both sides", [], "not ok"], // cleans up inside the case
] as [string, string, string, string[], string?][]) {
  it(`${suite} leaves nothing either when the database refuses its clean-up`, { skip: !HAVE_DB }, () =>
    onOwnCopy("refused_clean_up", async (url) => {
      exec(`UPDATE public.feature_flags SET enabled = false WHERE flag IN (${idList(switches)});
        CREATE FUNCTION public.no_clean_up() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'the clean-up is refused'; END$$;
        CREATE TRIGGER no_clean_up BEFORE DELETE ON public.${table} FOR EACH STATEMENT EXECUTE FUNCTION public.no_clean_up();`);
      const said = failsAndLeavesNothing(url, `${suite}.db.test.ts`, /the clean-up is refused/, only);
      assert.match(said, new RegExp(`^ *${result} \\d+ - ${only}`, "m"));
    }));
}
