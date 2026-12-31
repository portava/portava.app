import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

const root = new URL("../../../../", import.meta.url);
const load = async () => {
  const moduleUrl = new URL("../../scripts/required-ci-test-registration.mjs", import.meta.url);
  const runtime = await import(moduleUrl.href) as {
    requiredCiTestFiles: (scripts: Record<string, string>, workflow: string) => Set<string>;
  };
  const { scripts } = JSON.parse(await readFile(new URL("artifacts/api-server/package.json", root), "utf8"));
  const workflow = await readFile(new URL(".github/workflows/ci.yml", root), "utf8");
  return { ...runtime, scripts: scripts as Record<string, string>, workflow };
};

it("the isolated replay and primary test database both provide 4414's Auth session table", async () => {
  const table = async (file: string) => {
    const sql = await readFile(new URL(file, import.meta.url), "utf8");
    const definition = /CREATE TABLE IF NOT EXISTS auth\.sessions\s*\([\s\S]*?\);/.exec(sql)?.[0];
    assert.ok(definition, file);
    assert.match(definition, /user_id uuid NOT NULL REFERENCES auth\.users\(id\)/);
    assert.match(definition, /not_after timestamptz/);
    return definition.replace(/\s+/g, " ");
  };
  assert.equal(await table("./db/pressedLayoverDb.ts"), await table("../../scripts/local-db/shim.sql"));
});

