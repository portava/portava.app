#!/usr/bin/env bash
# Runs all api-server validation checks in one workflow slot.
# Each check is labeled and runs to completion regardless of earlier
# failures, so a failure is always attributable to a specific check instead
# of being buried in one undifferentiated log blob. Exits non-zero if any
# check failed.
set -uo pipefail
cd "$(dirname "$0")/.."

FAILED=0

run_check() {
  local label="$1"
  shift
  echo ""
  echo "──────────────────────────────────────────────────────────"
  echo "▶ RUNNING: $label"
  echo "──────────────────────────────────────────────────────────"
  "$@"
  local rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "✔ PASSED: $label"
  else
    echo "✘ FAILED: $label (exit $rc)"
    FAILED=1
  fi
}

# A check whose result is not read off the exit code alone.
#
# check:rank-events-surfaces reports two independent things: (1) the deploy
# gate — a BEHAVIOURAL PROBE that attempts a real INSERT with the required
# surface and always rolls it back, which is the only thing that decides the
# verdict; and (2) an informational report on the standing, pre-existing
# 'living_page' / 'compass' rejections, which fires on EVERY run and is not
# something a build can fix. That informational finding is printed prominently
# and does NOT move the exit code, so check:all does not go permanently red on
# it — a permanently-red check is one `|| true` away from being no check at all,
# which is precisely how 'living_page' went months silently dropping rows.
#
# TWO CONDITIONS, BOTH REQUIRED, TO SCORE A PASS:
#
#   1. exit 0 — and ONLY 0. Every other code fails, including codes the script
#      does not currently emit, because an unrecognised code is an unknown state
#      and an unknown state is not a pass. In particular exit 1 FAILS: nothing
#      in that script chooses 1, so 1 can only mean the process died
#      involuntarily (uncaught exception, unhandled rejection, module-resolution
#      or tsx/TypeScript load failure). A crash proves nothing. 2 = CANNOT-RUN
#      (no live credentials — this gate must FAIL rather than skip in a
#      credential-less environment); 3 = BLOCKED (rejected, or the result could
#      not be established); every fail-closed condition in the script exits 2
#      or 3.
#
#   2. a `GATE <surface>: PERMITTED` line present for EVERY required surface.
#      The documented contract is "proceed only when that line is present", and
#      an exit code alone cannot express it: a process that dies before printing
#      a verdict can still leave a passing-looking status behind. Absent line =
#      FAIL, whatever the exit code.
#
# GATE_REQUIRED_SURFACES below MUST mirror REQUIRED_SURFACES in
# src/scripts/checkRankEventsSurfaces.ts. They are two lists in two languages;
# if they drift, this gate silently stops checking a surface it believes it is
# checking. Migration 0202 added living_page and watch_feed to both.
# See the EXIT CODE CONTRACT in src/scripts/checkRankEventsSurfaces.ts.
GATE_REQUIRED_SURFACES=("live_pulse" "living_page" "watch_feed")

run_gate() {
  local label="$1"
  shift
  echo ""
  echo "──────────────────────────────────────────────────────────"
  echo "▶ RUNNING: $label"
  echo "──────────────────────────────────────────────────────────"
  local gate_log
  gate_log="$(mktemp)"
  # tee so the operator still sees the output live; PIPESTATUS[0] so the score
  # comes from the check, not from tee.
  "$@" 2>&1 | tee "$gate_log"
  local rc=${PIPESTATUS[0]}
  local verdict=1
  local missing=""
  local s
  for s in "${GATE_REQUIRED_SURFACES[@]}"; do
    if ! grep -qxF "GATE ${s}: PERMITTED" "$gate_log"; then
      verdict=0
      missing="${missing:+$missing, }$s"
    fi
  done
  rm -f "$gate_log"
  local required_desc="${GATE_REQUIRED_SURFACES[*]}"
  if [ "$rc" -eq 0 ] && [ "$verdict" -eq 1 ]; then
    echo "✔ PASSED: $label (exit 0, GATE PERMITTED for: ${required_desc})"
  elif [ "$rc" -eq 0 ]; then
    echo "✘ FAILED: $label (exit 0 but NO 'GATE <surface>: PERMITTED' line for:"
    echo "          ${missing} — the gate never reached a verdict for those"
    echo "          surfaces; an absent GATE line is a block)"
    FAILED=1
  elif [ "$rc" -eq 1 ]; then
    echo "✘ FAILED: $label (exit 1 — the script never chooses 1, so the process"
    echo "          died involuntarily and proved nothing; read the error above)"
    FAILED=1
  else
    echo "✘ FAILED: $label (exit $rc — deploy-blocking; read the GATE lines above)"
    FAILED=1
  fi
}

run_check "check:guard-coverage" pnpm run check:guard-coverage
# check:guard-reachability — the guard OVER the guards. A checker nobody runs is
# decorative architecture: the same defect check:projection-consumers catches for
# data pipes (a producer, a table, no consumer), one level up. It was not
# hypothetical — check:unchecked-supabase-reads, the fail-open ledger and the
# largest guard here, WAS reached by nothing: every spawn in its mutation suite
# pointed at a scratch tree through UNCHECKED_READS_SRC_ROOT /
# UNCHECKED_READS_ALLOWLIST, so a new unchecked .error added to the real tree
# failed no check anywhere and the 306 -> 0 burn-down it records was protected by
# nothing.
#
# PAST TENSE SINCE 2026-09-22, AND IT WAS PRESENT TENSE FOR TOO LONG. That guard
# now carries a real-tree control — uncheckedSupabaseReads.test.ts, "CLI against
# the REAL tree and the REAL allowlist" — which spawns the checker with NO seam
# override, asserts exit 0, and then asserts NON-VACUITY: hundreds of files
# scanned, thousands of read sites judged, enforced scope non-empty. That test is
# in package.json's npm test manifest, so it runs in CI. src/scripts/guardRegistry.ts
# records the move out of MANUAL and why it could only happen once the
# write-precondition tier's 91 findings were FIXED rather than ledgered.
#
# Neither check:unchecked-supabase-reads nor check:projection-consumers has a
# package.json script, and that is the design rather than a gap: both declare
# reach: { kind: "test-control" } and are spawned from their own suites against
# the real tree. Do not "fix" their absence from this file by adding run_check
# lines — a second invocation path would have to be kept reachable too, which is
# the problem this comment is about.
#
# Every check*.ts / check*.mjs on disk must DECLARE how it is reached
# (src/scripts/guardRegistry.ts) and this verifies the declaration: check:all
# invocation, a live workflow line, a delegating gate, the production build, a
# registered mutation suite with a REAL-TREE control, or a written statement that
# CI cannot invoke it. Ten currently declare the last of those. That number is
# printed on every run so the unenforced set is measured rather than implied.
run_check "check:guard-reachability" pnpm run check:guard-reachability
# check:route-shadowing — Express matches in registration order, so a literal
# path registered after a parameterised one that fits it is never reached. The
# handler exists and typechecks; it is simply never called, and the caller gets
# whatever the parameterised handler does with a non-id. Silent by construction.
run_check "check:route-shadowing" pnpm run check:route-shadowing