describe("required CI test registration cannot substitute optional or missing execution", () => {
  it("recognizes the exact required Media native command, not arbitrary focused scripts", async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    assert.deepEqual([...requiredCiTestFiles(scripts, workflow)], [
      "src/test/mediaCaptionTranslationHardDelete.native.test.ts",
      "src/test/accountDeletionMediaBoundary.native.test.ts",
      "src/test/memoryImportBatches.pglite.test.ts",
      "src/test/memoryFromOwnMedia.pglite.test.ts",
      "src/test/mediaAdaptiveEncoding.real.test.ts",
      "src/test/inputOutcomeConsent.postgres.test.ts",
      "src/test/wallOutcomeConsent.postgres.test.ts",
      "src/test/mediaEventPrivacy.postgres.test.ts",
      "src/test/storyPublication.native.test.ts",
    ]);
  });

  for (const script of ["test:memory-import-sql", "test:account-media-native", "test:media-encoding", "test:input-outcome-native", "test:wall-outcome-native", "test:media-events-native", "test:story-publication-native"]) {
    for (const [label, change] of [
      ["missing", () => ""],
      ["filtered", (command: string) => command + " --test-only"],
      ["wrong file", (command: string) => command.replace(/src\/test\/\S+/, "src/test/unrelated.test.ts")],
      ["masked failure", (command: string) => command + " || true"],
    ] as const) it(`refuses ${label} ${script}`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      assert.throws(() => requiredCiTestFiles({ ...scripts, [script]: change(scripts[script]!) }, workflow), /Mandatory (?:account Media or encoding|native) command/);
    });
  }

  for (const name of [
    "Require native Story publication receipt suite", "Require native account media erasure suite", "Require reusable memory import SQL suite", "Cache pinned media encoding source archives",
    "Build verified media encoding tools", "Require real media encoding suite",
  ]) {
    for (const [label, replace] of [
      ["condition", (step: string) => step.replace("\n", "\n        if: false\n")],
      ["optional", (step: string) => step.replace("\n", "\n        continue-on-error: true\n")],
      ["quoted condition", (step: string) => step.replace("\n", '\n        "if": false\n')],
      ["missing", () => ""],
      ["duplicate", (step: string) => step + "\n\n" + step],
      ["commented", (step: string) => step.replace("      - name:", "      # - name:")],
    ] as const) it(`refuses ${label} ${name}`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      const step = workflow.split(/(?=^      - )/m).find(part => part.startsWith(`      - name: ${name}\n`))!.split("\n\n")[0]!;
      assert.ok(step);
      assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(step, replace(step))));
    });
  }

  for (const [before, after] of [
    ["test:account-media-native 2>&1", "test:unrelated 2>&1"],
    ["test:media-encoding 2>&1", "test:unrelated 2>&1"],
    ["FFMPEG_PATH: ${{ steps.media-encoding.outputs.ffmpeg }}", "FFMPEG_PATH: /unverified/ffmpeg"],
    ["FFPROBE_PATH: ${{ steps.media-encoding.outputs.ffprobe }}", "FFPROBE_PATH: /unverified/ffprobe"],
    ['tee "$RUNNER_TEMP/account-media-native.log"', 'tee "$RUNNER_TEMP/account-media-native.log" || true'],
    ['tee "$RUNNER_TEMP/media-encoding.log"', 'tee "$RUNNER_TEMP/media-encoding.log" || true'],
    ["media-encoding-source-v1-b2751fcc", "media-encoding-source-v1-unknown"],
    ["      - name: Cache pinned media encoding source archives\n", "      - name: Cache pinned media encoding source archives\n        restore-keys: media-encoding-source-\n"],
  ] as const) it(`refuses changed account Media or encoding evidence: ${before}`, async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    assert.ok(workflow.includes(before));
    assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(before, after)));
  });

  for (const [name, predecessor] of [
    ["Require native Story publication receipt suite", "Build verified PostgreSQL for native Memory tests"],
    ["Require native account media erasure suite", "Build verified PostgreSQL for native Memory tests"],
    ["Build verified media encoding tools", "Cache pinned media encoding source archives"],
    ["Require real media encoding suite", "Build verified media encoding tools"],
  ]) it(`refuses ${name} before its preparation`, async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    const step = workflow.split(/(?=^      - )/m).find(part => part.startsWith(`      - name: ${name}\n`))!.split("\n\n")[0]!;
    const moved = workflow.replace(step, "").replace(`      - name: ${predecessor}\n`, `${step}\n\n      - name: ${predecessor}\n`);
    assert.throws(() => requiredCiTestFiles(scripts, moved));
  });

  it("keeps required real encoding and account erasure out of optional ordinary execution", async () => {
    const { scripts } = await load();
    for (const script of [scripts.pretest!, scripts.test!]) {
      assert.ok(!script.includes("mediaAdaptiveEncoding.real.test.ts"));
      assert.ok(!script.includes("accountDeletionMediaBoundary.native.test.ts"));
    }
  });

  for (const [label, change] of [
    ["missing command", () => ""],
    ["filtered command", (command: string) => command + " --test-only"],
    ["wrong profile", (command: string) => command.replace("media-translation ", "review ")],
    ["different file", (command: string) => command.replace("mediaCaptionTranslationHardDelete.native", "unrelated")],
  ] as const) it(`refuses ${label}`, async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    assert.throws(() => requiredCiTestFiles({ ...scripts, "test:media-translation-native": change(scripts["test:media-translation-native"]!) }, workflow), /Mandatory Media native command/);
  });

  for (const [label, before, after] of [
    ["job condition", "  api-server-tests:\n", "  api-server-tests:\n    if: false\n"],
    ["optional job", "  api-server-tests:\n", "  api-server-tests:\n    continue-on-error: true\n"],
    ["missing job", "  api-server-tests:\n", "  other-job:\n"],
    ["step condition", "      - name: Require native media translation deletion suite\n", "      - name: Require native media translation deletion suite\n        if: false\n"],
    ["optional step", "      - name: Require native media translation deletion suite\n", "      - name: Require native media translation deletion suite\n        continue-on-error: true\n"],
    ["commented step", "      - name: Require native media translation deletion suite\n", "      # - name: Require native media translation deletion suite\n"],
    ["wrong command", "test:media-translation-native 2>&1", "test:unrelated 2>&1"],
    ["ignored failure", 'tee "$RUNNER_TEMP/media-translation-native.log"', 'tee "$RUNNER_TEMP/media-translation-native.log" || true'],
    ["wrong runtime", "          PORTAVA_TEST_POSTGRES_BIN: ${{ steps.memory-postgres.outputs.bin }}\n          TMPDIR: /tmp\n        run: |\n          set -euo pipefail\n          bash .github/scripts/pnpm-run.sh artifacts/api-server @workspace/api-server test:media-translation-native", "          PORTAVA_TEST_POSTGRES_BIN: /unverified\n          TMPDIR: /tmp\n        run: |\n          set -euo pipefail\n          bash .github/scripts/pnpm-run.sh artifacts/api-server @workspace/api-server test:media-translation-native"],
    ["optional preparation", "      - name: Build verified PostgreSQL for native Memory tests\n", "      - name: Build verified PostgreSQL for native Memory tests\n        if: false\n"],
    ["missing preparation", "      - name: Build verified PostgreSQL for native Memory tests\n", "      - name: Unverified preparation\n"],
  ] as const) it(`refuses ${label}`, async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    assert.ok(workflow.includes(before));
    assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(before, after)));
  });

  it("refuses a duplicated required step", async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    const step = workflow.split(/(?=^      - )/m).find(part => part.startsWith("      - name: Require native media translation deletion suite\n"))!;
    const end = step.indexOf("\n\n");
    const duplicate = end < 0 ? step : step.slice(0, end);
    assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(duplicate, duplicate + "\n" + duplicate)));
  });

  for (const key of ['"if"', "'if'", "if ", '"continue-on-error"', "'continue-on-error'", "continue-on-error "]) {
    it(`refuses noncanonical optional job key ${key}`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      const value = key.includes("if") ? "false" : "true";
      assert.throws(() => requiredCiTestFiles(scripts, workflow.replace("  api-server-tests:\n", `  api-server-tests:\n    ${key}: ${value}\n`)));
    });
    it(`refuses noncanonical optional preparation key ${key}`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      const value = key.includes("if") ? "false" : "true";
      const start = "      - name: Build verified PostgreSQL for native Memory tests\n";
      assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(start, `${start}        ${key}: ${value}\n`)));
    });
  }

  for (const header of ["    <<: *optional-job\n", "    ? if\n    : false\n", "    steps: []\n", "    runs-on: unverified-runner\n"]) {
    it(`refuses unreviewed job-header structure ${header.trim()}`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      assert.throws(() => requiredCiTestFiles(scripts, workflow.replace("  api-server-tests:\n", `  api-server-tests:\n${header}`)));
    });
  }

  for (const line of ["          exit 0\n", "          true ||\n"]) {
    it(`refuses extra preparation instructions ${line.trim()}`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      const command = "          node .github/scripts/prepare-memory-native-postgres.mjs 2>&1";
      assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(command, line + command)));
    });
  }

  for (const property of ['if: false', '"if": false', 'if : false', 'continue-on-error: true', '"continue-on-error": true', 'continue-on-error : true']) {
    it(`refuses late job property ${property} after an unrelated step`, async () => {
      const { requiredCiTestFiles, scripts, workflow } = await load();
      const boundary = "  api-server-local-db:\n";
      assert.ok(workflow.includes(boundary));
      const late = `      - name: Synthetic harmless later step\n        run: echo test\n    ${property}\n\n`;
      assert.throws(() => requiredCiTestFiles(scripts, workflow.replace(boundary, late + boundary)));
    });
  }

  it("accepts unrelated ordinary later steps without job properties", async () => {
    const { requiredCiTestFiles, scripts, workflow } = await load();
    const boundary = "  api-server-local-db:\n";
    const late = "      - name: Synthetic harmless later step\n        run: echo test\n\n";
    assert.deepEqual([...requiredCiTestFiles(scripts, workflow.replace(boundary, late + boundary))], [
      "src/test/mediaCaptionTranslationHardDelete.native.test.ts",
      "src/test/accountDeletionMediaBoundary.native.test.ts",
      "src/test/memoryImportBatches.pglite.test.ts",
      "src/test/memoryFromOwnMedia.pglite.test.ts",
      "src/test/mediaAdaptiveEncoding.real.test.ts",
      "src/test/inputOutcomeConsent.postgres.test.ts",
      "src/test/wallOutcomeConsent.postgres.test.ts",
      "src/test/mediaEventPrivacy.postgres.test.ts",
      "src/test/storyPublication.native.test.ts",
    ]);
  });
});