# check:route-auth-gate — requireUser is the ONLY place the account ban/suspend
# gate is applied, and banning does not revoke sessions, so a route that verifies
# its own JWT accepts a banned user's still-valid token. Six mutating routes in
# trips.ts did exactly that. Structural rule: if a handler writes, it goes
# through requireUser.
run_check "check:route-auth-gate" pnpm run check:route-auth-gate
# check:admin-guard — every admin-gated handler goes through lib/requireAdmin
# rather than declaring its own role check. It sat MANUAL and unenforced with the
# note "superseded in CI by check:route-auth-gate", which was not true: that check
# enforces the weaker, broader rule (a WRITING handler goes through requireUser)
# and says nothing about who counts as an admin. Nine route files carried their own
# guard; the burn-down routed all nine onto the shared one, preserving two
# deliberate divergences rather than flattening them — rentABuddyRollout still
# admits 'owner', and adminVisuals still requires ai_visual_admin_review_enabled on
# top of the role.
run_check "check:admin-guard" pnpm run check:admin-guard
# check:security-definer-oracles — a SECURITY DEFINER function in `public` that
# nothing in the database references is an authorization answer served over
# PostgREST as POST /rpc/<name>, with EXECUTE granted to anon and authenticated
# by Supabase's default privileges. migration 2533 dropped public.shares_trip_with
# for exactly that shape; this is the check that catches the next one in the diff.
# The remedy it asks for is a DROP, never a REVOKE: revoking EXECUTE on a definer
# function that an RLS policy calls makes the policy itself raise "permission
# denied for function" for every end-user token, measured on CI for both
# `language sql` and `language plpgsql` before the guard was written.
run_check "check:security-definer-oracles" pnpm run check:security-definer-oracles
# check:census-integrity — the thirteen docs/architecture/census-*.md files are
# the only per-architecture measurement this repo has, and their headlines are
# what a reader uses to decide where to spend a month. Three of the thirteen
# already carry a correction header saying the headline had drifted from the
# table beneath it. This recomputes what is machine-readable, takes the LAST
# statement of a revised row, and prints per census how many requirements are
# counted in prose where no tool can read them — so it is visible how much of
# each headline rests on something checkable.
run_check "check:census-integrity" pnpm run check:census-integrity
# check:memory-certification — the Highlights/Memories spec's section 25 asks
# for named, replayable certification fixtures, nine hard invariant tests and
# nine property/chaos scenarios. This runs all thirty against the real memory
# engines and prints, per requirement, whether the property HELD, was VIOLATED,
# or has NO SURFACE in this repository to be true of. NO_SURFACE and PARTIAL do
# not fail the run: they are findings about missing product, and failing on them
# would make "delete the scenario" the cheapest route to green. It found one
# real defect on its first run (dedupeEvidence's survivor depended on delivery
# order) and that fix is in src/services/memoryProjections/evidence.ts.
run_check "check:memory-certification" pnpm run check:memory-certification
# check:census-freshness — a census that has gone stale must not be quotable as
# current truth. Two of them sat at numbers measured hundreds of commits earlier
# and were read as present-tense fact; re-measured, one moved up and one moved
# DOWN on correctness. Path-scoped: a README edit must not age a census, because
# a guard that cries stale on every commit gets switched off and then the real
# staleness comes back.
run_check "check:census-freshness" pnpm run check:census-freshness
run_check "check:discovery-ledger" pnpm run check:discovery-ledger
# check:census-policy-citations — a census that cites an RLS policy must cite the
# migration that CURRENTLY defines it. census-trips made the mistake twice in one
# sitting: it read route_plans' owner-only policy and stopped three lines short
# of the member policy beside it, concluding a trip's crew cannot read the trip's
# own route chain — a claim that shipped, as the reason string on a projection
# layer served as `no_source`. Correcting it, it re-read the same 2016-era file
# and never opened the 2334 migration that had already replaced all three
# policies over authz.is_trip_crew. RLS policies are a UNION and a schema claim
# is a claim about the END of the chain; this checks the citation, not the
# sentence.
# check:census-scope-coverage — a census must WATCH the files it CITES.
# check:census-freshness asks whether anything a census counts has changed, and
# what it counts is declared by hand in CENSUS_SCOPE. Nothing checked that
# declaration against the census. Measured 2026-09-11: census-trips cited 49
# files with 10 in scope, and the scope covered the Trip Kernel programme — so
# it watched the W rows, the ones saying something is NOT right, and left the C
# rows unguarded. A W row that rots stays wrong; a C row that rots becomes a
# false assurance, and census-freshness reported FRESH throughout, truthfully,
# about the wrong half. The inversion is not a Trips quirk: no census watches
# even three quarters of what it cites, and the median is under a third.
# Per-census floors are a ratchet — raise one when you widen a scope; lowering
# one to get green is the single response that is never right.
run_check "check:census-scope-coverage" pnpm run check:census-scope-coverage
# check:census-row-move-labels — a census revises a verdict by RESTATING the row
# in a later "Row moves" section, labelled with the object it is about. When the
# label and the id name different objects, the id wins (every count uses it) and
# the wrong requirement moves. census-trips §29.4 did exactly that: its last two
# rows read TR89 `trip_snapshots` and TR90 `trip_outcomes` while the body assigns
# TR89 `trip_events`, TR90 `trip_snapshots`, TR91 `trip_outcomes`. TR89 was
# already W so the move was a no-op, TR90 was accidentally right, and TR91 —
# never moved — kept NOT-BUILT with the evidence "Does not exist." while CREATE
# TABLE public.trip_outcomes sat in a merged migration. §39 moved it.
# The rule is deliberately narrow: a label that REFINES (a table behind a type,
# a column, a key) is normal and three in the corpus do it. Only a label naming
# ANOTHER row's object in the SAME id sequence fails.
run_check "check:census-row-move-labels" pnpm run check:census-row-move-labels
# check:trip-policy-callsites — Trips spec §6.1 "application code calls policy
# functions rather than scattering host checks", as a ratchet. Measured
# 2026-09-12: the trip route files carried 46 inline owner/host checks, each a
# copy of a rule that lived nowhere else and could be tested only through a
# route. lib/tripPolicy.ts now names the nine §6.1 functions; this check fails
# when a route file's inline count GROWS or a new file gains one, and when a
# §6.1 function has no call site outside the policy module — a policy nobody
# calls is a library, not a capability.
run_check "check:trip-policy-callsites" pnpm run check:trip-policy-callsites
# check:place-id-bridge — census-trips TR32/TR94 said the single place id-space
# crossing was "Enforced by a standing ratchet rather than convention", naming
# check:schema-references as that ratchet. It is not: that check verifies a
# select-list column exists on the table being read, and says nothing about id
# spaces. No file under src/scripts/ or scripts/ mentioned placeIdBridge at all.
# The verdict was true and its stated reason was false. This is the ratchet, so
# the reason is now true: the Discovery serve path emits three id spaces while
# place memory is keyed on discovery_places.id, and crossing without the bridge
# reports EVERY place as new to the user — silent and confident, not an error.
run_check "check:place-id-bridge" pnpm run check:place-id-bridge
# check:trip-write-validation — census-trips TR51 ("Command service validates
# schema") was C, and the row's own testable half is the sentence "every trip
# write parses a zod schema first". Measured 2026-09-11 across the three files it
# cites: 53 write endpoints, 8 reading req.body with NO schema — POST /trips, the
# primary create, among them. TR51 moved C -> W. Shrink-only baseline, same idiom
# as the RLS allowlists: fix one and delete its line, because an entry left in
# after it stops being true goes on excusing the next. Not about authorization —
# that is check:route-auth-gate's job and is enforced independently.
run_check "check:trip-write-validation" pnpm run check:trip-write-validation
run_check "check:trip-decision-diff" pnpm run check:trip-decision-diff
run_check "check:layover-decision-diff" pnpm run check:layover-decision-diff
run_check "check:trip-write-path-inventory" pnpm run check:trip-write-path-inventory
# check:trip-push-policy — census-trips TR200 ("Trip events must pass an attention
# policy") read C because NotificationRouter consults preferences, dedup and the
# Compass evaluator. It does. Measured 2026-09-11: TEN trip push sites do not go
# through it — they call sendPushWithRetry, a pure transport wrapper that filters
# tokens and retries, consulting nothing. One says so in a comment. That skips
# per-user channel preferences, per-category preferences and QUIET HOURS, so a
# user who switched a category off still gets all ten. TR200 moved C -> W.
# Shrink-only, and keyed on file:line rather than a count, because a bare total
# stays green across a substitution.
run_check "check:trip-push-policy" pnpm run check:trip-push-policy
run_check "check:census-policy-citations" pnpm run check:census-policy-citations
# check:memory-table-ownership — public.memory_events (the Memory projection
# family's log, live in production and read by the account-deletion cascade) and
# public.memory_domain_events (the Highlights/Memories spec §17 command log, not
# applied) share a prefix and nothing else. Migration 2710 was written to call
# the second one memory_events; with CREATE TABLE IF NOT EXISTS that would not
# have created it and would not have complained, and the command kernel would
# have written domain events into the projection family's table. Every reference
# is classified here, and no object name may straddle the two.
run_check "check:memory-table-ownership" pnpm run check:memory-table-ownership
# check:trust-table-ownership — services/trust owns every read of trust_profiles,
# trust_caps and trust_restrictions. Two docblocks in the tree already said so and
# nothing enforced it: census-trust measured eleven direct reads outside the
# service (A17) and one in an admin route (C15). Three of those could not have
# complied — the seam was per-user where they needed a batch, boolean where they
# needed rows, fail-soft where they needed fail-closed — so the seam was widened
# and this checker keeps the next caller from reaching past it instead.
run_check "check:trust-table-ownership" pnpm run check:trust-table-ownership
# check:trust-event-vocabulary — TRUST_EVENT_TYPES declares every trust event's
# category, delta and severity and calls itself "all event types by source
# system". census-trust C32 measured what that was worth: nineteen types emitted
# that it did not contain, and one emitter awarding 5 where it declared 4 — a
# user's trust moving by a number the system did not say it moved by. It is a
# contract now, and this is what makes it one.
run_check "check:trust-event-vocabulary" pnpm run check:trust-event-vocabulary
# check:production-drift — every table src/migrations declares, checked against a
# committed snapshot of production's public schema. Offline and credential-free by
# construction: CI holds no production secret and must not. It was registered as a
# MANUAL guard on the belief that it reads production live; it does not, and while
# it was failing nobody noticed the claim was untested. Two of its findings on
# 2026-09-08 were false for a reason worth stating here — the snapshot predates
# migrations we applied ourselves — which the checker now excuses from the applied
# ledger rather than reporting as missing storage.
run_check "check:production-drift" pnpm run check:production-drift
# check:undeclared-production-objects — the same comparison in the OTHER direction:
# every table, column, function and enum the committed production capture holds,
# checked against what the tree declares. The 2026-10-24 capability refresh found
# by hand that production carried a chunked-upload store nothing in this tree
# wrote, a deletion lease and a never-merged journey-shadow programme, and that
# no check had gone red when any of them arrived — check:production-drift only
# ever asks whether the tree's tables reach production. Offline and
# credential-free like its sibling; its ratchet names each object with the owner
# decision that governs it and fails when one is codified, dropped or joined.
run_check "check:undeclared-production-objects" pnpm run check:undeclared-production-objects
# check:flag-polarity — every feature flag is classified STOP/CAPABILITY/CONFIG
# and read through the reader that classification demands. Wired 2026-08-10
# after c89f09a7 converted eleven emergency stops that had been reading
# through isFlagEnabled, where a DB error returned false — "do not stop" —
# disengaging every one of them at the moment an operator would reach for it.
# The check exists so the TWELFTH stop cannot be added the same way: a new
# disable_* flag read through isFlagEnabled goes red, and so does any flag
# whose name matches neither convention until a human classifies it.
#
# It enforces that a classification EXISTS and MATCHES its reader. It does
# NOT enforce that the classification is RIGHT — that judgment stays human
# and is recorded in the script. Read its header before adding an exemption.
run_check "check:flag-polarity" pnpm run check:flag-polarity
run_check "check:frozen-dir" pnpm run check:frozen-dir
run_check "check:async-handlers" pnpm run check:async-handlers
run_check "check:migration-prefixes" pnpm run check:migration-prefixes
# check:migration-session-state — a migration block that runs as its OWN request
# (the applier's post-COMMIT phase, certify stage 4) reads no temp table or
# setting another request left behind. 3974 did, and main's live apply stopped
# on it (run 37737811561) after every one-session replay had passed it.
run_check "check:migration-session-state" pnpm run check:migration-session-state
# check:not-null-writes — no write payload anywhere may put null in a NOT NULL
# column. Wired for the anonymise_profile step, which nulled profiles.handle (text
# NOT NULL UNIQUE), which made it raise 23502 on every run. That step is fatal, so
# deletion aborted AFTER the irreversible content steps had already succeeded:
# content destroyed, auth user and email retained, request left retrying forever.
# Widening it to the whole tree found three more of the same class.
# Static, so it needs no database and runs on every push.
# check:compiler-authentic — proves the resolved TypeScript compiler REJECTS a
# program it must reject. A tool that exits 0 on a type error is not a checker,
# and a green from it means nothing; this ran first in CI for that reason.
run_check "check:compiler-authentic" pnpm run check:compiler-authentic
run_check "check:not-null-writes" pnpm run check:not-null-writes
# The three privacy / legal-surface checks. They were sitting on disk, each with
# a package script, invoked by NOTHING — and the guard registry recorded them as
# unwired "because they carry standing findings and wiring them would make
# check:all permanently red". That reason was written from their headers rather
# than from running them, and it was false: all three exit 0 on this tree.
#
# READ WHAT THEIR GREEN COVERS BEFORE TRUSTING IT. check:deletion-coverage passes
# while reporting 225 of 248 user-keyed tables as UNCLASSIFIED — "survive
# deletion, undecided, owner decision D6". What it enforces is that every table
# has a STATED FATE, not that the fate is erasure. That is the honest contract,
# and it is worth more wired than not: it is what stops a NEW user-keyed table
# from arriving with no stated fate at all.
run_check "check:deletion-coverage" pnpm run check:deletion-coverage
run_check "check:data-rights" pnpm run check:data-rights
run_check "check:location-purposes" pnpm run check:location-purposes
run_check "check:silent-supabase-writes" pnpm run check:silent-supabase-writes
# check:silent-supabase-reads — the READ half of the same language fact. Runs
# beside its sibling deliberately: a fix that moves a silent write into a silent
# read should not be able to turn one of these green while the other stays red.
run_check "check:silent-supabase-reads" pnpm run check:silent-supabase-reads
# check:unissued-supabase-writes — the third member of this family, and the one
# no test could have caught. check:unchecked-supabase-reads catches a read whose
# error is discarded; check:silent-supabase-writes catches a write whose error is
# discarded; this catches a write that is NEVER SENT.
#
# PostgrestBuilder is a thenable: it calls _fetch inside then(). So
# `void sc.from(t).insert({...})` with no .then/.catch/await builds a request
# object and discards it — measured, 0 HTTP calls against a counting fetch. Twenty
# such sites existed: essentially the whole Rent-A-Buddy booking audit trail, post
# edit history, the stamp reconciliation log and a delayed-location event.
#
# A fake CANNOT see this, and one in this suite was written around it, capturing
# rows eagerly inside .insert() with a comment noting that _resolve() is never
# reached. The only witness that tells "constructed" from "sent" is the real
# client, which is exactly what a suite replaces — hence a static check.
run_check "check:unissued-supabase-writes" pnpm run check:unissued-supabase-writes
run_check "check:trip-kernel-writers" pnpm run check:trip-kernel-writers
run_check "check:test-runner-flags" pnpm run check:test-runner-flags
run_check "check:write-path-columns" pnpm run check:write-path-columns
run_check "check:missing-live-columns" pnpm run check:missing-live-columns
# check:authorization-contract — the client-write authorization regression guard:
# fails when a migration restores broad anon/authenticated mutation privileges,
# exposes a server-derived column to client writes, or adds an unapproved RLS
# policy on a protected table (2144-2154). Reads the live CI DB via the Mgmt API.
run_check "check:authorization-contract" pnpm run check:authorization-contract
# check:media-objects — WIRED 2026-08-10, and the delay was the point.
#
# It reconciles post_media rows against actual Storage objects, which is the one
# thing processing_status structurally cannot do: that column records what the
# pipeline BELIEVED happened and cannot see the bucket. On 2026-08-09 all 116
# rows read 'ready' while 114 pointed at objects that did not exist, on
# published public posts, rendering as broken images for three weeks with
# nothing anywhere flagging it.
#
# It was deliberately left unwired while it failed BY DESIGN — the seeded rows
# were real, so wiring it then would have meant a permanently-red check, and a
# permanently-red check is one `|| true` away from being no check at all. That
# is exactly how 'living_page' spent months silently dropping rows. 0206 removed
# the 14 polluted post_media rows and 0207 removed the 21 seed posts; it has
# passed since, so it is wired now with nothing suppressed.
#
# run_check, not run_gate: unlike check:rank-events-surfaces this script's exit
# code IS the whole verdict, so there is no second condition to enforce.
#   0 = every row has its object   1 = at least one dangling row (FAIL)
#   2 = no live credentials (FAIL, never a skip — an unrunnable reconciliation
#       must not read as a clean one)
# Orphan objects are reported but do NOT move the exit code: they are wasted
# storage rather than a broken image, and a sweep should be scheduled
# deliberately instead of triggered by a red build.
run_check "check:media-objects" pnpm run check:media-objects
# check:telegraph-certification — Telegraph's §26 RLS matrix and §27 certification
# plan, as data a checker can read. The plan was, at the last census, entirely
# unbuilt or satisfied incidentally by case tests written for other reasons, and
# nothing anywhere would have noticed if it stopped being satisfied. Thirty-five
# entries are declared under src/domain/telegraph/invariants/ and driven by three
# suites; this enforces completeness, citation resolution, lane existence, test
# coverage, and a SHRINK-ONLY ratchet on the entries this tree does not satisfy.
# It does not judge whether a status is right — the suites do that, and a status
# is a claim about what they prove.
# check:telegraph-package-boundaries — §23's domain package exists, every one of its
# eight subdirectories has something in it, every module is imported from OUTSIDE
# the package, and nothing in it imports another domain's service. That last rule is
# §23's own sentence mechanised — "Trips, Buddy, Safety, Memories, Discovery and
# Compass remain integrations; Telegraph does not embed their canonical business
# logic" — with three named delegations allowed, each carrying its reason. The
# failure it prevents is the one that makes architecture documents worthless: the
# folders exist, three of eight have a file, nothing imports any of it, and a reader
# concludes the boundary is real because the directories are there.
run_check "check:telegraph-package-boundaries" pnpm run check:telegraph-package-boundaries
run_check "check:telegraph-certification" pnpm run check:telegraph-certification
# check:telegraph-share-producers — every msg_type/subtype literal in either tree
# is classified in the Telegraph share registry, orphan declarations are removed,
# and a producer whose source domain is private-by-default may ONLY be declared
# PRIVATE_SOURCE, which requires a derivative grant from the owning domain. That
# second rule is what stops the registration rule being satisfiable by declaring
# a Memory card "PUBLIC". It also requires the DYNAMIC sites a literal scan
# cannot see to be declared, which is how the unvalidated client-supplied
# `subtype` on POST /threads/:id/messages got written down.
run_check "check:telegraph-share-producers" pnpm run check:telegraph-share-producers
# check:telegraph-slos — Telegraph's §28 metric table and §30A.17 SLOs, plus §24's
# projection rule. Before this there was nothing: no metric emitted for messaging,
# no target constant, and — one level worse than absent — the realtime bus already
# counted everything it swallowed while NOTHING read those counters except a test,
# so a realtime outage was a number nobody could reach. Six rules: completeness,
# every target a number or the spec's own words, emitters that really name their
# metric, no emission of an undeclared key, safety/privacy strictest ENFORCED AS AN
# ORDERING between rows rather than as a label, and three shrink-only ratchets —
# unmeasured SLOs, absent projections, and client-side joins of a raw messaging
# table. That last one is the rule that decays silently: one convenient PostgREST
# call from a new screen and nothing notices.
run_check "check:telegraph-slos" pnpm run check:telegraph-slos
# check:telegraph-inventory — §25.1's mandatory Phase 0 inventory, regenerated and
# diffed. The census scored it NOT-BUILT with the right observation: "the CAPABILITY
# to do it exists as standing CI lanes; the deliverable does not." It is a generated
# document rather than a written one because an inventory written by hand is stale
# the next day, and a stale inventory is worse than none — it is a document people
# quote. This fails when the committed report stops matching the tree, so the
# artifact both exists and cannot rot.
run_check "check:telegraph-inventory" pnpm run check:telegraph-inventory