it("requires all PostgreSQL-only files in mandatory jobs that reject skips", async () => {
  const { scripts, workflow } = await load();
  const { requiredDatabaseTestFiles } = await import(new URL("../../scripts/required-ci-test-registration.mjs", import.meta.url).href);
  const read = (name: string) => readFile(new URL("artifacts/api-server/scripts/local-db/" + name, root), "utf8");
  const db = await read("run-tests.sh"), race = await read("run-race-tests.sh");
  const files: Set<string> = requiredDatabaseTestFiles(scripts, workflow, db, race);
  // The 14 paid-change and settlement suites joined the original 10 database
  // suites. Three mixed and retired replacement suites also require PostgreSQL.
  // Twelve additional recovery suites must survive renames and merges.
  // The Buddy booking chat suite (4405) joined on 2026-12-18, the checkout's Safe Return check-in on 2026-12-24.
  // The end time of a location share (4450), the release of an interrupted deletion (4455) and the trip chat for every role (4443) joined on 2026-12-27.
  // On 2026-12-29 the 18 suites that prove 4473 to 4492, and what a server has to do with and without them.
  // On 2026-12-30 the suite that proves that a stopped clean-up leaves no account and no changed switch to the next suite.
  const databaseFiles = [...files].filter(file => file.startsWith("src/test/db/"));
  const raceFiles = [...files].filter(file => !file.startsWith("src/test/db/"));
  assert.equal(databaseFiles.length, 150);
  assert.ok(files.has("src/test/db/leavesNothingBehind.db.test.ts"));
  assert.ok(files.has("src/test/db/trailDraftCancellationRemoval.db.test.ts"));
  assert.ok(files.has("src/test/db/auditSchemaDecisionOne.db.test.ts"));
  assert.ok(files.has("src/test/db/hostedStructureChecks.db.test.ts"));
  assert.ok(files.has("src/test/db/tripDecisionRouteChain.db.test.ts"));
  assert.ok(files.has("src/test/db/releasedAppJoinRequests.http.db.test.ts"));
  assert.ok(files.has("src/test/db/signOutAcrossProcesses.db.test.ts"));
  assert.ok(files.has("src/test/db/withdrawnAcrossProcesses.db.test.ts"));
  assert.ok(files.has("src/test/db/clientRightsRehearsal.db.test.ts"));
  assert.ok(files.has("src/test/db/roamUnsentNotices.db.test.ts"));
  assert.ok(files.has("src/test/db/paidDayNative.db.test.ts"));
  assert.ok(files.has("src/test/db/trailDrainRehearsal.db.test.ts"));
  assert.ok(files.has("src/test/db/tripChatEveryRole.db.test.ts"));
  assert.ok(files.has("src/test/db/eventAdmissionReturn.db.test.ts"));
  assert.ok(files.has("src/test/db/roamRolloutWindow.db.test.ts"));
  assert.ok(files.has("src/test/db/rabUnquotedWriteDeadline.db.test.ts"));
  assert.ok(files.has("src/test/db/roamOldAppRequests.http.db.test.ts"));
  assert.ok(files.has("src/test/db/eventMenuSchemaReload.http.db.test.ts"));
  assert.ok(files.has("src/test/db/tripInviteAccess.db.test.ts"));
  assert.ok(files.has("src/test/db/tripInviteAccess.http.db.test.ts"));
  assert.ok(files.has("src/test/db/tripLeave.http.db.test.ts"));
  assert.ok(files.has("src/test/db/locationPreferencesRow.db.test.ts"));
  assert.ok(files.has("src/test/db/visualAcceptance.db.test.ts"));
  assert.ok(files.has("src/test/db/safeReturnAccess.db.test.ts"));
  assert.ok(files.has("src/test/db/postcardCaptureUpload.db.test.ts"));
  assert.ok(files.has("src/test/db/postcardCanonicalLifecycle.db.test.ts"));
  assert.ok(files.has("src/test/db/eventManagerErasure.db.test.ts"));
  assert.ok(files.has("src/test/db/eventAdmission.db.test.ts"));
  assert.ok(files.has("src/test/db/groupCallPresence.db.test.ts"));
  assert.ok(files.has("src/test/db/accountDeletionGeneratedMedia.db.test.ts"));
  assert.ok(files.has("src/test/db/accountDeletionLeftoverFiles.db.test.ts"));
  assert.ok(files.has("src/test/db/accountDeletionWriteBlock.db.test.ts"));
  assert.ok(files.has("src/test/db/telegraphCardOnce.db.test.ts"));
  assert.ok(files.has("src/test/db/accountDeletionRelease.db.test.ts"));
  assert.ok(files.has("src/test/db/rollbackOrderGuards.db.test.ts"));
  assert.ok(files.has("src/test/db/postcardShellDraft.db.test.ts"));
  assert.ok(files.has("src/test/db/releaseContractGaps.db.test.ts"));
  assert.ok(files.has("src/test/db/compassMemoryCommit.db.test.ts"));
  assert.ok(files.has("src/test/db/roamRetirementReconciliation.db.test.ts"));
  assert.ok(files.has("src/test/db/trailDispatchRollback.db.test.ts"));
  assert.ok(files.has("src/test/db/trailPairedReapproval.db.test.ts"));
  assert.ok(files.has("src/test/db/trailTwoStopAdmission.db.test.ts"));
  assert.ok(files.has("src/test/db/tripChatReturnFloor.db.test.ts"));
  assert.ok(files.has("src/test/db/tripMemberLimit.db.test.ts"));
  assert.ok(files.has("src/test/db/tripReturnChatRecovery.db.test.ts"));
  assert.ok(files.has("src/test/db/tripLeave.db.test.ts"));
  assert.ok(files.has("src/test/db/pushEndedSessions.db.test.ts"));
  assert.ok(files.has("src/test/db/tripRemovedChatReturn.db.test.ts"));
  assert.ok(files.has("src/test/db/tripRecordInvitedAgain.db.test.ts"));
  assert.ok(files.has("src/test/db/trailDepartureLostDispute.db.test.ts"));
  assert.ok(files.has("src/test/db/eventCommunityAssignment.db.test.ts"));
  assert.ok(files.has("src/test/db/roamStopAndHostNotices.db.test.ts"));
  assert.ok(files.has("src/test/db/safeReturnShareEndTime.db.test.ts"));
  assert.ok(files.has("src/test/db/safeReturnShareReplacement.db.test.ts"));
  assert.ok(files.has("src/test/db/roamApprovalRestart.db.test.ts"));
  assert.ok(files.has("src/test/db/rentBuddySafetyReportDelivery.db.test.ts"));
  assert.ok(files.has("src/test/db/rentBuddySafetyExitParity.db.test.ts"));
  assert.ok(files.has("src/test/db/rentBuddySafetyAlertQueue.db.test.ts"));
  assert.ok(files.has("src/test/db/rentBuddyBookingChat.db.test.ts"));
  assert.ok(files.has("src/test/db/rabCancelledBookingStop.db.test.ts"));
  assert.ok(files.has("src/test/db/rabRefundRequests.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingDecisions.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingCaptureRehearsal.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingCaptureOutcomeProposal.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingMaterialChangePolicy.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingSupplementaryCapture.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingPaymentDraftsTogether.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingFullReturn.db.test.ts"));
  assert.ok(files.has("src/test/db/rabChangeFinance.db.test.ts"));
  assert.ok(files.has("src/test/db/rabDuplicateDecisions.db.test.ts"));
  assert.ok(files.has("src/test/db/rabFinanceRollbackProposals.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingCoordinatorCycle.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingRoamExpiryRehearsal.db.test.ts"));
  assert.ok(files.has("src/test/db/bookingBuddyReleaseRehearsal.db.test.ts"));
  assert.ok(files.has("src/test/db/trailPaymentCancellation.db.test.ts"));
  assert.ok(files.has("src/test/db/trailCreditReturn.db.test.ts"));
  assert.ok(files.has("src/test/db/rabDisputeReconciliation.db.test.ts"));
  assert.ok(files.has("src/test/db/rabDisputedPayouts.db.test.ts"));
  assert.ok(files.has("src/test/db/rabFailedRefunds.db.test.ts"));
  assert.ok(files.has("src/test/db/rabLossFindings.db.test.ts"));
  assert.ok(files.has("src/test/db/rabLossShare.db.test.ts"));
  assert.ok(files.has("src/test/db/rabRefundByHand.db.test.ts"));
  assert.ok(files.has("src/test/db/rabRefundReconciliation.db.test.ts"));
  assert.ok(files.has("src/test/db/rabReplacementFinance.db.test.ts"));
  assert.ok(files.has("src/test/db/rabSinglePayoutPath.db.test.ts"));
  assert.ok(files.has("src/test/db/roamRefusedReview.db.test.ts"));
  assert.equal(raceFiles.length, 3);
  for (const file of databaseFiles) {
    assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replaceAll(file, ""), race), file);
  }
  for (const file of raceFiles) {
    assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db, race.replaceAll(file, "")), file);
  }
  assert.ok(files.has("src/test/db/layoverStoredCohortRoundTrip.db.test.ts"));
  assert.ok(files.has("src/test/db/tripInviteResponse.db.test.ts"));
  for (const file of files) {
    assert.ok(!scripts.test!.split(/\s+/).includes(file));
    await readFile(new URL("artifacts/api-server/" + file, root));
  }
  for (const changed of [
    workflow.replace("  api-server-local-db:\n", "  api-server-local-db:\n    if: false\n"),
    workflow.replace("name: Concurrency proofs", "continue-on-error: true\n        name: Concurrency proofs"),
    workflow.replace("test:db-local\n", "test:db-local || true\n"),
  ]) assert.throws(() => requiredDatabaseTestFiles(scripts, changed, db, race));
  assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replace("tripContinuity.http", "unknown"), race));
  assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replace("tripInviteResponse", "unknown"), race));
  assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replace("layoverStoredCohortRoundTrip", "unknown"), race));
  // The RAB review-effects and stamp-uniqueness suites are database-only too: dropping either is refused.
  for (const suite of [" src/test/db/rabReviewReleaseEffects.db.test.ts", " src/test/db/stampNonRepeatableOnce.db.test.ts", " src/test/db/rabPassportServiceReviewsParity.db.test.ts"]) {
    assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replace(suite, ""), race));
  }
  assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replaceAll("127.0.0.1:9", "other.invalid"), race));
  assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db.replace("*.db.test.ts", "trip*.db.test.ts"), race));
  assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, db, race.replace("rabUnsubmittedRace", "other")));
  for (const runner of [db, race]) {
    const changed = runner.replace(/^.*skip:-.*exit 1;.*$/m, "");
    assert.throws(() => requiredDatabaseTestFiles(scripts, workflow, runner === db ? changed : db, runner === race ? changed : race));
  }
});