# check:discovery-query-paths — census-discovery DC-15. `10` §4: every new query
# path needs expected cardinality, index rationale and EXPLAIN verification.
# docs/discovery/query-paths.md carries them; this fails when a migration creates
# a Discovery table or index with no registry row there, or a row goes stale.
run_check "check:discovery-query-paths" pnpm run check:discovery-query-paths
# check:scheduler-coverage — `lib/schedulerCoverage.ts` is the denominator
# GET /healthz/schedulers reports its own scope from: how many schedulers
# index.ts starts, how many the endpoint reports, how many write a durable
# job_health row, and how many leave no trace at all. A denominator nobody
# checks drifts, and a drifted one is what makes a partial aggregate read as a
# complete one. This fails when a scheduler is started with no row, when a row
# outlives its scheduler, when a row claims reporting the code does not do, or
# when a new job_health writer goes unrecorded.
run_check "check:scheduler-coverage" pnpm run check:scheduler-coverage

# check:scheduler-relative-windows — the query SHAPE that loses work on a quiet
# night. A scheduled job that selects its work with a window relative to now and
# keeps no watermark cannot see rows that fell inside a gap longer than the
# window, and on an autoscale host that suspends after 15 idle minutes such a gap
# is routine. An absolute predicate self-heals; a relative one forgets, silently.
# This fails when a new scheduled job reaches a bare relative lower bound, and it
# refuses rather than guesses when it cannot resolve one. The sites it allows are
# named one by one with the mechanism that covers them, and the ones it cannot
# defend are ledgered as known defects rather than allowed.
run_check "check:scheduler-relative-windows" pnpm run check:scheduler-relative-windows