import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
describe("the existing required SQL job registers its actual file discovery without another test run", () => {
  const fixture = async () => {
    const { scripts, workflow } = await load();
    const module = await import(new URL("../../scripts/required-ci-test-registration.mjs", import.meta.url).href) as {
      requiredLocalDatabaseTestFiles: (scripts: Record<string,string>, workflow: string, runner: string, files: string[]) => Set<string>;
    };
    const runner = await readFile(new URL("artifacts/api-server/scripts/local-db/run-tests.sh", root), "utf8");
    const files = (await readdir(new URL("artifacts/api-server/src/test/db/", root))).filter(name => name.endsWith(".db.test.ts")).map(name => `src/test/db/${name}`);
    return { ...module, scripts, workflow, runner, files };
  };
  it("registers exactly the existing SQL runner population, including the new capture and retirement tests", async () => {
    const f = await fixture();
    const actual = f.requiredLocalDatabaseTestFiles(f.scripts, f.workflow, f.runner, f.files);
    assert.deepEqual([...actual].sort(), f.files.sort());
    // These four transactions require the migrated PostgreSQL job. Running them
    // again in the API-only job would skip all four without a database.
    for (const name of ["bookingReferralProvenance", "creatorBookingRates", "localExpertRecognition", "trailRetentionBoundaries"]) {
      const path = "src/test/db/" + name + ".db.test.ts";
      assert.ok(actual.has(path), path);
      assert.ok(!f.scripts.test!.split(/\s+/).includes(path), path);
    }
    for (const name of ["mediaAssetRetry", "memoryCaptureUpload", "mediaAssetRetirement"]) assert.ok(actual.has(`src/test/db/${name}.db.test.ts`));
  });
  for (const [label, change] of [
    ["missing job", (s:string) => s.replace("  api-server-local-db:\n", "  unrelated-job:\n")],
    ["optional job", (s:string) => s.replace("  api-server-local-db:\n", "  api-server-local-db:\n    if: false\n")],
    ["masked failure", (s:string) => s.replace("@workspace/api-server test:db-local\n", "@workspace/api-server test:db-local || true\n")],
    ["reusing the dirty replay", (s:string) => s.replace("localhost:5432/portava_ci_repairs", "localhost:5432/portava_local")],
    ["missing empty fixture", (s:string) => s.replace("createdb -U postgres --template=template0 portava_ci_repairs", "true")],
    ["different database", (s:string) => s.replace("localhost:5432/portava_local", "localhost:5432/unreviewed")],
  ] as const) it(`refuses ${label}`, async () => {
    const f=await fixture();const changed=change(f.workflow);assert.notEqual(changed,f.workflow);
    assert.throws(()=>f.requiredLocalDatabaseTestFiles(f.scripts,changed,f.runner,f.files),/Required SQL job/);
  });
  for (const [label, change] of [
    ["filtered file population", (s:string)=>s.replace("ls src/test/db/*.db.test.ts", "ls src/test/db/postcard*.db.test.ts")],
    ["parallel fixture writes", (s:string)=>s.replaceAll("--test-concurrency=1", "--test-concurrency=2")],
    ["skips accepted", (s:string)=>s.replace('[ "${skip:-1}" = "0" ]', '[ "${skip:-1}" -ge "0" ]')],
    ["early success", (s:string)=>s.replace("set -euo pipefail", "exit 0\nset -euo pipefail")],
  ] as const) it(`refuses ${label}`, async () => {
    const f=await fixture();const changed=change(f.runner);assert.notEqual(changed,f.runner);
    assert.throws(()=>f.requiredLocalDatabaseTestFiles(f.scripts,f.workflow,changed,f.files),/Required SQL runner/);
  });
  it("refuses a matrix that drops, repeats or miscounts a share, whatever the pins say", async () => {
    const { requireEveryShard } = await import(new URL("../../scripts/required-ci-test-registration.mjs", import.meta.url).href) as { requireEveryShard: (workflow: string) => void };
    const { workflow } = await load();
    requireEveryShard(workflow);
    for (const [from, to] of [["shard: [1, 2, 3, 4]", "shard: [1, 2, 3]"], ["shard: [1, 2, 3, 4]", "shard: [1, 2, 3, 3]"], ["matrix.shard }}/4\n", "matrix.shard }}/5\n"], ["          LOCAL_DB_SHARD: ", "          OTHER: "]] as const) {
      const changed = workflow.replace(from, to);
      assert.notEqual(changed, workflow);
      assert.throws(() => requireEveryShard(changed), /shards must cover/);
    }
  });
  it("the shares together are the whole list, once each, and a bad or empty share fails", async () => {
    const f = await fixture();
    const script = fileURLToPath(new URL("artifacts/api-server/scripts/local-db/shard.sh", root));
    const share = (spec: string, files: string[]) => spawnSync("bash", [script, spec], { input: files.map(name => name + "\n").join(""), encoding: "utf8" });
    const all = [1, 2, 3, 4].map(k => share(k + "/4", f.files)).map(r => { assert.equal(r.status, 0, r.stderr); return r.stdout.trim().split("\n"); });
    assert.deepEqual(all.flat().sort(), [...f.files].sort());
    assert.ok(Math.max(...all.map(a => a.length)) - Math.min(...all.map(a => a.length)) <= 1);
    assert.deepEqual(share("1/1", f.files).stdout.trim().split("\n"), f.files);
    for (const bad of ["", "0/4", "5/4", "1", "a/4", "1/4; true"]) assert.equal(share(bad, f.files).status, 2, bad);
    assert.notEqual(share("3/4", ["one", "two"]).status, 0);
  });
  it("refuses a focused script or an unrelated file inventory", async()=>{
    const f=await fixture();assert.throws(()=>f.requiredLocalDatabaseTestFiles({...f.scripts,"test:db-local":"true"},f.workflow,f.runner,f.files),/Required SQL command/);
    assert.throws(()=>f.requiredLocalDatabaseTestFiles(f.scripts,f.workflow,f.runner,["src/test/unrelated.test.ts"]),/inventory/);
  });
});

it("rejects skipped PostgreSQL suites even when Node reports zero skipped tests", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const runner = await readFile(new URL("artifacts/api-server/scripts/local-db/run-tests.sh", root), "utf8");
  const start = runner.indexOf("tally() {");
  assert.ok(start >= 0);
  const dir = await mkdtemp(join(tmpdir(), "db-tap-"));
  const good = "ok 1 - real check\n# pass 1\n# fail 0\n# skipped 0\n";
  try {
    const check = async (first: string, rest: string, pressed = good) => {
      await writeFile(join(dir, "pressed.tap"), pressed);
      await writeFile(join(dir, "first.tap"), first);
      await writeFile(join(dir, "rest.tap"), rest);
      return spawnSync("bash", ["-c", "set -eu\nreports=(first.tap pressed.tap rest.tap); rc_first=0 rc=0\n" + runner.slice(start)], { cwd: dir, encoding: "utf8" });
    };
    assert.equal((await check(good, good)).status, 0);
    for (const bad of ["", good + good, good.replace("pass 1", "pass 0"), good.replace("fail 0", "fail 1")]) {
      assert.notEqual((await check(good, good, bad)).status, 0);
    }
    for (const result of [
      await check(good, good, good + "ok 2 - missing # SKIP\n"),
      await check(good + "ok 2 - missing # SKIP\n", good),
      await check(good, good + "    ok 2 - missing # SKIP no database\n"),
    ]) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /skipped TAP result/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("runs every assigned database file once, with snapshot leases before persistent fixtures", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtemp, rm, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const cwd = new URL("artifacts/api-server/", root);
  const runner = await readFile(new URL("scripts/local-db/run-tests.sh", cwd), "utf8");
  const dir = await mkdtemp(join(tmpdir(), "db-discovery-"));
  const first = "postconditionAmendments.db.test.ts";
  // These tests compare the original migrated catalog before a snapshot restore can change its printed form.
  const catalogChecks = ["authorizationCatalog.db.test.ts", "roamRolloutWindow.db.test.ts", "targetCatalogCheck.db.test.ts"];
  const files = (await readdir(new URL("src/test/db/", cwd))).filter(name => name.endsWith(".db.test.ts") && name !== first).sort();
  // Exercise real discovery and pipelines without loading credentials or opening PostgreSQL.
  const shell = `set -euo pipefail
HERE=scripts/local-db
node() {
  echo "invocation $*"
  printf '# pass 1\\n# fail 0\\n# skipped 0\\n'
  if [[ -n "$FAIL_FILE" && "$*" == *"$FAIL_FILE"* ]]; then return 23; fi
}
` + runner.slice(runner.indexOf('FIRST="src/test/db/'));
  const run = (shard: string, fail = "") => spawnSync("bash", ["-c", shell], {
    cwd, encoding: "utf8", env: { ...process.env, LC_ALL: "C", LOCAL_DB_WORK: dir, LOCAL_DB_SHARD: shard, FAIL_FILE: fail },
  });
  try {
    for (let i = 0; i < 4; i++) {
      const result = run(`${i + 1}/4`);
      assert.equal(result.status, 0, result.stderr);
      const groups = result.stdout.split("\n").filter(line => line.startsWith("invocation ")).map(line =>
        line.split(" ").filter(arg => arg.startsWith("src/test/db/")).map(arg => arg.slice("src/test/db/".length)));
      assert.deepEqual(groups[0], [first]);
      assert.deepEqual(groups.slice(1).flat().sort(), files.filter((_, index) => index % 4 === i));
      const compare = catalogChecks.filter(file => files.indexOf(file) % 4 === i);
      if (compare.length) assert.deepEqual(groups.splice(1, 1), [compare]);
      assert.equal(groups.length, 3);
      for (const file of groups[1]!) assert.match(await readFile(new URL("src/test/db/" + file, cwd), "utf8"), /openPressedLayoverDb|openForPress/);
      for (const file of groups[2]!) assert.doesNotMatch(await readFile(new URL("src/test/db/" + file, cwd), "utf8"), /openPressedLayoverDb|openForPress/);
    }
    for (const file of [first, ...catalogChecks, "tripsPressedProduction.db.test.ts", "rentBuddyBookingChat.db.test.ts"]) {
      assert.equal(run("1/1", file).status, 23, file);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