# check:no-money-in-ranking — `08` §6 (ranking is never purchasable) and `09` §10
# (no money field in a graph node, a feed payload or a ranking feature vector). Reads
# the files that rank, score, build a feature vector, a graph node or a feed payload and
# fails when a money identifier appears in one, unless an allowlist entry names it and
# says why it enforces a non-goal or is not money there. A REAL money input is an OPEN
# OWNER QUESTION: printed with a ::warning on every run and NOT failed (none open: the
# buddy match's price fit was answered 2026-10-04 and removed); the set is pinned EMPTY.
# Fails on any other money identifier, an empty scope entry, an unclassified ranker/scorer.
run_check "check:no-money-in-ranking" pnpm run check:no-money-in-ranking
# check:error-translations — every refusal a person can read exists in every language
# of the app. The routes keep writing English; src/i18n/errors holds the same sentences
# translated, looked up by the English text. This follows each failure answer back to
# the sentences it can carry and fails when one has no translation (it would reach a
# Vietnamese or Arabic screen in English), when one would be answered with another
# sentence's translation, and when a translation is left over. Its baseline of
# sentences that stay English can only get shorter.
run_check "check:error-translations" pnpm run check:error-translations
run_gate  "check:rank-events-surfaces" pnpm run check:rank-events-surfaces

echo ""
echo "──────────────────────────────────────────────────────────"
if [ "$FAILED" -eq 0 ]; then
  echo "✔ ALL CHECKS PASSED"
else
  echo "✘ ONE OR MORE CHECKS FAILED — see ✘ FAILED lines above"
fi
echo "──────────────────────────────────────────────────────────"

exit $FAILED
