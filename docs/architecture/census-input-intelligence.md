# Portava Global Input Intelligence — Requirement Census
> **2026-11-05 release status:** The grades and percentages below are historical, not a newly measured current architecture percentage. PR822 changes are recorded in [20261105-local-visual-review.md](../wall/measurement/20261105-local-visual-review.md); named-path reconciliation preserves the prior grades without certifying the new release against every requirement. **Current count since 2026-12-31: 319 built and correct, 48 built but wrong, 2 not built, 4 cannot be verified, of 373; see the last two sections.**
| Field | Value |
| --- | --- |
| **Spec** | `docs/specs/Portava_Global_Input_Intelligence_Architecture_Developer_Spec.txt` |
| **`.docx` reconciliation** | The `.txt` and the `.docx` are **identical** after whitespace/Unicode normalisation. I extracted `word/document.xml`, stripped tags, NFC-normalised and collapsed whitespace on both sides: 508 non-empty lines each, `difflib` diff length **0**. The "`.docx` is authoritative" clause never had to be exercised, and no verdict here rests on a transcription difference. |
| **Section count** | The brief said 59. **It is 58** (`§1 Product Definition` … `§58 Final Architecture Principle`; verified by `grep -nE '^[0-9]+\. '`, which returns 58 headings plus one false positive at line 101 — §9's inline "1. Exact canonical Portava entity…" ranked list). Four sibling censuses found their briefed section counts wrong; this is a fifth. |
| **Tree censused** | `claude/portava-continuation-uqta94`, HEAD `68ed59d9`. |
| `head_commit` | `a97bfdac0` — RE-DECLARED 2026-09-16 by **§13**, replacing `1fe72289b`. This is a MEASUREMENT, not a field edit, and it is the first re-declaration in this census made by someone who did not write the work being graded. §13 re-read this census's requirements affected by everything that landed between `1fe72289b` and `a97bfdac0` and moved exactly one: **G277 `W` → `C`**, clause by clause, three of its five clauses being false at this commit and the two that survive not being defects. The headline is restated from the LAST STATED headline (§12.7) rather than the stale top block — C 262→263 · W 58→57 · N 49 · X 4 — and §13 names that top-block drift as an accounting correction rather than quietly fixing it. ONE counted file changed in the acknowledged range (`routes/discoverySearch.ts`) and §13 enumerates its diff as exactly five hunks, all confined to the countries path, which is why this declaration is licensed: the only requirement those hunks could move is the one that was measured. The acknowledgement written against `1fe72289b` is therefore SPENT and has been moved to the `retired` array of CENSUS_STALENESS_ACKNOWLEDGED.json; zero counted files have changed between `a97bfdac0` and HEAD, so no replacement entry is written. It does **NOT** certify the other 262 `C` rows, and §1's reading rule applies unchanged. The previous declaration read: `1fe72289b` — RE-DECLARED 2026-09-15 at the squash merge of PR #482. The previous value was `80a8d655a`, a commit on the pre-merge branch. **The squash made it an orphan**: it still exists in a clone that fetched the branch, but it is on no line of history leading to `main`, and `check:census-freshness` refuses an orphan because the check would pass locally and fail in a fresh clone. Nothing about this census was re-measured and NO verdict moves — `1fe72289b` is the commit its previous declaration's tree became, so zero counted files have changed since it. The prior declaration and its reasoning follow. — RE-DECLARED 2026-09-14 by §12, replacing `90a515a6`. §12 re-derived the rows this branch's Input changes bear on — G292, G372 and G351 moved `N → W`, and §12.2 refuses the `C` the lane proposed for G292 on the grounds the lane itself stated. §12.3 answers §25/G163 (voice) from a re-run grep rather than inheriting it, and §12.4 names four sentences this document had been contradicting itself with. The 22 counted files that changed are that work. It does **NOT** certify the other 259 `C` rows, and §1's reading rule applies unchanged. The previous declaration read: `90a515a6` — RE-DECLARED 2026-09-13 by §9, replacing `579694d6` (itself a §8 re-declaration of `42aeac38`). It **starts a clock; it does not certify a past.** Read the next row before quoting it, and read §9.9 for what this re-declaration is and is not worth. `579694d6` carried no acknowledgement of its own, so nothing was spent to replace it — the only ledger edit §9 makes is to **census-discovery**, whose entry is extended with an argument for the one `lib/inputAssistance/` file this pass changed. |
| **What that declaration does and does not say** | `42aeac38` is #476's squash — the commit where this document itself reached `main`. Its verdicts were taken at a pre-squash working tree that **exists nowhere**: verified against FULL history (`git fetch --unshallow`, 4,300 commits, then `git cat-file -e`), not assumed — a shallow clone had made every such commit look unresolvable for the wrong reason. So `nobody` can diff that tree against `42aeac38`, and this declaration **does not claim that interval was empty**. What it claims is mechanically checked: `git diff --name-only 42aeac38..HEAD` over the paths in `CENSUS_SCOPE` returns **0 files**, and from here any change to one of them ages this census. Before it, `check:census-freshness` reported this document as CANNOT BE CHECKED — the weakest of the three states, not the safest. FRESH means *no counted file has moved since `42aeac38`*; it does **not** mean the rows were re-read, and none has been. Declared by the Trips lane while recounting the sibling census; if this lane disagrees, reverting costs only the check. |
| **Method** | Requirement-level, four buckets, exactly one bucket per requirement. Every BUILT verdict cites a `file:line` I opened and read. |
| **Database** | Not queried. Every production fact below comes from the supplied ground truth, from `src/scripts/checkProductionDrift.ts` (which records a direct CI-vs-production comparison), or from a commit message whose author did measure it. |

Backend paths are relative to `artifacts/api-server/src/`, client paths to
`travel-buddy-standalone/src/` unless stated.

---

## Headline

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **297** |
| BUILT-BUT-WRONG | **52** |
| NOT-BUILT | **20** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **349 / 373 = 93.6 %** |
| **CORRECT%** (raw) = C/373 | **297 / 373 = 79.6 %** |
| **THE GAP** = W/373 | **52 / 373 = 13.9 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

> **RESTATED 2026-10-06 BY §38** from §37's `298 / 51 / 20 / 4`: G326 `C → W` (device ledger not
> run). G337 and G359 were moved to `C` prematurely by §37; both are re-graded `C` on new evidence
> (§38.3), so neither changes the count. The previous restatement follows.

> **RESTATED 2026-10-05 BY §37** from §36.5's `294 / 48 / 27 / 4` plus §37's eight moves
> (G326, G30, G337, G359 to `C`; G25, G320, G370, G368 `N → W`). The previous restatement follows.

> **RESTATED 2026-10-03 BY §35**, from the last stated headline (§34.3's
> `294 / 47 / 28 / 4`, which this block had not been brought up to) plus §35's
> one move, G373 `N → W`. The spec-attributable line stays DROPPED rather than
> guessed — it needs the `ᵖ` count re-derived across all 373 rows, which no pass
> since §31 has done, and a stale derived figure printed beside fresh ones is the
> precise failure the note below is about.

> **THIS TABLE WAS STALE AND IS NOW RESTATED FROM THE ROWS (§11).** It read
> `230 / 69 / 70 / 4` — the original count — through two later passes that moved
> rows without touching it (§8 to `237 / 69 / 63 / 4`, §9 to `243 / 63 / 63 / 4`),
> each of which restated the headline only inside its own section. A reader who
> read the top of this document got a number the body had already contradicted
> twice. `check:census-integrity` reads the LAST stated headline, so it never saw
> this one and never complained: the drift was invisible to the guard by
> construction. §11 restates it here as well as in §11.10, and every later pass
> should do the same. **Two derived tables in §5 are NOT restated and are marked
> superseded in place** — recomputing them needs a full re-derivation of all 373
> row→section attributions, which this pass did not do, and a partially-patched
> table would be wrong in a newer and less obvious way.

The headline hides the finding. Split by whether §51 ever scoped a phase for the
section (§5 below): the sections a phase scoped score far better than the ones no
phase ever did. That gap narrowed this pass only because §11 deliberately spent
its effort on UNSCOPED sections — §10's three normalization clauses, §36's
stuffing control, and seven of §44's telemetry arms. The programme executed its
plan well; the plan omitted a quarter of the spec.

### The three things that matter most

1. **This is the first census in the set with genuinely non-zero attribution.**
   Two completed sibling censuses returned 0.0 % spec-attributable and I expected
   a third. It is not what the tree says. Every file under
   `lib/inputAssistance/` and `platform/input-assistance/` opens with a header
   that names this specification and cites *its* section numbers — §5/§6/§7/§8/§43
   in `lib/inputAssistance/types.ts:11-15`, §22/§56 in `aiWriting.ts:2`, §20/§36/§55
   in `duplicateDetection.ts:2`, §31/§15/§8/§40 in `liveSuggestions.ts:2`, §35/§15/§14
   in `personalization.ts:2`, §18/§19 in `semanticParser.ts:2`, §42 in `projection.ts:2`.
   Those numbers resolve correctly against *this* document and against no other
   spec in `docs/specs/`. All ten numbered migration phases of §51 appear by name in file
   headers, three migrations were written for it (2220 §10, 2221 §22, 2258 §35),
   and 12 backend plus 24 client test files carry its section numbers.
   The attributable figure below is a floor, not a courtesy.

2. **The certification's central claim does not survive.** It says the audit
   "found **no actual defect**". Thirty-five commits later, on the same branch,
   `d4db6009` (PR #430) re-audited the same lane and found: the entire Phase-8
   selection-memory feature was **a read with no writer** on every picker context
   ("Every Phase-8 feature on every picker context … was reading a table nothing
   in the app could fill"); **8 of 22** declared invariants stayed GREEN with the
   production code reverted, i.e. the 168-test suite the certification leaned on
   did not demonstrate them; and the client policy registry disagreed with the
   server's on `allowPersonalization` for **14 of 29 contexts**, which would have
   sent users' raw caption/comment text off the device — a case that commit
   describes exactly: *"The §49 Telemetry certification … was true of STORAGE and
   silent about transmission."* Those are defects, in the lane, found after the
   certification, by reading the same code.

3. **The certification's excluded bucket is NOT inflated the way Passport's was —
   but it is misclassified.** All **6 of 6** items in its "Runtime / QA-required"
   list are real spec requirements (§46 + §49 Accessibility; §49 + §57 Performance;
   §32 + §49 Offline; §49 Failure/provider timeout; §44 + §49 Telemetry funnel;
   §57 privacy-incident metric). That is the opposite of the Passport finding,
   where six of seven were not in the spec at all. The problem here is different
   and I would not have found it by counting: **4 of those 6 have a code-answerable
   construction gap underneath them** that the runtime framing hides. See §5 below.

---

## 1. Denominator — how 373 was decided

A line of the spec is a **testable requirement** when it asserts a property,
artifact or prohibition that could be *falsified by reading this tree*. The rule,
applied uniformly:

- **A bullet asserting a required property or behaviour = 1.**
- **A table row naming a required artifact, condition or behaviour = 1.** §7's ten
  assistance types are ten; §23's seven validations are seven; §32's seven offline
  data classes are seven; §57's nine metrics are nine.
- **A declared interface = 1 for the contract**, *unless* a member carries
  independent behaviour. This bites twice, in opposite directions, and the
  asymmetry is deliberate:
  - **§6 `InputFieldPolicy` counts 14** (every member except `fieldId`/`context`),
    because the spec calls the registry *"the central contract controlling what
    assistance is allowed"* — each member names a distinct **enforcement**, and
    four of them turn out to be enforced by nothing.
  - **§8 `InputSuggestion` counts 1**, because its members are payload carriage;
    the behaviours they imply (`freshness` → §31, `action` → §43, `source` → §9,
    `policyVersion` → §48) are counted in those sections instead.
- **A named file, service, endpoint, phase or test family = 1.** §39's 28 SDK
  files are 28; §40's 22 server domain services are 22 — judged as
  *responsibilities*, not filenames, since §52 explicitly permits "configuration
  or a narrowly scoped resolver extension".
- **An enumerated term inside a required formula = 1.** §15's `SuggestionScore`
  names 15 signals; each is present or absent in code, so each is one requirement.
  This is the single most arguable block in the denominator and I flag it as such:
  a reader who treats the formula as narrative should read the alternative numbers
  in §1.2 below.
- **Narrative, rationale, restatement and diagrams = 0.** §3's ASCII diagram,
  §4's stage list (counted once, as an *ordering* requirement, since every stage
  has its own section), §42's pipeline (duplicate of §4), §58's closing principle.
- **§51 (Suggested Migration Phases) is excluded entirely — 0.** Its ten phase
  rows restate §5/§12/§13/§4/§18/§22/§35/§31/§49. Counting them would score the
  same work twice.
- **Duplicates merge to one id.** §49's "Privacy" row and §29's bullets are not
  double-counted: §49's ten rows are counted as *certification* requirements
  ("does a test family certifying this area exist?"), distinct from §29's
  *behaviour* requirements ("is the gate there?").

Per-section contribution: §1 5 · §2 10 · §3 1 · §4 1 · §5 2 · §6 22 · §7 10 ·
§8 1 · §9 2 · §10 10 · §11 9 · §12 7 · §13 4 · §14 6 · §15 16 · §16 2 · §17 2 ·
§18 6 · §19 5 · §20 10 · §21 6 · §22 9 · §23 7 · §24 9 · §25 1 · §26 2 · §27 8 ·
§28 9 · §29 9 · §30 2 · §31 3 · §32 7 · §33 8 · §34 13 · §35 6 · §36 7 · §37 3 ·
§38 2 · §39 28 · §40 22 · §41 3 · §42 1 · §43 9 · §44 16 · §45 2 · §46 9 · §47 7 ·
§48 6 · §49 10 · §50 3 · §51 0 · §52 2 · §53 1 · §54 1 · §55 1 · §56 1 · §57 9 ·
§58 0 = **373**.

### 1.1 The rule for prohibitions

Inherited unchanged from the Sensing census so the two are comparable:

- A prohibition is **BUILT-AND-CORRECT** when a concrete artifact makes the
  violation unrepresentable or refuses it — a type with no field for it, a
  fail-closed branch, an explicit refusal list. Citation required.
- A prohibition whose forbidden path simply **does not exist**, with nothing
  guarding against its addition, is **NOT-BUILT** — annotated *unguarded absence*.
  The guarantee is not constructed; it is merely currently unviolated. This is
  why §24 (Paste), §30 (Conflict precedence) and §36's provider-neutrality land
  where they do.

Verdicts marked `⌀` are **vacuously satisfied**: the guard is real, but the path
it guards is empty (there is no provider to fail, no animation to reduce). They
are counted BUILT-AND-CORRECT and flagged so a stricter reader can subtract them.

### 1.2 Alternative denominators, for a reader who disagrees with a rule

| If you reject | Denominator | CONSTRUCTED% | CORRECT% |
| --- | --- | --- | --- |
| nothing (this census) | 373 | 80.2 % | 61.7 % |
| §15's 15 formula terms as requirements | 358 | 80.4 % | 62.3 % |
| §39 + §40's 50 named artifacts as requirements | 323 | 77.4 % | 57.9 % |
| both of the above | 308 | 77.6 % | 58.4 % |

The direction is the point: the score **falls** when the structural inventories
(§39/§40) come out, because that is where the tree is strongest, and **rises**
slightly when §15 comes out, because that is where it is weakest. Neither move
changes the shape of the finding.

### 1.3 Method caveats, stated so a re-run can improve on them

1. **Writer/reader attribution is incomplete by the repo's own admission.**
   `scripts/checkWriterlessReads.ts` declares that a dynamic `.from(expr)`
   anywhere makes its attribution INCOMPLETE and that it errs toward silence.
   Every "nothing writes X" / "nothing reads X" claim here inherits that caveat.
   A `from("table")` grep also misses RPC access — `personalization.ts:520` writes
   through `db.rpc('input_record_selection', …)` and would be invisible to one —
   so I used greps only to find candidates and read the module before concluding.
2. **Client behaviour is asserted from code, not from a device.** Where a code
   answer was decisive (no `AccessibilityInfo` call exists; no `Animated` import
   exists) I ruled from it; where it was not (keyboard occlusion, large-type
   layout, latency), the requirement is CANNOT-VERIFY — four in total, never
   folded into either side.
3. **No database was queried.** Where a migration file and a production-drift
   record disagree, the drift record wins: a migration is not evidence of live
   state.

---

## 2. Attribution — and why this one is different

The instruction was to measure, not to assume. The measurement:

```
files under lib/inputAssistance/ + routes/inputAssistance.ts
  + platform/input-assistance/                                     100
of those, citing a § number that resolves against THIS spec          96
files repo-wide whose header names "Global Input Intelligence"       70
migrations written for it   2220 (§10 search_key) · 2221 (§22 AI-writing flag)
                            2258 (§35 selection history)
```

All ten §51 migration phases appear by name in file headers (Phase 1×17,
Phase 2×18, Phase 3×7, Phase 4×10, Phase 5×13, Phase 6×6, Phase 7×12,
Phase 8×13, Phase 9×3, Phase 10×1). The section numbers are not decorative:
`aiWriting.ts:2` cites §22 (which *is* AI-Assisted Writing) and §56 (which *is*
Example: Compass Prompt); `duplicateDetection.ts:2` cites §20/§36/§55 (Constraint-
Aware Suggestions / Anti-Spam / Hidden Gem Creation); `liveSuggestions.ts:2`
cites §31/§15/§8/§40. Every one resolves. Nothing else in `docs/specs/` numbers
its sections that way.

**So the spec-attributable figure is real, and it is the great majority of the
correct column.** The exceptions are the places where the platform is a *wrapper*
and the guarantee lives underneath it, in work that predates the programme:

| Pre-existing substrate | What it already provided | Verdicts it, not this spec, earns |
| --- | --- | --- |
| `routes/discoverySearch.ts` (Discovery cross-entity search; its header is an OpenAPI contract note, no GII reference) | `dispatchSearch` + all 18 per-type searchers (the eighteenth, `searchSaved`, is Map spec §27's viewer-scoped "Saved items" heading; it is unreachable from this layer — see G220), `matchTier`, `SEARCH_ALIASES`, the fail-closed block/age gate, the `visibility='public'` gates on events/trips/plans, `gemSearchPosition` | G56, G59, G68, G70, G73, G92, G93, G95, G126, G128, G129, G185, G186, G218, G220 |
| `lib/canonicalLocations.ts` (universal location service) — its *pre-GII* half: `normalizeLocationName`, `CITY_NAME_ALIASES`, `matchCanonical` | Unicode/case/punctuation folding, two misspelling entries | G55 (partly), G59 |
| `lib/blocks.ts`, `lib/usernameRules.ts`, `lib/rateLimit.ts`, `lib/http.requireUser` | block set, username rules, rate buckets, auth | G184, G152, G235, part of G-§47 |
| Intelligence Gathering programme (`lib/liveClaimRead.ts`, the IG gate chain) | the gated, fail-closed live read the §31 lane consumes verbatim | the substrate under G194/G196, though the projection above it is GII's |
| Compass programme (`lib/openai.ts`, `compass/CompassStructuredContext.ts`, `lib/rentaBuddyScanner.ts`) | the model client, `wrapUgc`/`stripCoordinateFields`, the moderation scanner | the substrate under G191/G-§47-AI |
| `components/MentionInput.tsx` (pre-GII composer) | @/# trigger detection with structured tag spans | G165 |

**Marked `ᵖ` in the table.** A BUILT-AND-CORRECT verdict is counted
**spec-attributable** when the artifact I cite as proof lives in the input-
assistance layer, in a migration written for it, or in a test named for it; and
**not attributable** (`ᵖ`) when the cited proof is entirely pre-existing code the
platform merely calls.

> **METHOD RESTATED 2026-09-14 — the attributable half stands; `ᵖ` is renamed UNKNOWN, except
> where the table above names a specific other programme.**
>
> **What stands.** Every file under `lib/inputAssistance/` and `platform/input-assistance/`
> opens with a header naming this specification and citing its section numbers, and all ten
> §51 phases appear by name in file headers. That is positive evidence of attribution TO this
> spec, and the 239 (earlier 207 / 214 / 220) is a count of rows carrying it. **It does not
> move.**
>
> **What does not stand.** *"Entirely pre-existing code the platform merely calls"* is two
> claims wearing one label. The part that is measured — the cited artifact lives outside the
> input-assistance layer — supports only *"not evidenced as this spec's"*. The part that is not
> measured is *"pre-existing"*, i.e. that the code was written for something else because it was
> there first; the prose above says so directly (*"work that predates the programme"*), and the
> owner has ruled that inference out. A file older than a spec's upload can still have been
> written from it.
>
> **So the 23 `ᵖ` rows split two ways, and this document already has the evidence for the
> split.** Where the table above names an identifiable other programme and that programme names
> itself in its own files — the Intelligence Gathering gate chain, the Compass programme's
> model client and scanner, Map spec §27's `searchSaved` — those rows are **attributable
> ELSEWHERE, evidenced**. Where the entry is a bare pre-GII substrate with no spec citation of
> its own — `routes/discoverySearch.ts` (whose header this document itself describes as *"an
> OpenAPI contract note, no GII reference"*), `lib/canonicalLocations.ts`'s pre-GII half,
> `lib/blocks.ts`, `lib/usernameRules.ts`, `lib/rateLimit.ts`, `lib/http.requireUser`,
> `components/MentionInput.tsx` — those rows are **attribution UNKNOWN**. This pass did not
> re-read the 23 rows one by one, so the split between the two is not counted here; what is
> withdrawn is the claim that all 23 are somebody else's work.
> See `docs/architecture/attribution-method.md`.

**Result: 23 of the 230 correct verdicts are `ᵖ`. Spec-attributable CORRECT% =
207 / 373 = 55.5 %,** against 61.7 % raw — a 6.2-point haircut, not a wipeout.
The wrapper is thin where it wraps, and everything else was written for this
document.

This is the first census in the set where that distinction produces a large
number rather than zero. It should not be read as praise for the outcome —
the correct column is what it is — but the "who built this" question has a
different answer here than it did for Sensing, Wall, Passport or
Highlights/Memories.

---

## 3. Deployment reality — read this before any percentage

> **FACTS 1, 2 AND 3 BELOW ARE SUPERSEDED. See §14.** Migrations 2220, 2221 and
> 2258 were applied to production on 2026-09-21, so `input_selection_history`,
> `input_record_selection`, `canonical_locations.search_key` and the
> `compass_ai_writing_enabled` flag row all now exist there. The reasoning in
> those three facts is still the reasoning and is left standing; the measurement
> is not current. **Facts 4 and 5 are unchanged and still true.** Applying the
> migrations closed no row on its own — §14.5 says why.

Five facts decide whether the correct column means anything in production. None
of them is a code defect and none is folded into a bucket.

1. **`input_selection_history` does not exist in production.** It is in
   `portava-ci` only, and `scripts/checkProductionDrift.ts:202` ratchets it as
   `unapplied` — a classification the file's own header (`:49`) says "MUST reach
   zero. They are not a steady state." The whole of §35 (Phase 8) reads and writes
   it: `personalization.ts:193` (`.from('input_selection_history')`) and
   `:479` (`db.rpc('input_record_selection', …)`). Both fail soft, so in
   production the §14 zero-character recents, the §35 learned-abbreviation
   mapping and the §15 PriorSelection term are all **no-ops that return an empty
   memory**. Eleven verdicts below are code-correct and inert for this reason;
   they are flagged `☠prod`.

2. **Migration 2220 is not applied to production either**, so §10's flagship
   example cannot work there. The commit that measured it says so directly
   (`d4db6009`: *"migration 2258 … IS applied to CI, as are 2220 … and 2221. None
   of the three is applied to PROD. So in production today the Phase-2
   diacritic/stroke fold degrades to `normalized_name` (no Đ-stroke fold)"*).
   `2220_canonical_locations_search_key.sql:9-18` explains what that means:
   `normalizeLocationName` NFD-decomposes and then strips punctuation, but `Đ`
   has no Unicode decomposition, so the stored key for **Đà Nẵng is the broken
   string "a nang"** — which a typed "da nang" can never match. The spec's own
   headline example (`da nang → Đà Nẵng`, §10) is unresolvable in production
   through the stored column. It survives only for the queries the *application-
   side* alias table covers (`canonicalLocations.ts:177-192`, e.g. `danang`,
   `hcmc`), because that fold runs before the query.

3. **`compass_ai_writing_enabled` (migration 2221) is not applied to production**,
   and `isFlagEnabled` is fail-closed. All of §22's model-generated writing —
   nine requirements' worth — is dark there by construction. That is the
   *intended* posture (2221 seeds it OFF), but it means the §22 verdicts describe
   code that has never run for a user.

4. **The live lane has no data.** `liveSuggestions.ts` consumes
   `readLiveClaimEnvelopes`, and `docs/architecture/intel-spine-liveness.md`
   measured every `intel_*` table in production at `count(*) = 0`. §31's three
   requirements are correct code over an empty substrate.

5. **The telemetry sink IS now attached, and migration 2950 is not applied.**
   *(Restated 2026-09-21. This fact previously read "the telemetry sink is a
   no-op and is never attached … every §44 event the platform emits goes
   nowhere." That was true and is no longer: the default sink is still
   `let sink: TelemetrySink = () => {}`, but `travel-buddy-standalone/app/_layout.tsx` now mounts an
   `InputTelemetrySetup` that calls
   `travel-buddy-standalone/src/platform/input-assistance/services/installInputTelemetry.ts:125#export function installInputTelemetry`
   with the real batched transport, flushes it when the app backgrounds, and is
   ratcheted by a source-scanning assertion in
   `services/__tests__/installInputTelemetry.test.ts` that goes red the day the
   line is deleted.)* What remains is the DESTINATION:
   `2950_input_assistance_telemetry_events.sql` is classified `unapplied` by
   `scripts/checkProductionDrift.ts:649-650`, on production and on portava-ci
   alike. The ingest route answers a failed write with a truthful 503 and the
   client's batcher drops the batch and COUNTS the drop, so today's §44 events
   are produced, transported, refused and counted — a different and better state
   than silently discarded, and still not a measurement. The `☠prod` reason for
   §44 and §57 is therefore **migration 2950**, not the sink.

A reader who wants "correct *and* demonstrated in production" should treat the
CORRECT column as an upper bound. Its realised value for §14 recents, §35
personalization, §22 AI writing and §31 live freshness is currently zero.

---

## 4. Requirement-by-requirement

Verdict key: **C** BUILT-AND-CORRECT · **W** BUILT-BUT-WRONG · **N** NOT-BUILT ·
**?** CANNOT-VERIFY. `ᵖ` = correct, but earned by pre-existing work (not
spec-attributable). `⌀` = vacuously satisfied. `☠prod` = the code is right and
inert in production.
*(`ᵖ` restated 2026-09-14: read it as **not evidenced as this spec's** — the cited artifact
lives outside the input-assistance layer. It is an UNKNOWN unless §2's substrate table names an
identifiable other programme for that row, in which case it is attributable-elsewhere. It is not
a finding that the work was done for something else. See `docs/architecture/attribution-method.md`.)*

### §1 Product Definition

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G1 | Understand context — know which kind of field is being typed into | C | `lib/inputAssistance/policyRegistry.ts:96-330` maps all 29 contexts; the client resolves a `fieldId` to one at `platform/input-assistance/contexts/fieldRegistry.ts:57-79`. The context is *declared* by the caller, never inferred — which is what §5 asks for. |
| G2 | Assist — return entities, completions, actions, corrections, validations or AI suggestions per field | C | `gateway.ts:148-611` runs every lane: entities `:361-422`, completion `:480`, validation `:468-475`, creation correction/validation `:315-338`, semantic actions `:514-525`, AI `:537-555`. |
| G3 | Structure — convert selected text into canonical ids, time windows, categories, actions, constraints | C | canonical id + timezone binding `geoResolver.ts:70-81`; temporal windows `semanticParser.ts:264-362`; categories `:141-169`; actions `:611-631`. |
| G4 | Protect — apply privacy/block/eligibility/trust/location rules **before** suggestions reach the client | C | `gateway.ts:400-429` fetches the block + age sets and returns nothing when either is null, before any projection; the picker branch repeats it at `:673-678`. |
| G5 | Learn — improve ranking from accepted **and ignored** suggestions and successful **downstream outcomes**, without optimising for typing volume | W | The IGNORED arm has a producer — `suggestion_dismissed` fires from `components/SmartInput.tsx:435#emitSuggestionsDismissed` (and again on Escape at `:267`) and is mutation-proven (G313). It still moves NO rank: `personalization.ts:248#boostFor` reads `selection_count` and nothing else, and `personalization.ts:278#applyPriorSelectionBoost` is the only term in the layer that touches a row's confidence from memory. The downstream arm has an emitter and no caller: a repo-wide grep for `services/inputTelemetry.ts:284#emitDownstreamTaskCompleted` outside its own definition returns nothing. NEITHER SIGNAL CAN LAND, for two independent reasons measured rather than assumed: `setTelemetrySink` (`platform/input-assistance/index.ts:187#setTelemetrySink`) is called from two test files and no app file, so every event goes to `() => {}`; and `input_selection_history` plus the `input_record_selection` RPC were re-measured ABSENT from production on 2026-09-21, so the store the boost reads is empty there. WHAT WOULD TURN THIS RED: a ranking term that reads a shown/ignored ratio AND a downstream-outcome write, with the sink attached and the store applied, proven by a test in which an IGNORE demonstrably moves a row's rank. ☠prod. |

### §2 Non-Negotiable Principles

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G6 | One platform layer; feature teams must not build independent autocomplete engines | W | **One of the four named engines is no longer independent.** `hooks/useSearchSuggestions.ts` now runs only as a gated fallback: `hooks/useGlobalSearchSuggestions.ts:158#legacyEnabled` keeps it alive until the gateway has answered once on this mount and again while the gateway reports `unavailable`, which is §38 degradation rather than a second engine. THREE remain live, unmigrated and ungated — `hooks/useGooglePlacesAutocomplete.ts`, `hooks/usePlaceSearch.ts` and `components/MentionInput.tsx` (its own 200 ms debounce and abort at `:196-197`). Nothing forbids a fourth: `artifacts/api-server/src/scripts/` carries over a hundred `check*.ts` ratchets and NOT ONE of them names the input layer (`ls src/scripts \| grep -iE 'input\|assist'` returns nothing). WHAT WOULD TURN THIS RED: those three migrated onto `SmartInput`/`useInputAssistance`, plus a ratchet that fails when a new debounced-fetch typeahead appears outside `platform/input-assistance/`. |
| G7 | The field owns behaviour; the platform owns suggestion intelligence | C | `SmartInput.tsx:100` — `assistEnabled` is decided by `policy.mode`, and a `no_assistance` field renders a plain `TextInput`; the server mirrors it at `gateway.ts:262#policy.mode`. |
| G8 | Canonical entities outrank AI guesses | C | `projection.ts:316-327` `TYPE_RANK` — `entity: 0` … `ai_suggestion: 9`, primary sort key at `:340-342`. |
| G9 | AI never silently replaces user text | C | Every AI row is an editable `replace_text` (`aiWriting.ts:261`, `artifacts/api-server/src/lib/inputAssistance/projection.ts:409#type: 'replace_text', text`); `SmartInput.tsx:115-120` applies `replacementText` only inside an explicit `handleSelect`. |
| G10 | Low-confidence interpretation preserves raw user input | C | `semanticParser.ts:600-607` `shouldProjectStructured` gates on `SEMANTIC_MIN_CONFIDENCE = 0.6` (`:133`); below it the parse adds nothing and the raw query row survives. |
| G11 | Privacy and eligibility filtering occur before projection | C | `gateway.ts:398-427` — the gate runs, then `projectSearchResult`. Fail-closed typed-candidate branch at `gateway.ts:709#fail-closed`. |
| G12 | Live suggestions carry freshness and are never fabricated when live state is unavailable | C | `liveSuggestions.ts:177-223` `buildFreshnessState` returns `null` for an empty envelope list and every label maps from a real claim value; unknown values return `null` (`:120`, `:138`) rather than a default. |
| G13 | Offline mode degrades gracefully and must not present stale data as live | **C** | *Moved 2026-09-21 on the criterion this cell set for itself, clause by clause.* IT ASKED FOR THREE THINGS. (1) "one consumer that branches on `offlinePolicy` while the device is offline" — `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:444#const mayRetain`, arrived with G340. (2) "a shipped artifact for at least `static_dictionary`" — three of them, plus a compact city index for `cached_local` (`travel-buddy-standalone/src/platform/input-assistance/data/countries.ts:53`, `travel-buddy-standalone/src/platform/input-assistance/data/languages.ts:32`, `travel-buddy-standalone/src/platform/input-assistance/data/interests.ts:32`, `travel-buddy-standalone/src/platform/input-assistance/data/cities.ts:73`; G197/G198). (3) "a test that runs the hook with the network down and gets rows" — `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:142#an OFFLINE country picker returns rows from the shipped dictionary`, with an empty cache and nothing accepted, which is the exact case the previous cell said returned nothing. THE OTHER HALF, "never stale as live", is not merely preserved but extended. The freshness rule is unchanged (`components/freshnessDisplay.ts:55-58#state === 'stale'`). A local row is DISTINGUISHABLE from a server row in the projected result — `source: 'local'` — and carries no `action`, no `entityId`, no `destination`, no `canonicalUri`, no `freshness` and no `confidence`, so it cannot present as a resolution the server never returned (`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:282#function dictionaryRow`, asserted at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:152#an offline row is marked LOCAL and resolves nothing`; giving the row an `entityId`, an `open_entity` action and `source: 'canonical'` reddens three component cases and two pure ones). A restored device-local row is refused outright if it carries a `freshness` at all, and the retention window is 30 days (`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:111#function isRestorableRow`). The shipped tier is reachable ONLY from the `unavailable` arm: a transient error keeps what is on screen (`travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:315#a TRANSIENT error is not offline`) and an online serve is served alone (`travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:277#ONLINE is unchanged`). WHAT IS STILL NOT COVERED BY THIS `C`: no offline behaviour is instrumented, so the rate at which this helps anyone is unmeasured (G373). **AND ONE CLAUSE OF THIS CELL IS WITHDRAWN AS OF 2026-09-22.** It read "`server_required` contexts degrade to NOTHING rather than gracefully, which is the authority's decision and not a defect". The authority's decision is not a defect and it is UNCHANGED — `hooks/useInputAssistance.ts:444#const mayRetain` still drops every retained row for those nine contexts. What was a defect is that the user was shown an unexplained empty panel for it, and, when the screen had supplied §37 fallback actions, was shown THOSE — a search that never happened reported as a search that found nothing, with an offer to create a record. §33 builds the state §27 asks for: `travel-buddy-standalone/src/platform/input-assistance/components/degradedNotice.ts:124#export function degradedNotice` decides one of three degraded sentences and the overlay renders it OUTSIDE the `emptyState` slot (`travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:323#ia-degraded-`). It renders NO row on the `server_required` path, asserted with the rows in the same case (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/degradedField.component.test.tsx:102#says the field is online-only`), and the `rows` sentence states in as many words that what is on screen was not checked just now, which is this row's other half said in the surface rather than only in a `source` field. |
| G14 | Suggestions should accelerate real-world outcomes, not increase keystrokes or engagement for its own sake | W | Unchanged where it matters: `personalization.ts:248#boostFor` still scales the boost by `selection_count`, and it is still the only signal that moves rank. The COUNTER-signals exist as events (`suggestion_dismissed`, `manual_value_kept`, `raw_search_submitted` — G313/G315/G314), but calling them measurable overstates it: `platform/input-assistance/index.ts:187#setTelemetrySink` has no app-side caller, so every one of them is delivered to `let sink: TelemetrySink = () => {}` and nobody can count them. WHAT WOULD TURN THIS RED: an outcome or task-completion term weighed against the acceptance boost. Who can supply it: whoever owns the screens that COMPLETE the task (Trips / Events / Telegraph), by calling `services/inputTelemetry.ts:284#emitDownstreamTaskCompleted` — after the sink is attached, since until then the call would change nothing observable. |
| G15 | Every accepted suggestion resolves to a valid canonical destination, structured value, or explicit user-approved action | C | `projection.ts:485-500` `isResolvable`/`dropDeadRows` — a row without an action, entity id or routable destination is dropped at the boundary, on every return path in `gateway.ts` (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:491#dropDeadRows(`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:453#dropDeadRows(`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:491#dropDeadRows(`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:524#dropDeadRows(`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:556#dropDeadRows(`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:955#dropDeadRows(`). |

### §3 System Placement

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G16 | A single cross-app service, not per-screen implementation | W | **The divergence this row named is gone and the row is restated against what is left.** `routes/inputAssistance.ts:122` is the single endpoint and ten screens reach it, and the search screen no longer runs two engines per keystroke: `hooks/useGlobalSearchSuggestions.ts:158#legacyEnabled` gates the legacy typeahead to the proving window (before the gateway has answered once on this mount) and to `gateway.unavailable`, and `:30-43` records that the duplicate request was retired rather than a second opinion, because both paths call the same `dispatchSearch`. What keeps this at W is the other half of the requirement — "not per-screen implementation". Place entry still has two per-screen implementations that never touch the service (`hooks/useGooglePlacesAutocomplete.ts`, `hooks/usePlaceSearch.ts`) and mentions have a third (`components/MentionInput.tsx`). WHAT WOULD TURN THIS RED: those three routed through `/input-assistance/suggest`, with no screen-local fetch-and-rank left outside `platform/input-assistance/`. |

### §4 End-to-End Input Loop

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G17 | The pipeline runs in the declared order: classify → context → normalise → intent/entity → policy → candidates → privacy → rank/dedupe → projection | C | `gateway.ts:19-21` states the order and `:157-611` implements it in exactly that sequence: normalise `:167-176`, policy gate `:351-355`, candidates `:361-422`, privacy `:419-424`, semantic `:514`, rank `:639-646`, project throughout. The loop's last two stages (OUTCOME TELEMETRY, LEARNING) are scored at §44/§45. |

### §5 Input Context Registry

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G18 | **Every** meaningful text field must register an InputContext | W | **Current bounded evidence, 2026-10-16 (§49):** the actual `FIELD_INVENTORY` records contain **26 fields: 14 mounted and 12 registered_unmounted** (`travel-buddy-standalone/src/platform/input-assistance/contexts/fieldInventory.ts:102#export const FIELD_INVENTORY`). The original header's 24/8/16 count is historical, not a current measurement. The newly connected `event.location` record names only `/events/create` (`travel-buddy-standalone/src/platform/input-assistance/contexts/fieldInventory.ts:303#fieldId: 'event.location',`); the separate EventComposerSheet is not migrated. This is one connected field, not proof that every meaningful field is registered, that every registration is mounted, or that legacy engines have converged. Full closure still requires the remaining inventory and meaningful-field coverage, connected consumers and policy parity; G6/G16/G18 remain W. |
| G19 | The 29-member `InputContext` union | C | `lib/inputAssistance/types.ts:32-61` — 29 members, verbatim and in the spec's order; the client mirrors it at `platform/input-assistance/types/inputContext.ts:42-74`, and `test/inputPolicyContractParity.test.ts:98` asserts the two sets are identical. |

### §6 Field Policy Contract

Fourteen policy members, each naming a distinct enforcement, plus the eight rows
of the field→mode table.

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G20 | `mode` gates how aggressively a field assists | C | `gateway.ts:162` (`no_assistance` ⇒ `[]`); `SmartInput.tsx:100`. |
| G21 | `allowedSuggestionTypes` gates which assistance types a field may emit | C | `artifacts/api-server/src/lib/inputAssistance/gateway.ts:297#policy.allowedSuggestionTypes.includes('recent')`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:298#policy.allowedSuggestionTypes.includes('entity')`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:299#policy.allowedSuggestionTypes.includes('personalized')`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:720#policy.allowedSuggestionTypes.includes('validation')`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:730#policy.allowedSuggestionTypes.includes('completion')`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:744#policy.allowedSuggestionTypes.includes('ai_suggestion')`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:887#policy.allowedSuggestionTypes.includes('correction')`. |
| G22 | `entityTypes` gates which entity classes are queried | C | `gateway.ts:354-357` — only the policy's declared types reach `entityToSearchType`/`dispatchSearch`. |
| G23 | `allowPersonalization` gates memory read and write | C | Read `gateway.ts:322`; write refused at `personalization.ts:503-505`; there is no client mirror to pin since G340 — the client resolves this member from `GET /input-assistance/policies` and, absent an answer, from a fallback that sets it false (`contexts/policyFallback.ts:158#CONSERVATIVE_POLICY`). |
| G24 | `allowLiveContext` gates the live lane | C | `liveSuggestions.ts:258` — a field that does not declare it gets zero flag reads and zero snapshot reads. |
| G25 | `allowMemoryContext` | **N** | **NOT MOVED. Re-measured on this branch and unchanged:** declared, defaulted, set true on exactly one context (`compass_prompt`), and read by nothing on either side. **WHY IT WAS NOT CLOSED THIS PASS, stated so the next reader does not re-derive it:** unlike `privacyClass` (G31) this member has no existing behaviour to attach to. `privacyClass` closed because three client paths and one server write path were ALREADY branching on a privacy classification and only needed the authority's copy to reach them; `allowMemoryContext` names a retrieval that does not exist — there is no memory-context lane in `gateway.ts` for a policy to gate. Giving it a consumer means building the retrieval first, which is §16/§35 work, not §6 work. **WHAT WOULD TURN THIS RED:** a gateway lane that reads prior-session memory for `compass_prompt`, gated on this member, with a test proving a `false` policy produces zero reads. Inventing a gate over a lane that does not exist would be a second inert member, not a fix. |
| G26 | `allowAI` gates AI assistance | C | `gateway.ts:736`, `:792`; `aiWriting.ts` requires it plus the per-request opt-in plus the flag. |
| G27 | `minChars` | C | `gateway.ts:345-349`; `useInputAssistance.ts:222#trimmed.length < policy.minChars`. |
| G28 | `maxSuggestions` caps the response | C | `artifacts/api-server/src/routes/inputAssistance.ts:263#const limit = Math.min(requestedLimit, policy.maxSuggestions);` (the request's limit, never above the policy's); `artifacts/api-server/src/lib/inputAssistance/gateway.ts:948#const cap = Math.min(limit, policy.maxSuggestions);` (the final rank-and-cap every general serve returns through). *(Citations corrected 2026-10-05, §38: both line numbers had drifted to unrelated lines — `:173` and `:734` — before lane D's tool carried them forward.)* |
| G29 | `debounceMs` | C | `policyRegistry.ts:87` defaults to 120 ms; consumed at `useInputAssistance.ts:292`. |
| G30 | `offlinePolicy` declares per-field offline degradation | **N** | **NOT MOVED**, and the divergence this row names is now the LAST of its kind in §6: `privacyClass`'s two taxonomies were unified and pinned this pass (G31) and `telemetryPolicy`'s two shapes were unified and pinned (G33), while `offlinePolicy` still has five server values and a different, device-side client vocabulary, both unread. `artifacts/api-server/src/test/inputPolicyContractParity.test.ts` still REPORTS it rather than asserting it, and the reason it gives is the honest one: pinning two vocabularies that mean different things freezes the debt instead of describing it. **WHAT WOULD TURN THIS RED:** §32's substrate — a local dictionary or cached entity index that a field falls back to — plus a reader that picks the fallback by this member. There is no such store on the device today, so this member has nothing to select between. It is the §32 dependency, not a §6 oversight. |
| G31 | `privacyClass` classifies the field's privacy posture | **N** → **C** | **THE ROW'S SENTENCE WAS TRUE OF THIS SIDE AND FALSE OF THE OTHER, AND THE DIFFERENCE WAS A LATENT LEAK.** "Read by nothing" held for the server. On the CLIENT the same member was already gating three things: whether a field's suggestions may live in the process-global cache (`travel-buddy-standalone/src/platform/input-assistance/services/suggestionCache.ts:86#CACHEABLE_PRIVACY_CLASSES` (this pointer named a member of the DENYLIST that used to live here; §21.2 replaced that denylist with an allowlist because it answered "cacheable" for any class it did not recognise, so the anchor is now the allowlist itself — the classification this row grades is unchanged, and the gate reading it is strictly tighter)), whether a select payload carrying the user's raw typed text may be SENT (`services/selectBody.ts`), and what telemetry policy the field derives (`contexts/inputPolicies.ts`). And the two sides were not speaking the same language: the client declared a FOUR-member taxonomy — `public \| personal \| sensitive \| private_message` — of which exactly two members existed here. **Measured before the fix, 14 of 29 contexts disagreed, and two ran the wrong way: `hidden_gem_name` (server `sensitive_location`, client `public`) and `comment` (server `viewer_scoped`, client `public`).** `public` was the client's own condition for capturing raw text into telemetry, so the client's gate said "log the typed text" for a Hidden Gem name and a comment body while the authority said sensitive. Latent only because `setTelemetrySink` is called from no non-test file (§3.5) — the same shape as the `allowPersonalization` finding `d4db6009` made, one member over. FIXED, taking the STRICTER side on both registries and never the looser: one vocabulary (`travel-buddy-standalone/src/platform/input-assistance/types/inputContext.ts`, the server's union verbatim), values no longer duplicated at all — G340 deleted the client's table, so this member is now RESOLVED from the authority rather than compared to it, the vocabulary itself pinned (`artifacts/api-server/src/test/inputPolicyContractParity.test.ts:278#uses ONE privacy vocabulary`), and — the part this row actually asked for — **a server-side reader**: `artifacts/api-server/src/lib/inputAssistance/personalization.ts:512#if (!MEMORABLE_PRIVACY_CLASSES.has(policy.privacyClass))` fail-closes the one write path into `input_selection_history`. That gate is not redundant with `allowPersonalization`: it is the one that holds when `allowPersonalization` is WRONG, and the test drives it with a policy the registry does not contain (personalization-enabled AND sensitive) because that is precisely the combination no fixture built from the live registry can produce. An allowlist, not a denylist, so a member added to `PrivacyClass` tomorrow is refused rather than admitted. Two mutations turn it red. ☠prod applies to the SERVER half only — `input_record_selection` is absent from production (§3.1), so the gate there refuses a write that would already have failed soft; the three client readers run on every device. |
| G32 | `validationRules` declares the field's non-blocking checks | **N** | **NOT MOVED**, re-measured and unchanged: no registry entry sets it and `hooks/useInputValidation.ts` still marks the resolver an unbuilt extension point. **WHY NOT CLOSED:** the §23 validations that exist are hard-wired by context in `creation.ts`, and making them policy-driven is a REWRITE of a working, tested lane — every rule would have to move from a switch into a declared rule with the same semantics, and the §23 rows (G147–G153, another lane's) are the ones that would have to be re-proven afterwards. Declaring rules that the hard-wired path continues to ignore would produce a third inert member rather than a fix. **WHAT WOULD TURN THIS RED:** `creation.ts`'s validation switch replaced by a resolver over `policy.validationRules`, with the §23 suite green against rules declared in the registry — one lane's whole pass, and it belongs with §23 rather than here. |
| G33 | `telemetryPolicy` governs event emission and raw-text capture | **C** | **MOVED `W` → `C` BY THE §48 PASS; the transition now reads in the evidence rather than in the verdict cell.** The cell said `W → **C**`, which is two verdict tokens where `check:census-integrity` can parse one — so this row, `G33`, `G341` and `G343` between them, was counted by a human and invisible to the tool (it reported "3 counted where this tool cannot read" for this census, against 0 before the wave). Re-read at this commit before the cell was rewritten; no verdict is changed by the rewrite. The two shapes are one shape. The client now declares the server's members verbatim — `travel-buddy-standalone/src/platform/input-assistance/types/fieldPolicy.ts:81#logRawText: boolean;` and `events` as a plain list — and the `'all'` sentinel is gone, because it had no server counterpart and so a server policy that NARROWED a field's vocabulary could not be expressed on the client at all. Pinned at `artifacts/api-server/src/test/inputPolicyContractParity.test.ts:364#agrees with the server on the SHAPE of telemetryPolicy (census G33)`, which also asserts `captureRawText` survives nowhere in the client contract. **THE RENAME WAS NOT COSMETIC AND THIS IS THE PART WORTH READING.** Two names for one gate is why nothing could compare the two sides on the member that decides whether the user's typed text enters an analytics event — and when they were finally compared they disagreed. The client's derivation read `captureRawText = (privacyClass === 'public')` against the CLIENT's own taxonomy, in which `hidden_gem_name` and `comment` were `public` (see G31). It now derives `logRawText: false` for every class, which is what the server's registry has always said on all 29 contexts, and narrows the event list for `private_message` to mirror `METADATA_ONLY_TELEMETRY` — not the same list with a flag off, the narrowed list. `travel-buddy-standalone/src/platform/input-assistance/contexts/inputPolicies.ts:82#logRawText: false`. The scrub itself is unchanged and still proven policy-driven: its unit test keeps a constructed `logRawText: true` policy on purpose, since a scrubber that dropped everything unconditionally would pass every other assertion in the file. |
| G34 | `discovery.search` → `search` | C | `policyRegistry.ts:98-108`. |
| G35 | `trip.destination` → `canonical_picker` | C | `policyRegistry.ts:140-147`. |
| G36 | `event.location` → `canonical_picker` | C | `policyRegistry.ts:167-173`. |
| G37 | `telegraph.message` → `action_assisted` | C | `policyRegistry.ts:268-275`. |
| G38 | `post.caption` → `free_text_assisted` | C | `policyRegistry.ts:245-251`. |
| G39 | `compass.prompt` → `ai_assisted` | C | `policyRegistry.ts:278-286`. |
| G40 | `passport.homebase` → `canonical_picker` (canonical city/country only) | C | `policyRegistry.ts:289-294` — `entityTypes: ['city','country']`, no free text. |
| G41 | `hiddenGem.location` → `canonical_picker` | C | `policyRegistry.ts:206-212`. |

### §7 Assistance Types

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G42 | `entity` | C | `projection.ts:71-82`. |
| G43 | `completion` | C | `projection.ts:220-236` — `Search "<q>"` → `submit_search`. |
| G44 | `recent` | C | `projection.ts:184-214` (`type: 'recent'` for zero-char defaults); `personalization.ts:332-369`. |
| G45 | `personalized` | C | `personalization.ts:332-369` `buildLearnedGeoInjections`. ☠prod. |
| G46 | `structured_value` | **N** | Declared in the union (`types.ts:88-98`) and ranked (`projection.ts:425#TYPE_RANK`, `structured_value: 3`) — and **never emitted**. A repo-wide grep for `type: 'structured_value'` returns exactly one hit and it is a test fixture (`services/__tests__/raceAndCache.test.ts:261#structured_value`); no projector produces the type. The row's second clause needs one correction: the SERVER registry — the one the gateway actually enforces, at `gateway.ts:179-181` — lists it for no context, and the CLIENT registry that used to list it for exactly one context — `interest`, as `['entity','structured_value','recent']` — no longer exists at all: G340 deleted it, so the only surviving declaration is `policyRegistry.ts:374`, which gives it `['entity']`. So the single declaration that the type is allowed sits in the MIRROR, not the authority, and nothing catches that: `inputPolicyContractParity` pins only `allowPersonalization` and says so at `:41-45`. The spec's examples ("Friday 8-11 PM; English; Nightlife interest") have no producer. (The `set_structured_value` *action* is §43 and does exist.) WHAT WOULD TURN THIS RED: a projector emitting the type for a parsed structured value, the SERVER policy admitting it for the contexts that should carry it, and a parity assertion over `allowedSuggestionTypes` so the two registries cannot disagree about it again. |
| G47 | `action` | C | `validationSuite.ts:305-325`; `semanticIntent.ts:336-359`. |
| G48 | `correction` | C | `validationSuite.ts:194-230` (city-country), `:265-287` (hashtag). |
| G49 | `validation` | C | `socialIdentity.ts:444-470` (username); `validationSuite.ts:232-262` (trip dates). |
| G50 | `disambiguation` | C | `projection.ts:110-148` (same-name cities), `:155-176` (airport codes); `creation.ts:178-202` (duplicates). |
| G51 | `ai_suggestion` | C | `projection.ts:296-310` (deterministic starters); `aiWriting.ts:252-272` (model output). |

### §8 Canonical Suggestion Object

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G52 | The `InputSuggestion` contract | C | `types.ts:206-244` — field-for-field with the spec including the seven-value `source` union, `canonicalUri`, `structuredValue`, `freshness`, `reason`, `destination`, `policyVersion`. The client mirror is `types/inputSuggestion.ts`. |

### §9 Candidate Source Hierarchy

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G53 | The 11-step deterministic default trust order | W | What exists is a 10-value rank over *assistance types* plus a confidence tiebreak (`projection.ts:425#TYPE_RANK`, applied at `:427-430`), which reproduces steps 1, 2, 6, 7, 10 and 11 correctly. (Citations re-resolved at this commit — the file has grown ~87 lines since they were first taken.) Steps 3–5 (task context / Trip context / geographic relevance) are inputs to the underlying search's own ranking, not positions in this order; step 8 (live relevance) is a ±0.06/±0.03 confidence nudge (`liveSuggestions.ts:75#FRESHNESS_BOOST`), not an order position; **step 9 (approved external provider) has no producer at all** — `source: 'provider'` is in the union (`types.ts:301`) and is set on an `InputSuggestion` nowhere in `artifacts/api-server/src` or `platform/input-assistance/` outside two test fixtures. WHAT WOULD TURN THIS RED: the order expressed as an 11-position comparator with steps 3–5 and 8 as positions rather than score nudges, plus a producer for step 9. |
| G54 | AI must never outrank a strong canonical entity match | C | `artifacts/api-server/src/lib/inputAssistance/projection.ts:435#ai_suggestion: 9` (`ai_suggestion: 9`, last) and the two boost ceilings that keep a nudged row below the exact-match band: `personalization.ts:79` and `liveSuggestions.ts:86`, both `0.985` against `tierConfidence(3) = 0.99` (`projection.ts:36`). Mutation-proven in `test/inputAssistanceInvariants.test.ts`. |

### §10 Query and Text Normalization

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G55 | Unicode normalization and safe whitespace folding | C | `lib/canonicalLocations.ts:90-101` (NFD + collapse); client `services/queryNormalization.ts:38-52`. |
| G56 | Case-insensitive matching | C ᵖ | `lib/inputAssistance/searchQueryHelpers.ts:163-179` `matchTier` lowercases both sides; every DB predicate is `ilike`. Pre-existing Discovery work. |
| G57 | Diacritic-insensitive matching while preserving display spelling | **C** | **CLOSED 2026-09-21 on all three clauses this row wrote for itself, each MEASURED.** The previous entry said what would turn it red: *"2220 applied to production plus a post-apply read showing `search_key` present and a typed \"da nang\" resolving \"Đà Nẵng\" through the stored column, not through the application-side alias table."* **(1) APPLIED.** 2220 reached production on 2026-09-21 at 10:52, rehearsed first on a throwaway PostgreSQL 16. **(2) THE POST-APPLY READ, taken against production rather than inherited from the apply's own postconditions:** `canonical_locations.search_key` is present and `is_generated = ALWAYS` (a STORED column, not a view or a trigger), `input_normalize_city_key` exists, `pg_trgm` is installed, and the table still holds its 31 rows — the three facts this row previously recorded as ABSENT are now all true, and no data was lost. **(3) THE DISCRIMINATION, which is the clause that actually matters.** Production holds two Da Nang rows, and they answer the question by themselves:
&nbsp;&nbsp;• `Da Nang` — `normalized_name` `da nang`, `search_key` `da nang`
&nbsp;&nbsp;• `Thành phố Đà Nẵng` — `normalized_name` **`thanh pho a nang`**, `search_key` **`thanh pho da nang`**
A typed `da nang` matches BOTH through `search_key` and only the first through `normalized_name`. The Vietnamese-spelled row is reachable **only** through the stored fold, because `đ` has no NFD decomposition and the legacy normaliser dropped it entirely — storing a key no user will ever type. That is the exact case 2220's own header cites (`2220_canonical_locations_search_key.sql:9-18`). **AND IT IS NOT THE ALIAS TABLE:** `CITY_GEO_ALIASES` carries no `da nang` entry and `resolveGeoAlias('da nang')` returns `da nang` unchanged, so the key reaching the database is the plain fold and the match can only be the column (`canonicalLocations.ts:714#suggestCanonicalLocationsFolded` queries both columns and tolerates a missing one). **DISPLAY SPELLING IS PRESERVED** — `name` is still `Thành phố Đà Nẵng`; the fold is a KEY, never a rewrite. **EVIDENCE:** four cases in `artifacts/api-server/src/test/canonicalSearchKeyProductionShape.test.ts`, whose fixture is those two production rows verbatim rather than invented, pinning `searchKey()` against what the generated column actually stores and reading 2220 to check the SQL folds the same stroke letters. Mutation-proven three ways: removing `đ`/`Đ` from `STROKE_FOLD` reproduces the production defect exactly and reddens a case; making `searchKey` skip the fold reddens one; removing `đ` from the migration reddens one. **WHAT IS NOT CLAIMED:** that the resolver FUNCTION was executed against production — it cannot be, since production's PostgREST answers 403 to CONNECT from this environment. Its two predicates were run directly against the production database instead, which is what the criterion asks: the function's logic is covered by its own suite, and what was previously unknown was the DATA, which is now measured. |
| G58 | Alias resolution and known abbreviations | C | `canonicalLocations.ts:177-192` `CITY_GEO_ALIASES` — `hcmc`/`saigon`/`sai gon`/`hochiminh` → `ho chi minh`, `danang` → `da nang`, `krung thep` → `bangkok`; applied in application code at `:199-202`, so it works with or without 2220. |
| G59 | Common misspelling tolerance | C ᵖ | `searchQueryHelpers.ts:63-95` `SEARCH_ALIASES` (~30 curated travel-domain misspellings) plus `canonicalLocations.ts:161-164` (`siargoa`, `nyc`) and `:186` (`phu qouc`, the spec's own example). The bulk is pre-existing Discovery work. |
| G60 | Local-language and English-name variants | C | `canonicalLocations.ts:180-191` — `saigon`, `sai gon`, `krung thep` resolve to the English canonical row. |
| G61 | Transliteration where supported | C | `lib/inputAssistance/queryNormalizer.ts:167#export function transliterate` is the producer. Two mechanisms, because one cannot do both jobs: a curated native-script EXONYM dictionary (`lib/inputAssistance/queryNormalizer.ts:69#NATIVE_CITY_NAMES` — Thai `กรุงเทพ`, Han `胡志明市`, Korean, Japanese, Arabic, Cyrillic) for scripts that carry no phonetic value to romanise from, and a per-character map for Cyrillic / Greek / Thai that generalises past the dictionary. Wired at `lib/inputAssistance/gateway.ts:271#const norm: NormalizedQuery`, so the transliterated form is what candidate generation queries. Proven end-to-end, not just as a unit: `src/test/inputAssistanceGeoCore.test.ts` asserts that `กรุงเทพ` and `胡志明市` resolve to the stored Bangkok / Ho Chi Minh City rows, with the DISPLAY spelling preserved. MUTATION: dropping the Thai rows from `NATIVE_CITY_NAMES` turns both end-to-end tests RED. Latin input is returned byte-identical, so nothing that worked before can change shape. |
| G62 | Punctuation and emoji handling **appropriate to field context** | C | The three pre-existing behaviours stand (the `@`/`#` sigil strip, `canonicalizeHashtag`, `sanitizeQuery`), and the two gaps this row named are closed. **Emoji**: `lib/inputAssistance/queryNormalizer.ts:225#export function stripEmoji` removes pictographs, flags, skin-tone modifiers and joiners from the search key, and `lib/inputAssistance/queryNormalizer.ts:246#export function stripsEmoji` makes it FIELD-CONTEXT-AWARE — a picker strips, a caption / comment / private message does not, because there the characters are the user's prose and not a lookup key. `src/test/inputAssistanceGeoCore.test.ts` proves the behavioural consequence end-to-end: `"Sky Bar 🔥"` now finds the Sky Bar place, where before the emoji rode into `name.ilike.%Sky Bar 🔥%` and matched nothing. **The silent hashtag**: `canonicalizeHashtag('#🔥')` still correctly returns null (the tagging write path is `[A-Za-z0-9]{2,64}`), but the field no longer says nothing about it — `lib/inputAssistance/socialIdentity.ts:67#export function buildHashtagValidation` emits a non-blocking `validation` row naming the unsupported characters, gated by the policy's new `validation` allowance (`lib/inputAssistance/policyRegistry.ts:297#hashtag`, mirrored client-side). MUTATION: forcing `stripsEmoji` false reddens the emoji tests; forcing `buildHashtagValidation` to return null reddens the hashtag test. |
| G63 | Phone/keyboard typo tolerance **where confidence is sufficient** | C | `lib/inputAssistance/queryNormalizer.ts:305#export function weightedDistance` is a Damerau-Levenshtein distance whose substitution cost is KEYBOARD-WEIGHTED: `lib/inputAssistance/queryNormalizer.ts:288#export function keyboardAdjacent` makes a neighbouring-key slip cost `0.5` (`lib/inputAssistance/queryNormalizer.ts:293#ADJACENT_SUBSTITUTION_COST = 0.5`) against `1` for any other swap, and an adjacent transposition `0.6`. `lib/inputAssistance/queryNormalizer.ts:339#export function typoConfidence` turns that into the confidence §10 asks for, and `lib/inputAssistance/queryNormalizer.ts:350#APPLY_CONFIDENCE = 0.8` is the bar. Three properties make it safe to ship: (1) the user's OWN spelling always gets the first query and the corrected key is only a SECOND attempt after that returned nothing (`lib/inputAssistance/gateway.ts:587#let correctionHelped = false`), so nothing that resolves today can be rerouted; (2) an AMBIGUOUS input — two vocabulary entries tied at the best distance — is refused in both bands (`lib/inputAssistance/queryNormalizer.ts:411#export function bestCorrection`), because §19 says a tie is offered, never guessed; (3) an `@handle` is never corrected, since a typo there is a different person. The user-visible half is `lib/inputAssistance/queryNormalizer.ts:607#export function buildTypoCorrectionRow`, a `replace_text` row that shows the raw input back (§2). Proven end-to-end in `src/test/inputAssistanceGeoCore.test.ts`: `"bangkkok"` — which is NOT in `SEARCH_ALIASES` — now resolves to the canonical Bangkok row, and a query that already resolves emits no correction at all. MUTATIONS: `ADJACENT_SUBSTITUTION_COST → 1` reddens the keyboard-model test; deleting the tie guard reddens the ambiguity test; disabling the gateway retry reddens the end-to-end test. |
| G64 | Never normalize stored canonical display names destructively | C | `projectCanonicalCity` labels from `row.name`/`row.display_name` (`artifacts/api-server/src/lib/inputAssistance/projection.ts:204#const label = row.name`) while folding only the lookup key; `2220…sql:19-22` states the constraint explicitly and adds a generated column rather than rewriting `normalized_name`. |

### §11 Entity Resolution

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G65 | Resolve to canonical entities, not just strings | C | `projection.ts:132-135` (`open_entity` + `entityId`), `:213` (`set_structured_value` + full binding). |
| G66 | City / Country / Neighborhood: aliases, transliterations, geocoding reconciliation, canonical geographic ID | W | Aliases and canonical id are right (`geoResolver.ts:70#cityBinding` for the id/country/coords/timezone binding; the alias fold is `canonicalLocations.ts:150#searchKey`). **Neighborhood is still not resolved at all**: `entityMap.ts:38#neighborhood` maps it to `'cities'` with the comment "Phase 1: neighborhoods resolve through the city path", so a `neighborhood_picker` returns cities, and `discovery_places.neighborhood` (a free-text column, not an entity) is the only neighborhood datum the search path can see. Provider/geocoding reconciliation has no implementation in this layer — see G153 for the absent provider lane. WHAT WOULD TURN THIS RED: a neighborhood id-space (a `kind` in `canonical_locations` or its own table) with a resolver and a `DispatchSearchType` of its own, so `neighborhood_picker` returns neighborhoods; plus a reconciliation step that decides between a provider record and the canonical one. |
| G67 | Place: canonical Place first, duplicate/alias handling, current operating state where available | W | Canonical-first and duplicate handling are real (`duplicateDetection.ts:268` states the "Canonical Place first" rule and `:445#isSamePlace` reuses the pre-existing decision rather than a second one). **Current operating state is still absent**, and the reason is now named at both ends: `InputSuggestion` (`artifacts/api-server/src/lib/inputAssistance/types.ts:244#InputSuggestion`) has no open/closed field — its only time-ish member is `freshness`, which `liveSuggestions.ts` fills from live CLAIMS, not from opening hours — and the row that would feed it does not exist either, `discovery_places` carrying no hours column of any kind. "Where available" is therefore vacuous today rather than skipped. WHAT WOULD TURN THIS RED: an hours (or live open/closed) source on the place record, a field on the suggestion contract to carry it, and a projector that sets it only when the source actually says so — never a default. |
| G68 | Hidden Gem: separate identity, protection and approximate-location rules | C ᵖ | `searchCandidates.ts:1551#sensitivity_level,` selects `sensitivity_level, approx_latitude, approx_longitude` and the exact pair is "deliberately absent"; `:260-274#gemSearchPosition` returns `hidden` for a denied or unparseable sensitivity level. Pre-existing Discovery work that the gateway inherits. |
| G69 | User: username/display name, block/privacy filtering, relationship context | C | `socialIdentity.ts:63-116` builds the candidate pool from the viewer's own follows/friends/threads/trip-crew and returns `null` (⇒ no recipients) on any read error; `:154-229` block-filters and account-status-filters on top. |
| G70 | Trip / Event / Plan: viewer eligibility before result exposure | C ᵖ | `searchCandidates.ts:710#visibility` (`.eq("visibility","public")` on events), `:891#visibility` + `:892#show_in_discovery` (trips), `:1052-1055#admitted:` (plans, gated by the parent trip's visibility and owner status). Proven end-to-end through the gateway by `test/inputAssistanceCertification.test.ts:332-368`. |
| G71 | Buddy: service category, availability, launch/safety/payment eligibility | W | **The launch leg has since been closed and this row is restated against what is left.** Two gates now run before a buddy can be suggested: `searchCandidates.ts:558#buddy_verified_at` (`.not("buddy_verified_at","is",null)`) and `searchCandidates.ts:546#buddiesWithheldByLaunchGate`, which withholds buddies when the marketplace is not (or cannot be shown to be) launched — both reads fail-closed, and it sits inside `searchTravelers(isBuddy)` so the assistance gateway inherits it through `dispatchSearch`. That gate is itself behind `discovery_buddy_launch_gate_enabled` (migration 2360, seeded FALSE), so **it is inert until someone flips the flag** and today's production behaviour is the verified-only gate alone. Still absent on every path: no service-category filter, no availability check, and no safety or payment eligibility gate. `buddy_service`'s policy (`policyRegistry.ts:257#buddy_service`) declares `entityTypes: ['buddy','activity','interest']` and no filter reads them. WHAT WOULD TURN THIS RED: category and availability predicates on the buddy query, a safety/payment eligibility read, and — for the launch leg to count as live rather than written — `discovery_buddy_launch_gate_enabled` observed ON in production. |
| G72 | Hashtag: canonical normalized hashtag plus visibility rules | C | `socialIdentity.ts:46-50` `canonicalizeHashtag`; the `is_blocked = false` filter at `:319-390` is mutation-proven in `test/inputAssistanceInvariants.test.ts` (item 2). |
| G73 | Language / Interest: controlled dictionaries where possible | C ᵖ | `searchCandidates.ts:2401-2402#COMMON_LANGUAGES` — `searchStatic(q, COMMON_LANGUAGES …)` / `COMMON_INTERESTS`, server-side static lists. Pre-existing. |

### §12 City and Destination Autocomplete

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G74 | Zero-character defaults | C | `geoResolver.ts:180-257` `zeroCharGeoDefaults`; entered at `gateway.ts:203-227`. |
| G75 | Recent destinations | W | The server path exists (`personalization.ts:432#buildSelectionRecents`) but reads `input_selection_history` (`personalization.ts:193`), and the write goes through the `input_record_selection` RPC (`personalization.ts:520`). **Both were re-measured against the live production database on 2026-09-21: the table is ABSENT and the RPC is ABSENT.** Both calls fail soft, so in production this returns an empty memory every time. The client's fallback (`services/suggestionHistory.ts:31-32`) is an in-memory `Map` that its own header says is not the persistent store. A user's recent destinations survive neither a cold start nor a device. ☠prod. WHAT WOULD TURN THIS RED: the migration applied to production AND a recorded selection read back as a recent on a later request — the code is not the missing part. |
| G76 | Current / upcoming Trip relevance | C | `geoResolver.ts:214-250` — the viewer's `trip_members` rows joined to `trips` filtered to `active`/`upcoming`/`planning`, labelled "Current Trip"/"Upcoming Trip". |
| G77 | Aliases | C | See G58. |
| G78 | Airport / city ambiguity handling | C | `geoResolver.ts:128-131` recognises a bare IATA code and `:142` marks the result ambiguous; `projection.ts:155-176` emits it as a `disambiguation` row pointing at the airport's **city**, confidence 0.5, never a silent swap. |
| G79 | Country display | C | `projection.ts:183` — `subtitle` is `region, country`. |
| G80 | Canonical timezone / geography binding after selection | C | `geoResolver.ts:41-81` — `CanonicalCityBinding` carries `cityId`, `country`, `countryCode`, `lat`, `lng` and an IANA `timezone` from `tz-lookup`, degrading to `null` rather than fabricating a zone (`:58-67`). |

### §13 Global Search Suggestions

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G81 | Search suggestions are typed objects | C | `types.ts:206-244`; every projector returns one. |
| G82 | Grouped mixed-entity result (PLACES / EXPERIENCES / PEOPLE / HIDDEN GEMS / SEARCH FOR) | W | Grouping by entity type exists (`components/suggestionGrouping.ts:30#groupSuggestions`, with `recent` routed to its own section at `:37`). **There is still no EXPERIENCES lane**: the spec's "Rooftop nightlife tonight" row is an experience/opportunity object, and no producer emits one. `global_search`'s `entityTypes` (`policyRegistry.ts:131-134`) enumerates fourteen classes and none of them is an experience, `EntityType` itself has no such member (`types.ts`), and `defaultLabelFor` therefore has no such label. The parser knows the concept and cannot act on it: `semanticParser.ts` extracts `experienceQualifiers` and `semanticIntent.ts:176#submit_search` spends them on a refined search STRING rather than an experience row. WHAT WOULD TURN THIS RED: an experience entity class with a producer, admitted by `global_search`'s policy, and a group label for it — proven by a mixed-result test that shows all five sections. |
| G83 | Tapping an entity opens/resolves it; tapping a query completion submits a search | C | `projection.ts:65-69` vs `artifacts/api-server/src/lib/inputAssistance/projection.ts:314#type: 'submit_search'`. |
| G84 | No dead suggestion rows | C | `projection.ts:392-414`, applied on every return path; proven "no dead rows net" in `test/inputAssistanceGlobalSearch.test.ts`. |

### §14 Zero-Character Assistance

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G85 | City picker: current city, recent destinations, upcoming Trip cities | W | Current city and Trip cities are served (`geoResolver.ts:266#export async function zeroCharGeoDefaults`). The recents arm's OLD blocker is gone — `input_selection_history` reached PRODUCTION on 2026-09-21 (migration 2258, `applied_by='manual'`), so the `☠prod` flag this row carried is now FALSE and is struck. Re-measured independently of the migration's own postconditions: `to_regclass` resolves, the RPC has one overload, RLS is on and only `service_role` holds a privilege. **A different blocker WAS what kept this row `W`, and it was not a storage fact.** `city_picker` was mounted on NO screen: the census's own measured field inventory recorded `geo.city` as `UNMOUNTED` with *"Registered only, and registerGeographicFields() is called from no non-test file"*. That sentence is no longer in the file — the row now reads `migrationStatus: MOUNTED` against the Discovery destination bar (`travel-buddy-standalone/src/platform/input-assistance/contexts/fieldInventory.ts:367#city_picker`), and the §50 guard `src/test/inputAssistanceFieldInventory.test.ts:330#recorded as unmounted but a screen names them` is what forced the correction: it went red on the wiring commit because the inventory still claimed unmounted while a screen named the field. Nothing can record on that context and nothing serves its zero-state, so the recents arm is unreachable by construction. WHAT WOULD CLOSE IT: mount the city picker on a real screen through `useInputAssistance`, wire its accept handler to a recorder (the §35 writer-coverage guard then enforces it automatically), and assert the round trip as `src/test/inputAssistancePersonalization.test.ts:602#records the pick, and the NEXT request` does for the recipient path. That needs an app host, not a database. **THE BLOCKER THIS ROW NAMED IS GONE; THE VERDICT IS NOT, AND THE DIFFERENCE MATTERS.** The row's blocker was that `city_picker` was a registered CONTEXT no screen in the app ever mounted — §50's field inventory recorded `geo.city` as UNMOUNTED, and `registerGeographicFields()` was called from no non-test file, so every geographic surface resolved a default policy instead of its registered one. Both halves are fixed by WIRING WHAT ALREADY EXISTED rather than building anything: `src/components/discovery/DestinationBar.tsx` — titled "Search destination", prompting for "City, island or region", and mounted in Discovery — IS the city picker, and it declared no assist context at all, so `GlobalPlacePicker` fell back to the `__geo_no_assist__` fieldId and the platform was off for it entirely. It now declares `assistContext="city_picker"` and the canonical `GEO_FIELD_IDS.cityPicker`, and `app/_layout.tsx` mounts a `GeographicFieldsSetup` that calls the idempotent registrar at boot. The recorder call site was already there and is already enforced — `GlobalPlacePicker` calls `recordSuggestionSelection` on select, and `selectionWriterCoverage.test.ts` fails any accept handler that stops. The policy permits what the row needs, read from the descriptor rather than assumed: `allowPersonalization: true`, `zeroStateAssistance: true`, `privacyClass: 'public'`. Three assertions in `travel-buddy-standalone/src/components/discovery/__tests__/DestinationBar.cityPicker.test.ts` pin it, and removing either wiring reddens its own one. **WHY IT IS STILL `W`:** `input_selection_history` reached production at 10:52 and the surface is wired, but nobody has observed a pick recorded and re-surfaced. That is the same wall as `G306` and it is named the same way — the deployed host is unreachable from the environment this was written in (the egress gateway answers 403 to CONNECT for it), so the round trip is unobserved rather than absent. Closing this on the wiring alone would be the "code exists with a production-unavailable note" move the owner's rule forbids. TURNS GREEN WHEN: a pick made in the Discovery destination picker lands a row in `input_selection_history` and comes back as a zero-character recent, observed on a running deployment. |
| G86 | Place picker: nearby places, recent places, Trip places, saved places | W | **One of the four place-level sources now exists.** `lib/inputAssistance/savedEntities.ts:85#export async function buildSavedPlaceSuggestions` reads the viewer's OWN `discovery_place_saves` rows against `status = 'active'` canonical places and offers them at zero characters, wired into the geo-picker branch at `lib/inputAssistance/gateway.ts:372#buildSavedPlaceSuggestions`. It is gated on the POLICY's own entity types (`savedEntities.ts:98#includes('place')`), so `city_picker` is byte-identical, and it joins the author-side block funnel (`savedEntities.ts:143#submitterIsVisible`) rather than becoming the next reader of `discovery_places` that skipped it. Proven end-to-end in `src/test/inputAssistanceSavedEntities.test.ts:177#offers the viewer's saved place`, with a no-saves control. Unlike every other §35 arm this one reads a table production HAS, so it is NOT `☠prod`. STILL MISSING, which is why this is `W` and not `C`: no nearby-place query, no place recents, no Trip-place list — `place_picker`'s zero-state is otherwise still `zeroCharGeoDefaults`' **cities** (`geoResolver.ts:266#export async function zeroCharGeoDefaults`). |
| G87 | Telegraph recipient: recent conversations, Trip Crew, relevant requests | C | `socialIdentity.ts:63-116` unions recent thread partners, trip crew, follows and friends; `social/socialFields.ts:48-50` overrides `minChars` to 0 so the picker opens populated; `gateway.ts:276-288` takes the context over before the minChars gate. |
| G88 | Compass prompt: contextual starter prompts based on current surface | C | `projection.ts:265-311` — city- and trip-tailored starters ahead of the generic four, each carrying a coarse `{surface, city, cityId, tripId}` structured payload. |
| G89 | Global Search: recent searches, around-you-now, current Trip, Saved | W | **Two of the four arms now fire.** SAVED: `lib/inputAssistance/gateway.ts:372#buildSavedPlaceSuggestions` offers the viewer's saved places at zero characters for `global_search`, whose policy names `place` (`src/test/inputAssistanceSavedEntities.test.ts:193#offers it in global_search`). RECENT SEARCHES: the branch reads `input_selection_history`, which reached production on 2026-09-21, and `global_search` is the one context with BOTH a mounted consumer and a recorder (`hooks/useGlobalSearchSuggestions.ts`, `recordPick`) — so unlike G85's `city_picker` this arm is reachable. STILL MISSING, and the reason this stays `W`: there is no around-you-now and no current-Trip zero-state for `global_search`. Neither needs storage; both need a query this layer does not issue. |
| G90 | Hidden Gem location: current area, map point, nearby canonical places, add-new flow | W | Map-point and raw fallback exist (`validationSuite.ts:297-341`) but only **after** a failed match, not as a zero-state — and `hidden_gem_location` keeps the default `minChars: 2` (`policyRegistry.ts:206-212`), so the field has no zero-character behaviour at all. |

### §15 Context-Aware Ranking

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G91 | The same text ranks differently depending on the active field and task | C | The policy restricts the entity set (`gateway.ts:354-357`) and the geo-picker branch (`:364-388`) produces bindings and disambiguation where the generic branch (`:389-423`) produces `open_entity` rows — same query, different objects and order. |
| G92 | `ExactMatch` | C ᵖ | `projection.ts:34-41` `tierConfidence(3) = 0.99` over `matchTier` (pre-existing). |
| G93 | `PrefixMatch` | C ᵖ | `tierConfidence(2) = 0.85`; `searchQueryHelpers.ts:168`. |
| G94 | `ContextFit` | C | The policy gate is the context-fit term: only the field's declared entity types are ever queried (`gateway.ts:354-357`). |
| G95 | `GeographicFit` | C ᵖ | `gateway.ts:428` passes `{lat, lng, userCity}` into `SearchQueryContext`; `searchQueryHelpers.ts:257-262#userCity` applies the city boost inside `searchQueryHelpers.ts:227#rankCombined` — the old pointer named `discoverySearch.ts`, which only imports and calls it. Pre-existing. |
| G96 | `TripFit` | C | `lib/inputAssistance/rankingSignals.ts:337#export function applyTripFit` is the term, fed by `lib/inputAssistance/taskContext.ts:176#export function classifyFeasibility`, which marks every candidate sitting inside the ACTIVE Trip's city. It is applied inside `projection.ts`'s signal stack on every dispatched row, so a TYPED query in a Trip now carries a Trip-derived rank term — the exact thing this row said did not exist. Clamped by `SIGNAL_CEILING` and never below base, so an unrelated row is byte-identical. Proven in `src/test/inputAssistanceRankingSignals.test.ts` both as a unit and end-to-end (a Bangkok place outranks an identically-matching Da Nang place when `sessionContext.tripId` names a Bangkok Trip, and the SAME request without the Trip leaves the two indistinguishable — the control that makes the first assertion mean something). MUTATION: `applyTripFit → identity` reddens the unit test; short-circuiting `classifyFeasibility` reddens the end-to-end one. |
| G97 | `TemporalFit` | C | **This row had already been moved by §8.4 and the move was never written back here — the two statements have been contradicting each other since Phase 9.** Re-derived, not inherited. The parsed ISO window is resolved once per request at `lib/inputAssistance/gateway.ts:290#const temporalWindow` and handed to the projection, where `lib/inputAssistance/rankingSignals.ts:104#export function applyTemporalFit` boosts a row starting inside it and demotes one starting outside, clamped by `lib/inputAssistance/rankingSignals.ts:59#export const SIGNAL_CEILING`. A ranking term, deliberately NOT the hard `startsAfter`/`startsBefore` filter this row used to ask for: `extractTemporal` fires on every weekday name, so a filter would DELETE "Saturday Night Market". MUTATION: forcing `temporalWindow` to `null` in the gateway reddens the end-to-end assertion in `src/test/inputAssistanceRankingSignals.test.ts:406#an event inside the parsed window` — applied and watched go RED this pass, together with its no-time-operator control. |
| G98 | `RelationshipFit` | W | Real and load-bearing for recipient search, where the candidate pool **is** the viewer's graph (`socialIdentity.ts:63-116`). Absent everywhere else: `with_crew` / `followed` parse (`semanticParser.ts:418-425`) and then constrain nothing. |
| G99 | `Freshness` | C | `liveSuggestions.ts:75-78` (+0.06 / +0.03), applied before the final rank at `gateway.ts:635-639`. |
| G100 | `PriorSelection` | C | `personalization.ts:278-303`, clamped to `BOOST_CEILING` and restricted to `BOOSTABLE_TYPES` (`:82`), both mutation-proven. `input_selection_history` reached PRODUCTION on 2026-09-21 (migration 2258, `applied_by='manual'`), so the `☠prod` flag this row carried is now FALSE and is struck. Re-measured independently of the migration's own postconditions: `to_regclass` resolves, the RPC has one overload, RLS is on and only `service_role` holds a privilege. The term also reaches a path it used to miss: the `telegraph_recipient` branch is a full TAKEOVER that returned before the generic boost, so a recorded recipient pick fed nothing. It now applies inside that branch (`lib/inputAssistance/gateway.ts:488#const boostedRecips`), over the list the §47/§54 eligibility gate already produced — it REORDERS and adds nobody, asserted at `src/test/inputAssistancePersonalization.test.ts:636#adds NOBODY`. MUTATION: returning `recips` unmodified reddens the round-trip assertion. |
| G101 | `TrustConfidence` | C | **This row had already been moved by §8.4 and the move was never written back here** — same Phase-9 contradiction as G97. Re-derived: `verified` and `is_official` are selected by `searchTravelers` (`lib/inputAssistance/searchCandidates.ts:151#verified?:`) and are now read into `confidence` by `lib/inputAssistance/rankingSignals.ts:130#export function applyTrustConfidence`, applied in the projection's signal stack at `lib/inputAssistance/projection.ts:110#applyTrustConfidence`. Official weighs above verified, both clamped by `rankingSignals.ts:59#export const SIGNAL_CEILING` strictly below the exact-match band, so §9's trust order holds and an unverified row is byte-identical. MUTATION: removing the `applyTrustConfidence` call from the stack reddens two assertions in `src/test/inputAssistanceRankingSignals.test.ts:266#a verified prefix match outranks` — applied and watched go RED this pass. |
| G102 | `Diversity` | C | `lib/inputAssistance/rankingSignals.ts:291#export function applyDiversity` is the within-type term. Each successive row repeating an already-seen display signature (`lib/inputAssistance/rankingSignals.ts:276#export function diversitySignature` — label + subtitle, article-stripped, alphanumeric-folded) loses `lib/inputAssistance/rankingSignals.ts:266#DIVERSITY_STEP = 0.04`, capped. Applied before the final rank at `lib/inputAssistance/gateway.ts:933#const diversified = applyDiversity`. It compares only against EARLIER rows of the same assistance type, so §9's type order is untouched, and it demotes rather than removes, because two real venues can share a name. The pre-existing per-type fan-out and the §13 reserved slot still do what they did; what is new is that a run of near-identical rows within one type is now spread. Proven in `src/test/inputAssistanceRankingSignals.test.ts` (progressive penalty, cap, cross-type non-interference, and byte-identity on a list with no repeats). MUTATION: returning `rows` unchanged from `applyDiversity` turns it RED. |
| G103 | `PrivacyRisk` | **N** | Privacy is strictly binary in this system — included or excluded, fail-closed (`gateway.ts:421-426`). Nothing computes a risk weight, so nothing can be *demoted* for privacy risk rather than dropped. |
| G104 | `Staleness` | W | Stale live claims are removed upstream by `readLiveClaimEnvelopes` and simply never appear, and `freshnessDisplay.ts:53-58` drops a stale label. Correct behaviour, but there is no staleness **penalty** in the score: a stale row is not demoted, it is invisible. |
| G105 | `Ambiguity` | C | `projection.ts:124-131` caps an ambiguous city at 0.55 (the MEDIUM band) and `:170` caps an airport disambiguation at 0.5, so ambiguity actively lowers rank confidence. |
| G106 | `SpamRisk` | C | `lib/inputAssistance/rankingSignals.ts:207#export function spamRisk` computes the signal from a row's own user-authored display text, as the strongest of three bounded stuffing measures — token REPETITION above a prose floor, SHOUTING (upper-case ratio over a minimum length), and SEPARATOR CHAINS (`tours \| bangkok \| cheap \| best`) — and `lib/inputAssistance/rankingSignals.ts:243#export function applySpamRisk` subtracts it, capped, inside `projection.ts`'s signal stack. Demotion-only by design: stuffing is a ranking problem, not a moderation verdict, and this layer has neither the evidence nor the mandate to delete a listing. A clean row scores exactly 0 and is byte-identical to its pre-signal confidence. Proven in `src/test/inputAssistanceRankingSignals.test.ts` as a unit AND end-to-end — a stuffed `discovery_places` row seeded FIRST loses to a clean one on the same query, and both are still returned. MUTATION: `spamRisk → 0` turns four assertions RED. |

### §16 Context Carryover and Session State

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G107 | Inputs within the same task share permitted context; a field must not behave as though it exists in isolation | C | Carryover is now a CANDIDATE CONSTRAINT, not only a reorder. `lib/inputAssistance/taskContext.ts:90#export async function resolveTaskConstraint` reads the active task ONCE per request — the session's canonical city and the Trip's destination + date window — and `lib/inputAssistance/taskContext.ts:176#export function classifyFeasibility` classifies every candidate against it, delegating the rule WHOLE to `lib/inputAssistance/creation.ts:168#export function partitionByFeasibility` so §18 has one implementation and not two. The verdict reaches ranking as a confidence demotion (`lib/inputAssistance/rankingSignals.ts:326#export function applyFeasibility`) plus the §15 TripFit lift, wired at `lib/inputAssistance/gateway.ts:318#const taskConstraintReady =` and applied in both dispatch branches. Three of the spec's four carryover examples are now mechanical: a Trip stop picker shows the Trip city's places first, an Event location is scoped toward the Trip city, and a Gem lookup prioritises the Trip city's gems. `applySessionBias` remains on top as the exact-`cityId` pin. Proven end-to-end in `src/test/inputAssistanceRankingSignals.test.ts`, with a no-Trip control asserting the two rows are otherwise indistinguishable. MUTATION: short-circuiting `classifyFeasibility` reddens three tests. A session carrying no task issues no query and is the identity transform. |
| G108 | Carryover bounded to the active task/session; must not silently change unrelated persistent preferences | C | `applySessionBias` is a pure, request-scoped function over an in-memory array; `parseSessionContext` (`routes/inputAssistance.ts:77-84`) bounds and drops everything else. The only persistent write in the whole layer is the explicit `POST /select` (`:375-443`), which writes selection memory and nothing else. |

### §17 Cross-Field Dependency Graph

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G109 | Selecting a structured field prefills dependents (Venue → City / Country / Coordinates / Timezone) | **C** | **CLOSED 2026-09-21 on the criterion this row wrote for itself.** The previous entry named the gap exactly — *"a `CanonicalVenueBinding` carried on place rows in picker contexts, resolving country through `canonical_location_id` and the timezone through the same `timezoneForCoords`, with a test that selects a venue and reads all four"* — and that is what was built, in the three places the gap actually sat. **(1) THE BINDING.** `venueBinding` (`artifacts/api-server/src/lib/inputAssistance/geoResolver.ts:147#export function venueBinding`) produces the §17 value beside the city one, under three rules each of which exists because its opposite would put a FALSE value in a dependent field the user can see: the coordinates are the VENUE's and never the city centroid (a substituted centroid silently moves the map pin to the middle of town); the timezone is derived from those same venue coordinates through the existing `timezoneForCoords`, so the city and venue paths cannot disagree about one point on the map; and the country is NEVER inferred from the city name — it comes off the linked `canonical_locations` row or it stays null, because "Springfield" names places in dozens of countries. `CITY_KINDS` admits `city`/`town`/`municipality` only, so a venue linked to a LANDMARK gets that row's country (a true fact about where it is) and no `cityId` (putting "Dragon Bridge" in a field labelled City would be a visible lie). **(2) THE READ, BATCHED AND FAIL-CLOSED.** The country lives on `canonical_locations`, not on `discovery_places`, so the pure projector cannot fetch it; `resolveVenueBindings` (`gateway.ts:153#export async function resolveVenueBindings`) does it ONCE per request over the deduped link ids, and only for `GEO_PICKER_CONTEXTS` — `global_search` is a navigation surface where a row opens an entity page and fills nothing, so binding it would ship a structured value with no consumer. **A place with no canonical link and a place whose canonical read FAILED are treated differently, and that is the point**: the first binds with `country: null`, which is true of it; the second gets NO binding at all, because §17 prefills from this value and an outage rendered as `country: null` would write "this venue is in no country" into a visible field. Absent prefill is a smaller harm than wrong prefill. **(3) THE ATTACHMENT.** `projection.ts:156#if (signals.venueBinding) suggestion.structuredValue = signals.venueBinding;` — set only when a binding exists, so a row without one carries no key. **EVIDENCE:** nine cases in `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts`, mutation-proven six ways, each reverted after: venue coords → city centroid reddens 2; country → always null reddens 3; `CITY_KINDS` gains `landmark` reddens 1; timezone falling back to city coords reddens 1; swallowing the failed read reddens 1; dropping the link-id dedupe reddens 1. The regression set around the changed files runs 166/166. **WHAT IS STILL NOT CLAIMED:** that a user has seen a venue selection fill four fields on a running deployment. This row is closed on the SERVER contract — what the gateway emits for a picker selection — which is what its criterion names; the client's rendering of a `structuredValue` is G46's subject and is unchanged here. |
| G110 | Autofilled fields remain visible, attributable and editable; no invisible field mutation | C | Mutation happens only inside an explicit `handleSelect` (`SmartInput.tsx:115-120`) and only through the caller's own `onChangeText` into an editable `TextInput`; the binding is handed up as `structuredValue` for the screen to render. Nothing writes a field the user did not tap. (Note: the *visibility* and *attribution* halves are the consuming screen's responsibility and the platform enforces neither.) |

### §18 Semantic Query Parsing

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G111 | Natural language becomes structured intent when confidence is sufficient | C | `semanticParser.ts:525-589` `parseSemanticIntent` produces a full `ParsedIntent` (category, qualifiers, temporal window, relationship, anchor, stages, confidence); the §19 gate is `:600-607`. Deterministic — a rule + dictionary parser, no model. |
| G112 | Temporal operators: tonight; tomorrow morning; Friday after dinner; in two hours; when we arrive | C | `semanticParser.ts:264-362` — all five forms: `on_arrival` `:270-278`, `in N hours` `:279-299`, `tomorrow <part>` `:300-316`, weekday + time-of-day `:317-345`, and the classic four via the existing tz-aware window parser `:346-362`. |
| G113 | Geographic operators: near me; near my hotel; between us; along the way; close to airport | C | `semanticParser.ts:382-450` — hotel/airport/meeting-point/here anchors `:383-400`, `between us`/`halfway` `:409-411`, `along the way`/`on the way` `:412-415`, plus a generic `near <place text>` fallback `:436-450`. |
| G114 | Experience operators: quiet; social; luxury; cheap; local; hidden; busy; romantic; high energy | C | All nine are canonical slugs at `semanticParser.ts:39-49` with match rules at `:171-189`. |
| G115 | Sequence operators: then; after; before; on the way; next | C | **Restated from W: §9.3 recorded this move and the row itself was never updated, so the document contradicted itself for two passes.** Re-verified at this commit, not inherited. `semanticParser.ts:512#SEQUENCE_SPLIT_RE` covers `and then`/`then`/`after that`/`afterwards`/`followed by`/`next`/`before` AND splices in `ALONG_RE`'s alternatives from the one regex (`:378#ALONG_RE`) rather than retyping them, so the two readings cannot drift. `semanticParser.ts:431#ALONG_RE` records the `along` relationship WITHOUT `strip`ping the phrase, which is what leaves it for the splitter. All six operators fire. Proven at `artifacts/api-server/src/test/inputAssistanceSemanticIntent.test.ts:322#on the way` — *"food on the way to the club"* is two stages and still `along` — and at `:345#splitSequence`. Nothing gates this: no flag, no migration, no table. |
| G116 | Relationship operators: with my Trip Crew; people I follow; near our meeting point | W | All three parse — `semanticParser.ts:435#with_crew`, `:439#followed`, `:449#meeting_point` (citations re-resolved at this commit) — and then constrain nothing. `semanticIntent.ts:176#submit_search` projects the parse into a search **string**; no candidate query is filtered by crew membership, follow graph or meeting point, and the `SearchQueryContext` the gateway hands to `dispatchSearch` (`gateway.ts:466#const socialCtx`, `gateway.ts:651#const ctx`, `gateway.ts:994#const ctx`) carries only `{ lat, lng, userCity, nearbyIntent }` — there is no field for any of the three to occupy. WHAT WOULD TURN THIS RED: crew/follow/meeting-point members on `SearchQueryContext`, honoured by the search path, with the privacy gates unchanged — a crew or follow filter reads someone else's graph, so it must stay inside the viewer's own edges the way `socialIdentity.ts` already scopes recipient search (§47). |

### §19 Progressive Disambiguation

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G117 | Ambiguity must produce clarification choices, not silent guesses | C | `geoResolver.ts:135-143` counts distinct exact-key cities and flags a bare IATA code; `projection.ts:124-131` then emits `type: 'disambiguation'` rows rather than picking one. |
| G118 | HIGH confidence → direct entity suggestion | C | `projection.ts:36` tier 3 → 0.99, `type: 'entity'`. |
| G119 | MEDIUM → multiple ranked choices | C | `projection.ts:125-127` caps every ambiguous row at 0.55 and returns all of them (`gateway.ts:401-405`), with the country as the distinguishing `reason` (`projection.ts:146`). |
| G120 | LOW → raw search remains prominent | C | `projection.ts:367-390` `orderSuggestionsReserving` protects a slot for the "SEARCH FOR" completion so a full page of entity rows can never cap it out; wired at `gateway.ts:646-648`. |
| G121 | VERY LOW → do not auto-replace | C | Two independent guarantees: `semanticParser.ts:600-607` emits no structured row below 0.6, and nothing in the client auto-replaces at any confidence — replacement requires an explicit tap (`SmartInput.tsx:115-120`). |

### §20 Constraint-Aware Suggestions

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G122 | Before ranking, remove or demote infeasible/inappropriate options | C | The rule now has its second caller. `lib/inputAssistance/creation.ts:168#export function partitionByFeasibility` is `filterInfeasibleCandidates`' own body, refactored into a three-way partition so a caller can read the VERDICT rather than the order — the main pipeline re-ranks by §9 type order afterwards, so a reordering would not have survived. `lib/inputAssistance/taskContext.ts:176#export function classifyFeasibility` is that caller, and `lib/inputAssistance/gateway.ts:674#const verdict = classifyFeasibility(allCandidates, taskConstraint)` runs it over the whole request's candidates before projection. The action is a bounded confidence DEMOTION (`lib/inputAssistance/rankingSignals.ts:320#INFEASIBLE_DEMOTION = 0.22`), not removal: this pipeline's evidence is a city string on a projected row, weaker than the creation flow's, and the privacy gate has already decided what the viewer may see. §18 permits either; the weaker evidence chooses the weaker action, and that choice is stated rather than hidden. Proven end-to-end in `src/test/inputAssistanceRankingSignals.test.ts`. MUTATION: short-circuiting `classifyFeasibility` turns three tests RED. |
| G123 | Closed or unavailable where current operating status is relevant | **N** | **NOT MOVED. The blocker is a missing SUBSTRATE, not a missing rule.** Re-measured on this branch: `InputSuggestion` still carries no operating-status field, and a repo-wide search across `lib/inputAssistance/` for an opening-hours or open-now signal returns only `aiWriting.ts`'s instruction *not to invent* opening hours and `semanticParser.ts`'s unrelated `in_hours` time offset. The §20 demotion machinery that G122/G124/G125 close on is already generic — `taskContext.ts#classifyFeasibility` takes a constraint and returns a verdict — so this row needs no new rule; it needs a column. **WHAT WOULD TURN THIS RED:** a `places`/`events` operating-hours source read at candidate time, projected onto the row, and a feasibility term over it with a fixture where a closed place is demoted and an open one is not. The data is not in this repo's suggestion path, and fabricating a status would be the one thing §31 forbids outright. |
| G124 | Outside Trip date/time window | C | The window now has a producer AND a caller. `lib/inputAssistance/taskContext.ts:90#export async function resolveTaskConstraint` reads `trips.start_date` / `end_date` for `sessionContext.tripId` and pushes the end date to the END of that day — a Trip ending on the 5th includes an event at 19:00 on the 5th, and comparing against midnight would have called the last evening of the Trip infeasible. That window is passed to the shared §18 rule and demotes out-of-window events in the ordinary suggestion list. Proven end-to-end in `src/test/inputAssistanceRankingSignals.test.ts` with the harder fixture: the out-of-window event is seeded first AND sorts first under the event search's own `starts_at` ordering, so the in-window row can only lead because of this term — an earlier draft of the test passed without the term at all and is recorded here because that is exactly the weak-test failure mode this census exists to catch. Both rows are still returned (§18 says demote). MUTATION: short-circuiting `classifyFeasibility` turns it RED. |
| G125 | Outside selected city/area where the field is constrained | C | Same rule, same single implementation, now reached from the ordinary pipeline as well as the creation flow. The constraining city comes from the active task (`lib/inputAssistance/taskContext.ts:90#export async function resolveTaskConstraint`), and `lib/inputAssistance/taskContext.ts:148#function candidateCity` reads each candidate's own city from its display projection. A GEOGRAPHIC row is exempt by construction (`lib/inputAssistance/taskContext.ts:145#const GEOGRAPHIC_TYPES`): a city row IS another city, and a city picker inside a Bangkok Trip must still be able to offer Da Nang. Proven end-to-end in `src/test/inputAssistanceRankingSignals.test.ts` — the out-of-city place is demoted, still returned, and the no-task control leaves the two rows identical. MUTATION: short-circuiting `classifyFeasibility` turns it RED. |
| G126 | Age, trust, membership, role or invite restrictions | C ᵖ | Age: `fetchAgeRestrictedSet` fail-closed (`gateway.ts:422-426`). Membership/role: `searchCandidates.ts:1052-1055#admitted:` (plans via parent-trip ownership), `:891#visibility` + `:892#show_in_discovery` (trips). Trust/invite have no separate gate but no path exposes an invite-scoped object either. Pre-existing. |
| G127 | Unavailable Buddy category or required safety/payment gate | **N** | **NOT MOVED**, re-measured and unchanged: the only buddy predicate reachable from the suggestion path is still `buddy_verified_at IS NOT NULL`, and a search of `lib/inputAssistance/` for a category, availability, safety or payment signal returns nothing (the `safety` hits are comments in `liveSuggestions.ts` and `aiWriting.ts` about not presenting a safety signal as vibe). Same shape as G123: the demotion machinery exists, the facts do not. **WHAT WOULD TURN THIS RED:** buddy availability / category / payment-gate state read at candidate time and a feasibility term over it. Gating on `buddy_verified_at` alone and calling it a safety gate would be the failure this census exists to catch — a check that looks like the requirement and answers a different question. |
| G128 | Blocked / private / ineligible people or content | C ᵖ | `gateway.ts:421-426` and `:673-678`, both fail-closed on a null set. Pre-existing `fetchBlockedSet`. |
| G129 | Protected or sensitive locations whose exact position cannot be surfaced | C ᵖ | Structural: `InputSuggestion` has **no coordinate field at all** (`types.ts:206-244`) and `searchCandidates.ts:1551#sensitivity_level,` never selects a gem's exact pair. Deep-scanned by `test/inputAssistanceCertification.test.ts:267-329`. |
| G130 | Stale live states beyond allowed freshness | C | `liveSuggestions.ts:293` — the only live input is `readLiveClaimEnvelopes`, which owns the not-expired filter; an empty result attaches nothing (`:306`). |
| G131 | Duplicate Place/Gem/Event candidates when creation mode should resolve existing records first | C | `duplicateDetection.ts:241-370` (gems, places), `:383+` (events); `gateway.ts:593-605` then drops the redundant plain entity row for a duplicated id so the flow shows one unambiguous choice. |

### §21 Smart Action Suggestions

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G132 | Some typing produces actions rather than text replacements | C | `semanticIntent.ts:336-359` recognises "add Bangkok to my trip" and emits an `add_to_trip` action row; `search/smartActions.ts:41-43` lifts it into a dispatchable chip lane. |
| G133 | Telegraph actions: share Place, meeting point, Trip stop, Event, media, location when permitted | **N** | **NOT MOVED.** Re-measured: `type: 'share_entity'` still has no producer anywhere outside the type declarations, and `telegraph_message` still has a registered policy and **no registered field**, so the context is unreachable from any screen. (This branch adds `share_entity` to a §48 capability VOCABULARY at `artifacts/api-server/src/lib/inputAssistance/compatibility.ts:79#'share_entity',` — a membership set, not a producer. The row is unaffected.) **WHY REGISTERING THE FIELD WOULD NOT CLOSE IT:** a `registerField('telegraph.message', 'telegraph_message')` with no composer rendering an assisted input is another declaration with no consumer, which is the §6 failure mode this same document scores four times over. The row needs a producer for `share_entity` AND a Telegraph composer that renders the shared overlay — two builds in another lane's screens. |
| G134 | Search actions: Add to Trip, Save, Open Map, Ask Compass, Start directions | W | **NOT MOVED — still one of five end-to-end.** Save, Open Map and Start directions still have no producer anywhere in `lib/`. What changed is only the honesty of the `open_compass` half: the client's silent drop is now a DECLARED capability (`travel-buddy-standalone/src/platform/input-assistance/contexts/clientCapabilities.ts:117#export const GLOBAL_SEARCH_CAPABILITIES`), so the serve stops building a row the search bar was always going to discard — §48/G343's negotiation. **That does not move this row and must not be read as progress on it:** the requirement is five dispatchable search actions and the count is unchanged at one. A client that DOES declare `open_compass` still receives the row, so the producer is intact for whoever builds the dispatch target. **WHAT WOULD TURN THIS RED:** a dispatcher on the search screen for `open_compass`, plus producers for Save, Open Map and Start directions. |
| G135 | Trip actions: add stop, reorder plan, add destination, invite Crew | **N** | **NOT MOVED**, re-measured: no producer for any of the four, and `SuggestionAction` still has no variant that could carry them — a search of `lib/` for `add_stop`, `reorder_plan`, `add_destination` or `invite_crew` returns nothing. This is the widest of the §21 gaps: it needs four new members of the §43 action union, four producers in `semanticIntent.ts`, and four dispatch targets on the Trip screens, and every one of them is a write path with its own authorization (§47). Not attempted this pass. |
| G136 | Hidden Gem actions: drop pin, use approximate area, confirm existing Gem, add new Gem | W | **NOT MOVED — still two of four.** Re-measured: no producer in `lib/inputAssistance/` for "use approximate area" or "add a new Gem" (the `approximate_area` hits in the tree are `circleResponseShaper.ts`, `locationPurposes.ts`, `compass/CompassSocialEngine.ts` and `routes/circle.ts` — CORRECTED 2026-09-26 by §33, which found four where this row said two; all four are the Circles visibility mode, a different feature that happens to share the phrase — and citing it here would be exactly the wrong-symbol citation `check:citation-symbols` exists to catch). Drop-pin and confirm-existing are unchanged and real. **WHAT WOULD TURN THIS RED:** an `approximate_area` structured value over the gem's city or neighbourhood, and an "add a new Gem" action row on the no-match path — the latter is §37's "Add a new Place" too, so the two rows close together or not at all. |
| G137 | Compass action: convert a phrase into a structured request/action with referenced entities | C | `semanticIntent.ts:290-327` — an editable `ai_suggestion` row whose action is `open_compass` carrying the parsed structure, and `projection.ts:290-295` attaches coarse `{surface, city, cityId, tripId}` refs to every starter. |

### §22 AI-Assisted Writing

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G138 | AI assistance is opt-in, context-bound and secondary to canonical assistance | C | Triple gate: per-request `aiAssist === true` (`artifacts/api-server/src/routes/inputAssistance.ts:244#const aiAssist = body.aiAssist === true;`, strictly boolean), the field policy's `allowAI` + `ai_suggestion` allowance (`gateway.ts:537-543`), and the `compass_ai_writing_enabled` flag read fail-closed (`aiWriting.ts:80-90`). Secondary by `TYPE_RANK` (G8). ☠prod (flag absent from production). |
| G139 | Captions: optional caption variants using user-provided context | C | `aiWriting.ts:64-70` `AI_WRITING_CONTEXTS` includes `caption`; wired at `hooks/useAiWritingAssist.ts`. |
| G140 | Event / Trip text: title and description suggestions | C | `AI_WRITING_CONTEXTS` includes `event_title`, `event_description`, `trip_title`, `plan_title` (`aiWriting.ts:64-70`); consumed by `app/trip/new.tsx` and `app/events/create/index.tsx`. |
| G141 | Postcards / Memories: writing assistance without inventing travel facts | **N** | Neither postcard nor memory is an `InputContext` (`types.ts:32-61`) and neither appears in `AI_WRITING_CONTEXTS` (`aiWriting.ts:64-70`: caption, event_title, event_description, trip_title, plan_title). **There is a constraint on how this can be closed**: the union is pinned at exactly 29 members by G19 and `test/inputPolicyContractParity.test.ts:98`, so adding `postcard`/`memory` contexts is a spec-level change, not a local one. The nearest existing route is `caption`, which `compass/compassFields.ts:35#caption` maps to the composer for "pulse / postcard / highlight / story / memory" — i.e. postcards and memories already type into an AI-writing field, under a context named for something else. Whether that satisfies §22's allowed-use row is a question for the spec's owner and this census does not answer it by fiat. Note also that §22 is dark in production regardless: `compass_ai_writing_enabled` has NO ROW in `feature_flags` (measured 2026-09-21) and `isFlagEnabled` is fail-closed. WHAT WOULD TURN THIS RED: a ruling that `caption` covers it plus a test for the no-invented-facts constraint on a postcard draft, or a 30th/31st context with its own policy and both registries updated. |
| G142 | Buddy listing text: description suggestions subject to category/policy | **N** | `buddy_service` has `allowAI` unset ⇒ false and `allowedSuggestionTypes: ['entity','completion']` with no `ai_suggestion` (`policyRegistry.ts:257#buddy_service` — citation re-resolved, it had drifted 30 lines), no buddy context is in `AI_WRITING_CONTEXTS` (`aiWriting.ts:64-70`), and there is no buddy-description field in any registrar or in `contexts/fieldInventory.ts`. Three things are missing, not one: the field, the policy allowance, and the "subject to category/policy" gate itself, which has no counterpart anywhere — G71 records that no service-category filter exists on the buddy path either. And §22 is dark in production regardless: `compass_ai_writing_enabled` has NO ROW in `feature_flags` (measured 2026-09-21) and `isFlagEnabled` is fail-closed, so anything built here would not run for a user until that flag is seeded and turned on. WHAT WOULD TURN THIS RED: a registered buddy-description field, the policy allowance, a category/policy constraint applied to the generated text, and the flag observed ON in production. |
| G143 | Compass: prompt continuation and reformulation | C | `aiWriting.ts:76-78` `isAiTextContext` admits `compass_prompt`; the deterministic starters are separate and ungated (`gateway.ts:493-505` call site). |
| G144 | Never silently insert or publish AI-generated text | C | Every variant becomes `{type:'ai_suggestion', source:'ai', action:{type:'replace_text'}}` (`aiWriting.ts:246-270`); nothing in the client applies it without a tap (`SmartInput.tsx:115-120`), and there is no publish path from this module. |
| G145 | Generated text must remain editable | C | Same — `replace_text` writes into the caller's editable `TextInput`. |
| G146 | Must not create canonical facts | C | `buildAiAssistedWriting` returns `InputSuggestion[]` and performs no write; the module imports no writer. Its output additionally passes `sanitizeSuggestedText` (`:162-180`), which drops a variant outright rather than surfacing it. |

### §23 Validation and Correction While Typing

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G147 | Username unavailable → immediate non-blocking state **plus alternatives** | C | **Both halves now exist, on the surface a user actually reaches.** The state was already produced (`socialIdentity.ts:453#checkUsernameAvailability`, reusing `validateUsername` and the same query as `GET /users/check-username`, with `.neq('id', userId)` mutation-proven so a user retyping their own handle is not told it is taken). The alternatives are `usernameRules.ts:73#usernameAlternativeCandidates` (deterministic suffixes derived only from what the user typed, every candidate re-checked through `validateUsername`, so a RESERVED or malformed handle can never be offered) filtered to the free ones by `usernameRules.ts:101#suggestUsernameAlternatives`. They live in the leaf rules module BOTH username paths already share, so the endpoint and the assistance lane cannot offer different handles. Wired at the live surface, not only in the gateway: `routes/profile.ts:1105#const offerAlternatives` attaches them to `GET /users/check-username`, which is what `hooks/useUsernameAvailability.ts:108#setAlternatives` and both shipping entry points consume — `app/profile/edit/identity.tsx:380#usernameAlternatives` renders them as tappable chips and `travel-buddy-standalone/app/(auth)/onboarding.tsx:378#usernameAlternatives` (path spelled out 2026-09-27 so it cannot resolve to the repo-root mock) does the same. The gateway's own §23 lane (`gateway.ts:723#checkUsernameAvailability`) was deliberately left alone: its `username` context is registered by no client field and mounted by no screen (G18), so wiring it would add a second call site to code no user reaches, and the shared resolver now sits in the module that lane already imports, ready for the day the field is mounted. FAIL-CLOSED and privacy: the availability read is `null` on a failed query and no alternative is offered from it — "this handle is free" is a positive claim and is never made out of a read that failed — and the new read selects `username` alone, strictly narrower than the `id` the availability query selects, disclosing nothing `GET /users/check-username` does not already answer for a handle the caller composed (§47). Proven at `test/profileUsernameCooldownFailOpen.test.ts:242#alternatives` — the live endpoint, four cases: a taken candidate is dropped, a reserved base is still answered and never offers a reserved handle, a FREE name carries no `alternatives` key at all, and an unreadable registry offers none while the verdict itself still arrives (that last one pinned to the THIRD `profiles` read, so it cannot pass off an earlier refusal; mutation-proofs F and G are written into the file). Also `platform/input-assistance/social/__tests__/usernameValidation.test.ts:124#alternatives` and `app/profile/edit/__tests__/identity.usernameAlternatives.component.test.tsx:150#free handles`, which taps an offer and asserts the field re-checks to available. **Reachability, stated rather than buried:** this verdict rests on the LIVE path — `GET /users/check-username`, which both shipping username screens call on every keystroke — and not on the input-assistance gateway, whose `username` lane no field mounts. Nothing here is behind a flag, a migration or an absent table. |
| G148 | Duplicate Place/Gem → show probable existing entity before allowing duplicate creation | C | `duplicateDetection.ts:110-233` (a scored, thresholded matcher: `GEM_SAME_SPOT_KM`, `NAME_STRONG_SIM`, `DUPLICATE_THRESHOLD`) → `creation.ts:178-202` projects it as a MEDIUM-band `disambiguation`, never a block. |
| G149 | City-country mismatch → suggest canonical correction | C | `validationSuite.ts:50-93` (returns no verdict when the pair is unknown, rather than fabricating a mismatch) → `:194-230` a `correction` row whose action is an explicit `set_structured_value` the user must tap. |
| G150 | Trip date conflict → explain conflict and preserve user control | C | `validationSuite.ts:128-160` (inverted range + overlap with the viewer's own trip windows) → `:232-262`, which explicitly "does NOT change the dates". |
| G151 | Unresolved address → map pin, nearby candidates, or raw fallback | C | `validationSuite.ts:297-341` builds all three, policy-gated per context; entered from `gateway.ts:587-592` only when nothing canonical resolved. |
| G152 | Invalid hashtag/handle → explain normalization or reserved-name rules | C ᵖ | `validationSuite.ts:177-192` + `:265-287` for hashtags; handles reuse the pre-existing `lib/usernameRules.validateUsername`. |
| G153 | Provider disagreement → show choices or the canonical Portava record; never silently overwrite | **N** | *Unguarded absence*, re-verified at this commit. There is no provider lane in the gateway: `source: 'provider'` is in the suggestion union (`types.ts:301`) and is set on an `InputSuggestion` nowhere outside two test fixtures, and `external_places_enabled` — the flag this row named as dormant — gates the Living-Places routes, not anything the input layer reads: a repo-wide grep for it returns no hit under `lib/inputAssistance/` or `platform/input-assistance/` at all. So there is nothing to disagree — and, the part that makes this UNGUARDED rather than merely absent, nothing would refuse a silent overwrite if a provider were added tomorrow: `projection.ts:133#action` has one shape for an entity row and no branch for a contested one, and no test asserts that a provider value may not replace a canonical one. WHAT WOULD TURN THIS RED: a provider candidate path, a disagreement detector against the canonical record, a projection that offers the CHOICE (or the canonical record) rather than a merge, and a test that fails when a provider value silently overwrites a canonical field. A cheaper partial that is worth having on its own: the test and the refusal, written before the lane exists. |

### §24 Paste Intelligence

No paste path exists anywhere in the input layer. A repo-wide search for
`onPaste`, `Clipboard`, `paste` or `pasted` under `lib/inputAssistance/` and
`platform/input-assistance/` returns **nothing**; the app's only `Clipboard`
uses are share/copy affordances (`components/ShareSheet.tsx`,
`components/stamps/StampDetailModal.tsx`) that write out, never read in.

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G154 | Pasted input passes through the same classification/resolution pipeline | **N** | No paste handler exists on `SmartInput` or anywhere in the layer. |
| G155 | Place names and addresses | **N** | — |
| G156 | Map links via configured parsers/providers | **N** | — |
| G157 | Coordinates | **N** | — |
| G158 | Event links | **N** | — |
| G159 | Flight/hotel text | **N** | — |
| G160 | Itinerary blocks | **N** | — |
| G161 | Lists of stops or destinations | **N** | — |
| G162 | Bulk extraction must always lead to a review screen before persistent mutation | **N** | *Unguarded absence.* There is no bulk-extraction path, and nothing would require a review screen if one were added. |

### §25 Voice and Dictation

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G163 | Transcribed speech runs through the same normalization/resolution/intent/privacy/suggestion pipeline | **N** | **Re-verified by this lane at this tree, for cross-census W71 (`census-wall.md`), not inherited.** There is no speech-to-text producer anywhere: `grep -rniE 'voice\|speech\|dictat\|transcri\|microphone'` over `artifacts/api-server/src/lib/inputAssistance/` and `travel-buddy-standalone/src/platform/input-assistance/` returns NOTHING (exit 1 on both), the client package declares no `expo-speech`, no `@react-native-voice/voice` and no `SpeechRecognition`, and every `voice` match in the client tree is WebRTC **voice calling** (`src/components/calls/`, and the events voice-room card)  — a different feature that produces no transcript. `expo-av` is present for media playback and is not a dictation transport. So **voice input does not exist and is not planned in any artifact in this tree**: no flag, no stub, no `InputContext` in `lib/inputAssistance/types.ts:32-61`, and no §51 phase for §25. The requirement is conditional on dictation existing and nothing routes it. WHAT WOULD TURN THIS RED: a dictation surface that hands its transcript to `lib/inputAssistance/queryNormalizer.ts:553#export function normalizeQuery` like any other typed text. Until one exists this row is correctly N and cannot be closed by this layer. |

### §26 Mention, Hashtag and Entity Insertion

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G164 | `@` / `#` create canonical references, not merely styled strings | C | `socialIdentity.ts:294` (`set_structured_value` → `{kind:'mention', userId, handle}`) and `:387` (`{kind:'hashtag', slug}`); routed at `gateway.ts:292-310`. (Caveat: none of the three `WRITING_CONTEXTS` — caption, comment, telegraph_message — has a registered field, so this path has no consumer yet.) |
| G165 | The rendered text stays human-readable while the underlying attachment is structured | C ᵖ | The split is realised in production by the pre-existing `components/MentionInput.tsx`, which keeps display text while recording structured tag spans (`insertTag` replaces the trigger token and records the span). The platform's own version is the unconsumed path above. |

### §27 Suggestion UI Surfaces

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G166 | Dropdown | C | `components/SuggestionOverlay.tsx:80-102` — a height-capped, internally-scrolling card anchored under the field. |
| G167 | Bottom sheet | C | `components/DisambiguationSheet.tsx:62#onAccessibilityTap={onClose}` — scrim named "Close" + a sheet (`:63`) with a "Search X instead" escape (`:82`). Since 2027-01-01 the sheet is no longer `accessibilityViewIsModal`: that hid "Close" beside it from VoiceOver, and the `Modal` around both already keeps the focus in. |
| G168 | Inline chips | C | `components/SuggestionChip.tsx:26-30`. No consumer outside `index.ts` today. |
| G169 | Action chips | C | `components/ActionSuggestionRow.tsx:32-35`; `search/smartActions.ts:57-59` lifts dispatchable actions into their own chip lane so a row lands in exactly one place. |
| G170 | Correction banner | C | `components/CorrectionBanner.tsx:43-44` — `accessibilityRole="alert"` with accept/dismiss. |
| G171 | Entity preview row | C | `components/EntitySuggestionRow.tsx:48-87`. |
| G172 | Zero-state panel | C | The surface exists and is the one the overlay uses. `travel-buddy-standalone/src/platform/input-assistance/components/ZeroStatePanel.tsx:46#export function ZeroStatePanel` renders the pre-typing set under a header (`travel-buddy-standalone/src/platform/input-assistance/components/ZeroStatePanel.tsx:55#accessibilityRole="header"`) and, when that set is empty, an explicit pre-typing hint (`:61#ia-zero-state-hint`) rather than the result-list's "No matches yet." — §37's empty and no-match states are two states, and §27's own gloss for this surface is *"useful suggestions BEFORE typing"*, which is a claim about framing. `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:335#<ZeroStatePanel title={zeroStateTitle}` mounts it, and `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:222#const zeroState = value.trim` decides when — so it is not a component sitting beside the list, it is what the list is wrapped in when nothing has been typed. Proven at `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlaySurfaces.component.test.tsx:243#an empty field renders the zero-state PANEL` and `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlaySurfaces.component.test.tsx:274#an EMPTY zero-state set says`, both mutation-proven (render `list` in place of the panel; render the panel's `body` unconditionally). **Deliberately NOT widened**: an empty focused field does not now pop a panel on every assisted screen in the app — whether it opens at all stays the field's call (§2), and the panel is the surface the zero-char rows land in when the gateway returns them. |
| G173 | All surfaces support safe-area behaviour and stable layout under the mobile keyboard | C | The mechanism exists where the row said there was only an argument. `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:84#export function overlayHeightBudget` caps the card at the space that is actually free, reserving the software keyboard when it is up and the bottom safe-area inset when it is not — a MAX, not a sum, because adding them would shrink the card by a gesture bar that is currently behind a keyboard — with a floor (`travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:80#export const OVERLAY_MIN_HEIGHT`) so the card can never be squeezed to nothing (§38 "must not collapse the input UI"). The keyboard height comes from a real subscription, `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:101#export function useKeyboardHeight` (`keyboardDidShow`/`keyboardDidHide`), and the inset is read from `SafeAreaInsetsContext` rather than `useSafeAreaInsets()`, which THROWS without a provider — an input that cannot render because a screen forgot a provider would be a worse regression than an un-inset card. The inset also reaches the list's own `paddingBottom`, so the last row keeps its tap target over the home indicator. Proven at `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlaySurfaces.component.test.tsx:179#the overlay SUBSCRIBES to the keyboard` and `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlaySurfaces.component.test.tsx:223#the bottom SAFE-AREA inset reaches`, mutation-proven three ways (drop the keyboard branch; drop the floor; drop the inset from the padding). `keyboardShouldPersistTaps="handled"` and the inline placement are unchanged. |

### §28 Entity Preview Anatomy

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G174 | Primary title and entity type | C | `EntitySuggestionRow.tsx:38-46` composes both into the a11y label; `components/entityIcon.tsx` renders the type. |
| G175 | City/neighborhood or relevant location label | C | `projection.ts:158` copies `subtitle`; rendered at `EntitySuggestionRow.tsx:76-80`. |
| G176 | Distance where permitted | **N** | *§8.5 already retracted this row's stated evidence and the §4 table was never updated; re-confirmed and extended 2026-09-21.* There is no `distanceKm` on `SearchResult` (`lib/inputAssistance/searchCandidates.ts:137-152`) and none on `InputSuggestion` (`types.ts:206-244`), so nothing is "dropped by the projection whitelist" — the only `distanceKm` in the repo is on a ranking service for a different surface (§8.5 names it), and distance is otherwise computed transiently inside the places ordering and never lives on a row. WHAT §8.5 DID NOT SAY, and is the part that matters for building it: The INPUTS both exist and are already in the same function: the viewer coordinate reaches the gateway on the suggest body (`routes/inputAssistance.ts:229#const lat = clampCoord(body.lat, 90);`) and is handed to the searchers as `SearchQueryContext` (`lib/inputAssistance/gateway.ts:651#const ctx: SearchQueryContext = { lat, lng, userCity: city, nearbyIntent: false };`), where it already drives a nearby boost. What is missing is a per-row distance VALUE and a display-safe field for it. EVIDENCE THAT WOULD CLOSE IT: a `distanceKm` on the rows whose searcher selects coordinates, a bounded band on `InputSuggestion` (a band, not a position — §29/G187 is structural and must stay), and a test that a permitted field renders it and a `sensitive`/gem row does not. |
| G177 | Open/closed or availability state where valid | **N** | No field, no producer, and — measured this pass — **no source**: `grep -n 'opening_hours\|open_now\|openNow'` over `routes/discoverySearch.ts` and `lib/inputAssistance/` returns nothing, so no searcher selects an hours column and none exists to select. `InputSuggestion` declares no operating-status member (`types.ts:206-244`). This is the same absence G123 records from the ranking side and G67 from the source side; all three are one missing substrate, not three gaps. EVIDENCE THAT WOULD CLOSE IT: an hours/availability column on `discovery_places` with a writer, a projected status value, and a test that an unknown status renders NOTHING rather than "open" — §31/G196's rule applies here verbatim. |
| G178 | Freshness / current-state badge where applicable | C | `components/freshnessDisplay.ts:47-64` → `EntitySuggestionRow.tsx:44#freshnessDisplay(suggestion.freshness).text`, drawn at `:112-117`, rendering only strings the server sent. |
| G179 | Current Trip or Saved relationship | W | "Current Trip"/"Upcoming Trip" appears as `reason` on **zero-character defaults only** (`geoResolver.ts:243-249`). Re-measured 2026-09-21, and both halves are still open for DIFFERENT reasons. TRIP: a typed row inside the active Trip's city IS identified — `verdict.tripFitIds` (`lib/inputAssistance/gateway.ts:702#tripFit: verdict.tripFitIds.has(r.id),`) — but it is consumed as a confidence term only (`rankingSignals.ts:337#export function applyTripFit`), so such a row ranks higher and **says nothing**; and city-membership is not Trip-membership, so the honest label it could carry is weaker than the row asks for. SAVED: there is a saved lane (`lib/inputAssistance/searchCandidates.ts:1317#async function searchSaved`) and **no `EntityType` reaches it** — `ENTITY_TO_SEARCH` is total over `EntityType` and `DispatchSearchType` has no `saved` member (`entityMap.ts:16-33`), which is the same finding G220 records. EVIDENCE THAT WOULD CLOSE IT: a relationship value on the projected row for both halves — Trip membership read from the Trip's own rows rather than its city, and a viewer-scoped saved lookup over the ids already in the answer — plus a test that a non-member and an unsaved row carry neither. |
| G180 | User verification / trust context where appropriate | C | *Moved to C by §8.4's row-move table and the §4 row here was never updated — so this is a stale-row repair, not a new closure, and it changes no count: the tallier already took §8.4's statement as the last one. Re-verified end to end 2026-09-21.* The chain is whole and every link is in the tree: `searchTravelers` selects them (`lib/inputAssistance/searchCandidates.ts:551#is_official,`) and binds them onto the result (`lib/inputAssistance/searchCandidates.ts:677#verified: ident?.verified ?? false,`); the projection copies them, and ONLY when true, so an absent key is never a negative claim about somebody (`lib/inputAssistance/projection.ts:164#if (r.verified === true) suggestion.verified = true;`); the client type declares them (`types/inputSuggestion.ts:64`); one shared helper turns them into the user-facing words (`components/suggestionBadges.ts:41#export function suggestionBadges`); and the row renders that list AND joins it into the announced label from the same call, so a badge cannot be visible and unannounced (`components/EntitySuggestionRow.tsx:48#const badges = suggestionBadges(suggestion);`, and the badge chips at `components/EntitySuggestionRow.tsx:117-124`). The surface is live: `WallHeader.tsx:154` mounts `SmartInput` on `global_search`, which renders this row. Proven in `src/test/inputAssistanceRankingSignals.test.ts` ("the row's badge words come from the shared helper", and the §36 end-to-end below asserts `verified` on the wire); MUTATION: drop the `official` branch in `suggestionBadges` → RED. **What this is NOT**: disclosure, not protection — see G233. |
| G181 | Hidden Gem protection / status labels | C | *Same stale-row repair as G180 — §8.4 moved it and this table kept the old text. No count changes. Re-verified 2026-09-21.* `gemSearchPosition` already decided whether a gem may carry a centroid and wrote the answer as a precision WORD into `metadata.coordsPrecision`; that word — never a coordinate — is now read into a display-safe enum (`lib/inputAssistance/rankingSignals.ts:151#export function gemLocationPrecision`), attached only to gem rows (`lib/inputAssistance/projection.ts:168#if (precision) suggestion.locationPrecision = precision;`) and rendered as "Protected location" / "Approx. location" through the same badge helper as G180 (`components/suggestionBadges.ts:48`). `'exact'` is deliberately outside the return type because the gem path never emits it. Proven in `src/test/inputAssistanceRankingSignals.test.ts` §3 — a protected gem and a placeable gem no longer project identically, the label drags no centroid along (the serialised row is scanned for the seeded coordinates), and a `places` row carrying the same metadata key gets no label. MUTATION: delete the `if (precision)` line → the inequality goes RED. |
| G182 | Why this is suggested, when useful | C | `artifacts/api-server/src/lib/inputAssistance/projection.ts:160#suggestion.reason = r.matchedReason` copies `matchedReason` into `reason`; the geo defaults set it explicitly (`geoResolver.ts:243-249`), and `EntitySuggestionRow.tsx:80-84` renders it. |

### §29 Privacy and Eligibility Gateway

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G183 | No suggestion is returned merely because it matched text; viewer eligibility is resolved first | C | `gateway.ts:398-427` — the block and age sets are fetched and, when either is `null`, **nothing** is emitted; the comment at `gateway.ts:709#fail-closed` names it as fail-closed. |
| G184 | Blocked users and blocked relationships suppressed | C ᵖ | `fetchBlockedSet` (pre-existing) at `gateway.ts:422`, `:674`; the null-set refusal is the mutation-proven case in `test/inputAssistanceGateway.test.ts`. |
| G185 | Private Trips/Events/Plans excluded unless the viewer is eligible | C ᵖ | `searchCandidates.ts:710#visibility`, `:891#visibility`, `:892#show_in_discovery`, `:1052-1055#admitted:`. Proven **through the gateway** by `test/inputAssistanceCertification.test.ts:332-368`. |
| G186 | Private captions/tags/metadata never enter public suggestion indexes | C ᵖ | The projection copies a fixed whitelist (`projection.ts:84-90`) and drops `metadata`, `privacyState`, `accessState`, owner/host ids and counts; the searches select public columns only. |
| G187 | Precise private location never leaked through autocomplete | C | Structural — `InputSuggestion` declares no coordinate field (`types.ts:206-244`); the one place a coordinate legitimately travels is the **public city-centre** inside a picker binding (`geoResolver.ts:70-81`). Deep-scanned adversarially at `test/inputAssistanceCertification.test.ts:267-329`. |
| G188 | Presence/location inference cannot be exposed beyond current authorization | C | The only inference path is the live lane, and it consumes nothing but `readLiveClaimEnvelopes` behind `liveLabelsServable` (`liveSuggestions.ts:271-279`), which owns the full IG gate chain. No presence or location-inference source is wired into the gateway at all. |
| G189 | Memory-based suggestions remain owner-scoped unless deliberately shared | C | `personalization.ts:183-205` filters `.eq('user_id', …)` from a session-derived id, never a parameter; `SURFACEABLE_GEO_TYPES` (`:95`) restricts injection to public geo entities so a remembered **person** can never be re-published around the privacy gate — mutation-proven (`test/inputAssistanceInvariants.test.ts`, item 5). ☠prod. |
| G190 | Sensitive-location and protected-place rules applied before projection | W | Unchanged, and re-verified at this commit rather than inherited. The **gem** sensitivity rule is applied at source and is real (`searchCandidates.ts:1551#sensitivity_level,`, `:260-274#gemSearchPosition`). The repo's actual protected-place gate — `lib/protectedLocations.ts`, built for the Map spec §24 — is still **never consulted by this path**: a repo-wide search for its exports inside `artifacts/api-server/src/lib/inputAssistance/` returns nothing. A protected zone that is not a hidden gem still has no effect on a suggestion. WHAT WOULD TURN THIS RED, and why it was not done here: wiring `protectedLocations` into `creation.filterInfeasibleCandidates` and into the geo projection is a privacy STRENGTHENING and is the right build — but `protected_zones` is absent from production (`scripts/checkProductionDrift.ts:104-117`), so the gate would refuse nothing there and the row would be `C ☠prod`, which under this pass's rule is not a close. It needs the table applied first, and then a test that a protected zone's exact point is refused THROUGH the gateway (not through `protectedLocations`' own unit tests). |
| G191 | AI receives only the minimum permitted structured context | C | `aiWriting.ts:107-130` `buildPermittedWritingContext` emits coarse city/country/category/dates only, wraps the user's text with `wrapUgc` (data-not-instructions) and runs `stripCoordinateFields` as a backstop. (`d4db6009` records honestly that the backstop has no reachable path today.) |

### §30 Conflict Resolution Precedence

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G192 | The precedence chain: canonical identity > verified/current authoritative state > eligible community state > approved provider state > cached historical state > user raw input > AI guess | **N** | *Unguarded absence. Re-measured 2026-09-21 — verdict unchanged, blocker sharpened, because the earlier text left out the one rule that does exist and the reason building the rest here would be dishonest.* THE ONE RULE THAT EXISTS is a hard-coded PAIR, not a chain: `lib/inputAssistance/searchCandidates.ts:2574#export function mergeCitySuggestions` prefers a canonical registry city over a profile-derived city of the same name, and the gateway reaches it (`lib/inputAssistance/gateway.ts:692#items = mergeCitySuggestions(`). It ranks exactly two named sources and generalises to nothing. EVERYWHERE ELSE order is arrival order: the cross-type id dedup keeps whichever row the POLICY's `entityTypes` list happened to reach first (`lib/inputAssistance/gateway.ts:695#if (seenIds.has(r.id)) continue;`), and the client refuses to re-decide it at all, by design and in writing (`services/suggestionRanking.ts:11-13` — "conflict-resolution precedence (§30) are deliberately NOT reimplemented here — that would fork the server's authority"). `TYPE_RANK` (`projection.ts:316-327`) is a display order over assistance types, which §30 explicitly says is a different thing. WHY IT WAS NOT BUILT THIS PASS, stated rather than deferred silently: three of the seven tiers have no producer in this system — verified/current authoritative state, approved provider state (G222), cached historical state — so a ladder written today would have four reachable rungs, three unreachable ones and, outside the city pair above, **no two candidates that ever assert conflicting facts about the same entity**. That is a constant, not a resolver, and shipping it would read as precedence while deciding nothing. EVIDENCE THAT WOULD CLOSE IT: a second candidate source (G222 is the nearest), a declared ladder over `InputSuggestion['source']` consulted at the dedup above, and a test in which two sources DO conflict on one entity and the lower rung loses. |
| G193 | If uncertainty remains, show disambiguation rather than inventing resolution | C | `geoResolver.ts:135-143` → `projection.ts:124-131`; the airport case at `:155-176` is the clearest instance — a bare code is never resolved to a city silently. |

### §31 Freshness and Live Intelligence

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G194 | Live suggestions remain **projections** of the Live Intelligence system | C | `liveSuggestions.ts:250-317` attaches a `freshness` object to an otherwise-unchanged canonical entity; it computes no confidence and decides no eligibility, consuming `readLiveClaimEnvelopes`' output verbatim (`:293`). ☠prod (zero intel rows). |
| G195 | If live intelligence is stale/unavailable, remove the live label or show the last-updated state | C | `components/freshnessDisplay.ts:47-64` — `unavailable`/absent ⇒ render nothing; `stale` ⇒ drop the state label and keep only the server's age string. |
| G196 | Never manufacture "busy now", "available now" or similar | C | `liveSuggestions.ts:110-140` — every formatter is total and returns `null` for an unrecognised value rather than a default; `buildFreshnessState:181` returns `null` for an empty envelope list; `freshnessDisplay.ts:60-63` has no fallback label branch. Both sides are mutation-proofed (`test/inputAssistanceLiveIntelligence.test.ts`, `components/__tests__/freshnessDisplay.test.ts`). |

### §32 Offline and Degraded Mode

The mechanism this section depends on — the per-field `offlinePolicy` — is
declared and read by nothing (G30). What follows is what actually exists.

> **THIS PREAMBLE IS SUPERSEDED TWICE OVER AND IS KEPT FOR THE RECORD.** §30
> gave `offlinePolicy` its first consumer (G340), and §31 gave that consumer
> something to open onto: three shipped dictionaries, a compact city index and a
> device-local recents store. Five of the seven rows below have moved since it
> was written. Read the rows, not this paragraph.

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G197 | Countries / languages / interests → local static dictionary | **C** | *Built 2026-09-21. The row's own sentence — "the client ships none … so an offline country picker returns nothing" — is false in both halves now.* THREE SHIPPED ARTIFACTS, each stating its own bound in its own header: `travel-buddy-standalone/src/platform/input-assistance/data/countries.ts:53#export const COUNTRY_DICTIONARY` (250 entries, every currently-assigned ISO 3166-1 alpha-2 code), `travel-buddy-standalone/src/platform/input-assistance/data/languages.ts:32#export const LANGUAGE_DICTIONARY` and `travel-buddy-standalone/src/platform/input-assistance/data/interests.ts:32#export const INTEREST_DICTIONARY` (the api-server's own `COMMON_LANGUAGES` / `COMMON_INTERESTS`, 30 each). DISPLAY SPELLING IS THE APP'S, NOT CLDR's, and the divergences were enumerated rather than guessed — `user_stamps.country` holds "Czech Republic" and "Turkey", so an offline picker inserting "Czechia" or "Türkiye" would fork the spelling §10 says is never rewritten; each CLDR form survives as a matched-but-never-displayed alias. THE PIN THAT STOPS THIS BECOMING A SECOND, DRIFTING COUNTRY LIST: every one of the 149 keys of `travel-buddy-standalone/src/lib/countryCentroids.ts` — the passport-map artifact that already shipped — must resolve here as a label or an alias (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:108#every country the PASSPORT MAP can pin`; deleting the `Ivory Coast` alias reddens it). CONSULTED BY THE HOOK: `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:445#offlineLocalRows(policy, trimmed`, and end to end with the network down at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:142#an OFFLINE country picker returns rows from the shipped dictionary` and `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:164#an offline LANGUAGE field is answered from its own dictionary`. WHAT IS STILL IMPERFECT, and it is not a clause of this row: the language and interest lists are a COPY of the server's, not a derivation — `artifacts/api-server` is ESM and this package is CJS, and the rule against a runtime import across that boundary is written at the top of `contexts/inputContexts.ts`. Drift between them can only make the OFFLINE answer older than the online one, never wrong, because these rows exist only while the server cannot answer. |
| G198 | Cities → cached / local compact city index | **C** | *Moved 2026-09-21; both halves of this cell's own complaint are answered.* THE LOCAL INDEX EXISTS: `travel-buddy-standalone/src/platform/input-assistance/data/cities.ts:73#export const CITY_INDEX`, ~270 cities, DERIVED at module load from `travel-buddy-standalone/src/lib/cityCentroids.ts` (`CITY_CENTROIDS` plus its `CITY_ALIASES`) rather than pasted, so the two cannot drift. The previous cell named the irony itself — "`lib/cityCentroids.ts` exists but is a map-camera helper, not consumed by this layer" — and consuming it is the fix. THE BOUND IS STATED AND DEFENDED IN THE FILE HEADER: it is the cities this product already names, which is not arbitrary (they are the cities Portava has content, events and stamps for) and is not a gazetteer (100k rows would cost every user the download and be wrong the day after). It omits every city not already in that map — most of the world — and it deliberately does NOT read `REGION_CENTROIDS` or the country map in that same file, because a continent is not a city (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:121#the city index is compact and bounded — cities only, no regions`; folding `REGION_CENTROIDS` in reddens it). SERVED THROUGH THE HOOK: `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:172#an offline CITY picker is answered from the compact city index`. AND THE CACHE IS NOW PERSISTED, which was this cell's other clause — `travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts` with `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:164#export async function attachLocalRecents` (G199) — so a cold app start offline is no longer empty. STILL MISSING: a local city row carries no country subtitle, because the source artifact is name→coordinates and this layer will not invent an attribution the server did not send. |
| G199 | Recent selections → device-local where allowed | **C** | *Built 2026-09-21. The blocker this cell named — "an in-memory `Map`, and its own header says the AsyncStorage-backed store is 'a LATER PHASE'" — is gone.* THE DEVICE HALF: `travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts` defines the blob and its validation; `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:164#export async function attachLocalRecents` hydrates; `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:297#function schedulePersist` writes on every explicit accept; `travel-buddy-standalone/src/platform/input-assistance/services/installLocalRecents.ts:34#export function installLocalRecents` binds AsyncStorage through a two-method PORT, so the pure modules keep their node:test importability. IT IS MOUNTED, which is what makes this a build rather than a module: `travel-buddy-standalone/app/_layout.tsx:188#function LocalRecentsSetup`. §9.8 scoped this work and dropped it because the store had "no production consumer at all"; G216 gave it one. Proven at `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localRecentsPersistence.test.ts:108#it SURVIVES a restart — a cold process reads it back`. "WHERE ALLOWED" IS ENFORCED THREE WAYS. The WRITE gate refuses a viewer-scoped field (`:134`); the READ gate is re-evaluated against the LIVE policy on every call, so a field the authority has since RECLASSIFIED serves nothing however warm the device is (`:148`) — the case a disk creates and a session never could; and an account change erases the store outright (`travel-buddy-standalone/src/platform/input-assistance/services/policySync.ts#applyAccountChange`, new `recents` arm, wired at `travel-buddy-standalone/src/platform/input-assistance/services/installInputPolicySync.ts:111#applyAccountChange(userId, store, cache, recents)`), because otherwise the next person to sign in on the phone opens a picker onto the last person's choices. Decode REFUSES rather than repairs — unknown envelope version, a `savedAt` older than 30 days OR IN THE FUTURE, an unknown context, a non-replayable type, an unknown `source`, an unnameable `action.type`, or any `freshness` at all, since a live claim is never restored (`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:111#function isRestorableRow`, `travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:73#export const LOCAL_RECENTS_MAX_AGE_MS`). WHAT THIS `C` DOES NOT COVER, stated so it is not read wider than it is: only rows explicitly ACCEPTED in an assisted field are retained; `useRecentPlaces` and the global search history are separate stores outside this layer and are unchanged; and the SERVER-side cross-device memory is still absent from production — that is G213/G226, not this row, which asks for device-local. ☠prod |
| G200 | Saved / Trip entities → cached subset where permitted | **N** | *Re-measured 2026-09-21 against the new local layer and DELIBERATELY NOT MOVED.* What now exists is generic: an explicitly accepted row of ANY entity class is retained on-device and replayed offline for a field the authority licenses (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts`, G199/G216), and `global_search` declares `trip` among its `entityTypes`, so an accepted Trip row IS in fact cached. THAT IS NOT WHAT THIS ROW ASKS FOR. "Saved / Trip entities → cached subset" means the viewer's saves and their Trip's entities are available offline; what exists covers only the ones they happened to pick in a suggestion field, so a user who has accepted nothing has nothing, and the words "saved" and "Trip" do nothing in the mechanism. THERE IS STILL NO FEED FOR EITHER: `searchSaved` is the one viewer-scoped dispatch type and is deliberately excluded from the `all` fan-out (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2410`), no `EntityType` reaches it at all (G220), and `platform/input-assistance/` contains no Trip-entity sync. WHAT WOULD TURN THIS RED: a sync of the viewer's saved and Trip-scoped entities into the device store G199 built, plus a test that a `cached_local` field offers them offline having never been typed into. One constraint shapes that build and should be read first — every dedicated place/venue context is `server_required`, so such a cache could only ever be SERVED in `global_search`, `city_picker`, `trip_destination`, `neighborhood_picker`, `passport_homebase` and `buddy_service_area`. |
| G201 | Places → cached recent and Trip-scoped entities | W | *Moved `N` → `W` 2026-09-21 — one of this row's two halves, and the narrower one.* CACHED RECENT PLACES NOW EXIST: an explicitly accepted `place` row is retained on-device, survives a restart (G199) and is replayed when the network is gone, for a field the authority licenses an offline surface for. Proven together with its own limit at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:206#an accepted PLACE row is replayed offline in a cached_local field — and only there`: the same row is offered in `global_search` and REFUSED in `place_picker`, in one render of one tree, so neither half can be explained by test ordering. WHY THAT LIMIT IS THE ROW'S CEILING AND NOT A DEFECT. The four contexts this row is really about — `place_picker`, `trip_stop_place`, `event_location`, `address` — are all `server_required` in `artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts`. A place cache serving THEM would be assistance the authority declined to license, so building it is not a client decision. WHAT STILL KEEPS THIS `W`: the TRIP-SCOPED half has no substrate at all (the same gap as G200); the cache covers only rows the user accepted, not the places a Trip contains; and it is keyed by context rather than by entity, because it rides on the recents store. WHAT WOULD TURN THIS RED: a Trip-scoped entity sync into the G199 device store, plus either a policy change that licenses an offline surface for a place context or an argument that `global_search` alone satisfies the row. |
| G202 | Live intelligence → unavailable or clearly stale; never represented as live | C | `components/freshnessDisplay.ts:53-58`; the server attaches nothing when the gate is off (`liveSuggestions.ts:279`). |
| G203 | AI assistance → unavailable offline unless an approved on-device model exists | C | `useInputAssistance.ts:191-195` degrades a 404/offline to `unavailable` and clears the list without an error; there is no on-device model and `aiWriting.ts` is server-only, so AI cannot appear offline. |

### §33 Performance Architecture

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G204 | The tier ladder: 0 chars → cached/default; 1 char → local/cache prefix match; 2+ chars → server-assisted | C | **Table reconciled 2026-09-21 — this cell was stale, not this verdict.** §9.3 moved this row `W → C` and the §4 table was never updated, so the document has printed two answers for two passes. Re-read at this commit and the move holds: `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:284#localTier` consults `suggestionCache.ts:194#longestPrefix` + `suggestionRanking.ts:94#narrowToQuery` BEFORE the network answers, so a keystroke past a cached prefix renders locally instead of blanking until a round trip completes. The middle rung is narrowing-only (`narrowToQuery` cannot invent, reorder or re-score a row), so the server stays the authority (§42), and the revalidation request still goes out — that is SWR, and the hook's header has always said so. Proven at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localTier.component.test.tsx:121#renders local rows before the server answers`. The count does not move: `check:census-integrity` already took §9.3's verdict as this row's live one. |
| G205 | Recommended debounce 100–150 ms | C | `policyRegistry.ts:87` defaults `debounceMs` to 120; consumed at `useInputAssistance.ts:292`. |
| G206 | Cancel stale requests | C | The shared scheduler cancels superseded work at `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:182#scheduler.cancel()`; the effect returns its cancellation function for dependency changes and unmount at `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:513#return scheduler.cancel`. The scheduler invalidates the generation and aborts transport together. |
| G207 | Use request sequence IDs | C | The shared scheduler reuses the monotonic guard and checks both its sequence and the transport signal at `travel-buddy-standalone/src/platform/input-assistance/services/inputRequestScheduler.ts:33#isCurrent:`; the hook rejects a stale completion at `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:352#if (!request.isCurrent()) return`. The server independently stamps `requestId` (`routes/inputAssistance.ts:191`, returned at `:232`). |
| G208 | Stale-while-revalidate | C | `services/suggestionCache.ts:27-42` (TTL + LRU, coordinate key rounded to ~1 km); `useInputAssistance.ts:246-251#sharedSuggestionCache.get(cacheKey)` serves a hit with zero network and keeps previous rows visible while fetching. |
| G209 | Prefetch likely dependent data after a canonical selection | N | Still nothing prefetches, re-verified at this commit: `handleSelect` (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:197-250`) emits telemetry, announces the selection, records selection memory and returns; no call site warms a cache or issues a dependent request. **What blocks it is not the fetch, it is the graph.** §33's clause is *"prefetch likely NEXT-FIELD entities"* and §53's example is *"Bangkok → neighborhoods / airports / saved places"* — both name a DEPENDENT field, and the cross-field dependency graph that would say which field that is exists for exactly one node class (G109: the city binding, and nothing for a venue). Building the prefetch first would mean hard-coding a mapping this spec asks §17 to own, which is inventing a requirement rather than closing one. WHAT WOULD TURN THIS RED: G109's dependency graph extended past the city node, then a `prefetchAfterSelection` that issues the dependent field's zero-character request and writes it into `sharedSuggestionCache` under that field's key — plus a test that the dependent field's first render is a cache hit with zero network. |
| G210 | Network loss: retain local/cached suggestions and explicit degraded behaviour | C | **Table reconciled 2026-09-21 — this cell was stale, not this verdict.** §9.3 moved this row `W → C` and the §4 table kept the old text. Re-read at this commit: the branch this row was written about now RETAINS. `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:444#const mayRetain` sets `unavailable` and keeps the narrowed local list, where it used to `setSuggestions([])` — discarding the last good rows at the one moment the user cannot get new ones. The degraded half was already exact and is untouched (`SuggestionOverlay` shows a quiet note, never an error). With nothing local to retain it is still `[]`, which is the old behaviour and not a regression. Proven at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localTier.component.test.tsx:133#RETAINS`. The count does not move. |
| G211 | Virtualize large suggestion groups; cap visible results | C | Both halves now. The cap was always real and layered (`routes/inputAssistance.ts:169`, `gateway.ts:736`, client `finalizeSuggestions`); the mechanism §33 asks for by name was not, and the overlay mounted every row in the group. `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:256#<FlatList` replaces the plain `ScrollView`, over a flattened row stream (`travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:122#export function flattenSections`) so a section HEADER is a list row rather than the top of a nested subtree. The type dispatch is not duplicated to get there: `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionList.tsx:43#export function SuggestionRow` and `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionGroup.tsx:33#export function SuggestionSectionHeader` are the same primitives the flat path uses. Proven at `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlaySurfaces.component.test.tsx:98#a 40-row group does NOT mount 40 rows` — under jest there is no layout pass, so a VirtualizedList mounts exactly `initialNumToRender` and a ScrollView mounts all 40, which makes the assertion a direct discriminator between the two containers; mutation-proven by swapping the FlatList back for a ScrollView. §9.8 recorded this as "an afternoon that would move a row" and deferred it; it was an afternoon. It also had a cost the old container hid — see the note on `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:281#extraData={activeId}`, and §14.4 for the mutation that did NOT redden there. |

### §34 Local vs Server Processing

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G212 | Prefer local: static dictionaries | W | *Moved `N` → `W` 2026-09-21. This row set TWO conditions; exactly one is met, so it moves one bucket and no further.* MET — "a test that an offline `country_picker` answers from it": the dictionaries ship (G197) and the hook consults them (`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:338#export function offlineLocalRows`, reached from `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:445#offlineLocalRows(policy, trimmed`, proven at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:142`). The dictionary is chosen from the POLICY rather than from a field name — `travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:112#DICTIONARY_BY_ENTITY` is indexed by the authority's `entityTypes` and `travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:144#export const SURFACE_ENTITY_CLASSES` by its `offlinePolicy` (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:145#the dictionary is chosen from the POLICY, not from a hard-coded field name`). NOT MET — "consulted by the hook BEFORE the network": it is consulted INSTEAD of the network, and only after the network has already failed. That is deliberate, and it is the boundary G224 draws in its own words — the server owns eligibility, so "the local answer is sufficient" is not a judgement this client may make alone — and it is asserted as a property rather than left implicit (`travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:304#the shipped dictionary does NOT pre-empt the request — the server is still asked`). WHAT WOULD NOW TURN THIS RED: the policy-declared sufficiency tier G224 names — a server-sanctioned statement that a named field may answer from a static dictionary WITHOUT a round trip — plus a test that such a field issues zero requests on a local hit while a viewer-scoped field still issues one. That is a contract change on the authority, not a client build, which is why this row stops here. |
| G213 | Prefer local: recent selection history | **C** | *Fully closed 2026-09-21. Half-closed on 2026-09-21 by G216, which stated its own remaining blocker — "the store is process memory, so nothing survives an app restart" — and that blocker is gone.* THE CLIENT HALF, RECAPPED: `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:164#export async function attachLocalRecents` is not the writer — `recordLocalSelection` is, wired from the one explicit-accept path (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:414#recordLocalSelection(policy, s);`) — and the §34 zero-state tier reads the accepted ROWS back, gated by `privacyClass` on BOTH sides (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:336#export function mayRetainLocally`). THE DURABLE HALF, NEW: every accept is written to the device and hydrated on the next launch (`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts`, `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:297#function schedulePersist`, mounted at `travel-buddy-standalone/app/_layout.tsx:188#function LocalRecentsSetup`), so the SECOND launch of the app prefers a local answer rather than having none to prefer. Proven at `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localRecentsPersistence.test.ts:108#it SURVIVES a restart — a cold process reads it back`, with the privacy gates at `:134` (write) and `:148` (a field RECLASSIFIED since the write) and the account-change erase at `:218`. That read gate is the one a disk makes necessary: it is re-evaluated against the LIVE policy on every call, so nothing stored under an older, looser classification is ever served under a newer, stricter one. WHAT THE ☠prod MARKER STILL MEANS, and why it does not hold this row: the SERVER-side memory (`input_selection_history` and the `input_record_selection` RPC) is still absent from production, so the CROSS-DEVICE recollection returns empty for every user. That is §35's row and G226's, and it is an operational gap — an unapplied migration — not this one. This row is §34's "prefer LOCAL", and the client now prefers a local answer that outlives its own process. ☠prod |
| G214 | Prefer local: cached city prefix matching | C | *Moved to C by §9.3's row-move table; this §4 row kept the old "there is no prefix index" text. Stale-row repair, no count change. Re-verified 2026-09-21, including the WIRING §9.3 did not assert.* `services/suggestionCache.ts:194#longestPrefix(` scans by CONSTRUCTED KEY — never by splitting keys apart, because the fieldId segment can itself contain the `\|` separator — longest strict prefix first, at most `query.length` O(1) lookups, and stops at the most specific cached answer. The empty prefix is included on purpose, so a field's zero-state entry is the list a 1-character query is narrowed out of. The hook reuses it and narrows on-device (`hooks/useInputAssistance.ts:286#const hit = sharedSuggestionCache.longestPrefix(cacheFieldId, trimmed, latKey, lngKey);`), and the narrowing is strictly SUBTRACTIVE — `narrowToQuery` cannot invent, reorder or re-score a row — so the server stays the authority (§42). The §29 gate is the same one the cache itself applies: an uncacheable field neither wrote nor reads. Proven pure in `services/__tests__/raceAndCache.test.ts` (longest-wins, empty-prefix, never-the-exact-key, TTL, coords) and as WIRING in `hooks/__tests__/useInputAssistance.localTier.component.test.tsx` — a keystroke past a cached prefix renders local rows while the request hangs. Both halves are needed: "the logic is right and nothing reaches it" is the failure this pair exists to catch. |
| G215 | Prefer local: simple normalization | C | `services/queryNormalization.ts:38-52` — NFKD, diacritic strip, stroke-letter fold, whitespace collapse, on-device, used for cache keys and local comparison. |
| G216 | Prefer local: immediate zero-state | C | *Built 2026-09-21. The defect was worse than the row said, and finding out why is what closed it.* The row said the zero-state was a server round trip. It was not even that: `zeroStateAssistance` is declared on all 29 context descriptors — `true` on every geographic picker, `global_search` and `hashtag` — and `buildDefaultPolicy` DROPS it (it is not a member of `InputFieldPolicy`), so **nothing on either side had ever read it**. `minChars` is 1 or 2 on every one of those contexts, so the hook returned on an empty field without rendering anything AND without asking, which means the gateway's own §14 answer (`gateway.ts:203-227`) was built for a request this client never sent. TWO THINGS NOW EXIST. (1) The gate has a reader: `hooks/useInputAssistance.ts:214#const zeroStateTier =` reads the context descriptor directly — deliberately not the policy, so `InputFieldPolicy` and `buildDefaultPolicy`, whose shapes G265/G269 cite, are untouched — and an empty field with `zeroStateAssistance` is assisted despite `minChars > 0`. (2) A LOCAL source answers it first: `services/localZeroState.ts` replays this session's explicit accepts, verbatim as the server projected them (never a row rebuilt from a label, which would have to invent an `action` and could resolve somewhere the server never said), re-typed `recent`, capped by the field's own `maxSuggestions`, and gated by `privacyClass` on BOTH the record and the read (`localZeroState.ts:336#export function mayRetainLocally`) so a viewer-scoped list is never re-published around §29's gate. The server request still runs — its answer is richer and it owns eligibility — so the local list is what the field shows WHILE that answer is fetched, and what it keeps when the answer never arrives — but SINCE G340 only when the authority licenses an offline surface for that field (`hooks/useInputAssistance.ts:444#const mayRetain`). For the nine contexts marked `server_required` the rows are now dropped instead; §30.4 has the reasoning. That last branch is the row's own sentence: the cold/offline open now shows what the user already chose. Proven in `services/__tests__/localZeroState.test.ts` (8 tests) and `hooks/__tests__/useInputAssistance.zeroState.component.test.tsx` (5), each with its mutation logged; removing the gate alone reddens all five wiring tests. **NOT persistence** — an app restart still has nothing local, which is G199. |
| G217 | Prefer local: request cancellation / state | C | `services/raceGuard.ts`; `travel-buddy-standalone/src/platform/input-assistance/services/inputRequestScheduler.ts:15#guard.invalidate()`, `:18#controller?.abort()`. |
| G218 | Prefer server: canonical entity lookup requiring current DB state | C ᵖ | `gateway.ts:369-454` → `dispatchSearch`. |
| G219 | Prefer server: privacy/eligibility filtering | C | `gateway.ts:421-426`, `:673-678` — server-side and fail-closed; the client explicitly does no re-filtering (`hooks/useTelegraphRecipients.ts:15-18`). |
| G220 | Prefer server: cross-entity search | C ᵖ | `entityMap.ts:16-33#DispatchSearchType` (17 types) → `dispatchSearch` (`searchCandidates.ts:2281#dispatchSearch`, switch at `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2353#case "travelers":`). Still 17 after the §27 `saved` lane landed: `DispatchSearchType` is an EXPLICIT union and `ENTITY_TO_SEARCH` is `Record<EntityType, DispatchSearchType>`, so `SEARCH_TYPES`' eighteenth member (`:2380#searchSaved`) has no `EntityType` that reaches it. |
| G221 | Prefer server: Live Intelligence suggestions | C | `liveSuggestions.ts:250-317`. ☠prod |
| G222 | Prefer server: provider federation | **N** | No provider lane exists in the gateway. Candidate generation is `dispatchSearch` and nothing else, over an EXPLICIT 17-member union (`lib/inputAssistance/entityMap.ts:16-33`), so there is no shape a provider candidate could arrive in — `InputSuggestion['source']` has no provider value either (`types.ts:227-234`). `external_places_enabled` exists as a flag and gates the PLACE-DETAIL paths, not this one: `grep -n external_places_enabled` over `lib/inputAssistance/` returns nothing. This is the tier whose absence also holds G237 (neutrality) and one of G192's three empty rungs. EVIDENCE THAT WOULD CLOSE IT: a provider lane behind the existing flag, a `source` value that names it, and a test that a provider row is projected, is capped, and cannot outrank a canonical exact match. |
| G223 | Prefer server: personalized ranking requiring server-owned context | C | `personalization.ts:278-303` runs server-side over server-held memory. ☠prod |
| G224 | The client should not send every keystroke when local resolution is sufficient; use the smallest necessary server interaction | W | *Re-measured 2026-09-21 after G214 and G216; the premise changed, the verdict did not, and the residue is now exact.* WHAT REDUCES TRAFFIC: the 120 ms debounce, the exact-string SWR cache, the sequence guard, the mention/hashtag sigil short-circuit, and now the longest-prefix tier (G214) — typing forward no longer re-asks for an answer already in the map. WHAT STILL GOES OUT, every time: an above-threshold keystroke that misses BOTH caches, and — new, and counted honestly against this row — the zero-character request G216 enabled, one per field open. NONE of them is suppressed by a local hit: the client renders the local rows and issues the request anyway. That is a deliberate boundary rather than an oversight, and it is the one §34 exists to draw — the server owns eligibility (§29 is fail-closed there and the client explicitly does no re-filtering, `hooks/useTelegraphRecipients.ts:15-18`), so "the local answer is sufficient" is not a judgement this client may make alone. EVIDENCE THAT WOULD CLOSE IT: a stated sufficiency rule the server can sanction — a policy-declared tier that says which fields may answer locally WITHOUT a round trip (a static dictionary, G212, is the honest candidate: its rows carry no viewer scope at all) — plus a test that such a field issues zero requests on a local hit and that a viewer-scoped field still issues one. |

### §35 Selection Memory and Personalization

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G225 | Learn from repeated **explicit** selections, never inferred private facts | C | `routes/inputAssistance.ts:375-443` is the only write entry point and requires an explicit accept; `personalization.ts:503-511` refuses for any context whose policy disallows personalization and for any entity type the policy does not list. No view, hover, dwell or typing signal exists. `input_selection_history` reached PRODUCTION on 2026-09-21 (migration 2258, `applied_by='manual'`), so the `☠prod` flag this row carried is now FALSE and is struck. Re-measured independently of the migration's own postconditions: `to_regclass` resolves, the RPC has one overload, RLS is on and only `service_role` holds a privilege. |
| G226 | Recently selected cities / places / users | C | Both defects this row named are discharged. **The table**: `input_selection_history` reached PRODUCTION on 2026-09-21 (migration 2258, `applied_by='manual'`), so the `☠prod` flag this row carried is now FALSE and is struck. Re-measured independently of the migration's own postconditions: `to_regclass` resolves, the RPC has one overload, RLS is on and only `service_role` holds a privilege. **The USERS arm**: `telegraph_recipient` is the only context in the registry whose `entityTypes` are `['user']`, and it was carried as a KNOWN GAP on the §35 writer-coverage exemption list — the picker consumed the gateway and recorded nothing, so "recently selected users" had no writer anywhere in the product. Both halves are now wired: the accept handler records (`travel-buddy-standalone/src/hooks/useTelegraphRecipients.ts:97#const recordPick = useCallback`, called from `app/telegraph/new.tsx`), and the read half — which did not exist when that exemption was written — applies the §15 boost inside the recipient branch (`lib/inputAssistance/gateway.ts:488#const boostedRecips`). The exemption is DELETED rather than reworded, so the generic scan now enforces it (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/selectionWriterCoverage.test.ts:184#the telegraph_recipient gap`). Cities and places record through `SmartInput.tsx:126`, `components/selectors/GlobalPlacePicker.tsx` and `hooks/useGlobalSearchSuggestions.ts`. Proven as a ROUND TRIP, not as two halves: `POST /select` then `POST /suggest`, at `src/test/inputAssistancePersonalization.test.ts:602#records the pick, and the NEXT request`, with an owner-scoping control (`src/test/inputAssistancePersonalization.test.ts:658#is owner-scoped: user B's recipient`) and a context-scoping control (`src/test/inputAssistancePersonalization.test.ts:673#stays context-scoped`). MUTATIONS, each applied and watched go RED: drop the boost from the recipient branch; make the harness's `input_record_selection` inert; drop `recordPick` from the screen; drop the recorder from the hook. **WHAT IS STILL NOT DEMONSTRATED HERE, stated rather than implied**: the SQL semantics (upsert-with-increment, the `COALESCE` label rule, the `auth.users` erasure cascade) are exercised by `src/test/inputAssistanceSelectionMemoryLiveDb.test.ts:176#UPSERT — a repeated selection`, which needs CI credentials and **has not been run**; `src/test/inputAssistanceSelectionMemoryLiveDbStatus.test.ts` says so out loud on every ordinary suite run. |
| G227 | Frequently selected abbreviations mapped to the same canonical entity for that user | C | `personalization.ts:371-423` `buildLearnedGeoInjections`, keyed on a query key folded **without** alias expansion so a user's own "bkk" maps even when the global dictionary does not know it (`gateway.ts:185-196`). `input_selection_history` reached PRODUCTION on 2026-09-21 (migration 2258, `applied_by='manual'`), so the `☠prod` flag this row carried is now FALSE and is struck. Re-measured independently of the migration's own postconditions: `to_regclass` resolves, the RPC has one overload, RLS is on and only `service_role` holds a privilege. |
| G228 | Saved and Trip-related entities | C | Both halves now read. Trip-related: Trip destinations feed the zero-state (`geoResolver.ts:266#export async function zeroCharGeoDefaults`). Saved: `lib/inputAssistance/savedEntities.ts:85#export async function buildSavedPlaceSuggestions` reads the viewer's OWN `discovery_place_saves` and projects the saved canonical place as a §14 zero-character row, wired at `gateway.ts:372#buildSavedPlaceSuggestions` (pickers) and `:433#buildSavedPlaceSuggestions` (search-like contexts). Four fail-closed gates: `allowPersonalization`, the policy's own `entityTypes` (`savedEntities.ts:98#includes('place')`), the `recent` suggestion type, and the author-side block funnel — an unreadable block list serves NOTHING (`savedEntities.ts:132#if (blocked === null) {`), the `lib/blocks.ts` contract. A save whose place is withdrawn or withheld is DROPPED, never rendered from the save row alone. Six named mutations were applied and each watched go RED (`src/test/inputAssistanceSavedEntities.test.ts:177#offers the viewer's saved place`, `src/test/inputAssistanceSavedEntities.test.ts:228#withholds a save whose submitter`, `src/test/inputAssistanceSavedEntities.test.ts:306#serves NOTHING when the block list`). **NOT `☠prod`**: `discovery_place_saves` exists in production, so this is the one §35 arm that is not inert there. |
| G229 | Previously successful query completions | **N** | `/select` requires `entityType` + `entityId` (`routes/inputAssistance.ts:264-269`); a query completion (`submit_search`) has neither, so a successful raw-search completion is never recorded and can never be re-surfaced. |
| G230 | Context-specific selection patterns | C | `personalization.ts:193` filters `.eq('context', …)`, so memory learned on one field never leaks into another — the property that made the missing-writer bug invisible. `input_selection_history` reached PRODUCTION on 2026-09-21 (migration 2258, `applied_by='manual'`), so the `☠prod` flag this row carried is now FALSE and is struck. Re-measured independently of the migration's own postconditions: `to_regclass` resolves, the RPC has one overload, RLS is on and only `service_role` holds a privilege. |

### §36 Anti-Spam and Manipulation Controls

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G231 | Keyword-stuffing resistance in business / Buddy / user descriptions | C | `lib/inputAssistance/rankingSignals.ts:207#export function spamRisk` is the heuristic: token repetition above a prose floor, upper-case ratio over a minimum length, and separator-chained keyword lists, combined by taking the STRONGEST rather than summing so a listing is not punished twice for one habit. It runs over every dispatched row's `title + subtitle` — the fields a business / Buddy / user listing authors — inside `projection.ts`'s signal stack, and demotes by at most `SPAM_MAX_PENALTY`. A clean listing scores 0 and is unchanged. Proven end-to-end in `src/test/inputAssistanceRankingSignals.test.ts`: `"Bangkok Tour Bangkok Tour Bangkok Tour Bangkok"` loses to `"Bangkok Tour Collective"` on the query both match exactly, and both are still returned. MUTATION: `spamRisk → 0` reddens four assertions. **What this is NOT**: it is not moderation, not a block, and not a Buddy-specific rule — §36's other six controls are unaffected and G232 (alias abuse) still has no detector. |
| G232 | Alias abuse detection | **C** | *`N` -> `C` by the integrating lane on 2026-09-21, on the bar THIS ROW set for itself: "a plausibility rule on the alias APPEND in `buildRowPatch` ... and a test that the provider-id path cannot attach an unrelated name." Both now exist.* THE STATIC HALF was never abusable and is unchanged: the alias tables this layer resolves through (`lib/canonicalLocations.ts:177#export const CITY_GEO_ALIASES`, `lib/inputAssistance/searchQueryHelpers.ts:63-95`) are curated constants in the source tree. THE WRITABLE HALF, which the previous pass found and correctly declined to patch from inside this layer: `canonical_locations.aliases` GROWS at runtime, and rule 1 of `matchCanonical` matches on a shared PROVIDER ID alone (`lib/canonicalLocations.ts:283#const byProvider = rows.find`), so a caller who knows a real row's provider id could attach an arbitrary `place.name` to it through `POST /locations/resolve`. THE GUARD IS ON THE APPEND, NOT THE READ, because refusing to read aliases would break the variants the set exists for: `lib/canonicalLocations.ts:425#export function isPlausibleAlias` requires a shared NON-GENERIC word, or one of four carve-outs this module already implements elsewhere — spacing (`danang`/`da nang`), the stroke/diacritic fold (`searchKey`, migration 2220), the shipped abbreviation dictionary (`saigon`), or an in-order initialism (`hcmc`). THE PROVIDER-ID MATCH IS UNTOUCHED AND THAT IS ASSERTED, not assumed: an implausible name still identifies the row, still returns it, and still backfills its coordinates — a refused alias must never become a refused resolution. Proven at `src/test/canonicalLocations.test.ts:397#alias poisoning: the write is refused, the RESOLUTION is not`, and the BOUNDARY is measured in both directions: removing the guard reddens 3 tests including the end-to-end one, and making it refuse everything reddens 3 including the legitimate-variant append. WHY THIS DOES NOT ALSO CLOSE A SUGGESTION-SIDE ROW: the previous pass's measurement still holds — `suggestCanonicalLocationsFolded` queries `search_key` and `normalized_name` only (`lib/canonicalLocations.ts:728-731`), so no suggestion path reads this column. The damage this closes is to canonical IDENTITY MERGING, which is why the fix is in the write path. STATED LIMIT: two names sharing one rare word still pass, so this narrows the hole rather than closing it, and a row whose every word is generic accepts appends only through the four carve-outs — the fail-closed direction. TURNS RED WHEN: a provider-id match appends a name sharing nothing with the row, or when a refused alias starts costing the resolution. |
| G233 | Impersonation protections for people and businesses | W | *§9.5 already retracted half this row's evidence (the flags are not dropped) and left one reason standing: "nothing in the suggestion path detects or demotes an impersonating handle. No confusable/homoglyph comparison exists anywhere in the layer." Built 2026-09-21 — and the verdict STILL does not move, for two reasons §9.5 did not reach.* CLOSED by §8.4: the flags are no longer dropped, so a viewer CAN tell the real account from the copy (G180). CLOSED this pass: a confusable comparison now exists and demotes — `lib/inputAssistance/rankingSignals.ts:404#export function handleSignature` folds the substitutions a confusable handle actually uses (digit-for-letter, doubled letter, separators, `rn`→`m`) and `lib/inputAssistance/rankingSignals.ts:436#export function applyImpersonationRisk` demotes an unverified person row whose handle folds to the SAME signature as a verified-or-official row in that answer. It is wired, not defined-and-unread: `lib/inputAssistance/gateway.ts:942#const antiImpersonation = applyImpersonationRisk(diversified` runs between the diversity term and the rank. Signature EQUALITY, not edit distance, on purpose: a distance threshold fires on @sarah_travels vs @sara_travels — two real people — and nothing here could tell those apart from an impersonation. A demotion, not a removal, for SpamRisk's reason: co-occurrence with a verified twin is a suspicion, not a finding. `account_status` filtering is unchanged and still pre-existing (`socialIdentity.ts`, `test/inputAssistanceInvariants.test.ts` item 1). **STILL WRONG, and why the verdict stands.** (a) The rule is WITHIN-RESPONSE: an impersonator that appears without its target is untouched, because there is no verified twin to compare against and no handle index is consulted. That hole is pinned by an assertion rather than described — `src/test/inputAssistanceRankingSignals.test.ts` §8, "THE HOLE, pinned" — which also shows the same row IS demoted when its target is present, so the boundary is measured, not assumed. (b) BUSINESSES are not covered at all: `verified`/`isOfficial` exist only on `profiles` (`lib/inputAssistance/searchCandidates.ts:675-676`), and a `places` / `hidden_gems` row carries no verification flag of any kind, so there is no genuine-listing signal for a venue to be impersonated AGAINST. The row names people AND businesses; half a requirement is not the requirement. EVIDENCE THAT WOULD CLOSE IT: a handle/name index the suggestion path can consult without its target being present, and a verification signal on business listings. |
| G234 | Duplicate entity suppression | C | `duplicateDetection.ts:241-370`; `gateway.ts:416-427` (per-id dedup across types) and `:593-605` (collapse a duplicate's redundant entity row). |
| G235 | Rate limits on suggestion-affecting submissions | C ᵖ | `routes/inputAssistance.ts:266#input_assist_suggest` (90/min) and `:411#input_assist_select` (60/min), on the pre-existing `lib/rateLimit` buckets. |
| G236 | No paid boost into factual confidence or canonical identity priority | C | Structural: `confidence` is a pure function of `matchTier` (`projection.ts:34-41`) plus two clamped boosts (freshness, prior-selection), and `InputSuggestion.source` (`types.ts:227-234`) has no sponsored/promoted value — there is no field a paid signal could enter through. |
| G237 | Provider neutrality — do not favour a source because it was integrated first | **N** | *Unguarded absence; verdict unchanged, and a guard was considered and rejected rather than skipped.* There is exactly one candidate source — `dispatchSearch` over an explicit 17-member union (`lib/inputAssistance/entityMap.ts:16-33`) — and `InputSuggestion['source']` carries no provider value (`types.ts:227-234`), so no two sources can be favoured over each other. WHY NOT A RATCHET: the obvious cheap move is a test that fails if a second source is added without a neutrality rule. It would assert over `DispatchSearchType` and `source`, and it would go green today for the same reason the requirement is vacuous — one source — so it would guard the ARRIVAL of a provider without guarding its TREATMENT, and a reader would take the green as neutrality. The rule it should ratchet does not exist yet either: neutrality's natural home is §30's precedence ladder (G192), which is also unbuilt, for the same missing tier. EVIDENCE THAT WOULD CLOSE IT: a second source (G222), a ranking rule that does not consult which source a row came from, and a test in which two sources' identical rows score identically. |

### §37 Empty and No-Match States

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G238 | Available fallback actions are context-dependent | C | `creation.ts:317-332` builds only the fallbacks the context's policy permits, and `gateway.ts:587-592` reaches it only when nothing canonical resolved and no duplicate was found. |
| G239 | A city picker should not offer "create city" | C | `policyRegistry.ts:111-117` gives `city_picker` only `['entity','recent']`, and the fallback builder is reachable only from `isCreationContext` (`creation.ts:51-63`), which excludes it. |
| G240 | A Hidden Gem / location flow may offer map-point or new-entity creation under policy | C | The missing element of §37's own empty-state mock (`[Search instead][Drop a pin][Add a new Place][Ask Compass][Search nearby]`) is produced. `artifacts/api-server/src/lib/inputAssistance/validationSuite.ts:353#const create = allow.createEntity;` emits an "Add a new …" row whose label names the record the context would mint (`artifacts/api-server/src/lib/inputAssistance/validationSuite.ts:360#label:`), gated at `artifacts/api-server/src/lib/inputAssistance/creation.ts:411#const creatable = CREATABLE_ENTITY_BY_CONTEXT[context];` by TWO policy conditions — the context must be one that creates that kind of record (`artifacts/api-server/src/lib/inputAssistance/creation.ts:99#const CREATABLE_ENTITY_BY_CONTEXT`) and the context's policy must declare the entity type — which is what makes it "under policy" rather than a hard-coded table. It carries **no new §43 action type**: it is a `set_structured_value` with a `create_entity` kind, the same shape `checkHashtag` already uses, so §43's union is unchanged and the row is resolvable under `isResolvable`. Proven at `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:525#§37 new-entity creation under policy (G240)` — five cases including `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:540#hidden_gem_location offers 'Add a new Gem'` and `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:551#a city picker still offers NO creation row`. Mutation-proven twice (force `createEntity: null`; drop the `entityTypes` half of the gate). **One mutation did NOT go red and is recorded in the test file rather than hidden**: adding `city_picker` to the context map leaves the city-picker refusal green, because that policy declares no `action` type and refuses first — §12.5's "one gate masked another". |

### §38 Failure Fallback Ladder

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G241 | The ladder: canonical → cached canonical → approved provider → local index / recent history → raw query | W | *Stale-cell repair 2026-09-21, no verdict move.* Canonical (`gateway.ts:369-454`), cached (`suggestionCache.ts`) and raw query (`projection.ts:220-236`) were always real. TWO SENTENCES IN THE PREVIOUS CELL ARE NOW FALSE AND ARE CORRECTED HERE. The local-index rung is no longer only `suggestionCache.ts:194#longestPrefix`: a SHIPPED index sits under it (`travel-buddy-standalone/src/platform/input-assistance/data/cities.ts:73#export const CITY_INDEX` and the three static dictionaries, G197/G198), consulted at `travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:338#export function offlineLocalRows`. And "the local-HISTORY half of rung 4 is still the in-memory store of G199/G261" is false: it is device-local and survives a restart (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:164#export async function attachLocalRecents`, G199). The rungs are now ORDERED against each other in one place rather than implied — retained server rows first, then the shipped index, then the raw query (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:272#RETAINED rows come first and a dictionary row never displaces one`, `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:304#the raw-query rung is LAST`). WHAT STILL KEEPS THIS `W`, unchanged: **approved provider has no producer at all** (G222). This row is the LADDER, and it is red only when every rung has something on it. |
| G242 | Provider failure must not collapse the input UI; preserve canonical records and valid local fallbacks | C ⌀ | Per-source `.catch(() => [])` on every candidate call (`gateway.ts:433`, `:685`) plus a route-level try/catch that returns a well-formed empty 200 (`routes/inputAssistance.ts:211-223`), plus the client's `unavailable` degradation. Certified at `test/inputAssistanceCertification.test.ts:372-390`. **Vacuous**: there is no provider to fail. |

### §39 Client SDK Architecture

All 28 named files exist at the declared paths under
`platform/input-assistance/`. Six have **no consumer** anywhere in the app,
marked *(unused)*.

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G243 | `components/SmartInput.tsx` | C | `:65-203`. |
| G244 | `components/SuggestionOverlay.tsx` | C | `:49-122`. |
| G245 | `components/SuggestionList.tsx` | C | 59 lines; consumed by the overlay. |
| G246 | `components/SuggestionGroup.tsx` | C | `:33` header row; re-exports the pure grouper. |
| G247 | `components/SuggestionChip.tsx` | C | `:26-30`. *(unused)* |
| G248 | `components/EntitySuggestionRow.tsx` | C | `:47-86`. |
| G249 | `components/ActionSuggestionRow.tsx` | C | `:32-35`. |
| G250 | `components/CorrectionBanner.tsx` | C | `:43-68`. |
| G251 | `components/DisambiguationSheet.tsx` | C | `:58-75`. |
| G252 | `hooks/useInputAssistance.ts` | C | `:121-512#useInputAssistance(`; 14 consumers. |
| G253 | `hooks/useAutocomplete.ts` | C | `:15-22` — a real type-narrowing wrapper. *(unused)* |
| G254 | `hooks/useEntitySuggestions.ts` | C | `:16-23`. *(unused)* |
| G255 | `hooks/useTextSuggestions.ts` | C | `:17-28`. *(unused)* |
| G256 | `hooks/useInputValidation.ts` | C | 66 lines; surfaces server `validation`/`correction` rows as one state. *(unused)* |
| G257 | `services/inputAssistance.ts` | C | 103 lines — the fetch client; degrades a 404 to `unavailable`. |
| G258 | `services/suggestionRanking.ts` | C | 50 lines — `finalizeSuggestions`/`capSuggestions`/`dedupeSuggestions`. |
| G259 | `services/queryNormalization.ts` | C | `:38-52`. |
| G260 | `services/entityResolution.ts` | W | Unchanged and re-verified: `:44-58` still passes through a suggestion that is already resolved and returns `null` otherwise, with "Phase 2 replaces the null branch" in the body. It resolves nothing the server did not already resolve. *(unused)* **Not attempted this pass by ownership**, not by difficulty: `services/entityResolution.ts` is the preview/local lane's file in this wave and a second editor would have collided. WHAT WOULD TURN THIS RED: the null branch resolving an UNRESOLVED row — which needs a local entity index to resolve against (G212/G214), so this row is downstream of §34's local-index gap and cannot close before it. |
| G261 | `services/suggestionHistory.ts` | W | Unchanged: an in-memory `Map` (`:31-32`), documented as not the persistent store, *(unused)*. **Not attempted this pass by ownership** — `services/suggestionHistory.ts` is the personalization lane's file in this wave. The reasoning §9.8 recorded still holds and is worth keeping in front of whoever takes it: AsyncStorage is already a dependency and already mocked in the harness, so PERSISTING the store is small; the work is the CONSUMER (record on select, serve as zero-state), and persisting an unread store would produce a second `⌀` rather than a capability. Note that the zero-state SURFACE that consumer would render into now exists (G172), which removes one of the two things it was missing. |
| G262 | `services/suggestionCache.ts` | C | `:27-42`. |
| G263 | `services/inputTelemetry.ts` | W | Unchanged at this commit and **not this lane's file** — `services/inputTelemetry.ts`, `telemetryBatcher.ts` and `telemetryTransport.ts` are the telemetry lane's in this wave, and this row is read-only here. The scrub and allowlist are real (`:48-72`), the nine event names have real call sites, and `requestId` now rides every event (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:151-154`) — but the sink is still `let sink: TelemetrySink = () => {}` (`:35-36`) and `setTelemetrySink` is still called from no non-test file. Emission is not measurement: in production these events are produced and dropped. WHAT WOULD TURN THIS RED is one line at app bootstrap, `travel-buddy-standalone/app/_layout.tsx` — §12.6 writes it out verbatim — plus a destination for what it attaches. |
| G264 | `contexts/inputContexts.ts` | C | 476 lines, all 29 contexts. |
| G265 | `contexts/inputPolicies.ts` | C | 79 lines, `buildDefaultPolicy`. |
| G266 | `contexts/fieldRegistry.ts` | C | `:26-79`. |
| G267 | `types/inputSuggestion.ts` | C | 157 lines. |
| G268 | `types/inputContext.ts` | C | 159 lines. |
| G269 | `types/fieldPolicy.ts` | C | 114 lines. |
| G270 | `types/suggestionAction.ts` | C | 29 lines, the §43 union. |

### §40 Server Domain Services

Judged as **responsibilities**, not filenames (§52 permits configuration or a
narrow resolver extension rather than a new architecture).

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G271 | InputAssistanceGateway | C | `gateway.ts:154-641`. |
| G272 | InputContextResolver | C | `policyRegistry.ts:335-348` server side; `contexts/fieldRegistry.ts:57-79` client side. |
| G273 | InputPolicyEngine | C | `policyRegistry.ts:72-330`. |
| G274 | QueryNormalizer | C | The service now exists: `lib/inputAssistance/queryNormalizer.ts:553#export function normalizeQuery` is the single entry point, and `lib/inputAssistance/gateway.ts:271#const norm: NormalizedQuery` is its only caller in the suggest path. It COMPOSES rather than replaces — `applyAliases` and `sanitizeQuery` are still Discovery's, and the canonical fold is still `canonicalLocations` — and adds the three §10 clauses that had no implementation anywhere (transliteration G61, context-appropriate emoji handling G62, keyboard-weighted typo tolerance with a confidence measure G63). The pipeline order is fixed and documented in the file header: trim → sigil → transliterate → emoji → alias → typo → sanitize → clamp. It returns `aliased` unchanged for the §18 temporal extractor and the semantic parser, so those two consumers see byte-identical input to what they saw before this file existed. The client comment this row quoted — *"Real alias resolution belongs to the server's QueryNormalizer (§40)"* — now names something real; the client mirror itself is still local-only, which is G340/G344's problem, not this row's. |
| G275 | EntitySuggestionService | C | `gateway.ts:660-700` `dispatchAndProject`. |
| G276 | CityResolver | C | `geoResolver.ts:120-145`. |
| G277 | CountryResolver | C | **Table reconciled 2026-09-21 — the narrative did not overclaim; this cell was stale.** §13 re-measured this row at `a97bfdac0` clause by clause and moved it `W → C`, and the §4 cell kept the old five-clause sentence, so the document printed `W` here and `C` in §13.2. Re-read at this commit and §13's grading holds: the canonical resolver exists (`artifacts/api-server/src/lib/countryCodes.ts:315#export function searchCountryRegistry(` — 216 ISO-3166-1 codes over seven ranked rungs, pure, no I/O), it is CONSUMED rather than duplicated (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2173#const registry = searchCountryRegistry(q, offset + fetchLimit);` is read FIRST and the profile leg survives as the second leg, folded by ISO code), and it is REACHED from `country_picker` through `dispatchSearch` (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2400#return searchCountries(sc, q, blockedSet`). The row's fifth clause — *"a country with no users in it does not exist"* — is refuted by a test that resolves a country with zero profiles in the database (`artifacts/api-server/src/test/discoveryCountryRegistry.test.ts:237#R2`), and the privacy refusal is pinned in both directions (`R8`/`R9`), so the registry leg cannot answer when the privacy reads refused. 20 tests, 20 pass at this commit. `C`, not `C ᵖ`, for §13.2's reason. The count does not move: `check:census-integrity` already took §13.2's verdict as this row's live one. |
| G278 | PlaceResolver | C ᵖ | `searchCandidates.ts:2376#searchPlaces`. |
| G279 | HiddenGemResolver | C ᵖ | `searchCandidates.ts:2384#searchHiddenGems` + `:260-274#gemSearchPosition`. |
| G280 | UserResolver | C | `socialIdentity.ts:146-229`. |
| G281 | TripResolver | C ᵖ | `searchCandidates.ts:2369#searchTrips`. |
| G282 | EventResolver | C ᵖ | `searchCandidates.ts:2362#searchEvents`. |
| G283 | BuddyResolver | W | Unchanged, re-verified at this commit. `searchCandidates.ts:2354#searchTravelers` is `searchTravelers` with `isBuddy`, whose only buddy-specific predicate is `:558#buddy_verified_at` `.not("buddy_verified_at","is",null)`. No category, availability or eligibility resolution (G71, G127). WHAT WOULD TURN THIS RED: a buddy arm that reads the service CATEGORY and the AVAILABILITY window the buddy declared and filters on them, plus the eligibility resolution §29 asks for, proven by a test where a verified buddy who offers a different service or is unavailable in the asked window does NOT resolve. The data those predicates would read is `rent_a_buddy`'s, not this layer's, which is why this row has stood: it needs that schema's owner to say which columns are the contract. |
| G284 | IntentSuggestionService | C | `semanticIntent.ts:395-440`. |
| G285 | SemanticQueryParser | C | `semanticParser.ts:525-589`. |
| G286 | PersonalSuggestionService | C | `personalization.ts:183-475`. ☠prod |
| G287 | LiveSuggestionService | C | `liveSuggestions.ts:250-317`. ☠prod |
| G288 | ValidationService | C | `validationSuite.ts:30-341`. |
| G289 | DuplicateDetectionService | C | `duplicateDetection.ts:89-468`. |
| G290 | SuggestionRanker | C | `projection.ts:333-390`. |
| G291 | SuggestionDedupeService | C | `gateway.ts:416-427` (cross-type id dedup), `:593-605` (duplicate/entity collapse), client `services/suggestionRanking.ts` `dedupeSuggestions`. |
| G292 | SuggestionTelemetryService | W | **Table reconciled 2026-09-21 — this cell was stale, not this verdict.** §12.1 moved this row `N → W` and the §4 table kept the old "there is no server-side telemetry service" sentence, which is false in all four of its clauses at this commit: `lib/inputAssistance/telemetry.ts` exists, `POST /input-assistance/telemetry` exists and migration 2950 exists. §12.2 refused the `C` the building lane itself argued against, and that refusal still stands and is the reason this is `W` rather than `C`: **migration 2950 has never been executed anywhere** — not production, not `portava-ci` — so its `DO $post$` postconditions have never run, the route takes its 503 refusal branch on every call, and the serve log has no rows and cannot acquire any. WHAT WOULD TURN THIS RED: 2950 applied to a database, the route's 503 branch no longer reachable there, and one serve observed in the log. The count does not move. |

### §41 API Contract

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G293 | One canonical suggest endpoint with context-sensitive projection; narrow endpoints only when justified | C | `routes/inputAssistance.ts:122` is the only suggest endpoint, parameterised by `context`; the one additional route (`:241` `/select`) is a write, not a second suggest path. |
| G294 | The request envelope (`context`, `fieldId`, `text`, `limit`, `sessionContext{tripId,cityId}`) | C | `types.ts:281-303` declares exactly those plus optional additive fields (`lat`/`lng`/`city`/`tz`/`draft`/`aiAssist`); parsed and bounded at `routes/inputAssistance.ts:130-169`, which drops unknown keys and oversized values. |
| G295 | The response envelope (`requestId`, `policyVersion`, `suggestions[]`) | C | `types.ts:305-311`; emitted at `routes/inputAssistance.ts:203-210` and, on failure, identically at `:215-222`. The implementation adds `context` and `fieldId`, which is additive and backward-compatible. |

### §42 Internal Projection Contract

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G296 | Return a UI-ready projection; never expose raw trust vectors, private ranking features or hidden policy decisions | C | `projection.ts:51-93` copies a fixed whitelist and drops `metadata`, `privacyState`, `accessState`, `actionState`, owner/host ids, counts and coordinates. Deep-scanned adversarially by `test/inputAssistanceCertification.test.ts:267-329`. The internal ranking features that *do* survive (`confidence`) are a bounded 0–1 display value, not the score's components. |

### §43 Routing and Action Resolution

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G297 | Every suggestion that looks tappable resolves through the canonical action/destination contract | C | `projection.ts:392-414` — the server-side safety net that drops any row without an action, entity id or route, applied on every return path. |
| G298 | `open_entity` | C | `projection.ts:65-69`; `socialIdentity.ts:260#open_entity`; `creation.ts:194`. |
| G299 | `replace_text` | C | `projection.ts:192`, `artifacts/api-server/src/lib/inputAssistance/projection.ts:409#type: 'replace_text', text`; `aiWriting.ts:261`; `validationSuite.ts:336`. |
| G300 | `set_structured_value` | C | `projection.ts:198`, `:229`, `:267`; `socialIdentity.ts:335`, `:428`, `:501`; `validationSuite.ts:210`, `:245`. |
| G301 | `submit_search` | C | `projection.ts:307`; `semanticIntent.ts:176`, `:263`; `validationSuite.ts:347`. |
| G302 | `add_to_trip` | C | `semanticIntent.ts:349`; the only client-dispatchable action (`search/smartActions.ts:41-43`). |
| G303 | `share_entity` | N | Unchanged: declared at `types.ts:223` and client `types/suggestionAction.ts:24`, and a repo-wide search at this commit still finds **no producer**. §21's Telegraph action row depends on it, as does G133 and §54's worked example (G362). **Deliberately not built this pass, and the reason is the rule about no-ops rather than effort.** A producer is small — the §21 trigger, the eligibility read and the row are perhaps an hour — but the row would reach nothing: `telegraph_message` has a policy (`policyRegistry.ts:300-307`) and **no registered field**, and no Telegraph composer imports the platform (`app/telegraph/new.tsx` is the RECIPIENT picker only; the message composer is a different screen and consumes none of this). Producing a `share_entity` row into a context nothing mounts would add a second unreachable artifact beside `open_compass`'s old one, not a capability. WHAT WOULD TURN THIS RED, in order: a registered `telegraph_message` field on the composer screen (G362's half), then a producer that resolves the shared entity from rows the privacy gate ALREADY returned — never a fresh read — and restricts the shared classes to ones the recipient's own access can be decided for, then a test that a non-shareable entity class is refused. |
| G304 | `drop_pin` | C | `validationSuite.ts:310`. |
| G305 | `open_compass` | C | The action the server emits now reaches a screen. It was produced (`semanticIntent.ts:318`) and discarded by every client surface: the grouped-row bridge cannot render it (no entity id, no route, not a submit) and `search/smartActions.ts` excluded it from `DISPATCHABLE_ACTION_TYPES`, so every one of them was dropped silently. The pair moved in lock-step, which is what that module's header requires of any addition: `travel-buddy-standalone/src/platform/input-assistance/search/smartActions.ts:54#'open_compass',` lifts the row into the action-chip lane (and the bridge therefore skips it, so it lands in exactly one lane), `travel-buddy-standalone/src/platform/input-assistance/search/smartActions.ts:147#export function getOpenCompassTarget` resolves it to a prompt, and `travel-buddy-standalone/app/search.tsx:537#const compass = getOpenCompassTarget(suggestion);` dispatches it through `prefillMessage` — the handoff the Compass screen ALREADY accepts from Layover's "Ask locals", reused rather than a second mechanism invented beside it. The prompt handed over is `replacementText`, the user's OWN words, not the structured restatement in the row's label: handing Compass the restatement would be the layer putting words in the user's mouth. Proven end-to-end with only the network stubbed at `travel-buddy-standalone/app/__tests__/search.openCompassDispatch.component.test.tsx:291#lifts the row into the action lane and dispatches it to Compass`, plus the lift itself at `travel-buddy-standalone/src/platform/input-assistance/search/__tests__/smartActions.test.ts:150#an open_compass row is lifted into the dispatchable action lane`; mutation-proven three ways (remove the set member; delete the dispatcher branch; hand over the label). `share_entity` and `drop_pin` are still refused by that set, asserted, so this did not widen it into a bucket. |

### §44 Telemetry and Observability

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G306 | Measure usefulness without unnecessarily capturing raw private text | W | Both halves now exist. PRIVACY: `services/inputTelemetry.ts:48-62` drops `text`/`query`/`rawText`/`message` for a non-capturing field, `telemetryBatcher.ts` copies six fields BY NAME onto the wire rather than spreading the event, the ingest REBUILDS each event from a per-name allow-list of ints, unit floats, bools and 64-char enum tokens (`lib/inputAssistance/telemetry.ts:174#export const TELEMETRY_EVENT_PROPS`), and migration 2950 stores no account id and RAISEs at apply time if a column is ever added that would. MEASUREMENT: the sink is attached at app boot — `travel-buddy-standalone/src/platform/input-assistance/services/installInputTelemetry.ts:125#export function installInputTelemetry`, mounted by `travel-buddy-standalone/app/_layout.tsx`'s `InputTelemetrySetup`, flushed on background, idempotent, and disposing restores the default. Proven end-to-end in `services/__tests__/installInputTelemetry.test.ts` (11 tests): an event emitted BEFORE install reaches nothing, the same event after install reaches a poster, raw text still does not survive the installed path, and a refused batch is dropped and COUNTED rather than retried. MUTATION: deleting `setTelemetrySink(batcher.sink)` turns six of them RED; deleting the `<InputTelemetrySetup />` mount turns the source-scanning ratchet RED. ☠prod: migration 2950 is unapplied on production AND on portava-ci (`scripts/checkProductionDrift.ts:649-650`), so the ingest answers 503 and every batch is dropped-and-counted today. Nothing has been MEASURED; what changed is that the measurement now has an unbroken path and one applied migration away from producing numbers. WHAT WOULD TURN THIS RED: removing the bootstrap call, or widening the ingest allow-list to admit a free-text key. ☠prod. **INTEGRATOR'S RULING, 2026-09-21: this stays `W`, and the lane that wrote it said so itself** — *"This C is granted on the owner's standing instruction ... and it is in tension with §12.2", "If that ruling governs here too, this row is `W`; the evidence in it is the same either way."* It does govern. §12.2 refused a `C ` for `G292` on this exact migration, and the owner's closing rule is that a requirement whose acceptance needs live behaviour does not become correct because the code is correct with a note. The attached sink is real and mutation-proven and none of that evidence is withdrawn; what is missing is the last link. **AND ONE FACT IN THIS SECTION WAS WRONG AND IS CORRECTED HERE:** 2950 is NOT "unapplied everywhere". Measured against both databases on 2026-09-21: `input_assistance_telemetry_events` EXISTS on portava-ci with a ledger row `applied_by='ci'`, and is ABSENT from production with no ledger row at all. So the round trip is demonstrable on CI and is dead in production — which makes this row's closing evidence concrete rather than hypothetical. TURNS GREEN WHEN: a live-DB suite emits a §44 event through the installed sink and reads the row back out of `input_assistance_telemetry_events`, AND the table exists in production. ☠prod (2950). |
| G307 | `input_opened` | C | `SmartInput.tsx:173`. |
| G308 | `query_length_changed` | C | `useInputAssistance.ts:326#query_length_changed`. |
| G309 | `suggestion_request_started` | C | `useInputAssistance.ts:192#setLoading(false);`. |
| G310 | `suggestion_request_completed` | C | `useInputAssistance.ts:367#'suggestion_request_completed'`. |
| G311 | `suggestion_rendered` | C | Emitted from `components/SmartInput.tsx:309#emitSuggestionsRendered(telemetryField, suggestions)`, in an effect keyed by the id-SIGNATURE of the rendered list so a re-render of the same rows does not inflate the count and a genuinely new list does. Shaped by `services/inputTelemetry.ts:171#export function emitSuggestionsRendered`, which carries `count` and sorted TYPE names and deliberately no labels — a rendered recipient list is a list of people. This is §57's missing denominator. Proven by driving the REAL `SmartInput` in `components/__tests__/inputTelemetryFunnel.component.test.tsx` (NEW FILE — a `*.component.test.tsx`, which the standalone package's jest run discovers by `testPathPattern`, so no curated registration list had to be edited): one impression per list, none for an empty result set, and no label in the payload. MUTATION: deleting the call turns three assertions RED. |
| G312 | `suggestion_selected` | C | `SmartInput.tsx:107-113`. |
| G313 | `suggestion_dismissed` | C | §45's IGNORED arm now has a call site. `components/SmartInput.tsx:182#const shownRef` holds what is currently in front of the user and a companion `acceptedRef` holds whether they took any of it; when a shown list goes away untaken — blur, Escape (`components/SmartInput.tsx:435#emitSuggestionsDismissed(telemetryField, shownRef.current.count, 'escape')`) or an emptied field — `components/SmartInput.tsx:300#emitSuggestionsDismissed(telemetryField, prev.count, focused ? 'no_results' : 'blur')` records it with the size of what was passed over. The complement matters as much as the event: a list whose suggestion WAS taken is never also counted as ignored, or the loop would learn nothing from either arm. Proven in `components/__tests__/inputTelemetryFunnel.component.test.tsx`. MUTATION: setting `acceptedRef.current = true` in the render effect turns it RED. |
| G314 | `raw_search_submitted` | C | Both paths emit. Tapping a `submit_search` row: `components/SmartInput.tsx:374#emitRawSearchSubmitted(telemetryField, (s.replacementText ?? value ?? '').length, true)`. Pressing return on the typed text without resolving anything: `components/SmartInput.tsx:492#emitRawSearchSubmitted(telemetryField, value.trim().length, false)`, on a new `onSubmitEditing` that still forwards the caller's own handler. `viaSuggestion` distinguishes them, and only a LENGTH travels. Proven in `components/__tests__/inputTelemetryFunnel.component.test.tsx` for both paths. |
| G315 | `manual_value_kept` | C | §45's EDITED arm. `components/SmartInput.tsx:483#emitManualValueKept(telemetryField, value.trim().length)` fires on blur when assistance WAS shown, nothing was accepted, and the field still holds the user's own text. It carries a LENGTH and never the text, so it is emittable on a caption or a private message whose policy forbids raw capture — asserted directly, not assumed. This is §57's manual-fallback numerator. Proven in `components/__tests__/inputTelemetryFunnel.component.test.tsx`, including the negative: accepting a suggestion is not a manual keep. MUTATION: dropping the `!acceptedRef.current` guard turns it RED. |
| G316 | `validation_shown` | C | Emitted alongside the impression whenever the rendered list contains a `validation` row: `components/SmartInput.tsx:311#if (validations > 0) emitValidationShown(telemetryField, validations)`, shaped by `services/inputTelemetry.ts:189#export function emitValidationShown`. §23's validations have been produced and rendered since Phase 5; nothing recorded that they were ever SEEN, so a user who ignored a warning was indistinguishable from one who never got it. Proven in `components/__tests__/inputTelemetryFunnel.component.test.tsx`, with the negative case (an empty list emits neither event). |
| G317 | `correction_accepted` | C | `components/SmartInput.tsx:371#if (s.type === 'correction') emitCorrectionAccepted(telemetryField, s)`, carrying the correction's CONFIDENCE (`services/inputTelemetry.ts:223#export function emitCorrectionAccepted`) — which is now a real measured quantity rather than a nominal one, because §10 typo tolerance computes it (G63). Proven in `components/__tests__/inputTelemetryFunnel.component.test.tsx` by pressing a real correction row through `SmartInput`. |
| G318 | `disambiguation_selected` | C | `components/SmartInput.tsx:372#if (s.type === 'disambiguation') emitDisambiguationSelected(telemetryField, s)`, carrying `entityType` and confidence (`services/inputTelemetry.ts:248#export function emitDisambiguationSelected`). It is not redundant with `suggestion_selected`: §57 asks for a wrong-selection reversal rate and a duplicate-prevention count, and both need to know WHICH KIND of row resolved the field. Proven in `components/__tests__/inputTelemetryFunnel.component.test.tsx`. |
| G319 | `action_completed` | C | The census named the owner of this event — "the global-search screen calling `emitActionCompleted` after the trip picker CONFIRMS" — and that screen now does. `app/search.tsx` passes BOTH outcomes of `TripWishlistPicker` into `services/inputTelemetry.ts:271#export function emitActionCompleted` under `discovery.search`/`global_search`: `onSaved` reports `ok: true`, `onSaveFailed` reports `ok: false`. The failure arm is the part that took a code change — the picker previously told its caller only about successes, so a wired caller could have reported `ok: true` forever, a flag that cannot go red. SmartInput still does NOT emit on the tap that opens the picker, and the ratchet asserts that too: §21 actions are propose-only and an abandoned picker is not a success. Proven behaviourally in `src/components/discovery/__tests__/TripWishlistPicker.actionCompleted.component.test.tsx` (4 tests: confirmed, failed, untoggle-is-neither, abandoned-is-nothing) and structurally by the screen-wiring assertion in `services/__tests__/installInputTelemetry.test.ts`. MUTATION: deleting `onSaveFailed?.(trip)` from the picker's catch turns the failure test RED; deleting the `onSaveFailed` prop from `app/search.tsx` turns the wiring ratchet RED. NOT CLAIMED: `requestId` is null on this event, because this screen's hook does not surface the serve id — so the completion cannot yet be joined back to the impression that produced the action row. That is G355's remaining half, not this row's. |
| G320 | `downstream_task_completed` | **N** | Unchanged as a verdict, sharpened as a blocker. The emitter exists (`services/inputTelemetry.ts:284#export function emitDownstreamTaskCompleted`) and has no caller, because this layer cannot observe the thing: the input field is long gone by the time a trip is saved, an event is created or a message is sent. This is the outcome signal §45's whole loop is built on (G5/G14/G322/G323 all depend on it). TWO things it needs, not one. (1) A call per completed task from `app/trip/new.tsx`, `app/events/create/index.tsx` and `app/telegraph/new.tsx` — none of which is this lane's file — carrying the fieldId that served the creation, which those screens do not currently retain. (2) A CONSENT GATE, which the other thirteen events do not need. Every other §44 event is a fact about a UI interaction; this one asserts that a real-world task really happened, which is the class of claim D4 Intelligence-Contribution consent governs — `wallAnalytics.ts:216-249` gates exactly that arm and nothing else. The gate belongs in `installInputTelemetry.ts`, in front of the sink, and is named there. WHAT WOULD TURN THIS RED: both, together. Shipping (1) without (2) would route an outcome claim past the consent the rest of the product routes outcome claims through. |
| G321 | For private-message fields, prefer metadata events over raw message text | C | `policyRegistry.ts:51-54` `METADATA_ONLY_TELEMETRY` on `telegraph_message`; `logRawText: false` on every policy (`:40`); `services/inputTelemetry.ts:48-62` enforces the scrub client-side. Certified at `test/inputAssistanceCertification.test.ts:445-478`. |

**Thirteen of fourteen named events fire, and they now reach a transport.**
*(Restated 2026-09-21. This paragraph read "Five of fourteen named events fire.
The nine that do not are the entire outcome half of the taxonomy", which had
been overtaken by its own table: twelve of the fourteen had call sites by the
end of Phase 11, and `action_completed` is the thirteenth as of this pass.)*
The one that does not is `downstream_task_completed` (G320), and it is still the
outcome signal §45's loop is built on. The sink is attached (§3 fact 5), so the
thirteen are produced, batched and POSTed rather than dropped in the emitter —
but migration 2950 is unapplied, so the ingest refuses them and the batcher
counts the loss. Nothing in §44 has been measured; every §44 and §57 `☠prod`
below names that one migration.

### §45 Learning Loop

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G322 | Suggestion shown → selected/ignored/edited → did the downstream task succeed → rank calibration | W | **Three of the four arms now exist.** "Shown" is `suggestion_rendered` (G311), "ignored" is `suggestion_dismissed` (G313) and "edited" is `manual_value_kept` (G315), all three emitted from real `SmartInput` call sites and mutation-proven. What is still missing is the half the loop is actually FOR: **"downstream success"** (`downstream_task_completed`, G320) has an exported emitter and no caller, because this layer cannot observe it — the input field is long gone by the time a trip is saved — and **there is still no calibration step**: `applyPriorSelectionBoost` remains a fixed formula over a raw count, not a model fitted to outcomes. WHAT WOULD TURN THIS RED: a feature screen calling `services/inputTelemetry.ts:284#export function emitDownstreamTaskCompleted` on a completed save/create/send, plus a ranking term that reads the resulting shown/ignored/completed ratios. The first needs the Trips / Events / Telegraph screen owners; the second needs somewhere for the events to LAND, which is G263. |
| G323 | Optimize for successful resolution / task completion / appropriate action / real-world outcome; **do not optimize merely for suggestion acceptance rate** | W | Unchanged: `personalization.ts:245-263` scales `MAX_BOOST` by `selection_count` and nothing else moves rank, so the named anti-pattern is still the whole learning signal. The ignored/edited arms are now emitted (G313/G315) but no ranking term reads them. WHAT WOULD TURN THIS RED: a rank term whose input is an OUTCOME rather than an acceptance — and, before that, a telemetry destination (G263) plus a `downstream_task_completed` caller (G320). |

### §46 Accessibility

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G324 | Screen readers announce field purpose, suggestion count, active suggestion **and selection result** | C | **ACCOUNTING CORRECTION, NOT A VERDICT MOVE.** This cell printed `W` and *"selection result is never announced"* while **this document's own live verdict has been `C` since §9.3**, and §12.4 named the contradiction and deliberately did not edit it (*"a prose table that disagrees with its own document is §16.6's problem, not a verdict move"*). §16.6 does not exist; the disagreement has now stood through three passes, so the table is restated to the verdict the rows already carry. **The headline does not move: C/W/N already counted this row as `C`.** The evidence, re-read on this branch: purpose `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:461#accessibilityLabel={a11yLabel}`; count, a polite live region at `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:303#accessibilityLiveRegion="polite"`; active row `travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:71#accessibilityState={{ selected: !!active }}`; and the selection result at `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:396#AccessibilityInfo.announceForAccessibility`, whose sentence says "Field updated" only when the field really was rewritten. Eleven assertions in `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx` were re-run green on this branch. What is proven is the BRIDGE CALL and the sentence; that VoiceOver spoke it on a handset is `docs/architecture/input-assistance-a11y-device-protocol.md` §4 observation D, **NOT RUN**. |
| G325 | Arrow-key and keyboard navigation on web/desktop | C | `SmartInput.tsx:132-151` — ArrowDown/ArrowUp wrap the active index, Enter selects, Escape clears and blurs. |
| G326 | VoiceOver/TalkBack focus management on mobile | **N** → **C** | `setAccessibilityFocus` no longer "appears nowhere": `travel-buddy-standalone/src/platform/input-assistance/components/a11yFocus.ts:54#AccessibilityInfo.setAccessibilityFocus(handle)`, reached from `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:333#if (restore) moveAccessibilityFocusTo(inputRef.current)`. **I DEPARTED FROM THE ROW'S OWN SKETCH ON ONE HALF AND THE DEPARTURE IS THE ARGUMENT.** The row asked for focus to be moved "on overlay open/close". CLOSE is built: the overlay is a transient surface, and when it unmounts a screen-reader cursor that had walked into the list is on a node that is gone — iOS VoiceOver answers that by jumping to the top of the screen — so the cursor is pulled back to the input. OPEN is deliberately NOT built, because a suggestion list opens on a KEYSTROKE: taking the cursor out of the text field on every character would make the field untypeable with a screen reader on. That is not a smaller build, it is the opposite defect, and the no-steal behaviour is PINNED by a test (*"OPENING the overlay never steals the cursor out of the field"*) precisely so a later pass cannot close this row by breaking typing. The decision is a pure function, `travel-buddy-standalone/src/platform/input-assistance/components/a11yFocus.ts:74#export function shouldRestoreFieldFocus`, so the POLICY is assertable without a screen reader; the third clause — do not drag the cursor back to a field the user LEFT — is asserted too. WHAT IS PROVEN: the bridge call reaches `setAccessibilityFocus` with the handle it was given (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/a11yFocus.component.test.tsx`, unmocked — `findNodeHandle` returns a numeric handle verbatim, so no mock is in the chain), and `SmartInput` calls it on exactly the right transitions (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx`). Seven mutations were applied and each turned the suite red. WHAT IS NOT PROVEN: that VoiceOver or TalkBack honoured the request. No test in this environment can; `docs/architecture/input-assistance-a11y-device-protocol.md` §4 carries the handset procedure and its ledger reads **NOT RUN**. |
| G327 | No suggestion overlay trapped behind the software keyboard | **?** | **VERDICT UNCHANGED, AND THAT IS THE POINT.** The "no mechanism" half of this row is now false and the "needs a device" half is not. MECHANISM: `travel-buddy-standalone/src/platform/input-assistance/components/overlayFit.ts:128#export function overlayFit` caps the card to the band actually visible between the field's bottom edge and the keyboard's top edge, fed by a real `Keyboard` height listener (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:238#Keyboard.addListener('keyboardDidShow'`) and a `measureInWindow` of the field, and applied at `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:534#maxHeight={fit.maxHeight}`. The old behaviour was a literal `maxHeight = 320` at every position on every screen: a field 400 px down an 800-px window with a 300-px keyboard had 92 px of visible room and drew 320. Fourteen assertions in `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlayFit.test.ts` prove the geometry and five mutations turn it red. WHAT THAT IS NOT: an observation. The inputs are fixtures; on a handset they come from `measureInWindow` and `keyboardDidShow`, and whether those report what the module assumes is a device question. **AND THE RESIDUAL IS REAL AND NAMED**: the overlay is an inline sibling of the input, so this layer cannot flip it ABOVE the field; below `MIN_OVERLAY_HEIGHT` (96 px) the fit stops shrinking and the card IS partly occluded, which `overlayFit` reports as `occluded: true` and the test asserts rather than hides. `docs/architecture/input-assistance-a11y-device-protocol.md` §2 is the runnable handset check — one field is live today (`WallHeader`, the only `SmartInput` in the app), four ledger rows, all **NOT RUN**. The row closes when an operator fills them, not before. |
| G328 | Dynamic type and large text support | **?** | **VERDICT UNCHANGED.** Both code-answerable halves the row named are fixed and neither fix is an observation. The height cap now grows with the OS text scale (`travel-buddy-standalone/src/platform/input-assistance/components/overlayFit.ts:97#export function scaledOverlayCap`, bounded at 3x and then clamped by G327's keyboard band, so the user gets fewer rows rather than a card behind the keyboard), and the rows' line budget grows with it too (`travel-buddy-standalone/src/platform/input-assistance/components/overlayFit.ts:166#export function rowLineLimit` — 1 line below 1.3x, 2 below 2x, 3 above — read at `travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:53#const lines = rowLineLimit(PixelRatio.getFontScale())`), so "Đà Nẵng, Vietnam" wraps instead of becoming "Đà Na…". Proven in `overlayFit.test.ts` and, at the component level, by driving `PixelRatio.getFontScale()` to 2 and asserting the overlay's `maxHeight` is 640 and the row's `numberOfLines` is 3 — both of which were literal constants before. A control case asserts the DEFAULT scale is unchanged, because a mechanism that serves large text by regressing the ordinary case has not served anyone. WHAT IS STILL A DEVICE QUESTION, and it is the row's own: whether the layout survives at the OS's largest setting on real hardware, where the scale, the font metrics and the screen-reader-on row height all come from the platform. `docs/architecture/input-assistance-a11y-device-protocol.md` §3 is the procedure; six ledger rows, all **NOT RUN**. |
| G329 | High contrast and non-color-only state indicators | C | **ACCOUNTING CORRECTION, NOT A VERDICT MOVE** — same shape as G324 above, and named by §12.4 for the same reason. The cell printed `W` while this document's live verdict has been `C` since §9.3. **The headline does not move.** Re-read on this branch: the keyboard-active row carries a caret GLYPH as well as its background tint (`travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:90#<View style={styles.activeSlot}>`), the slot keeps its width so arrowing does not reflow the text, and the caret is hidden from assistive tech on purpose because `accessibilityState.selected` already carries the fact. The assertion that earns the verdict is the one that strips colour out of the question entirely — *"strip every colour and the active row is STILL distinguishable"* compares PRESENCE of a mark against its ABSENCE, not one hue against another. Green on this branch. |
| G330 | Reduced-motion support | C ⌀ | There is no animation in the layer at all: no `Animated`, `LayoutAnimation`, `Reanimated` or CSS transition under `platform/input-assistance/`. Nothing to reduce. Vacuous, but satisfied. |
| G331 | Clear loading / error / empty states | C | `SuggestionOverlay.tsx:73-79` (status string covering all four), `:90-97` (spinner + "Finding suggestions…"), the `unavailable` note, and the `emptyState` slot. |
| G332 | Undo or edit path after replacement | C | Replacement writes through the caller's `onChangeText` into an editable `TextInput` (`SmartInput.tsx:118-120`), so the edit path is intact. There is no undo — the prior text is not retained — but the spec's "or" is satisfied. |

**~~No accessibility test exists anywhere in the layer.~~ THIS SENTENCE WAS
FALSE FOR TWO PASSES AND IS RETIRED HERE.** It read *"All 24 test files under
`platform/input-assistance/**/__tests__/` were listed; none references
`accessibilityLabel`, `accessibilityRole` or any a11y assertion."* §12.4 caught
it (*"there are 32, and one of them is named
`suggestionAccessibility.component.test.tsx`"*) and did not edit it. As of this
branch the layer's accessibility coverage is:

| File | What it holds |
| --- | --- |
| `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx` | 27 assertions: the selection-result announcement and its call site (G324), the non-colour active marker under a colour-blind reading (G329), focus restored on close / never stolen on open / never dragged back after a blur (G326), the row line budget and overlay cap at a driven `PixelRatio.getFontScale()` (G328), and the keyboard subscription (G327). |
| `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/a11yFocus.component.test.tsx` | The bridge call itself, unmocked, plus the pure focus POLICY. |
| `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/overlayFit.test.ts` | 14 assertions on the keyboard band, the bottom inset, the `MIN_OVERLAY_HEIGHT` floor, the declared `occluded` residual, and the text-scale growth. |

**None of that is a device result, and the distinction is load-bearing for this
section.** `docs/architecture/input-assistance-a11y-device-protocol.md` is the
handset check and every one of its ledger rows reads **NOT RUN**, because no
physical handset exists in any session that has touched this lane. It inherits
the substitution rule from `docs/map/device-measurement-protocol.md`: component
and unit evidence **must not** be entered in those ledgers in place of a
handset. G327 and G328 stay `?` for exactly that reason.

One more §46 fact worth stating plainly, because it bounds every row above:
**`SuggestionOverlay` has exactly one live consumer.** `SmartInput` is the only
component that renders it and `travel-buddy-standalone/src/features/wall/components/WallHeader.tsx`
is the only screen that renders `SmartInput`. `GlobalPlacePicker` and the
Compass screen consume the gateway HOOK and draw their own lists, so they are
not covered by any of this — which is a §39/§52 migration fact, not an
accessibility one, but a reader of §46 should not infer ten screens' worth of
coverage from these rows.

### §47 Security and Abuse Boundaries

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G333 | Do not expose internal IDs unless required by the client contract | C | `projection.ts:84-90` copies only the whitelist; owner ids, host ids, submitter ids and counts are dropped. The ids that do travel (`entityId`, `destination.route`) are the contract's own (§8/§43). |
| G334 | Rate-limit high-volume prefix enumeration where it can reveal private entity existence | C | `routes/inputAssistance.ts:172` (90/min per user) plus the structural defence: the one enumerable private surface, recipient search, is graph-scoped so prefix typing cannot probe for a stranger's existence at any rate. |
| G335 | Protect recipient/user search from account-enumeration abuse | C | `socialIdentity.ts:56-116` — the candidate pool **is** the viewer's own follows/friends/thread-partners/trip-crew, and any read error returns `null` ⇒ no recipients. The header names this as the security property of the file. |
| G336 | Apply authentication and viewer scope before private entity lookup | C | `routes/inputAssistance.ts:132-134` `requireUser` before anything; the user id used downstream is session-derived, never a body parameter (`:206`, `:327`). |
| G337 | Sanitize pasted URLs and untrusted text before rendering | N | Unchanged and re-verified. `sanitizeQuery` (`gateway.ts:172`) is a PostgREST-filter guard that strips only `(),` (`searchCandidates.ts:125-127#sanitizeQuery`) — not a URL sanitizer. No URL parsing, scheme allowlisting or link sanitization exists in the layer. Untrusted *AI* text is sanitized (G339); untrusted PASTED text is not, because no paste path exists (§24, G154–G162). This is the shape §12.3 named: **vacuously unsatisfiable rather than unbuilt work in this layer** — the requirement constrains how a pasted string must be treated GIVEN a paste, and there is no paste. Building a URL sanitizer now would produce a tested function with no caller, which is the failure mode this pass is under instruction to avoid. WHAT WOULD TURN THIS RED, in order: §24's paste handler (a producer of pasted text), then a scheme allowlist applied to it before any row renders the string, then a test that a `javascript:`/`data:` URL pasted into an assisted field never reaches a suggestion label or a destination route. |
| G338 | AI-assisted paths must not bypass validation, moderation or authorization | C | `aiWriting.ts:164-182` `sanitizeSuggestedText` runs the same private-location + policy scanners user-authored text passes and **drops** a failing variant (`:334`) rather than surfacing it; the flag gate is fail-closed (`:80-90`); publish-time validation is untouched because the suggestion re-enters the ordinary create path. |
| G339 | All action suggestions use the same authorization gate as the target action itself | C | Structural: the gateway only ever *proposes* a `SuggestionAction` (`types.ts:191-198`); nothing in `lib/inputAssistance/` executes one, so `add_to_trip` still goes through the trip endpoint's own auth (`semanticIntent.ts:332-335` states it). |

### §48 Versioning and Compatibility

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G340 | Version the field-policy registry independently from app releases | **C** | **MOVED `W` → `C`; the transition reads in the evidence rather than in the verdict cell.** The cell said `**W** → **C**`, which is TWO verdict tokens where `check:census-integrity` parses one — so the checker counted this row as NEITHER, and the headline that added it back by hand was arithmetic on top of an unreadable tally. Same defect G343 records for itself. **THE CLIENT NOW READS THE AUTHORITY, AND THE LOCAL TABLE IS GONE.** This row's own `TURNS GREEN WHEN` named three conditions and all three now hold, each with a test that names it. **(1) The client fetches and caches.** `installInputPolicySync.ts:90#installInputPolicySync` attaches at the app root and fills `services/policyStore.ts:85#PolicyStore`, which is keyed on account AND on `policyVersion` AND on age. **(2) The local registry is not demoted — it is DELETED.** `INPUT_CONTEXT_REGISTRY`'s 29 hand-maintained descriptors are replaced by ONE conservative policy (`contexts/policyFallback.ts:158#CONSERVATIVE_POLICY`), and `contexts/inputContexts.ts:194#getContextDescriptor` resolves from the store. That is stronger than the criterion asked for: the second source of truth does not survive as a fallback, only a deliberately useless one does. **(3) A policy change reaches a client built before it** — asserted verbatim by `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/policyAuthority.test.ts#A POLICY CHANGE ON THE SERVER REACHES A CLIENT THAT WAS BUILT BEFORE IT`, which withdraws personalization and reclassifies `caption` `public` → `viewer_scoped` with no release and shows the running client stop caching it. **EVERY WAY THIS CAN FAIL GRANTS LESS, NEVER MORE**, and that is the part worth reading. Cold start, expiry, a snapshot belonging to another account, a version the authority has retired, a context it did not send, an unreachable server, a 200 carrying rubbish — all seven land on the conservative policy, which has `mode: 'no_assistance'`, an unreachable `minChars`, `privacyClass: 'private_message'` (so the field is uncacheable) and `offlinePolicy: 'unavailable'`. A served value this build cannot name is narrowed to the strictest member of its union by `contexts/policyFallback.ts:230#sanitizeServedPolicy`, and an unreadable `mode` collapses the WHOLE policy rather than just that member — keeping a stranger's `minChars` while discarding their `mode` is acting on half an instruction. **§32 IS NOW ENFORCED IN THE CONSUMER PATH**, which the union alignment of §29 explicitly did not buy: `hooks/useInputAssistance.ts:445#mayRetain` drops retained rows when the server is unreachable and the field's `offlinePolicy` is `server_required` or `unavailable`, via `contexts/policyFallback.ts:280#offlineSurfaceAllowed`. Until that line existed the field was still read by nothing, however exactly the two registries agreed. **ACCOUNT ISOLATION IS NEW, AND IT CLOSED A SEPARATE GAP.** `services/policyStore.ts:208#setActiveAccount` drops the snapshot on sign-out or switch, and the same path clears `sharedSuggestionCache` — whose `clear()` had no caller anywhere in the app before this. Two people signing in on one device shared one process-global map of suggestion lists keyed by the text that produced them. WHAT IT IS NOT: the fetch is not retried on a schedule, and a failed fetch never relaxes anything — it leaves the store as it was, which for an empty store means every field stays unassisted. |
| G341 | Version the suggestion response schema | **C** | **MOVED `W` → `C` BY THE §48 PASS; the transition now reads in the evidence rather than in the verdict cell.** The cell said `W → **C**`, which is two verdict tokens where `check:census-integrity` can parse one — so this row, `G33`, `G341` and `G343` between them, was counted by a human and invisible to the tool (it reported "3 counted where this tool cannot read" for this census, against 0 before the wave). Re-read at this commit before the cell was rewritten; no verdict is changed by the rewrite. The envelope now carries a schema version that is not the policy version: `artifacts/api-server/src/lib/inputAssistance/compatibility.ts:56#export const SUGGESTION_SCHEMA_VERSION = 1`, attached at `artifacts/api-server/src/routes/inputAssistance.ts:321#schemaVersion: SUGGESTION_SCHEMA_VERSION` (and on the degraded envelope too, so a client can tell "this serve failed" from "this serve speaks a shape I do not know"). **IT IS READ, WHICH IS THE HALF THAT MAKES IT A VERSION RATHER THAN A LABEL** — this section is full of members that are declared and consumed by nothing (G25, G30, G32), and one more would not have been a fix. `travel-buddy-standalone/src/platform/input-assistance/services/suggestResponse.ts:94#export function isSchemaCompatible` decides, and `services/inputAssistance.ts` turns a refusal into `unavailable: true`, i.e. §38's fallback ladder, so an older build degrades to its local zero-state instead of rendering rows out of an envelope it cannot parse. The rule is MAJOR-only and one-directional: a newer server shape is refused, a matching or older one accepted, and an ABSENT version reads as schema 1 — which is every deployment before this branch, and is what keeps a newer client working against an older serve (§48's own backward-compatibility bullet, cutting the other way). Both edges are asserted in `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestResponse.test.ts` and four mutations turn them red. The discipline this rests on — additive changes do NOT bump the major — is stated at the constant on both sides. |
| G342 | Preserve backward compatibility for active mobile versions | C ⌀ | Every field added after Phase 1 is optional and additive (`types.ts:281-303`, `:206-244`), so an older client still parses a newer response. Nothing enforces this — no contract test pins the response shape — so it is a property of how the code happened to grow. |
| G343 | Feature-capability handshake for suggestion types unsupported by older clients | **C** | **MOVED `N` → `C` BY THE §48 PASS; the transition now reads in the evidence rather than in the verdict cell.** The cell said `N → **C**`, which is two verdict tokens where `check:census-integrity` can parse one — so this row, `G33`, `G341` and `G343` between them, was counted by a human and invisible to the tool (it reported "3 counted where this tool cannot read" for this census, against 0 before the wave). Re-read at this commit before the cell was rewritten; no verdict is changed by the rewrite. Both directions exist. REQUEST: `SuggestRequest.client` carries the surface's declaration, built at `travel-buddy-standalone/src/platform/input-assistance/contexts/clientCapabilities.ts:117#export const GLOBAL_SEARCH_CAPABILITIES` and put on the wire by `services/suggestBody.ts`. SERVER: `artifacts/api-server/src/lib/inputAssistance/compatibility.ts:151#export function negotiateSuggestionTypes` and `artifacts/api-server/src/lib/inputAssistance/compatibility.ts:175#export function dropUnresolvableActionRows`, both reached from `artifacts/api-server/src/routes/inputAssistance.ts:253#const clientCaps = parseClientCapabilities(body.client)`. RESPONSE: `capabilities: { schemaVersion, suggestionTypes, withheldForClient }`, because a handshake in one direction is a filter — a client needs to tell "no AI rows came back" from "this FIELD is not allowed them", and only the second is worth changing a UI for. **THE ASSERTION THIS ROW RESTS ON IS THE NEGATIVE ONE.** A capability list is a place where a client tells a server what to do, and the way to get it wrong is to let it WIDEN: `negotiateSuggestionTypes` is an INTERSECTION with the policy as the left operand, and the test named *"a client cannot talk its way into a type the policy forbids"* drives a client declaring `ai_suggestion` at `global_search`, whose §6 policy forbids it, and asserts it gets nothing. §48 is a compatibility mechanism; §6 keeps the authority. **AND IT IS NOT VACUOUS.** The census's own example is the one that now negotiates: the global search bar resolves `open_entity`, `submit_search` and `add_to_trip` and drops `share_entity`, `drop_pin` and `open_compass` on arrival — so it declares the three, derived from `DISPATCHABLE_ACTION_TYPES` itself rather than restated beside it, and the serve stops building the rest for that surface. A client that DOES declare `open_compass` still receives it (asserted), so no producer was quietly deleted in the name of saving work. A request with no `client` block is served byte-for-byte as before (asserted), which is what keeps this additive rather than a flag day. The shared overlay's own declaration is honestly WIDE — `SuggestionList` draws every assistance type — and says so rather than trimming itself to look busy. Twelve assertions in `artifacts/api-server/src/test/inputAssistanceCompatibility.test.ts`, five mutations red. |
| G344 | Allow server-side policy updates without a client release where safe | **C** | **MOVED `W` → `C`; the transition reads in the evidence rather than in the verdict cell**, for the reason G340's row now records — an arrow cell is two verdict tokens and is counted as none. **MOVED ON THIS ROW'S OWN STATED CRITERION, BY THE WORK G340 LANDED.** The cell's `WHAT WOULD TURN THIS RED` named two things — "the G340 endpoint, plus a demonstration that a policy edit with no client build changes a field's behaviour" — and both now exist with a test that names each. **(1) The endpoint is read, not merely served.** `GET /input-assistance/policies` is consumed by `travel-buddy-standalone/src/platform/input-assistance/services/installInputPolicySync.ts:90#installInputPolicySync`, which fills `services/policyStore.ts:85#PolicyStore`; `contexts/inputContexts.ts:194#getContextDescriptor` resolves every field from that store and from nothing else. **(2) The demonstration is executable.** `services/__tests__/policyAuthority.test.ts:261#A POLICY CHANGE ON THE SERVER REACHES A CLIENT THAT WAS BUILT BEFORE IT` withdraws personalization on `caption` and reclassifies it `public` → `viewer_scoped` with no release, and asserts the *consequence* rather than the stored field: `viewer_scoped` is absent from `services/suggestionCache.ts:86#CACHEABLE_PRIVACY_CLASSES`, so that field's suggestions stop entering the process-global cache on a binary that shipped before the edit. **THE ROW'S OLD SENTENCE IS WITHDRAWN AS NOW FALSE.** It read "with no policy endpoint, a server-side registry edit reaches a shipped client on exactly zero members", and argued that pinning a member in the parity test "is the opposite of shipping it". Both were exactly true of the client mirror; §30.1 deleted the mirror, so the premise is gone rather than outgrown. **"WHERE SAFE" IS THE LOAD-BEARING CLAUSE, AND IT IS ENFORCED RATHER THAN ASSUMED.** A served policy is narrowed before it is believed: a member this build cannot name is collapsed to the strictest member of its union, a permission grants only on a literal `true`, and an unreadable `mode` collapses the WHOLE policy instead of that member alone (`contexts/policyFallback.ts:230#sanitizeServedPolicy`). So a server-side edit can TIGHTEN a shipped client with no release, and cannot loosen it past what that build already knows how to refuse — which is the precise asymmetry the row's "where safe" asks for. **WHAT THIS DOES NOT BUY**, and it is G340's limit rather than a new one (§30.7): no request has crossed a real network from this environment, so what is proven is the contract and every failure branch, not a deployed handshake. `minChars` and `offlinePolicy` remain served-and-sanitised rather than parity-pinned — §29 argues that is correct, and this row no longer reads it as debt. |
| G345 | Never change canonical entity semantics through ranking-only configuration | C | Structurally impossible: ranking lives entirely in `confidence` and `TYPE_RANK` (`projection.ts:316-350`) and cannot touch `entityId`/`entityType`; the two boosts are clamped below the exact-match band (`personalization.ts:79`, `liveSuggestions.ts:86`) and `BOOSTABLE_TYPES`/`SURFACEABLE_GEO_TYPES` (`personalization.ts:82`, `:95`) bound what memory may lift — both mutation-proven in `test/inputAssistanceInvariants.test.ts`. |

### §49 Testing and Certification Matrix

Scored as *certification* requirements: does a test family exist that certifies
this area? (The underlying behaviours are scored in their own sections.)

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G346 | Correctness — exact / prefix / typo / alias / transliteration / ambiguous entity / duplicate suppression | C | `test/inputAssistanceGeoCore.test.ts` (14), `…GlobalSearch` (8), `…Creation` (33), client `geographic/__tests__/geoNormalization.test.ts`. Transliteration is thin because the feature is (G61). |
| G347 | Race safety — rapid typing / cancellation / out-of-order / stale cache | C | `services/__tests__/raceAndCache.test.ts` over the shared `raceGuard`/`SuggestionCache`, plus the wiring in `useInputAssistance.ts:181-182#const scheduler = schedulerRef.current;`. |
| G348 | Routing — every suggestion opens the right entity/action; missing destination handled | C | `projection.ts:398-414` + the "no dead rows net" assertion in `test/inputAssistanceGlobalSearch.test.ts` and the §8 projection contract test in `…Gateway`. |
| G349 | Privacy — blocked suppression / private Trip·Event exclusion / private-metadata exclusion / precise-location leakage | C | `test/inputAssistanceCertification.test.ts:242-368` — the adversarial coordinate deep-scan and the gateway-level private-event/private-trip cases, both mutation-verified per the certification's own gap table. |
| G350 | Offline — static dictionary / cache / no fake live labels / raw-query fallback | **C** | *Four of four, 2026-09-21. The two arms this cell called "untestable because they do not exist" now exist and are tested.* STATIC DICTIONARY: `travel-buddy-standalone/src/platform/input-assistance/data/countries.ts:53`, `travel-buddy-standalone/src/platform/input-assistance/data/languages.ts:32`, `travel-buddy-standalone/src/platform/input-assistance/data/interests.ts:21` (G197), served at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:142`. CACHE: unchanged and already mutation-proofed (`raceAndCache.test.ts`), now with the compact city index behind it (G198) and a device-local store under that (G199). NO FAKE LIVE LABELS: unchanged (`freshnessDisplay.test.ts`, `test/inputAssistanceLiveIntelligence.test.ts`), and strengthened — a local row never carries `freshness` and a stored row carrying one is refused on restore. RAW-QUERY FALLBACK: `travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:311#function rawQueryRow` mirrors the server's own `buildQueryCompletion` field for field, including its `source: 'local'`, and is offered LAST and only to a field the authority licenses `completion` for — `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:288#offline with nothing matching, a search field still offers the RAW QUERY`, `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:297#the raw-query rung obeys allowedSuggestionTypes — a PICKER gets none`, `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:304#the raw-query rung is LAST`, and end to end at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:249#an offline SEARCH field with no match still offers the raw query`. WHAT THE `C` DOES NOT CLAIM: the raw-query rung reaches exactly one licensed context today (`global_search` is the only one of the offline-licensed six whose `allowedSuggestionTypes` includes `completion`), so "offline raw-query fallback" is true of the field that needs it and vacuous elsewhere by the authority's own declaration. |
| G351 | Accessibility — keyboard / screen reader / focus / dynamic type / reduced motion | W | **Table reconciled 2026-09-21 — this cell was stale, not this verdict.** §12.1 moved this row `N → W` on a Step-0 disproof: *"zero accessibility tests exist in the layer"* was already false, `components/__tests__/suggestionAccessibility.component.test.tsx` being eleven passing assertions. The §4 cell kept the old sentence. It is now **two of five** dimensions: the SCREEN-READER one (that file) and the KEYBOARD one, which had no test of any kind — a search for `ArrowDown` across the layer's test files returned nothing — and is now `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionKeyboardNav.component.test.tsx:166#ArrowDown WRAPS at the end` and `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionKeyboardNav.component.test.tsx:178#Enter selects the ACTIVE row`, mutation-proven three ways (remove the wrap, remove the Enter branch, remove the Escape branch). **It stays `W`.** FOCUS MANAGEMENT has no implementation to certify (G326: no `AccessibilityInfo.setAccessibilityFocus` anywhere in the layer); DYNAMIC TYPE and REDUCED MOTION have neither implementation nor test, and both are partly device questions. WHAT WOULD TURN THIS RED: focus moved and asserted on overlay open/close, a text-scale assertion that the overlay's height budget and row heights survive the largest accessibility text size, and a reduced-motion assertion — three builds, not three tests. One harness fact is recorded in the new file rather than worked around: RNTL 14.0.1's `fireEvent(input, 'keyPress', …)` does not reach a TextInput's `onKeyPress` here and fails SILENTLY, so the assertions would have been asserting that nothing happened. |
| G352 | Failure — provider timeout / API error / empty result / partial degradation | C | `test/inputAssistanceCertification.test.ts:371-438`: partial degradation `:372-390`, total data-layer failure → empty 200 `:392-411`, empty result `:429-436`. Provider timeout is untestable because there is no provider (G222). **Note the documented exception**: `:413-427` asserts that an unreadable `profiles` returns **503 `degraded_unavailable`, not a 200** — the ban gate outranks the never-error rule. The certification's flat claim "(never a 500 mid-keystroke)" is now qualified by a deliberate non-200. |
| G353 | AI — no silent insertion / no canonical-fact invention / correct opt-in and provenance | C | `test/inputAssistanceCompassAI.test.ts` (15) — opt-in mutation-proofed OFF, `source:'ai'` provenance, `replace_text` only, last-place ordering, coarse context, `sanitizeSuggestedText`. |
| G354 | Performance — P50/P95 latency / cold start / render cost / large index behaviour | **?** | Unchanged as a verdict; the blocker narrows from "no harness exists" to "no run exists". `artifacts/api-server/src/scripts/measureInputAssistanceLatency.ts` is a runnable, read-only harness for three of the four dimensions, with the protocol and the ledger in `docs/architecture/input-intelligence-performance-protocol.md`. It reports the round trip and the serve's own `serverMs` SEPARATELY, keeps cold start on its own line rather than averaging it into a P50, probes large-index behaviour by running the same corpus at both ends of selectivity with result counts beside the times, REFUSES to print a percentile below 60 successful samples, and paces itself at 70 req/min under the route's own 90/min ceiling rather than asking for the limit to be raised. **Render cost is refused, not approximated**: it is overlay frame timing on real hardware and belongs with the device rows. EVERY LEDGER ROW READS NOT RUN. No deployment and no handset were reachable from the session that wrote the harness, which is a failed prerequisite and not a result — the same rule `docs/map/device-measurement-protocol.md` states for its own ledger. A harness is not a number. WHAT WOULD SETTLE IT: an operator with deployment access running §2–§3 of the protocol, and one with handsets running §4. |
| G355 | Telemetry — no prohibited raw private-text capture; **action/result linkage works** | W | The prohibition half is certified and mutation-proven (`test/inputAssistanceCertification.test.ts:445-478`; client `services/__tests__/inputTelemetry.test.ts`), and now also for the seven new arms. The **linkage** half is still not built: `requestId` is generated per request (`routes/inputAssistance.ts:191`) and no event carries it back, so an impression still cannot be joined to the selection that followed it, and `action_completed` / `downstream_task_completed` still have no callers (G319/G320). WHAT WOULD TURN THIS RED: putting the response's `requestId` into the client's telemetry field and emitting it on every event — which needs `routes/inputAssistance.ts` (not this lane's file) to keep returning it, the client hook to thread it, and a sink to join them in (G263). |

### §50 Required Audit Before Adoption

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G356 | Inventory every current text field and classify it | C | **This row's evidence was stale, not its subject.** It read "three source files cite 'the client audit's §50 field table' as an existing artifact and it is not in the repository"; the table was written in Phase 9 and this census was not re-read against it. `travel-buddy-standalone/src/platform/input-assistance/contexts/fieldInventory.ts:102#export const FIELD_INVENTORY` records all 24 registered fieldIds in registration order, and the three citing files (`social/socialFields.ts:25`, `search/searchFields.ts:19`, `creation/creationFields.ts:27`) now point at something real. It is a RATCHET, not a document: `test/inputAssistanceFieldInventory.test.ts` parses the five registrars out of the source and asserts the inventory and the registrars name the same SET, that no fieldId is listed twice, and that the wall pill's inline registration really is in the component the inventory names. Registering a 25th field without inventorying it goes red. Verified this pass: 14 of 14 assertions pass at `origin/main`. |
| G357 | Record, per field: screen/route, component file, fieldId, InputContext, current implementation, desired mode, entity types, provider/API, zero-state, offline, privacy class, validation, bugs, migration status | C | **Also stale evidence** ("No such record exists in any form"). All fifteen attributes resolve for every field, and the record is deliberately NOT a copy: nine attributes are stored per field and the six the context registry owns — desired mode, entity types, assistance types, offline policy, privacy class, zero-state — are merged in at read time by `fieldInventory.ts:444#export function fieldInventoryRow`, so a §50 row CANNOT disagree with the contract, which is the second-source-of-truth rot that `inputPolicyContractParity` exists to catch. `test/inputAssistanceFieldInventory.test.ts` asserts the merge is complete for every row, that every `componentFile` resolves on disk, that the context each registrar declares is the context the inventory records, and — for `migrationStatus` — that every `mounted` field is referenced OUTSIDE the SDK and every `registered_unmounted` one is not, with a vacuity guard proving the scan can find a reference at all. The finding the table makes visible: of 24 registered fieldIds, 8 are mounted on a screen and 16 are a policy nobody can type into. |
| G358 | Do not assume a field is migrated because it renders SmartInput; verify routing, source, policy and outcome end-to-end | C | This one is genuinely built, and as a **ratchet**: `services/__tests__/selectionWriterCoverage.test.ts` scans the real source for gateway consumers outside the SDK and requires each to reference a recorder or carry a named exemption with its reason. Its header describes exactly the failure this bullet warns about — `GlobalPlacePicker` consumed the gateway, rendered correctly, and recorded nothing. |

### §52 Feature-Team Adoption Rule

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G359 | Do not build a new autocomplete / predictive-text / recents / typeahead / dropdown / AI-writing helper / input resolver inside a feature until the platform has been evaluated | W | Unchanged, re-verified at this commit. Four pre-existing engines remain unmigrated and live (G6) *(corrected 2026-09-27, measured: four remain unmigrated, but only three are live and ungated — `useGooglePlacesAutocomplete` and `usePlaceSearch` under `GlobalPlacePicker`, and `MentionInput` on six surfaces. The fourth, `useSearchSuggestions`, has run only as the gated fallback at `travel-buddy-standalone/src/hooks/useGlobalSearchSuggestions.ts:158#const legacyEnabled` since 1fe72289b (2026-09-15), as G6 records)* and the one **new** duplicate inside the platform is still there: `compass/compassPrompt.ts` re-implements the Compass starter set client-side under the same name as the server's `buildCompassStarters` (`projection.ts:265`), and `app/(tabs)/ai.tsx:455` calls the client one. *(Corrected 2026-09-27, verdict unmoved: true when first written on 2026-09-09; false since e0d858f28 on 2026-09-20 (census-compass CG-01), and already false when 2c95647f1 re-verified it on 2026-09-21. The duplicate went with it: the client module keeps no starter list and no builder, only an adapter over the server's rows, `travel-buddy-standalone/src/platform/input-assistance/compass/compassPrompt.ts:33#export function startersFromSuggestions`. The screen feeds `CompassStarters` from the gateway at `travel-buddy-standalone/app/(tabs)/ai.tsx:523#starters={startersFromSuggestions(starterAssist.suggestions)}`, and its line 399 is now a closing bracket. The server's builder is at `artifacts/api-server/src/lib/inputAssistance/projection.ts:360#export function buildCompassStarters(`. The W never rested on the duplicate alone; the unmigrated engines G6 names and the missing ratchet both still hold.)* **Still no ratchet**, and that is what this row is really about — the rule is a prohibition, and a prohibition with no detector is a convention. WHAT WOULD TURN THIS RED: a check in `artifacts/api-server/src/scripts/` (or the client's `scripts/`) that fails when a file outside `platform/input-assistance/` declares a debounce-plus-abort suggestion loop or a second implementation of a platform export's name, with the four known engines carried as named, reasoned exemptions — the shape `services/__tests__/selectionWriterCoverage.test.ts` already uses for G358. The four engines live in `travel-buddy-standalone/src/hooks/` and `src/components/MentionInput.tsx`, and the ratchet's home is the integration owner's directory; neither is this lane's file set. |
| G360 | New fields are added by registering a policy and consuming shared primitives | C | `contexts/fieldRegistry.ts:26-33` `registerField`, with five idempotent registrars (`geoFields.ts:64`, `socialFields.ts:61`, `searchFields.ts:42`, `creationFields.ts:57`, `compassFields.ts:63-66`) and one screen-level registration (`WallHeader.tsx:32`). Overrides are explicit and auditable (`socialFields.ts:44-48`). |

### §53–§56 Worked Examples (end-to-end)

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G361 | §53 Trip Destination: 0-char defaults → local prefix cache → server canonical resolver → choose → store city_id+country+timezone → prefetch → next fields inherit | W | **Five of seven now, up from four, and one of the two named blockers is gone.** 0-char defaults (`geoResolver.ts:180-257`), the canonical resolver (`:120-145`), the stored binding (`:70-81`) and the field wiring (`components/selectors/GlobalPlacePicker.tsx` → `app/trip/new.tsx`) were already there. The **local prefix cache** this row said did not exist now does: `suggestionCache.ts:194#longestPrefix` consulted at `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:284#localTier` (G204/G214), so step 2 of the worked example is real. Two steps remain: **prefetch does not exist** (G209 — and §17's dependency graph is what blocks it, not the fetch), and "next fields inherit Bangkok context" is still only the exact-`cityId` reorder of G107, not the venue→city→country→coords→timezone cascade §17's own example names (G109). WHAT WOULD TURN THIS RED: those two, in that order. |
| G362 | §54 Telegraph Message: type "meet at" → action candidates (share meeting point / Trip stop / current Place) → eligibility → tap → structured entity share inserted | N | Unchanged, and the dependency is now stated precisely enough that it need not be re-derived. The context has a policy (`policyRegistry.ts:268-275`) and **no registered field**; `share_entity` has **no producer** (G303); and no Telegraph COMPOSER imports the platform — `app/telegraph/new.tsx` is the recipient picker (`hooks/useTelegraphRecipients.ts`), which is §14/§54's other half and the only half that is wired. The two halves block each other in one direction only: a producer with no mounted field is an unreachable row (see G303), but a mounted field with no producer degrades to the ordinary entity assist and is harmless. WHAT WOULD TURN THIS RED, in order: (1) register `telegraph_message` on the composer screen and render `SuggestionOverlay` under it; (2) a `share_entity` producer that resolves its candidates from rows the privacy gate already returned; (3) eligibility — the one genuinely new question, because a Place the SENDER may see is not necessarily one the RECIPIENT may; (4) a test that tapping the row inserts a structured reference and not a styled string (§26). |
| G363 | §55 Hidden Gem Creation: name/location → entity + duplicate search → existing candidates → sensitive-location policy → exact/approximate/pin → confirm → canonical reference | C | Wired end-to-end: `app/gems/submit.tsx:236-238` registers `hidden_gem_name` through `hooks/useCreationAssistance.ts` and renders `CreationAssist` at `app/gems/submit.tsx:309#CreationAssist`; the backend chain is `duplicateDetection.ts:241-370` → `creation.ts:245-283` (constraint filter) → `projectDuplicate:191-215` (`resolve_existing`), with the sensitive-location rule at `searchCandidates.ts:1551#sensitivity_level,` and the pin fallback at `validationSuite.ts:305-315`. |
| G364 | §56 Compass Prompt: type "where should" → suggested prompts → current surface + Trip context attached as structured refs → submit → Compass receives intent + permitted entities | C | `travel-buddy-standalone/app/(tabs)/ai.tsx:100#const promptAssist = useAiWritingAssist({`, `:522-534#<CompassStarters` wires `compass_prompt` through `useAiWritingAssist` and renders `CompassStarters` + `AiWritingAssist` (corrected 2026-09-27, verdict unmoved: 60 and 398–410 until e0d858f28 moved them); the structured refs are attached at `projection.ts:290-310` and `semanticIntent.ts:290-327` (`open_compass` carrying the parse). |

### §57 Product Success Metrics

*(Restated 2026-09-21. This paragraph read "None of the nine is instrumented.
There is no metric emitter, no analytics transport (G306), and no store any of
these could be computed from." All three clauses have been answered, and the
answer is not "the metrics are now known".)*

**Five of the nine are defined, computable and reachable; four are refused.**
The events have call sites (§44), the transport is attached (§3 fact 5), the
store is migration 2950, and the computation is
`artifacts/api-server/src/lib/inputAssistance/metrics.ts:249#export function computeInputSuccessMetrics`,
asserted to exact values over hand-built rows in
`src/test/inputAssistanceMetrics.test.ts` (31 tests, seven mutations applied and
watched go red). `pnpm --filter @workspace/api-server run report:input-metrics`
is the reader.

**The four with no producer are refused rather than estimated**, each carrying a
blocker string naming what is missing — G368, G370, G373 and G371. A rate over
an event nothing emits is not a zero; it is a number that looks green forever,
and the module's tests assert the refusals so that a later "complete the
dashboard" edit cannot quietly turn them into zeroes.

**No §57 number exists.** Migration 2950 is unapplied on production and on
portava-ci, so the table does not exist and a run today exits with the PostgREST
error rather than printing nine nulls that could be mistaken for a measurement.
That is what the `☠prod` on these rows means, and it is the whole of what
separates them from being real.

| id | Requirement | V | Evidence / divergence |
| --- | --- | --- | --- |
| G365 | Time to valid selection | W | Defined and computed: `metrics.ts:249#export function computeInputSuccessMetrics` builds EPISODES — the run of events for one (`session_id`, `field_id`) pair starting at an `input_opened` — and reports the P50/P95 of open → FIRST `suggestion_selected` across them. The correlator this row said did not exist now does: `telemetryBatcher.ts#newTelemetrySessionId` mints a per-app-run pseudonymous token, the batch carries it and migration 2950 stores it per row. It is not derived from and not resolvable to an account. Asserted to exact values in `src/test/inputAssistanceMetrics.test.ts`, including the two ways this metric goes quietly wrong: an episode that never resolved contributes NOTHING rather than a zero (otherwise the headline falls as the product gets worse), and a backwards clock is dropped rather than recorded as a negative duration. MUTATIONS: keying episodes on `session_id` alone, and dropping the per-(session,field) sort, each turn a test RED. ☠prod: migration 2950 unapplied, so no episode has ever been stored. **W, NOT C — and the reason is this document's own §12.2.** The integration owner declined a `C ☠prod` for G292 on exactly this migration, writing that "a grader who reads `C` as 'works' should read it as `W`." A §57 row asks for a NUMBER, and no number exists or can: 2950 is applied to no database, so `report:input-metrics` exits with the PostgREST error rather than printing anything. What moved is that the metric is now DEFINED, computed and reachable instead of absent — which is the distance from N to W, not from N to C. WHAT WOULD TURN THIS RED: applying migration 2950 and reporting the number. ☠prod. |
| G366 | Valid entity resolution rate | W | Entity-RESOLVING selections over impressions. The denominator is `suggestion_rendered` (G311), which is never emitted for an empty list, so it cannot be inflated by lists nobody could choose from. The numerator counts only `entity`, `personalized`, `recent`, `structured_value` and `disambiguation`: a `completion` puts text in the field, an `action` opens something else, and counting either is how a resolution rate stops meaning resolution — asserted directly in `src/test/inputAssistanceMetrics.test.ts`, where widening that set to include `completion`/`action` turns a 0 into a perfect 1.0 and the test RED. No impressions reports null, not zero percent. ☠prod: migration 2950 unapplied. **W, NOT C — and the reason is this document's own §12.2.** The integration owner declined a `C ☠prod` for G292 on exactly this migration, writing that "a grader who reads `C` as 'works' should read it as `W`." A §57 row asks for a NUMBER, and no number exists or can: 2950 is applied to no database, so `report:input-metrics` exits with the PostgREST error rather than printing anything. What moved is that the metric is now DEFINED, computed and reachable instead of absent — which is the distance from N to W, not from N to C. WHAT WOULD TURN THIS RED: applying migration 2950 and reporting the number. ☠prod. |
| G367 | Manual fallback rate | W | Manual-ending episodes over episodes that ended either way, computed in `metrics.ts`. Two guards carry the meaning and both are mutation-proven: an episode where assistance was never SHOWN is outside the denominator (or the rate becomes a function of how often the backend returns nothing), and a `raw_search_submitted` with `viaSuggestion: true` is not a fallback (or the user TAKING a "search for …" row counts as having fallen back from assistance). An episode that kept text and then came back and chose counts as resolved — the field ended resolved, which is the outcome §57 asks about. ☠prod: migration 2950 unapplied. **W, NOT C — and the reason is this document's own §12.2.** The integration owner declined a `C ☠prod` for G292 on exactly this migration, writing that "a grader who reads `C` as 'works' should read it as `W`." A §57 row asks for a NUMBER, and no number exists or can: 2950 is applied to no database, so `report:input-metrics` exits with the PostgREST error rather than printing anything. What moved is that the metric is now DEFINED, computed and reachable instead of absent — which is the distance from N to W, not from N to C. WHAT WOULD TURN THIS RED: applying migration 2950 and reporting the number. ☠prod. |
| G368 | Wrong-selection reversal rate | **N** | Unchanged, and now refused EXPLICITLY rather than silently: `metrics.ts` returns `{ value: null, blocked: … }` for this metric and `src/test/inputAssistanceMetrics.test.ts` asserts the refusal, so a later edit cannot report 0 for a reversal rate nothing can observe. No event records that a resolved field was later un-resolved. WHAT WOULD TURN THIS RED: a fifteenth name in `INPUT_TELEMETRY_EVENT_NAMES` with a real call site in `SmartInput` (the field's value moving away from an accepted `replacementText`), AND a follow-on migration widening 2950's `iate_event_name_known` CHECK — which enumerates the fourteen names, so an unlisted one fails the whole insert batch at the database. The migration is the blocker this lane cannot clear: 2950 is itself unapplied, and the owner holds migrations. |
| G369 | Duplicate creation prevented | W | The acceptance is now RECORDED rather than inferred. §55's duplicate rows are projected as `disambiguation` carrying a `resolve_existing` structured value (`lib/inputAssistance/creation.ts:212#export function projectDuplicate`), and §19's ordinary ambiguity rows are `disambiguation` too — from the event alone the two were indistinguishable, so "duplicates prevented" could only have been GUESSED at from the context the event happened in, which is a different claim. `services/inputTelemetry.ts:248#export function emitDisambiguationSelected` now carries one bool, `resolvedExisting`, read off the pressed suggestion; the ingest allow-list admits it as a `bool` and coerces nothing, so a client sending the STRING "true" is dropped rather than counted as a prevented duplicate. `metrics.ts` counts it. Proven at the press in `components/__tests__/inputTelemetryFunnel.component.test.tsx` (both polarities, and no label rides along) and at the rebuild in `test/inputAssistanceCertification.test.ts`. MUTATIONS: forcing the flag false, and removing `resolvedExisting` from `TELEMETRY_EVENT_PROPS`, each turn a test RED. It is a COUNT, not a rate: the duplicates a user never saw are unobservable, so there is no honest denominator. ☠prod: migration 2950 unapplied. **W, NOT C — and the reason is this document's own §12.2.** The integration owner declined a `C ☠prod` for G292 on exactly this migration, writing that "a grader who reads `C` as 'works' should read it as `W`." A §57 row asks for a NUMBER, and no number exists or can: 2950 is applied to no database, so `report:input-metrics` exits with the PostgREST error rather than printing anything. What moved is that the metric is now DEFINED, computed and reachable instead of absent — which is the distance from N to W, not from N to C. WHAT WOULD TURN THIS RED: applying migration 2950 and reporting the number. ☠prod. |
| G370 | Downstream task completion | **N** | Unchanged, and refused explicitly in `metrics.ts` with a blocker naming the three screens (`app/trip/new.tsx`, `app/events/create/index.tsx`, `app/telegraph/new.tsx`), asserted in `src/test/inputAssistanceMetrics.test.ts`. A rate over an event nothing emits would be green forever. See G320 for the two things it needs — the screen call sites AND the D4 consent gate the other thirteen events do not need. |
| G371 | Privacy incident count must remain zero (explicit certification metric) | **?** | Unchanged, deliberately, and the blocker is now structural rather than circumstantial. The construction-side guarantees are strong and tested (G183–G191), and this pass added three more (the wire copies six fields by name, the ingest rebuilds from an allow-list, migration 2950 RAISEs if an account id is ever added). NONE OF THAT IS THE METRIC. Whether zero privacy incidents have occurred in production is a fact about production traffic, and the §44 serve log is deliberately INCAPABLE of answering it: it stores no account id, so "an incident happened to someone" is not a fact it could hold. `metrics.ts` refuses this metric with that reason rather than reporting 0, and `src/test/inputAssistanceMetrics.test.ts` asserts the refusal names the privacy property — so a future reader who "fixes" it by adding a `user_id` would be breaking 2950's own postcondition. WHAT WOULD SETTLE IT: production security/audit logs, read by someone with access to them. Nothing in this tree can, and no assertion that there have been zero incidents may be entered here. |
| G372 | P95 suggestion latency | W | This row's stated evidence — "No latency instrumentation anywhere; the response carries no server timing" — was already stale when written against this tree, and the chain is now complete end to end. The serve measures ITSELF (`routes/inputAssistance.ts:217-224`), `serverMs` travels on the response envelope, `services/suggestResponse.ts` parses it and OMITS it rather than zeroing it when a deployment does not send one, `useInputAssistance.ts:370#serverMs: res.serverMs` emits it beside the round trip the device saw, and the ingest allow-list admits both as ints. `metrics.ts` reports P50/P95 for each SEPARATELY — the difference between them is the network and neither side can measure that alone — using NEAREST-RANK, so a reported P95 is a latency the system actually produced rather than an interpolation between two it did not. MUTATIONS: switching to interpolation, and coercing an absent `serverMs` to 0, each turn a test RED. ☠prod: migration 2950 unapplied, so no latency has been recorded. See also G354: a runnable harness for measuring this against a deployment now exists and has NOT been run. **W, NOT C — and the reason is this document's own §12.2.** The integration owner declined a `C ☠prod` for G292 on exactly this migration, writing that "a grader who reads `C` as 'works' should read it as `W`." A §57 row asks for a NUMBER, and no number exists or can: 2950 is applied to no database, so `report:input-metrics` exits with the PostgREST error rather than printing anything. What moved is that the metric is now DEFINED, computed and reachable instead of absent — which is the distance from N to W, not from N to C. WHAT WOULD TURN THIS RED: applying migration 2950 and reporting the number. ☠prod. |
| G373 | Offline completion rate | **N** | *Two of this cell's three conditions are now met, and the row does NOT move on two of three (§33.3).* **(1) The offline BEHAVIOUR exists** — G197/G198/G199 shipped it 2026-09-21. **(2) THE DEGRADED FLAG EXISTS.** The `unavailable` arm, which was the only arm of the request that emitted nothing at all, now emits `suggestion_request_completed` with `{ count, degraded: true }` (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:503#degraded: true`), proven in six cases at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.degradedTelemetry.component.test.tsx` — including that a `server_required` field degrades with `count: 0`, that a TRANSIENT error is NOT a degraded serve, that the props are exactly `count` and `degraded`, that none of 2950's thirteen refused key names appears, and that the typed text appears nowhere in the payload. No new event name and so no migration: `suggestion_request_completed` is already in `iate_event_name_known`, and the reserved 2963–2969 band was checked and is not needed. **(3) THE PROP-ALLOW-LIST ENTRY DOES NOT EXIST, and that is why this stays `N`.** `artifacts/api-server/src/lib/inputAssistance/telemetry.ts:181#suggestion_request_completed` reads `{ count: 'int', serverMs: 'int', clientMs: 'int' }`; the ingest REBUILDS every event from that list, so `degraded` is dropped on the way in and the stored row cannot be told from an online serve. `metrics.ts` is still correct to refuse the metric. The event deliberately carries NO `clientMs` for the same reason — with the flag dropped, a degraded round trip would land in G372's P95 as if it were a successful serve and pull the quantile toward failures that never touched a network. WHAT WOULD TURN THIS RED: `degraded: 'bool'` in that allow-list, plus a reader in `metrics.ts`. Both are outside the lane that built the producer. WHAT IT STILL WOULD NOT BUY: with no persistent telemetry buffer (deliberately not built — §33.4), an offline session that ENDS offline contributes nothing, so the measurable population is the reachable-network degradations plus the outages an app run outlives. |

---

## 5. Where the gaps actually are

Split the denominator by whether a section was inside the ten migration phases
§51 names, or outside them:

> **SUPERSEDED — both tables in this section were computed against the ORIGINAL
> `230 / 69 / 70 / 4` headline and have not been recomputed since.** Three passes
> (§8, §9, §11) have moved 32 rows between buckets. The SHAPE this section
> describes still holds — it is the reason §11 chose the sections it did — but no
> individual cell below should be quoted as current. WHAT WOULD TURN THIS RED:
> re-deriving all 373 row→section attributions and recounting. That is a
> mechanical job; this pass did not do it rather than half-do it.

| Slice | Denominator | C | W | N | ? | CONSTRUCTED | CORRECT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Sections **a §51 phase scoped** (§1–§23, §26, §27, §29, §31, §33, §35, §37–§43, §47, §49, §52–§56) | 280 | 200 | 54 | 25 | 1 | **90.7 %** | **71.4 %** |
| Sections **no phase ever scoped** (§24 Paste, §25 Voice, §28 Preview anatomy, §30 Precedence, §32 Offline, §34 Local-vs-server, §36 Anti-spam, §44 Telemetry, §45 Learning, §46 Accessibility, §48 Versioning, §50 Audit, §57 Metrics) | 93 | 30 | 15 | 45 | 3 | **48.4 %** | **32.3 %** |

That is the shape of this programme in one table. Where §51 drew a phase, the
work is unusually good — mutation-proven invariants, fail-closed gates,
structural impossibilities rather than checks. Where §51 drew no phase, the
section is largely absent, and **§51 never drew a phase for Paste, Voice, Offline,
Telemetry, Learning, Accessibility, Versioning or the §50 audit.** The plan the
tree followed was the plan in the spec; the plan omitted a quarter of the spec.

Per-section detail:

| § | Reqs | C | W | N | ? |
| --- | --- | --- | --- | --- | --- |
| §1 | 5 | 4 | 1 | 0 | 0 |
| §2 | 10 | 7 | 3 | 0 | 0 |
| §3 | 1 | 0 | 1 | 0 | 0 |
| §4 | 1 | 1 | 0 | 0 | 0 |
| §5 | 2 | 1 | 1 | 0 | 0 |
| §6 | 22 | 17 | 1 | 4 | 0 |
| §7 | 10 | 9 | 0 | 1 | 0 |
| §8 | 1 | 1 | 0 | 0 | 0 |
| §9 | 2 | 1 | 1 | 0 | 0 |
| §10 | 10 | 6 | 3 | 1 | 0 |
| §11 | 9 | 6 | 3 | 0 | 0 |
| §12 | 7 | 6 | 1 | 0 | 0 |
| §13 | 4 | 3 | 1 | 0 | 0 |
| §14 | 6 | 2 | 3 | 1 | 0 |
| §15 | 16 | 8 | 4 | 4 | 0 |
| §16 | 2 | 1 | 1 | 0 | 0 |
| §17 | 2 | 1 | 1 | 0 | 0 |
| §18 | 6 | 4 | 2 | 0 | 0 |
| §19 | 5 | 5 | 0 | 0 | 0 |
| §20 | 10 | 5 | 3 | 2 | 0 |
| §21 | 6 | 2 | 2 | 2 | 0 |
| §22 | 9 | 7 | 0 | 2 | 0 |
| §23 | 7 | 5 | 1 | 1 | 0 |
| §24 | 9 | 0 | 0 | 9 | 0 |
| §25 | 1 | 0 | 0 | 1 | 0 |
| §26 | 2 | 2 | 0 | 0 | 0 |
| §27 | 8 | 6 | 2 | 0 | 0 |
| §28 | 9 | 4 | 1 | 4 | 0 |
| §29 | 9 | 8 | 1 | 0 | 0 |
| §30 | 2 | 1 | 0 | 1 | 0 |
| §31 | 3 | 3 | 0 | 0 | 0 |
| §32 | 7 | 2 | 2 | 3 | 0 |
| §33 | 8 | 4 | 3 | 1 | 0 |
| §34 | 13 | 7 | 4 | 2 | 0 |
| §35 | 6 | 3 | 2 | 1 | 0 |
| §36 | 7 | 3 | 1 | 3 | 0 |
| §37 | 3 | 2 | 1 | 0 | 0 |
| §38 | 2 | 1 | 1 | 0 | 0 |
| §39 | 28 | 25 | 3 | 0 | 0 |
| §40 | 22 | 18 | 3 | 1 | 0 |
| §41 | 3 | 3 | 0 | 0 | 0 |
| §42 | 1 | 1 | 0 | 0 | 0 |
| §43 | 9 | 7 | 1 | 1 | 0 |
| §44 | 16 | 6 | 1 | 9 | 0 |
| §45 | 2 | 0 | 1 | 1 | 0 |
| §46 | 9 | 4 | 2 | 1 | 2 |
| §47 | 7 | 6 | 0 | 1 | 0 |
| §48 | 6 | 2 | 3 | 1 | 0 |
| §49 | 10 | 6 | 2 | 1 | 1 |
| §50 | 3 | 1 | 0 | 2 | 0 |
| §52 | 2 | 1 | 1 | 0 | 0 |
| §53-56 | 4 | 2 | 1 | 1 | 0 |
| §57 | 9 | 0 | 0 | 8 | 1 |

---

## 6. What could not be verified, and why

Only **four** requirements are CANNOT-VERIFY. None is folded into either side.

| id | Requirement | Why the tree cannot settle it | What would settle it |
| --- | --- | --- | --- |
| G327 | §46 — no suggestion overlay trapped behind the software keyboard | The layer contains no keyboard-avoidance mechanism at all (no `KeyboardAvoidingView`, no `Keyboard` height listener, no safe-area inset) and the overlay renders below the field. But whether it is *actually* occluded depends on where each consuming screen puts the field and how tall the keyboard is on that device. | Opening each of the ~10 wired fields on a real iOS and Android device with the keyboard up. |
| G328 | §46 — Dynamic Type and large text support | RN's default scaling is not disabled, so text does grow; whether the layout survives is a rendering fact. The fixed `maxHeight: 320` (`SuggestionOverlay.tsx:191#maxHeight = 320`) does not scale and rows are `numberOfLines={1}`, so the failure mode would be truncation, not overflow — which is only visible on a device. | A device run at the largest accessibility text size. |
| G354 | §49 — Performance certification (P50/P95 latency, cold start, render cost, large index) | *(Restated 2026-09-21.)* A harness NOW exists — `artifacts/api-server/src/scripts/measureInputAssistanceLatency.ts`, with its protocol and ledger in `docs/architecture/input-intelligence-performance-protocol.md` — and every ledger row reads **NOT RUN**, because no deployment and no handset were reachable from the session that wrote it. A harness is not a number. Render cost is refused outright as a device fact rather than approximated from a component render. | An operator with deployment access running §2–§3 of the protocol, and one with handsets running §4. |
| G371 | §57 — Privacy incident count must remain zero | The construction-side guarantees are strong and mutation-proven (G183–G191), and three more were added 2026-09-21 (the wire copies six fields by name, the ingest rebuilds from an allow-list, migration 2950 RAISEs if an account id is added). None of that is the metric. The §44 serve log is deliberately INCAPABLE of answering it: with no account id stored, "an incident happened to someone" is not a fact it could hold. `lib/inputAssistance/metrics.ts` refuses this metric with that reason rather than reporting 0, and its test asserts the refusal names the privacy property. | Production security/audit logs, read by someone with access to them. No assertion from this tree may be entered here. |

**Sixteen further rows carry a `☠prod` marker: the code question is settled and
the effect is not.** They are *not* CANNOT-VERIFY, and they are not moved out of their buckets — but a
reader should not count them as working software:

| Verdicts | What is unresolved | What would settle it |
| --- | --- | --- |
| G5, G45, G75, G100, G189, G213, G223, G225, G226, G227, G230, G286 (☠prod) | `input_selection_history` and the `input_record_selection` RPC are absent from production (`scripts/checkProductionDrift.ts:202`), so all of §35 fails soft to an empty memory there | applying migration 2258, or removing the feature |
| G57 | migration 2220 is not applied to production, so the stored `search_key` column does not exist and "Đà Nẵng" is stored under the broken key `"a nang"` | applying migration 2220 |
| G138 (and all of §22) | `compass_ai_writing_enabled` (2221) is absent from production and `isFlagEnabled` is fail-closed, so no AI writing has ever run | seeding the flag, deliberately |
| G194, G221, G287 | every `intel_*` table in production holds zero rows (`docs/architecture/intel-spine-liveness.md`), so the live lane has never attached a label | any production observation |
| G306 and all of §44/§57 | *(Restated 2026-09-21: the sink IS attached — `travel-buddy-standalone/app/_layout.tsx` mounts `InputTelemetrySetup`, ratcheted by a source scan.)* Migration 2950 (`input_assistance_telemetry_events`) is unapplied on production and on portava-ci, so the ingest answers 503 and every batch is dropped-and-counted. The events are produced, transported and refused; none has ever been stored, and no §57 number exists | applying migration 2950 |
| G236, G242, G330, G342 (⌀) | the guard is real and the path it guards is empty — no provider to fail, no animation to reduce, no client old enough to break | a provider integration; an animation; a second client version |

---

## 7. Reconciliation with `input-intelligence-certification.md`

The certification was written against a spec that was not in the repository. It
is now. This section tests it clause by clause.

### 7.1 What it got right

Not a small list, and it should be said first.

- **Its ten §49 dimensions are the real §49 dimensions**, in the spec's order,
  with the spec's own sub-items. Whoever wrote it had the document.
- **Its §2 / §29 / §47 spot-check table is accurate.** Every one of the seven
  principles it lists is a real spec clause and every "where enforced" citation
  I followed was correct: `TYPE_RANK`, `buildFreshnessState` returning null,
  the fail-closed block gate, `InputSuggestion` having no coordinate field,
  `buildPermittedWritingContext`, `sanitizeQuery`, propose-only actions. Those
  are G8, G12, G183, G187, G191, G339 here and I reached the same verdicts
  independently.
- **The five gaps it closed were real gaps, and the closures are real.** I read
  `test/inputAssistanceCertification.test.ts` in full: the adversarial coordinate
  deep-scan (`:265-327`), the gateway-level private-event/private-trip cases
  (`:330-366`), the partial/total/empty failure cases (`:370-434`) and the
  private-text `/select` cases (`:443-476`) all do what it says, and its stated
  mutation proofs are consistent with the code.
- **It named its own runtime exclusions instead of quietly banking them**, and —
  the Passport test — **all six are genuine spec requirements**, not inventions.

### 7.2 The count you asked for

The Passport census found six of seven "Runtime QA" items were not requirements
in the spec at all. Here the answer is the reverse:

| Certification's runtime/QA item | Is it a spec requirement? | Where |
| --- | --- | --- |
| Accessibility on device | **Yes** | §46 (nine bullets) + §49 row "Accessibility" |
| Performance under load | **Yes** | §49 row "Performance"; §57 "P95 suggestion latency" |
| Offline on device | **Yes** | §32 (seven data classes) + §49 row "Offline" |
| Provider failure once `external_places_enabled` is on | **Yes** | §49 row "Failure — provider timeout"; §38 rung 3 |
| §44 outcome funnel | **Yes** | §44 (fourteen events) + §49 "action/result linkage works" |
| Privacy incident count = 0 | **Yes** | §57 final row, named there as an "explicit certification metric" |

**6 of 6.** The cannot-verify bucket is *not* inflated with non-requirements the
way Passport's was.

### 7.3 But it is misclassified, and that matters more

Four of those six have a **code-answerable construction gap underneath them**
that the runtime framing conceals. In each case the certification's own wording
asserts a foundation that is not there.

| Item | Certification says | What the code says |
| --- | --- | --- |
| Accessibility | "**Foundation present** + runtime QA"; lists the device-only parts as the outstanding work | Three of §46's nine bullets fail *in code*, not on a device: **focus management does not exist** (no `AccessibilityInfo`/`setAccessibilityFocus` anywhere in the layer — G326), **the selection result is never announced** (G324), and the active-row indicator is **colour-only** (G329). And there is **no accessibility test of any kind** in the layer's 24 test files (G351) — so "foundation present" is asserted, never demonstrated. |
| Offline | "PASS (construction) + runtime QA"; "*Static dictionary / cached-local / raw-query fallback* are declared per field in `policyRegistry.ts` (`offlinePolicy`)" | **`offlinePolicy` is read by nothing** (G30). Declaring a policy is not constructing a behaviour. Five of §32's seven rows have no local substrate at all: no client static dictionary (G197), no local city index (G198), no persisted recents (G199), no saved/Trip cache (G200), no place cache (G201). The offline "PASS (construction)" rests on a field with no consumer. |
| §44 funnel | "a later analytics-infra item, not a construction gap — **the taxonomy + sink are wired**, the transport is deferred" | The taxonomy is declared and **nine of its fourteen events are never emitted from any call site** (G311, G313–G320) — including every event the funnel needs: `suggestion_rendered`, `suggestion_dismissed`, `action_completed`, `downstream_task_completed`. The "sink" is `let sink = () => {}` (`services/inputTelemetry.ts:35-36`) and `setTelemetrySink` is called from **no non-test file**. Nine missing emitters is a construction gap by any definition. |
| Performance | "PASS (construction) + runtime QA"; cites cold start, `maxSuggestions` cap, `orderSuggestionsReserving`, debounce | Two §33 requirements fail in code: **the local 1-char tier does not exist** (every above-threshold keystroke that misses the exact-string cache is a network call — G204/G224), and **prefetch does not exist** (G209), which is also the step §53's worked example names. The cap is real; virtualization, which §33 asks for by name, is not (G211 — a plain `ScrollView`). |

Only **Provider failure** and **Privacy incident count** are runtime items with
nothing code-shaped hiding under them. So the honest count is: **6 of 6 are real
requirements; 4 of 6 are misclassified.** Different failure mode from Passport's,
same effect on a reader — the excluded bucket carries more weight than it earned.

### 7.4 "The audit found no actual defect" — this is the claim that fails

The certification's headline is: *"The audit found **no actual defect** — no
privacy leak, no fabricated-live path, no silent AI insertion, no raw-private-text
capture."* The narrow claim is true: I hunted the same four and found none.

The general claim is false, and the tree itself proves it. Commit `d4db6009`
(PR #430), **35 commits after** the certification's commit `a745ba11` on this
same branch, re-audited the same lane and found three things:

1. **A dead feature.** *"`input_selection_history` has exactly one writer in the
   product … That call site existed in exactly ONE component (`SmartInput`), which
   is mounted on exactly ONE surface (the Wall header pill). … Every Phase-8
   feature on every picker context (the learned "BKK"→Bangkok abbreviation mapping,
   §14 zero-character recents, the §15 PriorSelection boost) was reading a table
   nothing in the app could fill."* That is an entire §35/§14/§15 feature set
   silently inert — a read with no writer — sitting inside the surface area the
   certification enumerated (`personalization` is in its "Surfaces certified"
   list). The certification did not see it. `services/__tests__/selectionWriterCoverage.test.ts`
   now ratchets it.

2. **Eight guarantees the 168-test suite did not demonstrate.** *"22 declared
   invariants were mutation-probed against the existing 168-test suite. Fourteen
   went RED (genuinely load-bearing). **Eight stayed GREEN with the production code
   reverted** — the behaviour existed, was documented as a guarantee, and nothing
   demonstrated it."* The certification's evidence was that same 168-test suite
   ("Test totals after this pass: backend input-assistance = **168 tests, 0 fail**").
   Seven of the eight were closed by `test/inputAssistanceInvariants.test.ts` and
   include first-order safety properties: a deactivated account offered as a
   Telegraph recipient, a moderated hashtag returned as a canonical reference, a
   remembered **person** re-published as a city outside the privacy gate, a
   PostgREST filter payload surviving into emitted rows.

3. **A latent privacy defect in the client half.** *"`allowPersonalization`
   differed on 14 of 29 contexts. … the client believed `caption` and `comment`
   were personalization-enabled: any surface that wired the SDK's accept handler
   to one of those fields would have transmitted the user's raw caption/comment
   text to `/input-assistance/select`, where the server discards it — after it has
   already left the device and reached the request log. **The §49 Telemetry
   certification ("caption / comment / telegraph_message record NOTHING") was true
   of STORAGE and silent about transmission.**"* That is the certification's own
   §49 Telemetry row, quoted and qualified by a later audit of the same code.

None of the three needed a running app, a device or production traffic. All three
were findable by reading the tree the certification read.

### 7.5 A fourth, from this session

The certification's §49 Failure row claims the endpoint gives *"(b) total
data-layer failure → a well-formed empty 200 (never a 500 mid-keystroke)"*. The
test it added to prove it, `test/inputAssistanceCertification.test.ts`, was one of
five suites found this session to be **passing for the wrong reason**: its fake
errored the `profiles` table globally, and `requireUser`'s ban gate silently
absorbed the injected error, so the assertion was not measuring what it named.

The ban-gate work split that test deliberately (`:390-409` keeps the unchanged
data-layer guarantee; `:411-425` states the exception on purpose), and the
exception is now certified in the opposite direction: **an unreadable `profiles`
returns 503 `degraded_unavailable`, not a 200**, because a request whose ban check
did not run may not be served at all. I have scored that as the right outcome
(G352 remains C; the never-error rule is G352's subject and it now has a stated,
tested exception). But the certification's unqualified "never a 500 mid-keystroke"
is no longer the whole rule, and the test that proved it was not proving it.

### 7.6 Verdict on the certification

**It should not stand as written.** Specifically:

| Its claim | My verdict |
| --- | --- |
| "CERTIFIED for the code-verifiable dimensions" | **Overreach.** Its scope is §49's ten-row matrix in full plus a seven-row spot check touching §2, §29 and §47 — **four of the spec's 58 sections**, and 10 of this census's 373 requirements as scored (§49 = G346–G355). The remaining 363 requirements contain **69 BUILT-BUT-WRONG and 70 NOT-BUILT**. "The Input Intelligence platform is CERTIFIED" reads as a statement about the platform; it is a statement about its test matrix. |
| "The audit found no actual defect" | **False as a general claim** (7.4): a dead §35 feature, eight undemonstrated guarantees, and a latent raw-text transmission path, all found later, all findable then. True as the narrow claim about the four things it hunted. |
| "the safety-load-bearing dimensions … are now each locked by mutation-proven tests" | **True, and it is the document's best work.** I re-read those tests and they are load-bearing. |
| "The remaining items are honestly runtime/QA cert items, not defects" | **Half right** (7.2/7.3): all six are real spec requirements — unlike Passport's — but four of six have a code-answerable construction gap underneath. |
| "Recommendation: certify for launch on the code-verifiable dimensions" | **Not supportable at this denominator.** §24 Paste, §25 Voice, §30 Precedence and §50's field audit are wholly unbuilt; §32 Offline, §44 Telemetry, §45 Learning, §46 Accessibility and §48 Versioning are majority-unbuilt; and §35 personalization, §22 AI writing and §31 live freshness are correct code over storage or flags production does not have. |

### 7.7 What I would keep

The certification's method — take a matrix, cite proving code *and* a proving
test per row, close gaps with additive mutation-proven tests, and list what code
cannot answer — is the right method, and it is better than what most of this
repository has. Two changes would have made it hold up:

1. **State the denominator.** "Certified for §49" is defensible and checkable.
   "The platform is CERTIFIED" is neither.
2. **Do not let "runtime QA" absorb a missing emitter, an unread policy field or
   an absent focus call.** The test for that bucket is not "would a device help?"
   — it is "is there anything in the tree that could be wrong here?" For
   accessibility focus management, the offline substrate, nine telemetry emitters
   and the local performance tier, the answer was yes.

---

## 8. Phase 9 — the counting was wrong before the building was

Measured at `3eaf2436f` and built at `579694d6`. This section does two things in
this order, deliberately: it fixes what the tallier could not read, and only then
moves seven rows. The order matters because six of the seven moved rows were
NOT-BUILT for the same reason the counting was broken — something was declared,
computed or selected, and nothing read it.

### 8.1 The "prose gap" is not prose, and the "verdict-less rows" are not unjudged

`check:census-integrity` at `3eaf2436f` reported this census as:

```
input-intelligence  rows 350  C 207  W 69  N 70  X 4  denom 373
                    23 counted where this tool cannot read
                    [33 id-keyed row(s) carry no verdict — not verdict tables, not counted]
```

Both of those parentheses have been read, by hand, against the document. Neither
says what its wording suggests.

**The 23 are not counted in prose. They are 23 table rows whose verdict cell reads
`C ᵖ`.** `verdictOf` in `src/scripts/checkCensusIntegrity.ts:212#verdictOf` strips
`*` and `[⌀†‡]` before matching (`src/scripts/checkCensusIntegrity.ts:216#replace(/[⌀†‡]/g,`) and does not strip `ᵖ`,
so `C ᵖ` fails its `^([A-Z]{1,3}|\?)$` test and the row vanishes. §2 of this
document states the population itself — *"Result: 23 of the 230 correct verdicts
are `ᵖ`"* — and 373 − 350 = 23. The two sets are the same set. **This census counts
ZERO requirements in prose.** Every one of the 373 is on a row and always was.

**The 33 verdict-less rows decompose into three groups, none of them an unjudged
requirement:**

| group | count | what they are |
| --- | --- | --- |
| `C ᵖ` verdict cells | 23 | The rows above. Judged BUILT-AND-CORRECT, unreadable by the tool. |
| §6 restatements | 4 | G327, G328, G354, G371 restated in "What could not be verified" without a verdict cell. All four already carry `**?**` in §4 and are counted as the 4 CANNOT-VERIFY. |
| §3 deployment table | 6 | Rows keyed by *lists* of ids (`G5, G45, G75, …`) saying what is inert in production. Cross-references to verdicts §4 already holds. |

**Nothing in this census is unjudged.** The brief that commissioned this pass
described these 33 as "requirements nobody has judged … invisible to every number
this repo reports", and that is the one thing they are not. What they are is
*unrecheckable*: see §8.3, where re-reading the 23 found the evidence on most of
them stale by hundreds of lines, which is the real cost of a row a tool cannot
parse.

**One coincidence worth naming before somebody quotes it.** The tool's `C 207`
happens to equal this document's *spec-attributable* CORRECT of 207, and its
`(207+69)/373 = 74.0 %` / `207/373 = 55.5 %` happen to equal the spec-attributable
pair — because the marker the tool cannot read IS the attribution marker. Anyone
who quoted 74.0 % / 55.5 % as "what the tallier says this census is" was right by
accident and would have been wrong the moment one `ᵖ` moved.

### 8.2 What fixing the parse moves, and what it does not — both numbers

The brief asked for this split explicitly, so here it is with nothing folded
together.

| | constructed | correct (raw) |
| --- | --- | --- |
| **What the tallier read before §8** | 74.0 % (276/373) | 55.5 % (207/373) |
| **What the tallier reads after §8.3 alone**, no building | 80.2 % (299/373) | 61.7 % (230/373) |
| **What the tallier reads after §8.4 too** | 82.0 % (306/373) | 63.5 % (237/373) |

So of the **+8.0 points** the machine-visible headline moves in this pass,
**+6.2 points (23/373) is the tallier learning to read `ᵖ` and NOTHING ELSE**, and
**+1.9 points (7/373) is code that did not exist yesterday.** The document's OWN
headline — the one a human reading §4 would compute — moves only by that second
number: **80.2 % → 82.0 % constructed, 61.7 % → 63.5 % correct.** It was never
74.0 %.

The denominator does **not** grow. It was 373 before and is 373 after; no
requirement was discovered, invented or reclassified. A denominator that grows
is honest, but this one had nothing to grow by, and saying otherwise to make the
percentage look earned would be the failure this whole exercise is against.

### 8.3 The 23 `ᵖ` rows, restated so a machine can read them — and re-verified

Every row below keeps its verdict (`C`, earned by pre-existing work — the `ᵖ`
meaning now lives in its own column so the verdict cell is a bare token). Every
citation was re-opened at `579694d6` and **anchored**, because most of the
originals no longer resolve: `discoverySearch.ts` has moved by ~220 lines since
the tree this census was taken on, so evidence written as "lines 960–962 select
sensitivity_level" now lands 224 lines short of the select it names.

| id | was | now | attr | re-verified evidence at `579694d6` |
| --- | --- | --- | --- | --- |
| G56 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchQueryHelpers.ts:170#matchTier` lowercases both sides; every DB predicate is `ilike`. **The old pointer, lines 163–179, is stale by 7.** |
| G59 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchQueryHelpers.ts:70#SEARCH_ALIASES` plus `lib/canonicalLocations.ts:162#siargoa` and `:186#qouc` (the spec's own example misspelling). |
| G68 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` selects the approximate pair and never the exact one; `:260#gemSearchPosition` fails closed to `hidden`. **The old pointer, lines 960–962, is stale by 224.** |
| G70 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:710#visibility` (events), `:891#visibility` + `:892#show_in_discovery` (trips). Proven through the gateway by `src/test/inputAssistanceCertification.test.ts:354#PUBLIC`. |
| G73 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:2401#COMMON_LANGUAGES` — server-side static lists behind `searchStatic`. **The old pointer, lines 1577–1578, is stale by 225.** |
| G92 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/projection.ts:45#tierConfidence` — `tierConfidence(3) = 0.99` over `matchTier`. |
| G93 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/projection.ts:45#tierConfidence` — `tierConfidence(2) = 0.85`, over `lib/inputAssistance/searchQueryHelpers.ts:170#matchTier`. |
| G95 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/gateway.ts:651#SearchQueryContext` passes `{lat, lng, userCity}` into the city boost. **The old pointer, line 380, is stale by 16 — this pass moved it.** |
| G126 | `C ᵖ` (unreadable) | **C** | ᵖ | Age: `lib/inputAssistance/gateway.ts:644#ageRestrictedSet`, fail-closed at `:649#blockedSet`. Membership/role: `lib/inputAssistance/searchCandidates.ts:892#show_in_discovery`. Trust/invite have no separate gate and no path exposes an invite-scoped object. |
| G128 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/gateway.ts:644#ageRestrictedSet` and `:649#blockedSet` — a null set from either suppresses every entity row; the picker branch repeats it at `:983#fetchBlockedSet`. |
| G129 | `C ᵖ` (unreadable) | **C** | ᵖ | Structural: `lib/inputAssistance/types.ts:244#InputSuggestion` has no coordinate field, and `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` never selects a gem's exact pair. Deep-scanned by `src/test/inputAssistanceCertification.test.ts:293#findCoordLeaks`. **Phase 9 widened the projection by three fields and this deep scan still passes** (§8.4). |
| G152 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/validationSuite.ts:172#normalization` for hashtag validity, `:264#correction` for the row it produces; handles reuse the pre-existing `lib/usernameRules.ts`. |
| G165 | `C ᵖ` (unreadable) | **C** | ᵖ | Realised in production by the pre-existing `travel-buddy-standalone/src/components/MentionInput.tsx:146#insertTag`, which keeps display text while recording structured tag spans. The platform's own version is still unconsumed. |
| G184 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/gateway.ts:644#ageRestrictedSet` and `:983#fetchBlockedSet`; the null-set refusal is the mutation-proven case in `src/test/inputAssistanceGateway.test.ts:384#suppresses`. |
| G185 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:710#visibility`, `:891#visibility`, `:892#show_in_discovery`; proven through the gateway by `src/test/inputAssistanceCertification.test.ts:354#PUBLIC`. |
| G186 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/projection.ts:158#display-safe` — a fixed whitelist that still drops `metadata`, `privacyState`, `accessState`, owner/host ids and counts. **Phase 9 added three fields to that whitelist; none is private (§8.4).** |
| G218 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/gateway.ts:564#dispatchTypes` → `lib/inputAssistance/searchCandidates.ts:2281#dispatchSearch`. |
| G220 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/entityMap.ts:35#ENTITY_TO_SEARCH` → `lib/inputAssistance/searchCandidates.ts:2281#dispatchSearch`. |
| G235 | `C ᵖ` (unreadable) | **C** | ᵖ | `routes/inputAssistance.ts:266#input_assist_suggest` (90/min) and `:411#input_assist_select` (60/min). Both still resolve exactly. |
| G278 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:2376#searchPlaces`. **The old pointer, line 1568, is stale by 225.** |
| G279 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:2384#searchHiddenGems` + `:260#gemSearchPosition`. |
| G281 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:2369#searchTrips`. |
| G282 | `C ᵖ` (unreadable) | **C** | ᵖ | `lib/inputAssistance/searchCandidates.ts:2362#searchEvents`. |

`ᵖ` still means "correct, but earned by pre-existing work". The spec-attributable
CORRECT is still C minus the count of `ᵖ` rows, which is still 23.
*(2026-09-14: the arithmetic stands — spec-attributable CORRECT is C minus the 23. What those
23 rows ARE attributable to is unknown for most of them; see the method restatement in §2.)*

### 8.4 Row moves — seven NOT-BUILT rows built

| id | was | now | why |
| --- | --- | --- | --- |
| G97 | N | **C** | §15 **TemporalFit** now has a producer. `extractTemporal` was already normalising "tonight" / "tomorrow morning" / "Friday after dinner" into an ISO window; the window went into a search STRING and was discarded. It is now resolved once per request at `lib/inputAssistance/gateway.ts:290#TemporalWindow` and handed to the projection at `:629#temporalWindow`, where `lib/inputAssistance/rankingSignals.ts:104#applyTemporalFit` boosts a row that starts inside it and demotes one that starts outside. Deliberately a RANKING term, not a filter — see the ceiling note in §8.7. |
| G101 | N | **C** | §15 **TrustConfidence** now has a producer. `verified` and `is_official` were selected by `searchTravelers` (`lib/inputAssistance/searchCandidates.ts:151#verified?:`) and dropped by the §42 whitelist. `lib/inputAssistance/rankingSignals.ts:130#applyTrustConfidence` reads them into `confidence`, clamped by `:59#SIGNAL_CEILING` strictly below the exact-match band so §9's trust order holds. |
| G180 | N | **C** | §20 **verification / trust context** is displayable. `lib/inputAssistance/types.ts:275#verified` and `:276#official` are projected at `lib/inputAssistance/projection.ts:164#verified` — only when TRUE, so an absent key is "not applicable" and never a negative claim about a person — and rendered as badges by `travel-buddy-standalone/src/platform/input-assistance/components/suggestionBadges.ts:41#suggestionBadges`, which the row both renders and announces from one call (`components/EntitySuggestionRow.tsx:48#suggestionBadges`, `:58#badges.map`). |
| G181 | N | **C** | §20 **Hidden Gem protection label**. `gemSearchPosition` already decided whether a gem may carry a centroid and wrote it to `metadata.coordsPrecision`; the projection dropped the whole bag, so a protected gem rendered identically to an unprotected one. `lib/inputAssistance/rankingSignals.ts:151#gemLocationPrecision` reads that word into `lib/inputAssistance/types.ts:285#locationPrecision` at `lib/inputAssistance/projection.ts:167#gemLocationPrecision`. A precision WORD, never a position: `'exact'` is not in the union because the gem path cannot produce one, and a test serialises the row and greps for the centroid. |
| G356 | N | **C** | §50 **the field inventory exists.** Three source files cited "the client audit's §50 field table" as an existing artifact and a repo-wide search returned only those three references to it. `travel-buddy-standalone/src/platform/input-assistance/contexts/fieldInventory.ts:102#FIELD_INVENTORY` is that table — 24 records, one per registered fieldId — and `src/test/inputAssistanceFieldInventory.test.ts:202#registrars` refuses a registered field that is not inventoried. The three dangling citations now point at it. |
| G357 | N | **C** | §50 **the per-field record.** `fieldInventory.ts:444#fieldInventoryRow` merges the recorded half (screen/route, component file, current implementation, provider, zero-state, validation, known issues, migration status) with the four attributes `INPUT_CONTEXT_REGISTRY` already owns (desired mode, entity types, offline policy, privacy class) rather than copying them, so the row cannot disagree with the registry. Every `componentFile` is asserted to exist on disk, and `migrationStatus` is MEASURED, not claimed: `src/test/inputAssistanceFieldInventory.test.ts:326#mounted` scans `src/` and `app/` for each fieldId. |
| G31 | N | **C** | §29 **`privacyClass` has a reader.** It was declared on all 29 contexts and read by nothing — deleting it would have changed no behaviour. `travel-buddy-standalone/src/platform/input-assistance/services/suggestionCache.ts:86#CACHEABLE_PRIVACY_CLASSES` and `:95#isCacheablePrivacyClass` now gate the process-global suggestion cache, wired at `hooks/useInputAssistance.ts:245#isCacheablePrivacyClass` (read) and `hooks/useInputAssistance.ts:356#sharedSuggestionCache.set` (write). Not hypothetical: `telegraph.recipient` is `personal` AND mounted, so a global map was holding a list of PEOPLE under the raw prefix the viewer typed and serving it back without a round trip that could re-check eligibility. |

### 8.5 One row whose evidence was false, verdict unchanged

| id | was | now | why |
| --- | --- | --- | --- |
| G176 | N | **N** | Verdict stands; the stated evidence does not. The row read *"`SearchResult.distanceKm`, where it exists, is dropped by the projection whitelist"*. **There is no `distanceKm` on `SearchResult`** — `lib/inputAssistance/searchCandidates.ts:133#SearchResult` has no such field and `grep -rn distanceKm` over `artifacts/api-server/src` returns only services/ranking/DiscoveryRankingService.ts, a different object on a different surface. Distance is computed transiently inside the places ordering and never lives on a row, so nothing is being "dropped by the whitelist": the field was never there. Not built this pass on purpose — see §8.8. |

### 8.6 Mutations applied, watched go red, reverted, `cmp`-verified

Every behaviour claimed above has a named mutation that was actually applied. Each
was reverted and the file compared byte-for-byte against a backup taken before the
edit (`cmp` clean in every case).

| mutation | failures |
| --- | --- |
| `projection.ts`: drop the `applyTrustConfidence` wrapper | 2 |
| `projection.ts`: drop the `applyTemporalFit` wrapper | 1 |
| `gateway.ts`: drop `{ temporalWindow }` from the `projectSearchResult` call | 1 |
| `projection.ts`: delete `if (r.verified === true) …` | 1 |
| `projection.ts`: delete `if (precision) suggestion.locationPrecision = …` | 1 |
| `suggestionBadges.ts`: delete the `official` branch | 1 |
| `fieldInventory.ts`: flip `discovery.search` to `registered_unmounted` | 1 |
| `fieldInventory.ts`: flip `geo.country` to `mounted` | 1 |
| `fieldInventory.ts`: change one row's `context` | 1 |
| `creationFields.ts`: register a new fieldId without inventorying it | 1 |
| `suggestionCache.ts`: remove `personal` from the uncacheable set | 2 |
| `useInputAssistance.ts`: remove the cache **write** guard, keep the read guard | 1 |
| `EntitySuggestionRow.tsx`: drop the badges from `accessibilityLabel` | 1 |

**One assertion was found worthless this way and strengthened rather than kept.**
The "trust never lifts a weaker match past the exact band" test passed with the
trust term removed entirely — a `<` bound is satisfied by a term that does
nothing. It now asserts the boost actually applies before asserting the ceiling,
which is the same defect the personalization suite had already documented for
`BOOST_CEILING`. The mutation that left it green is recorded here rather than
quietly fixed.

### 8.7 Restated headline

> | Measure | was (§4 as written) | now (§8) |
> | --- | --- | --- |
> | **Denominator — testable requirements** | 373 | **373** |
> | BUILT-AND-CORRECT | 230 | **237** |
> | BUILT-BUT-WRONG | 69 | **69** |
> | NOT-BUILT | 70 | **63** |
> | CANNOT-VERIFY | 4 | **4** |
> | **CONSTRUCTED%** = (C+W)/373 | 80.2 % | **306 / 373 = 82.0 %** |
> | **CORRECT%** (raw) = C/373 | 61.7 % | **237 / 373 = 63.5 %** |
> | **CORRECT% (spec-attributable)** = (C−23ᵖ)/373 | 55.5 % | **214 / 373 = 57.4 %** |
> | CANNOT-VERIFY share | 1.1 % | **4 / 373 = 1.1 %** |

Every one of the 373 requirements is now on a row a machine can parse: parsed rows
= denominator = 373, which switches on `check:census-integrity`'s strictest rule —
the headline must now sum to the denominator or the check fails. It does: 237 + 69
+ 63 + 4 = 373.

**P24 — what would turn this red?** Any of: a `pnpm -s check:census-integrity` run
where the four buckets stop summing to 373; a `check:census-freshness` run after a
counted file moves without an acknowledgement; any of the thirteen mutations in
§8.6 being applied and the suite staying green; or a reader opening one of the
thirty-one anchored citations above and finding the anchor text absent from that
line (`check:doc-citations` asserts exactly that, on the FIRST line of every cited
range).

### 8.8 CEILING — what is not reachable, and why

**Nothing in §8.4 is behind a flag or a migration**, so all seven rows are true on
every deployment that runs this code. That is the strongest thing that can be said
about them, and it is much weaker than "done": built on a branch is not merged,
merged is not deployed, deployed is not in a shipped app binary. Two of the four
§20 display fields only reach a human where a screen mounts the SDK row, and §8.4's
own inventory says that is **8 fieldIds of 24**.

**What this pass could not build, with the reason:**

1. **§48 feature-capability handshake (G343).** The mechanism is a morning's work —
   the request declares what the client renders, the response declares what the
   server can emit, the gateway drops the difference. It was **not** built because
   it would be **vacuous today**: there is exactly one client, and it renders or
   dispatches every suggestion type and every action the server currently emits
   except `share_entity` and `drop_pin`, which have **no producer** (G303), and
   `open_compass`, whose rows also carry `replacementText` and are therefore usable
   anyway. A handshake that filters nothing is a `C ⌀`, and a `⌀` bought with a day
   of work is worse than an honest `N`.
2. **§32 client static dictionaries (G197 / G212).** Shipping a country / language /
   interest list client-side is trivial. It is **unreachable**: the three contexts
   with `offlinePolicy: 'static_dictionary'` are `country_picker`, `language` and
   `interest`, and the inventory now proves that none of them is mounted — the only
   `assistContext` any screen passes is `trip_destination`. Building it would have
   produced a second `⌀`.
3. **§20 distance (G176).** Buildable — haversine over the viewer's coordinates and
   a place's `metadata.lat/lng`. **Not taken, and surfaced instead as an owner
   decision**: a distance from the viewer to a *hidden gem* constrains that gem to a
   circle, and this census's G129 verdict and the certification's coordinate deep
   scan both rest on "`InputSuggestion` has no coordinate field at all". Trading
   that for a distance label is a privacy decision, not a coding one.
4. **§24 paste (G154–G162, G337), §25 dictation (G163), §30 precedence (G192).**
   Untouched. Paste is a ten-row client feature with no handler anywhere; dictation
   is conditional on a speech transport the app does not depend on; precedence has
   three of its seven tiers with no producer, so an implementation would guard a
   conflict that cannot occur.
5. **§44 telemetry emitters (G311, G313–G320) and the §45 loop (G322).** Adding the
   nine missing call sites is small and would move nine rows **N → W, not N → C**,
   because the sink is `() => {}` and `setTelemetrySink` is called from no non-test
   file. Nine rows of "constructed" bought with nine emissions into a black hole is
   exactly the kind of number this census exists to refuse.

**What is NOT reachable at all from a branch**, unchanged from §3: migration 2220
(`canonical_locations.search_key`), 2221 (`compass_ai_writing_enabled`), 2258
(`input_selection_history`) are absent from production, `isFlagEnabled` is
fail-closed, and every `intel_*` table holds zero rows. The 69 BUILT-BUT-WRONG rows
that depend on those are owner deployment actions and none of them moved.

### 8.9 Scope and freshness

`head_commit` is updated in the header table from `42aeac38` to `579694d6`, the
commit this section measures, and the spent acknowledgement for this census is
deleted from the ledger — an acknowledgement written against a superseded
measurement is not a silence anyone should inherit.

Four new paths were added to this census's `CENSUS_SCOPE` entry, because §8 cites
them as evidence and a census must watch what it cites:
`lib/inputAssistance/rankingSignals.ts` (already covered by the directory entry),
`platform/input-assistance/contexts/fieldInventory.ts`,
`platform/input-assistance/components/suggestionBadges.ts`, and the two new test
files.

**Cross-lane.** `lib/inputAssistance/` is counted by **census-discovery** and
`lib/inputAssistance/projection.ts` by **census-compass**. Both entries in
`CENSUS_STALENESS_ACKNOWLEDGED.json` were extended with a per-file argument rather
than a filename: that `projectSearchResult`'s new parameter defaults to `{}` and
both new terms are the identity on their absent inputs, so every caller that passes
no signals gets a byte-identical row; that `dispatchSearch` is called with the same
arguments, so no Discovery ranking path changed; and that for compass_prompt's only
entity types (place / hidden_gem / city) both terms are provably inert, because
none of the three carries `verified`, `is_official` or a `startsAt`. One honest
residue is recorded there rather than hidden: census-discovery's unanchored two-part
citation into `lib/inputAssistance/gateway.ts` (its 27-and-384 pair) now points 15
lines high at its second part. That is a stale pointer in another census's citation, not a moved
verdict, and re-pointing it is that census's to do.

---

## 9. Phase 10 — the CORRECTNESS gap, grouped and then worked

§8 closed the counting. What it left is the only thing left: **the W column.**
CONSTRUCTED% and CORRECT% differ by exactly the BUILT-BUT-WRONG rows — 69 of
them, 18.5 points — and every one of those is a thing the programme paid to
build and did not finish. This section groups all 69 by *why* they are W,
builds six of them, and says precisely what blocks the largest group it did not
build. Measured and built at `90a515a6`.

**Nothing here re-labels a row.** §8 was explicit that of its +8.0-point move,
+6.2 was a tallier learning to read a superscript. There is no such move
available now — every one of the 373 rows already parses — so all of §9's
movement is code, and the constructed percentage does not move at all. Only
CORRECT% does, which is the whole point: **the gap is what shrinks.**

### 9.1 The 69 BUILT-BUT-WRONG rows, grouped by blocker

Every W row was re-read and assigned to exactly one group, by its **dominant**
blocker — several rows have a second one, and where that matters it is named.
The group sizes are the useful output: they say where the remaining 69 actually
live, and they say that only two of the five groups are reachable from a branch
at all.

| group | count | what it means | reachable from a branch? |
| --- | --- | --- | --- |
| **(a) logic wrong in code** | 13 | A production path runs and does the wrong thing. Nothing is missing; something is incorrect. | **Yes** |
| **(b) logic right, nothing reaches it** | 14 | A correct, tested implementation exists and no production path calls it. | **Yes** |
| **(c) emits into a sink nothing consumes** | 6 | The §44/§45 telemetry chain. The event is defined, scrubbed, policy-gated — and its destination is `() => {}`. | **No — see §9.4** |
| **(d) capped by a flag or migration** | 6 | The code is right and the column, table or flag it needs is absent from production. | **No — owner action** |
| **(e) needs something nobody has written** | 30 | Not a defect and not a wiring gap: the thing itself does not exist. | Yes, but it is building, not fixing |

**(a) logic wrong in code — 13.**
G16, G33, G53, G62, G66, G107, **G115**, G173, **G210**, G211, G277, **G324**,
**G329**. Four are built below. The nine left are, in rough order of how wrong
they are: `searchCountries` aggregating `profiles.home_country` so a country
with no users in it does not exist (G277); emoji surviving `sanitizeQuery` into
the `ilike` pattern to match nothing (G62); `neighborhood → 'cities'` so a
neighbourhood picker returns cities (G66); two engines racing on every
keystroke of the main search screen (G16); the client and server declaring
different `telemetryPolicy` shapes under a header that claims they match
byte-for-byte (G33); §16 carryover being a reorder rather than a constraint
(G107); a plain `ScrollView` where §33 asks for virtualization (G211); the
keyboard-occlusion guarantee resting on an argument rather than a mechanism
(G173); and §9's 11-step trust order reproduced as 6 of 11 (G53).

**(b) logic right, nothing reaches it — 14.**
G6, G18, G98, G109, G116, G122, G124, G125, G190, **G204**, **G214**, G261,
G305, G359. Two are built below. This is the group §8 named as the reason six
of its seven moved rows were N: *something was declared, computed or selected,
and nothing read it.* It is still the second-largest group, and it is the
cheapest per row. The three biggest single items in it are one function with
one caller (`filterInfeasibleCandidates` covers G122/G124/G125 between them), a
protected-place gate the suggestion path never consults (G190), and a
`open_compass` action the server emits that every client surface drops (G305).

**(c) emits into a sink nothing consumes — 6.** G5, G14, G263, G306, G323,
G355. §9.4.

**(d) capped by a flag or migration — 6.** G57 (migration 2220's `search_key`),
G75, G85, G89, G213, G226 (migration 2258's `input_selection_history`). None
moved and none can; they are the deployment actions §3 lists.

**(e) needs something nobody has written — 30.** G13, G61, G67, G71, G82, G90,
G96, G102, G104, G134, G136, G147, G172, G179, G198, G199, G216, G224, G228,
G233, G240, G241, G260, G274, G283, G340, G341, G344, G350, G361.

13 + 14 + 6 + 6 + 30 = 69.

### 9.2 What this pass built

**§33/§34 — the local prefix tier (G204, G214, and the defect under G210).**
The SWR cache was keyed by the WHOLE query string, so it only ever answered a
query the user had typed before, character for character. Typing forward — "ba"
→ "ban" → "bang" — missed on every keystroke even though the answer for the
shorter prefix was in the map, and §33's middle rung ("1 char → local/cache
prefix match") had no substrate at all: a miss went straight to the network.
Meanwhile `queryNormalization.ts` already held a diacritic/stroke/alias fold
and `matchesGeographicQuery`, fully unit-tested, with **no production
consumer** — group (b) exactly.

`travel-buddy-standalone/src/platform/input-assistance/services/suggestionCache.ts:194#longestPrefix`
finds the longest cached STRICT prefix of the typed text, by constructed key
rather than by parsing keys apart (the fieldId segment can itself contain the
`|` separator — the §22 AI variant appends a JSON blob — so splitting a key is
not safe). The empty prefix is deliberately in range, because a field's
zero-state list is cached under `''` and is exactly the local list a
one-character query should be narrowed out of.
`travel-buddy-standalone/src/platform/input-assistance/services/suggestionRanking.ts:94#narrowToQuery`
narrows those rows to the typed text. It is **strictly subtractive** — it can
only drop rows, never add, reorder, re-score or rewrite one — so §42's "the
server is the ranking authority" is untouched; it decides only which of the
rows the server already returned survive another keystroke. Query-derived rows
are never reused at all
(`travel-buddy-standalone/src/platform/input-assistance/services/suggestionRanking.ts:71#LOCALLY_REUSABLE_TYPES`):
a `completion` carries the old text in `replacementText` and would submit it, a
`correction`/`validation` judged a string the user has since changed, an
`ai_suggestion` was written for it. The hook consults both at
`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:284#localTier`.

**§33 — network loss retains the rows (G210).** The `unavailable` branch called
`setSuggestions([])`. §33 asks for the opposite in the same sentence: *"retain
local/cached suggestions"* and explicit degraded behaviour. The degraded state
was right and the retention was inverted — the last good rows were discarded at
the one moment the user cannot get new ones. It now serves the narrowed local
list at
`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:444#const mayRetain`,
and with nothing local to retain it is `[]`, the old behaviour exactly.

**§29 is not weakened by any of this, and that is checked rather than asserted.**
The local tier reads the same process-global cache the §8 `privacyClass` gate
guards, so an uncacheable field (`personal` / `sensitive` / `private_message`)
neither writes to it nor reads from it here. The test that proves it seeds the
cache DIRECTLY for `telegraph_recipient` and asserts the hook still serves
nothing, which isolates the read guard from the write guard instead of leaning
on the write guard to make the read guard look correct.

**§46 — the selection result is announced (G324).** `handleSelect` emitted
telemetry, applied the replacement text and closed the overlay: three state
changes, none of them perceivable. A screen-reader user heard the list vanish
and nothing else.
`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:125#selectionAnnouncement`
is the sentence and
`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:393#announceForAccessibility`
is the call. The `applied` argument is load-bearing, not decorative: a row
carrying `replacementText` rewrites the field under the cursor and a row that
does not (an action, a validation, a caller that handled insertion itself)
leaves it exactly as typed. Announcing "Field updated" in the second case would
be a false statement about the user's own text, which is worse than silence.

**§46 — a non-colour active indicator (G329).** The keyboard-active row
differed from every other row by `backgroundColor` alone, so a sighted user who
cannot resolve that hue had no way to tell which row Enter would take;
`accessibilityState.selected` serves assistive tech and does nothing for them.
`travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:90#activeSlot`
adds a second channel: a caret glyph present on the active row and absent
everywhere else. Presence/absence of a mark survives any colour vision, any
contrast setting and a greyscale screenshot. The slot keeps its width either
way so arrowing down the list does not reflow the text, and the caret is hidden
from assistive tech
(`travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:96#ia-row-active-marker`)
because `selected` already carries the fact and a second reading of it is noise.

**This is also the FIRST accessibility test in the layer.** §46's closing note
in §4 records that all 24 existing test files were listed and none referenced
`accessibilityLabel`, `accessibilityRole` or any a11y assertion. Two §46 rows
were BUILT-BUT-WRONG underneath that silence.
`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx:126#NON-COLOUR marker`
is where it stops being silent.

**§18 — "on the way" could not split a sequence (G115).** §18 names six
sequence operators; five split. `extractGeo` runs on the whole query BEFORE
`splitSequence` and used to `strip` this one out as its `along` relationship,
so by the time the splitter ran there was nothing left to split on: *"food on
the way to the club"* parsed as ONE stage. The phrase is genuinely both
operators — §18 lists it under sequence, `extractGeo` reads it as a
relationship — and it is now recorded as the relationship at
`artifacts/api-server/src/lib/inputAssistance/semanticParser.ts:431#ALONG_RE`
and left in place for
`artifacts/api-server/src/lib/inputAssistance/semanticParser.ts:513#ALONG_RE`
to consume. The regex is shared, not retyped, so the two readings can never
drift into covering different phrases. A one-stage query is unchanged: the
splitter drops its own separators, so *"coffee along the way"* still yields one
stage with raw `coffee`.

### 9.3 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| G204 | W | **C** | §33's tier ladder has its middle rung. `suggestionCache.ts:194#longestPrefix` + `suggestionRanking.ts:94#narrowToQuery` are consulted at `useInputAssistance.ts:284#localTier` BEFORE the network answers, so a keystroke past a cached prefix renders locally instead of showing nothing until a round trip completes. The revalidation request still goes out — that is SWR, and the hook's own header has always said "still server-assisted if minChars ≤ 1". Proven at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localTier.component.test.tsx:121#renders local rows before the server answers`. |
| G214 | W | **C** | §34 "prefer local: cached city prefix matching" has a prefix index. The row's exact complaint — *"the SWR cache is keyed by the whole query string … There is no prefix index"* — is answered by `suggestionCache.ts:194#longestPrefix`, which is O(len(query)) O(1) lookups, longest prefix first, TTL- and coordinate-respecting. The fold that makes "danang" match "Đà Nẵng" and "hcmc" match "Ho Chi Minh City" is the pre-existing `queryNormalization`, now reached for the first time. |
| G210 | W | **C** | §33 "network loss: retain local/cached suggestions **and** explicit degraded behaviour" — both halves. The degraded half was already exact; the retention half was inverted (`setSuggestions([])`). `useInputAssistance.ts:447#setSuggestions` now retains the narrowed local list while still setting `unavailable`. Proven at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localTier.component.test.tsx:133#RETAINS`. |
| G324 | W | **C** | §46's fourth announcement exists. Purpose, count and active row were already wired; the selection result was not. `SmartInput.tsx:396#announceForAccessibility` speaks it, and `SmartInput.tsx:396#selectionAnnouncement` says "Field updated" only when the field really was rewritten. Proven at `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx:247#never claims it did`. |
| G329 | W | **C** | §46 "non-color-only state indicators". The active row now carries a caret glyph as well as its background tint (`EntitySuggestionRow.tsx:90#activeSlot`), so the state survives greyscale. The caret is hidden from assistive tech on purpose — `accessibilityState.selected` already carries it. |
| G115 | W | **C** | §18's sixth sequence operator fires. `semanticParser.ts:431#ALONG_RE` records the relationship without consuming the phrase, and `semanticParser.ts:513#ALONG_RE` splits on it, so *"food on the way to the club"* is two stages and still `along`. Proven at `artifacts/api-server/src/test/inputAssistanceSemanticIntent.test.ts:324#on the way`. |

Six rows, all W → C. **CONSTRUCTED% does not move** — these were already
counted as constructed, which is exactly what made them the gap.

### 9.4 §44 telemetry: what blocks it, precisely

The brief that commissioned this pass asked for the §44 emitters and described
them as "nine rows sitting at W because the sink is `() => {}`". **They are
not at W. G311 and G313–G320 are `N`** — no call site exists at all — and §8.8
declined to add the call sites for a stated reason: doing so would move them
**N → W**, which widens the very gap this pass exists to close. That reasoning
still holds and this pass did not add them either.

The row that *is* at W is **G306**, and its failing half is the destination.
The question §9 was asked to settle is whether that destination can be given
"on this branch with no migration and no flag". **It cannot, and here is the
mechanical reason rather than an opinion:**

1. **There is no table.** `ls artifacts/api-server/src/migrations | grep -iE
   'input|telemetry'` returns five files. Three are sibling lanes' telemetry
   ingests — the Map, Passport and Wall telemetry-event migrations, numbered
   2202, 2287 and 2308 — and two are §35 selection memory
   (`artifacts/api-server/src/migrations/2258_input_selection_history.sql:1#input_selection_history`)
   and a Map refusal event. **There is no §44 events table in the migration set
   at all.** Not unapplied: absent. The three sibling migrations are named by
   number rather than cited by path on purpose: they are other lanes' files, and
   watching them would age THIS census every time Map, Passport or Wall touch
   their own telemetry.
2. **Every sibling that closed this closed it WITH a migration.** Map, Passport
   and Wall each shipped a table, a route and a collection flag. The Passport
   ingest says so in its own header: *"With `passport_telemetry_enabled` OFF
   (its shipped state) every accepted event is still a no-op inside
   `recordPassportEvent` — the route is the transport, the flag is the
   collection decision."* A §44 destination built to that pattern needs all
   three of the things the brief excludes.
3. **The one destination that does exist is itself dead.** `/input-assistance/select`
   writes `input_selection_history`, and `src/scripts/checkProductionDrift.ts`
   classifies that table `"unapplied"`, *"In portava-ci, absent from
   production."* So the lane's only existing write path is the ☠prod group (d)
   already knows about.
4. **A device-local sink would be a `⌀`.** The alternative to a server is to
   keep the events on the device — but §42 makes ranking server-owned, so
   nothing on the client could consume them, and a sink whose only reader is
   itself is the same black hole with a longer name.

So **G306 stays W**, and G5, G14, G263, G323 and G355 stay W with it. That is
six rows this pass could have made *look* better by emitting nine more events
into nothing, and did not. The honest statement is the one §8.8 already made
and this pass re-verified: **§44 is an owner decision about a migration, not a
coding gap.**

### 9.5 Evidence found false, verdicts unchanged

| id | was | now | why |
| --- | --- | --- | --- |
| G233 | W | **W** | Verdict stands; **half the stated evidence is now false.** The row reads *"the verification flags are dropped before projection (G180), so a viewer cannot even tell the real account from the copy."* They are not dropped. §8's G180 build added `artifacts/api-server/src/lib/inputAssistance/projection.ts:164#verified` and `:165#official`, and `travel-buddy-standalone/src/platform/input-assistance/components/suggestionBadges.ts:43#Official` renders both as badges — so a viewer CAN now tell them apart, and §8's `applyTrustConfidence` additionally ranks the verified account above the copy. What is still true is the row's first clause, and it is the whole reason the verdict does not move: **nothing in the suggestion path detects or demotes an impersonating handle.** No confusable/homoglyph comparison exists anywhere in the layer. The row is W for one reason now, not two. |

**A second falsity, and it is larger than one row.** §4's citations into the
files this pass edited do not resolve, and — checked rather than assumed —
**most of them did not resolve at the base commit either.** Three, opened at
`f8384ea5` before a line of this pass was written:

- G307 points at SmartInput.tsx line 170 for the `input_opened` emit. Line 170
  held `autoCapitalize={textInputProps.autoCapitalize ?? 'none'}`.
- G309 points at useInputAssistance.ts line 161 for `suggestion_request_started`.
  Line 161 was blank.
- G329 points at EntitySuggestionRow.tsx lines 97 to 99 for `rowActive`. Those
  three lines held closing JSX.

All three verdicts are right — the emitters and the style rule do exist, at
`SmartInput.tsx:474#input_opened`, `useInputAssistance.ts:329#suggestion_request_started`
and `EntitySuggestionRow.tsx:67#rowActive`. What is wrong is every pointer.
**This is what the UNANCHORED ceiling is for and it is why that ceiling must
keep falling:** `check:doc-citations` caught all three of the *anchored*
citations this pass invalidated and repointed them; it caught none of the ~60
unanchored ones, because a bare `path:line` carries nothing that can be
checked. §4 is deliberately NOT rewritten — it is a measurement taken at a tree,
and editing it to match a later one is the habit this census refuses — but no
reader should take an unanchored §4 pointer as a coordinate. Every citation
§9 adds is anchored.

### 9.6 Mutations applied, watched go red, reverted, `cmp`-verified

Thirteen. Each was applied to the real file, the named suite was run and
watched fail, the file was restored from a backup taken before the edit, and
`cmp` compared the two byte-for-byte (clean in every case).

| mutation | suite | failures |
| --- | --- | --- |
| `suggestionCache.ts`: scan prefixes from `n = q.length` (include the exact key) | raceAndCache | 1 |
| `suggestionCache.ts`: scan prefixes shortest-first | raceAndCache | 1 |
| `suggestionRanking.ts`: drop the `LOCALLY_REUSABLE_TYPES` gate | raceAndCache | 1 |
| `suggestionRanking.ts`: `narrowToQuery` returns its input unfiltered | raceAndCache | 3 |
| `useInputAssistance.ts`: restore `setSuggestions([])` in the `unavailable` branch | localTier | 1 |
| `useInputAssistance.ts`: delete the `if (localTier) setSuggestions(localTier)` block | localTier | 1 |
| `useInputAssistance.ts`: drop the `cacheable` guard on `localTier` | localTier | 1 |
| `SmartInput.tsx`: delete the `announceForAccessibility` call | suggestionAccessibility | 2 |
| `SmartInput.tsx`: pass a literal `true` for `applied` | suggestionAccessibility | 1 |
| `EntitySuggestionRow.tsx`: never render the caret | suggestionAccessibility | 3 |
| `EntitySuggestionRow.tsx`: render the caret unconditionally | suggestionAccessibility | 2 |
| `semanticParser.ts`: restore `strip(ALONG_RE)` in the `along` branch | semanticIntent | 1 |
| `semanticParser.ts`: drop `ALONG_RE.source` from `SEQUENCE_SPLIT_RE` | semanticIntent | 3 |

**Two assertions that could not have failed were caught while writing them, and
are recorded here rather than quietly fixed** — §8.6 found one of this shape (a
trust ceiling satisfied by a term that does nothing) and asked the next pass to
look for more.

1. **The negative caret assertion.** RNTL's queries exclude
   accessibility-hidden elements by default, and the caret is deliberately
   hidden from assistive tech. "An inactive row carries no marker" therefore
   passed for a caret that WAS rendered — the mutation "render the caret
   unconditionally" left it green. Every caret query now passes
   `{ includeHiddenElements: true }`, including the negative one, and that
   mutation now fails.
2. **The announcement sentence tested without its call site.** The first draft
   asserted `selectionAnnouncement`'s output and spied on `AccessibilityInfo`
   in isolation. Both would have stayed green with the call deleted from
   `SmartInput` — a perfect sentence nobody speaks, which is the exact state
   §46 was BUILT-BUT-WRONG in. The suite now drives the real `SmartInput`,
   presses a real row, and asserts what left the component.

A third, smaller one is worth naming because it wasted a run: RNTL 14.0.1's
`render` is ASYNC. An un-awaited `render` returns a Promise whose query methods
are `undefined`, which surfaces as a confident-looking `TypeError` rather than
as a failed assertion. Both new suites await it.

### 9.7 Restated headline

> | Measure | was (§8.7) | now (§9) |
> | --- | --- | --- |
> | **Denominator — testable requirements** | 373 | **373** |
> | BUILT-AND-CORRECT | 237 | **243** |
> | BUILT-BUT-WRONG | 69 | **63** |
> | NOT-BUILT | 63 | **63** |
> | CANNOT-VERIFY | 4 | **4** |
> | **CONSTRUCTED%** = (C+W)/373 | 82.0 % | **306 / 373 = 82.0 %** |
> | **CORRECT%** (raw) = C/373 | 63.5 % | **243 / 373 = 65.1 %** |
> | **CORRECT% (spec-attributable)** = (C−23ᵖ)/373 | 57.4 % | **220 / 373 = 59.0 %** |
> | **THE GAP** = W/373 | **18.5 %** | **63 / 373 = 16.9 %** |
> | CANNOT-VERIFY share | 1.1 % | **4 / 373 = 1.1 %** |

243 + 63 + 63 + 4 = 373, so the four buckets still sum to the denominator and
`check:census-integrity`'s strictest rule stays switched on. The constructed
figure is **identical** before and after, deliberately: a pass that closes the
correctness gap cannot move it, and any pass that claims both numbers rose by
the same work has counted something twice.

None of the six moved rows carries `ᵖ`. The prefix tier reuses pre-existing
fold helpers, but the tier that consumes them did not exist yesterday, so the
spec-attributable count rises by the full six and the `ᵖ` population is still
the same 23 §8.3 lists.

**P25 — what would turn this red?** Any of: a `check:census-integrity` run
where the four buckets stop summing to 373; any of the thirteen mutations in
§9.6 being applied and its named suite staying green; `check:doc-citations`
finding an anchor absent from the first line of a cited range; or a reader
opening `suggestionCache.ts:194#longestPrefix` and finding that the hook does
not call it — which is the failure mode group (b) exists to name, and the
reason both new rows are proven through the hook rather than through the pure
function alone.

### 9.8 CEILING — what was not built, and why

**Nothing in §9.2 is behind a flag or a migration**, so all six rows are true on
every deployment that runs this code. The same caveat §8.8 attached applies
unchanged and is not weakened by repetition: built on a branch is not merged,
merged is not deployed, deployed is not in a shipped app binary, and the §46
work reaches a human only where a screen mounts the SDK row — **8 fieldIds of
24**, by this census's own inventory.

Carried forward from §8.8 and **re-checked**, not assumed:

1. **§48 capability handshake (G343).** The reasoning still holds. There is
   still exactly one client;
   `travel-buddy-standalone/src/platform/input-assistance/search/smartActions.ts:52#DISPATCHABLE_ACTION_TYPES`
   is still the single closed set, and the actions outside it are still
   `share_entity` / `drop_pin` (no producer, G303) and `open_compass` (whose
   rows carry `replacementText` and are usable as text anyway). A handshake
   that filters nothing is a `C ⌀`, and a `⌀` bought with a day of work is
   worse than an honest `N`. **Left as is, on purpose.**
2. **§32 client static dictionaries (G197 / G212).** Still unreachable, and the
   §8.4 field inventory is what proves it: the three contexts with
   `offlinePolicy: 'static_dictionary'` are `country_picker`, `language` and
   `interest`, and none of them is mounted.
3. **§20 distance (G176).** Still an owner decision, not a coding one, and §8.5
   already recorded that the row's stated evidence is false in the other
   direction: there is no `distanceKm` on `SearchResult` to be "dropped by the
   whitelist". Not built.
4. **§24 paste (G154–G162, G337), §25 dictation (G163), §30 precedence (G192).**
   Untouched, for §8.8's reasons.
5. **§44 emitters and the §45 loop.** §9.4.

**What §9 chose not to build inside its own reachable groups, and why** — this
is the part a reader should hold against it:

- **§20's constraint filter (G122/G124/G125) was examined and deliberately not
  wired.** It is the most tempting item in group (b): a correct, mutation-proven
  `filterInfeasibleCandidates` with exactly one caller, and three W rows behind
  it. It was not wired because the wiring would have been **vacuous**, and that
  was checked rather than guessed: the function's soft half REORDERS candidates
  feasible-first, and `orderSuggestions` re-sorts everything afterwards by
  `TYPE_RANK` then confidence, so a pre-projection reordering survives only as a
  stability tiebreak among rows that already tie on both keys. Its hard half
  (`blocked` / `sensitiveExact`) is already enforced upstream by the §29 gate and
  by `gemSearchPosition`. Three rows of "constructed" bought with a call whose
  effect the next sort erases is the same trade §8.8 refused for telemetry, and
  it is refused here for the same reason. **Making those rows true needs the
  demotion expressed as a confidence term, the way §15's TemporalFit already is
  — that is a real build, and it is the single best-value item left in group
  (b).**
- **G211 (virtualization) was left alone.** Swapping the overlay's `ScrollView`
  for a `FlatList` is an afternoon and would move a row. With
  `maxSuggestions ≤ 8` on every context it would virtualize nothing that needs
  virtualizing, and this pass preferred four defects that change what a user
  actually gets.
- **G199/G261 (device-local recents) were scoped and dropped.** AsyncStorage is
  already a dependency and already mocked in the harness, so persisting
  `suggestionHistory` is small. It was dropped because the module has **no
  production consumer at all** — persisting an unread store would have produced
  a second `⌀`, and wiring the consumer (record on select, serve as zero-state)
  is a larger build than this pass had room for. It is the best-value item left
  in group (e).

### 9.9 Scope and freshness

`head_commit` moves from `579694d6` to `90a515a6`, the commit §9 measures and
builds. `579694d6` carried **no** acknowledgement of its own, so unlike §8's
re-declaration nothing was spent here.

Three paths join this census's `CENSUS_SCOPE` entry, on §8.9's rule that a
census must watch what it cites:
`artifacts/api-server/src/test/inputAssistanceSemanticIntent.test.ts`,
`platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx`
and `platform/input-assistance/hooks/__tests__/useInputAssistance.localTier.component.test.tsx`.
`lib/inputAssistance/semanticParser.ts` is already covered by the directory
entry. The three files §9 changed on the client — `suggestionCache.ts`,
`suggestionRanking.ts`, `useInputAssistance.ts`, `SmartInput.tsx`,
`EntitySuggestionRow.tsx` and `raceAndCache.test.ts` — were all already watched.

**Cross-lane.** Only **census-discovery** needed an acknowledgement, and only
for one file: it watches `lib/inputAssistance/` as a directory and this pass
changed `semanticParser.ts` inside it. Its entry is extended with an argument,
not a filename: that `extractGeo` still sets `relationship = 'along'` off the
same regex — `ALONG_RE` is that regex extracted verbatim, not rewritten — and
that `splitSequence` drops its own separators, so a query with no stage after
the operator yields byte-identical stage text. **The residual is stated there
rather than glossed:** a query that DOES carry a following stage now parses as
two stages, `parsed.sequence` flips to true, and a second `StageIntent` appears.
That is a real behaviour change and is not argued as a no-op; it cannot move a
Discovery verdict only because `grep -rn semanticParser` over
`artifacts/api-server/src` resolves to `lib/inputAssistance/` and its tests and
to nothing under `routes/discovery*`.

**census-compass needed nothing.** It watches `lib/inputAssistance/projection.ts`
and `semanticIntent.ts` by name; this pass changed neither. The residual §8.9
recorded against it — that the trust term is NOT the identity for a row carrying
`verified` or `isOfficial` — is unchanged by §9 and still stands exactly as
written.

---

## 10. The `90a515a6..HEAD` re-read of `routes/discoverySearch.ts`

§9 declared `head_commit` `90a515a6`. One counted file has moved since:
`artifacts/api-server/src/routes/discoverySearch.ts`, +290 / −27 across seven
hunks. This section is the re-read that freshness asks for. **It moves no
verdict and no headline number** — §8.7's table stands unchanged — and its
whole output is a correction to *pointers*, plus one count in §2's inventory.

### 10.1 What the diff actually contains

| hunk | at (HEAD lines) | what changed | rows that could care |
| --- | --- | --- | --- |
| 1 | `searchCandidates.ts:49-59#nameVisibilitySet` | import swap: `presentedName` out, `buildListIdentityProjections` in, `resolvePlaceIdBridge` added | none |
| 2 | `searchCandidates.ts:100-111#SEARCH_TYPES` | `SEARCH_TYPES` gains a ninth Map-spec §27 heading, `"saved"` — 17 wire types become 18 | G218, G220 |
| 3 | `searchCandidates.ts:375-379#chunkIds` | new `chunkIds` paging helper (PostgREST `.in()` URL length) | none |
| 4 | `searchCandidates.ts:635#buildListIdentityProjections` | `searchTravelers`' inline identity assembly moved into `services/passport/PassportConsumerProjections.ts:1190#buildListIdentityProjections`; hunk is net zero lines | G101, G180 |
| 5 | `searchCandidates.ts:1317-1509#searchSaved` | a new viewer-scoped `searchSaved` lane, ~238 lines, reading `wishlist_places` + `discovery_place_saves` | G128, G129, G186 |
| 6 | `searchCandidates.ts:2380#searchSaved` | `dispatchSearch` gains `case "saved"` | G218, G220 |
| 7 | `searchCandidates.ts:2425#FAN_LIMIT` + `:2412#deliberately` | the `type=all` fan-out comment: 17 of 18 types fan out, `saved` deliberately excluded | G220 |

Nothing else in the file changed. No gem predicate, no `visibility` gate, no
`sanitizeQuery`, no static dictionary, no `searchCountries` aggregation, no
`matchTier`, no `rankCombined` (which is not even in this file — see 10.3).

### 10.2 Why no verdict moves, hunk by hunk

**Hunks 2, 6 and 7 — the `saved` lane cannot reach this layer.** The obvious
worry is that an eighteenth search type widens what the Global Input
Intelligence gateway dispatches, and it does not. `dispatchTypes` is typed
`lib/inputAssistance/entityMap.ts:16#DispatchSearchType`, an **explicit**
seventeen-member union that does not contain `saved`, and the only producer of
those values is `lib/inputAssistance/entityMap.ts:35#ENTITY_TO_SEARCH`, a
`Record<EntityType, DispatchSearchType>` — so a search type with no `EntityType`
mapped onto it is unreachable by construction, not by convention. `entityMap.ts`
is **byte-identical** between `90a515a6` and HEAD (`git diff` returns empty), so
this is a property of the merged tree and not an inherited claim. G218 and G220
therefore still describe a seventeen-type dispatch, and their `ᵖ` still holds.

That also disposes of G129 and G186 without needing the whitelist argument:
`searchSaved` does put `lat` / `lng` on `metadata` (`searchCandidates.ts:1477#lat:`
and `searchCandidates.ts:1477#lat:`), but no `saved` row can arrive at
`projectSearchResult`. And
had one arrived, it would change nothing: `metadata` is not in the §42 whitelist
(`lib/inputAssistance/projection.ts:158#display-safe`), which is G186's entire
content, and `searchPlaces` (`searchCandidates.ts:1184#lat:`), `searchEvents`
(`searchCandidates.ts:790#metadata:`) and `searchCities`
(`searchCandidates.ts:2025#metadata:`) already carried the same keys before this
diff. G129's structural claim — `InputSuggestion` has no
coordinate field — is about `lib/inputAssistance/types.ts`, which this diff does
not touch.

**Hunk 4 — the identity move is behaviour-preserving on this caller.** The four
rules that left `searchTravelers` were re-read at their destination rather than
taken on trust: `presentedName` is the same canonical helper
(`PassportConsumerProjections.ts:1215#presentedName`); `nameAllowed` is
`isSelf || allowedRealNames.has(id)`, the old `p.id === userId ||
allowedNames.has(...)`; `avatarUrl` is `(!lockedPreview && showAvatar) ?
avatar_url : null`, the old expression verbatim; and `verified` is `prof.verified
=== true`, which agrees with the old `(p.verified) ?? false` on every boolean and
null. The one genuine difference is the projection's added `isSelf` exemption in
`lockedPreview` and `showAvatar` — and it is unreachable from here, because
`searchTravelers` excludes the viewer at `searchCandidates.ts:553#.neq("id",`
before any of it runs. G101 and G180 rest on `verified` / `is_official` being
SELECTED and surviving to the row: the select at
`searchCandidates.ts:551#is_official,` is untouched, `verified` is still assigned
at `searchCandidates.ts:677#verified:` and `isOfficial` still comes straight off
the row at `searchCandidates.ts:678#isOfficial:`. §8.4's producer for G101,
`lib/inputAssistance/rankingSignals.ts:130#applyTrustConfidence`, reads those two
fields off `SearchResult` and is not in this diff.

Hunk 4 also cannot reach G95: `rankCombined` is not in this file.

**Hunks 1 and 3 are inert** — an import line and an unexported array-paging
helper with no policy content.

### 10.3 Twenty-nine pointers repointed across 23 rows, and what they really named

The merge that produced HEAD advanced this census's `discoverySearch.ts` line
numbers by a MECHANICAL offset (+18 below the new lane, +250 above it). That is
correct for the citations §8.3 had already anchored — all of them still resolve,
which is the anchor form earning its keep for a second time. It is **not**
correct for the unanchored ones in §4, and re-reading them at HEAD found that
every one lands on unrelated code. Most were already wrong at `90a515a6`, and
several were already wrong when §8.3 said so in passing ("the old pointer, lines
960–962, is stale by 224") without repairing the §4 rows that carried them. They
are repaired here, by reading the merged tree for the exact line — never by
offset and never by nearest candidate — and every one now carries an ANCHOR so
the next move is loud.

The measurement, so the claim is checkable: before this pass the document held 49
resolved citations into `routes/discoverySearch.ts`, of which 20 were anchored —
all 20 still resolve, across a 263-line shift — and **29 were unanchored. All 29
were wrong.** After it, every citation into the file is anchored and holds.

| cited row | old pointer (dead) | now | what the old pointer actually named at HEAD |
| --- | --- | --- | --- |
| G31 | line 980 | `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` | a bare `);` |
| G62 | lines 107-109 | `lib/inputAssistance/searchCandidates.ts:125-127#sanitizeQuery` | three import specifiers |
| G68 | lines 978-980, and `gemSearchPosition` "241-255" | `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` + `:260-274#gemSearchPosition` | the hidden-gem blocked/age filter, not the select |
| G70 | lines 622, 724-725, 806-826 | `lib/inputAssistance/searchCandidates.ts:710#visibility`, `:891#visibility`, `:892#show_in_discovery`, `:1052-1055#admitted:` | a friendship predicate; a comment; a `tripFit` metadata bag |
| G71 | line 488 | `lib/inputAssistance/searchCandidates.ts:558#buddy_verified_at` | a JSDoc line about a cache |
| G73 | lines 1827-1828 | `lib/inputAssistance/searchCandidates.ts:2401-2402#COMMON_LANGUAGES` | the city-dedupe loop in `searchCities` |
| G95 | line 1800, in the wrong file | `lib/inputAssistance/searchQueryHelpers.ts:257-262#userCity` | `.eq("is_private", false)` — and see below |
| G101 | line 481 | `lib/inputAssistance/searchCandidates.ts:551#is_official,` | a comment about the `type=all` fan-out |
| G126 | lines 806-826, 724-725 | `lib/inputAssistance/searchCandidates.ts:1052-1055#admitted:`, `:891#visibility` + `:892#show_in_discovery` | as G70 |
| G129 | line 980 | `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` | a bare `);` |
| G180 | line 481 | `lib/inputAssistance/searchCandidates.ts:551#is_official,` | as G101 |
| G185 | lines 622, 724-725, 806-826 | `lib/inputAssistance/searchCandidates.ts:710#visibility`, `:891#visibility`, `:892#show_in_discovery`, `:1052-1055#admitted:` | as G70 |
| G190 | line 980, and `gemSearchPosition` "241-255" | `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` + `:260-274#gemSearchPosition` | as G68 |
| G197 | lines 1827-1828 | `lib/inputAssistance/searchCandidates.ts:2401-2402#COMMON_LANGUAGES` | as G73 |
| G220 | lines 1797-1830 | `lib/inputAssistance/searchCandidates.ts:2281#dispatchSearch` + `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2353#case "travelers":` | the `searchCities` profile select |
| G277 | lines 1664-1685 | `lib/inputAssistance/searchCandidates.ts:2134#searchCountries` + `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2146#.ilike("home_country", pat)` | a `catch { return []; }` |
| G278 | line 1818 | `lib/inputAssistance/searchCandidates.ts:2376#searchPlaces` | `let skipped = 0;` |
| G279 | line 1819 | `lib/inputAssistance/searchCandidates.ts:2384#searchHiddenGems` + `:260-274#gemSearchPosition` | a `for` header |
| G281 | line 1810 | `lib/inputAssistance/searchCandidates.ts:2369#searchTrips` | a fail-closed comment |
| G282 | line 1806 | `lib/inputAssistance/searchCandidates.ts:2362#searchEvents` | `.eq("allow_profile_discovery", false)` |
| G283 | lines 1802 and 488 | `lib/inputAssistance/searchCandidates.ts:2354#searchTravelers` + `:558#buddy_verified_at` | a `.limit(...)`; a cache JSDoc |
| G337 | lines 107-109 | `lib/inputAssistance/searchCandidates.ts:125-127#sanitizeQuery` | as G62 |
| G363 | line 980 | `lib/inputAssistance/searchCandidates.ts:1551#sensitivity_level,` | a bare `);` |

**One of those was wrong about the file, not the line.** G95 cited
`discoverySearch.ts` for "applies the city boost in `rankCombined`".
`rankCombined` is defined in `lib/inputAssistance/searchQueryHelpers.ts:227#rankCombined`
and its city tiebreak is `searchQueryHelpers.ts:257-262#userCity`;
`discoverySearch.ts` only imports and calls it. No mechanical offset could ever
have found that, and §8.3 did not: it re-anchored G95's `gateway.ts` half and
dropped the second half rather than repairing it. The verdict is unaffected —
the boost exists and is applied — but the row now points at the code.

### 10.4 One inventory count corrected

§2's file inventory described `routes/discoverySearch.ts` as "`dispatchSearch` +
all 17 per-type searchers". Hunk 2 makes that 18. The row now says 18 and names
`searchSaved` as the one this layer cannot reach, so the number in §2 and the
seventeen-type claim in G220 no longer look like a contradiction. **This is a
count in a scope table, not a requirement verdict**: no `G` row's bucket changes,
the denominator is still 373, and §8.7's headline is untouched.

### 10.5 Freshness

`head_commit` is **not** re-declared here. This section re-read one file against
`90a515a6..HEAD`; it did not re-measure the other 98 the census cites, and
declaring HEAD would report FRESH about rows nobody reopened — the thing §8.9 and
the header row both refuse. The ledger entry for this census instead names
`since=90a515a6` and carries the argument above per file. The spent
`579694d6` entry, which §9 superseded when it re-declared `head_commit`, is moved
to the ledger's `retired` array rather than deleted, so the two arguments it
carried survive their acknowledgement.

---

## 11. Phase 11 — the Input Intelligence lane

Worked at `7d1f2d498` (PR #483 head + the v2 spec install) in `wt-483`, alongside
six other architecture lanes in the same working tree. **19 rows move W→C or
N→C and one moves N→W**, every one of them by code and a mutation-proven test —
no row in this section moves by re-reading, re-labelling or re-scoping. Where a
row stayed W, N or `?`, this section says what would settle it and who can
supply it, because a gap with no named owner is a gap nobody will close.

### 11.0 What this pass chose, and why

§5 says the programme is good where §51 drew a phase and largely absent where it
did not. §9 worked the phase-scoped `W` column. **This pass deliberately went the
other way**: 11 of its 19 moved rows sit in sections §51 never scoped — §10's
three normalization clauses (§51 scoped §10 only as "the diacritic/trigram DB
work", which is G57's migration and not these), §36's stuffing control, and
seven of §44's declared-never-emitted telemetry arms. That is the half of the
spec §5 says nobody planned for, and it is where the cheap rows were.

Four clusters were built. Every one is ADDITIVE by construction: each new signal
is the identity transform on input that does not trigger it, so no query that
resolves today can change shape because of this pass. That property is asserted,
not assumed — three of the four end-to-end suites carry an explicit CONTROL case
whose only job is to show that two rows are indistinguishable when the new
signal is absent.

### 11.1 Cluster A — the §40 QueryNormalizer, and three §10 clauses (G274, G61, G62, G63)

`lib/inputAssistance/queryNormalizer.ts` is new and is the service §40 names.
Before it, normalization was three unrelated helpers called inline in
`gateway.ts` — Discovery's alias table, Discovery's PostgREST guard, and the
location service's fold — and the client module that wanted the service said so
in a comment. It COMPOSES those three unchanged and adds what was missing:

| clause | producer | proved by |
| --- | --- | --- |
| Transliteration (G61) | `lib/inputAssistance/queryNormalizer.ts:167#export function transliterate` — a curated native-script exonym dictionary (`lib/inputAssistance/queryNormalizer.ts:69#NATIVE_CITY_NAMES`) for Han / Thai / Korean / Japanese / Arabic, plus a per-character Cyrillic / Greek / Thai romanizer that generalises past it | `กรุงเทพ` and `胡志明市` resolve to the stored Bangkok / HCMC rows, display spelling preserved |
| Emoji, per field context (G62) | `lib/inputAssistance/queryNormalizer.ts:225#export function stripEmoji` + `lib/inputAssistance/queryNormalizer.ts:246#export function stripsEmoji` — a picker strips, a caption does not | `"Sky Bar 🔥"` now finds the Sky Bar place; `"#🔥"` now answers with a `validation` row instead of silence |
| Keyboard typo tolerance with a confidence (G63) | `lib/inputAssistance/queryNormalizer.ts:305#export function weightedDistance` (Damerau-Levenshtein, adjacency-weighted through `lib/inputAssistance/queryNormalizer.ts:288#export function keyboardAdjacent`), `lib/inputAssistance/queryNormalizer.ts:339#export function typoConfidence`, `lib/inputAssistance/queryNormalizer.ts:350#APPLY_CONFIDENCE = 0.8` | `"bangkkok"` — not in `SEARCH_ALIASES` — resolves to canonical Bangkok |

**Why the correction is a SECOND attempt and not a rewrite.** The user's own
spelling always gets the first query; `lib/inputAssistance/gateway.ts:587#let correctionHelped = false`
only retries with the corrected key when that returned nothing, and only records
a correction ROW when the retry actually changed the result set. So a query that
resolves today cannot be rerouted, and the row never claims something the
results do not support. Two further refusals are load-bearing: an AMBIGUOUS
input — two vocabulary entries tied at the best distance — produces no
correction in either band (§19 says a tie is offered, never guessed), and an
`@handle` is never corrected at all, because a typo in a handle is a different
person.

### 11.2 Cluster B — §18 feasibility and §16 carryover as a CONSTRAINT (G122, G124, G125, G107, G96)

`filterInfeasibleCandidates` was a real, correct, already-mutation-proven
implementation with exactly one caller. This pass gave §18 its second caller
without giving it a second implementation:
`lib/inputAssistance/creation.ts:168#export function partitionByFeasibility` is
that function's own body, refactored into a three-way partition so a caller can
read the VERDICT rather than the order — which the main pipeline needs, because
it re-ranks by §9 type order afterwards and a reordering would not have
survived. `lib/inputAssistance/taskContext.ts` is new: one bounded, fail-soft
read of the active task
(`lib/inputAssistance/taskContext.ts:90#export async function resolveTaskConstraint`)
and the classification over the request's candidates
(`lib/inputAssistance/taskContext.ts:176#export function classifyFeasibility`).

The verdict reaches ranking as a bounded confidence demotion
(`lib/inputAssistance/rankingSignals.ts:326#export function applyFeasibility`,
`lib/inputAssistance/rankingSignals.ts:320#INFEASIBLE_DEMOTION = 0.22`) plus the
§15 TripFit lift
(`lib/inputAssistance/rankingSignals.ts:337#export function applyTripFit`).
**Demotion, not removal, and the reason is stated rather than hidden**: this
pipeline's evidence is a city string on a projected row, weaker than the
creation flow's, and the privacy gate has already decided what the viewer may
see. §18 permits either action; the weaker evidence chooses the weaker one.

A GEOGRAPHIC row is exempt by construction
(`lib/inputAssistance/taskContext.ts:145#const GEOGRAPHIC_TYPES`) — a city row IS
another city, and a city picker inside a Bangkok Trip must still be able to offer
Da Nang.

### 11.3 Cluster C — two §15 signals that had no producer (G102, G106, G231)

`Diversity` (`lib/inputAssistance/rankingSignals.ts:291#export function applyDiversity`)
is the WITHIN-type term §15 names; the pre-existing per-type fan-out and §13's
reserved slot produce diversity ACROSS types as a side effect of slot
allocation, which is a different thing. `SpamRisk`
(`lib/inputAssistance/rankingSignals.ts:207#export function spamRisk`) is the §15
signal and, on the same code, §36's keyword-stuffing control (G231): repetition
above a prose floor, upper-case ratio, and separator-chained keyword lists,
combined by taking the strongest so a listing is not punished twice for one
habit. Both demote only. Neither can delete a row, and that is deliberate — a
false positive that removes a real venue is far worse than one that costs it two
slots, and this layer has neither the evidence nor the mandate to remove a
listing.

### 11.4 Cluster D — seven §44 events that were declared and never emitted (G311, G313, G314, G315, G316, G317, G318)

Of the fourteen names in `InputTelemetryEventName`, five had a call site. Seven
of the nine that did not now do, all from the REAL `SmartInput`:

| event | call site |
| --- | --- |
| `suggestion_rendered` | `components/SmartInput.tsx:309#emitSuggestionsRendered(telemetryField, suggestions)` |
| `validation_shown` | `components/SmartInput.tsx:311#if (validations > 0) emitValidationShown(telemetryField, validations)` |
| `suggestion_dismissed` | `components/SmartInput.tsx:300#emitSuggestionsDismissed(telemetryField, prev.count, focused ? 'no_results' : 'blur')` and `components/SmartInput.tsx:435#emitSuggestionsDismissed(telemetryField, shownRef.current.count, 'escape')` |
| `manual_value_kept` | `components/SmartInput.tsx:483#emitManualValueKept(telemetryField, value.trim().length)` |
| `raw_search_submitted` | `components/SmartInput.tsx:374#emitRawSearchSubmitted(telemetryField, (s.replacementText ?? value ?? '').length, true)` and `components/SmartInput.tsx:492#emitRawSearchSubmitted(telemetryField, value.trim().length, false)` |
| `correction_accepted` | `components/SmartInput.tsx:371#if (s.type === 'correction') emitCorrectionAccepted(telemetryField, s)` |
| `disambiguation_selected` | `components/SmartInput.tsx:372#if (s.type === 'disambiguation') emitDisambiguationSelected(telemetryField, s)` |

The impression is keyed by the id-SIGNATURE of the rendered list, so a re-render
of the same rows does not inflate the count;
`components/SmartInput.tsx:182#const shownRef` and its companion `acceptedRef`
close an impression so the same list can never land in both the accepted and the
ignored arm, which is the distinction §45's loop is built on. Every payload
carries a COUNT, a TYPE name or a LENGTH and never the text — asserted directly,
because these arms fire on captions and private messages too.

**EMISSION IS NOT MEASUREMENT, and this section does not pretend otherwise.**
The sink is still `() => {}`. In production these seven events are now produced
and dropped. G263, G306 and G355 stay `W` for exactly that reason, and inventing
a transport inside this layer would have been the worse answer, because the only
honest destination is a server endpoint that does not exist yet.

### 11.5 The W71 answer — does voice input exist?

`census-wall.md` W71 asks whether voice input and typo normalization use the same
global engine. The Wall lane proved its half and left this one open. **This lane
re-verified it at this tree rather than inheriting it, and the answer is: voice
input does NOT exist, and nothing in this tree plans it.**

Evidence, re-run here:

- `grep -rniE 'voice|speech|dictat|transcri|microphone'` over
  `artifacts/api-server/src/lib/inputAssistance/` — **exit 1, no match.**
- The same grep over `travel-buddy-standalone/src/platform/input-assistance/` —
  **exit 1, no match.**
- The client package declares no `expo-speech`, no `@react-native-voice/voice`
  and no `SpeechRecognition`. `expo-av` IS present and is a media-playback
  dependency, not a dictation transport.
- Every `voice` match in the client tree is WebRTC **voice calling**
  (`src/components/calls/`, and the events voice-room card)  — a
  different feature, which produces no transcript.
- There is no `voice` / `dictation` `InputContext`
  (`lib/inputAssistance/types.ts:32-61`), no feature flag, no stub, and §51
  scoped no phase for §25.

So the correct reading of W71 is: **the shared engine's typo normalization is
real and proven at the Wall, and there is no voice PRODUCER anywhere to route
through it.** The requirement (G163) is conditional on dictation existing and is
therefore correctly NOT-BUILT — not "wrong", not "partial", and not closable
from this layer. WHAT WOULD TURN IT RED: a dictation surface that hands its
transcript to
`lib/inputAssistance/queryNormalizer.ts:553#export function normalizeQuery` like
any other typed text — which, after §11.1, is a single call rather than a
re-implementation. Nothing else about G163 changes until somebody ships that,
and the Wall's own half needs no revision.

### 11.6 Mutation log — every one applied, watched go red, reverted

A test whose mutation leaves it green is recorded as worthless rather than kept.
Fourteen mutations were run; **all fourteen turned their named suite RED**, and
one weak test was found and rewritten before it was kept.

| # | mutation | suite | result |
| --- | --- | --- | --- |
| 1 | `ADJACENT_SUBSTITUTION_COST` 0.5 → 1 | `src/test/inputAssistanceGeoCore.test.ts` | RED (1) — the keyboard model stops distinguishing an adjacent slip |
| 2 | delete the Thai rows from `NATIVE_CITY_NAMES` | same | RED (2) |
| 3 | delete the `tied` guard in `bestCorrection` | same | RED (1) — an ambiguous input starts being guessed |
| 4 | `stripsEmoji` → always false | same | RED (2) |
| 5 | disable the gateway's typo retry | same | RED (2) |
| 6 | `buildHashtagValidation` → always null | same | RED (1) |
| 7 | `spamRisk` → 0 | `src/test/inputAssistanceRankingSignals.test.ts` | RED (4) |
| 8 | `applyDiversity` → identity | same | RED (1) |
| 9 | `classifyFeasibility` → empty verdict (the pre-change pipeline) | same | RED (3) |
| 10 | `applyTripFit` → identity | same | RED (1) |
| 11 | delete the `emitSuggestionsRendered` call | `components/__tests__/inputTelemetryFunnel.component.test.tsx` | RED (3) |
| 12 | `acceptedRef.current = true` in the render effect | same | RED (1) — accepted and ignored stop being distinguishable |
| 13 | drop the `!acceptedRef.current` guard on blur | same | RED (1) |
| 14 | `scrubProps` returns props unchanged | same | RED (1) |

**The weak test this found, and it is the same failure mode §9.6 warned about.**
The first draft of the §18 Trip-window assertion (G124) passed with mutation 9
applied. The reason was the fixture, not the code: the event search orders by
`starts_at` ascending, so the in-window event led on its own and the assertion
proved nothing. The fixture now seeds the out-of-window event EARLIER than the
in-window one, so the underlying search puts the wrong answer first, and the test
additionally asserts that the winner leads BY CONFIDENCE rather than by input
order. It then reddened under mutation 9. Recorded because §9.6 asked the next
pass to look for exactly this, and it was there.

### 11.7 Rows this lane examined and deliberately did NOT move

Each was opened at this tree and left where it is. The verdict column is
unchanged; what is new is a named blocker and a named owner.

| row | left at | what would turn it red, and who can supply it |
| --- | --- | --- |
| G263, G306, G355 | W | A telemetry POST target (the `routes/` owner — `routes/inputAssistance.ts` is not this lane's file) plus one `setTelemetrySink` call at app bootstrap. Until then nine event names have call sites and no destination. |
| G319 | N | `services/inputTelemetry.ts:271#export function emitActionCompleted` exists and is deliberately uncalled: selecting an action row OPENS a propose-only picker, and calling it "completed" there would make every abandoned picker a success. The global-search screen owner must call it on CONFIRM. |
| G320, G370 | N | `services/inputTelemetry.ts:284#export function emitDownstreamTaskCompleted` exists and has no caller. This layer cannot observe the outcome — the field is long gone when a trip is saved. One call each from `app/trip/new.tsx`, `app/events/create/index.tsx`, `app/telegraph/new.tsx`. |
| G5, G14, G322, G323 | W | All four need an OUTCOME signal to weigh against the acceptance boost. G322 moved N→W this pass because three of its four arms now exist; the fourth is G320 and the calibration step is still absent. |
| G365, G366, G367 | N | Their EVENTS now fire, which corrects the stated evidence on all three. The metrics are still not computed and cannot be until the events land somewhere (G263). Left N rather than moved, because "recorded into a no-op" is not recorded. |
| G163 | N | See §11.5. Voice does not exist. |
| G326 | N | Evidence corrected in the row; verdict stands, because `setAccessibilityFocus` still appears nowhere. Buildable inside this lane's paths and not built this pass. |
| G211 | W | Re-read and confirmed unchanged: `components/SuggestionOverlay.tsx` still renders a plain `ScrollView` with a fixed `maxHeight = 320`. Harmless while `maxSuggestions ≤ 8`, and still not the mechanism §33 asks for. |
| G305 | W | `search/smartActions.ts:35-43` excludes `open_compass` from `DISPATCHABLE_ACTION_TYPES` because the search bar has no dispatch target. Widening that set without also widening the SCREEN's dispatcher switch would create a dead chip, and the screen is not this lane's file — a two-file change needing the search-screen owner. |
| G6, G16, G359 | W | The four unmigrated engines live in `travel-buddy-standalone/src/hooks/` and `src/components/MentionInput.tsx`, outside this lane's paths. A ratchet forbidding a fifth would live in `src/scripts/`, the integration owner's directory. |
| G46, G109, G133, G303, G362 | N / W | Not attempted this pass. Each needs a producer, and for the Telegraph rows a registered field the composer actually mounts. Named here so the next pass need not re-derive the dependency: `share_entity` (G303) is the single missing producer that G133 and G362 both hang off. |

### 11.8 Mis-graded rows found, in both directions

| row | finding |
| --- | --- |
| G326 | **Evidence false, verdict right.** The row asserted that `AccessibilityInfo` and `accessibilityElementsHidden` appear NOWHERE under `platform/input-assistance/`. Both appear: `components/SmartInput.tsx:34#AccessibilityInfo` and `components/EntitySuggestionRow.tsx:94#accessibilityElementsHidden`, both added by §9's own G324/G329 build — so the row was contradicted by a pass that shares this document. The verdict survives on its other sentence (`setAccessibilityFocus` really is absent). Corrected in place. |
| G366, G367 | **Evidence now false, verdict right.** Both said their events "never fire". After §11.4 they do. Both stay `N` because the metric is still not computed, and saying so is the difference between a corrected row and a weakened one. |
| The top-of-document Headline | **Stale by two passes.** It read `230 / 69 / 70 / 4` while §8.7 said `237 / 69 / 63 / 4` and §9.7 said `243 / 63 / 63 / 4`. `check:census-integrity` reads the LAST stated headline, so the guard could not see it. Restated, with a note saying why the guard was blind to it. |
| §5's two tables | **Stale by three passes, now marked so in place.** Not silently patched — see the note there. |

### 11.9 CEILING — what this pass could not do, and the one check that is red around it

**Nothing built here is behind a flag or a migration.** All 19 moved rows are
true on every deployment that runs this code — which is not the same as saying
they are deployed. BUILT ON BRANCH IS NOT MERGED; MERGED IS NOT DEPLOYED;
DEPLOYED IS NOT FLAG-ENABLED. The 16 `☠prod` rows are untouched and none moved.

**A check that was red mid-pass, and is not any more — recorded because the
reason matters.** For part of this pass `pnpm run typecheck:tests` in
`artifacts/api-server` exited 2, and not because of any file in this lane. A
guard added to the shared test-typecheck ratchet script during this wave
correctly refuses to record a baseline when the program contains a TS1xxx
SYNTACTIC error — TypeScript stops before semantic checking for the WHOLE
program when one file will not parse, so every other file would read as
"improved" and `--update` would have written 864 real ceilings down to nothing.
One non-input test file (src/test/geofence.test.ts) carried a duplicate object
key (TS1117). Its owner fixed it and re-recorded the baseline while this lane was
working; the check now passes at **863 diagnostics across 115 files**, and
**every file this lane wrote contributes 0 of them** — measured directly, and
also separately against a scratch project while the parse error was still live.
The standalone package's own ratchet is unchanged at 176 across 61.

**Citation hygiene, because this pass moved lines in three heavily-cited files.**
Editing `gateway.ts`, `projection.ts` and `SmartInput.tsx` shifted 18 distinct
anchored citations elsewhere in this document, which `check:doc-citations`
reported as 42 broken anchors. All 42 were relocated by matching the ORIGINAL
line's content in the new file, and this census now reports **0** broken
anchors. That is the rot an un-anchored `file.ts:NNN` hides: the anchors are
what made the damage visible and fixable at all.

**P25 — what would turn THIS section red?** Any of: `check:census-integrity`
reporting a headline that no longer matches the rows; any of the fourteen
mutations in §11.6 being applied and its named suite staying green; a reader
opening `lib/inputAssistance/gateway.ts:587#let correctionHelped = false` and
finding the corrected key used on the FIRST attempt rather than the second
(which would make G63 destructive and the row wrong); or a reader opening
`components/__tests__/inputTelemetryFunnel.component.test.tsx` and finding it
asserts against the telemetry helpers rather than against the real `SmartInput`
— the exact weakness §9.6 caught in the §46 suite, and the reason every test in
it drives the component.

### 11.10 Restated headline

> | Measure | was (§9.7) | now (§11) |
> | --- | --- | --- |
> | **Denominator — testable requirements** | 373 | **373** |
> | BUILT-AND-CORRECT | 243 | **262** |
> | BUILT-BUT-WRONG | 63 | **55** |
> | NOT-BUILT | 63 | **52** |
> | CANNOT-VERIFY | 4 | **4** |
> | **CONSTRUCTED%** = (C+W)/373 | 82.0 % | **317 / 373 = 85.0 %** |
> | **CORRECT%** (raw) = C/373 | 65.1 % | **262 / 373 = 70.2 %** |
> | **CORRECT% (spec-attributable)** = (C−23ᵖ)/373 | 59.0 % | **239 / 373 = 64.1 %** |
> | **THE GAP** = W/373 | 16.9 % | **55 / 373 = 14.7 %** |
> | CANNOT-VERIFY share | 1.1 % | **4 / 373 = 1.1 %** |

262 + 55 + 52 + 4 = 373, so the four buckets still sum to the denominator.

**Unlike §9, CONSTRUCTED% DOES move here, and by exactly the right amount.**
§9's note — "a pass that closes the correctness gap cannot move it" — is true of
a pass that only fixes `W` rows. This one moved 10 rows out of `N`, which is
construction, so CONSTRUCTED% rises by 10/373 = 2.7 points while CORRECT% rises
by 19/373 = 5.1 points. The 9-point difference is the `W→C` half. Nothing is
counted twice.

None of the 19 carries `ᵖ`: every one rests on a file this lane wrote or a call
site it added, so the spec-attributable count rises by the full 19 and the `ᵖ`
population is still the same 23 §8.3 lists.

### 11.11 Freshness

`head_commit` is **not** re-declared. This pass changed eight counted files, so
this census is correctly STALE against `90a515a6` until somebody re-reads the
rows those files carry. Declaring HEAD here would report FRESH about 350 rows
nobody reopened, which is what §8.9, §9.7 and §10.5 each refused in turn.
`CENSUS_SCOPE` is the integration owner's file and this lane did not edit it.

**A measured note for whoever commits this, because the number moves when they
do.** `check:census-scope-coverage` resolves citations against `git ls-files`, so
this pass's three NEW files are currently UNRESOLVABLE and are skipped from both
sides of the ratio — the check reads 105/106 = 99 % today. Once they are tracked,
two of them (`lib/inputAssistance/queryNormalizer.ts` and
`lib/inputAssistance/taskContext.ts`) resolve INSIDE the
`artifacts/api-server/src/lib/inputAssistance/` directory entry and are watched
automatically, and the third — the new client suite named in §11.6 — resolves to
an unwatched path. That lands at 107/109 = 98.2 %, which clears the 98 % floor
but with almost nothing to spare. **Adding that one client test path to
`CENSUS_SCOPE` takes it to 108/109 = 99 %** and is the right action: a census
must watch the file its evidence names, and that suite is the only proof seven
§44 rows have.

---

## 12. Phase 12 — the serve log, and a `C` the lane asked for that it also argued against

Written by the integration owner after cherry-picking `48ce32e59` and `04796e13b`.
Every OLD verdict was read from `CENSUS_INTEGRITY_DUMP=ALL`, never from this
document's prose — §11.6 and §9.6 both record why.

### 12.1 Three moves

| **ID** | **was** | **now** | why |
|---|---|---|---|
| **G292** | **N** | **W** | `lib/inputAssistance/telemetry.ts` + `POST /input-assistance/telemetry` + migration 2950. The row's sentence — *"no server-side telemetry service, no serve log, no impression record and no analytics write anywhere in `lib/inputAssistance/`"* — is now false in all four clauses. **`W`, not the `C` the lane proposed: see 12.2.** |
| **G372** | **N** | **W** | *"No latency instrumentation anywhere; the response carries no server timing"* is now half false — `routes/inputAssistance.ts` times the handler and puts `serverMs` on the envelope and in a structured log line. **The P95 itself is computed nowhere**, which is the whole of what the row asks for. |
| **G351** | **N** | **W** | a Step 0 disproof, not a build. *"Zero accessibility tests exist in the layer"* is false at this branch's base: `components/__tests__/suggestionAccessibility.component.test.tsx` is eleven passing assertions, added by `90a515a69` — **the commit this document declares as its own `head_commit`**. One of §46's five named dimensions is certified, so `W`. |

### 12.2 The `C` I did not grant, and the lane's own words for why

The lane proposed **G292 `N → C ☠prod`** and then wrote, in its own report:

> *"`☠prod` is load-bearing: migration 2950 is applied to NO database, not
> production and not `portava-ci`."*
> *"a grader who reads `C` as 'works' should read it as `W`. I would not argue."*

Taking it at its word. **Migration 2950 has never been executed anywhere** — its
`DO $post$` postconditions, including the one asserting that the raw-text CHECK
actually FIRES rather than merely existing, have never run. In production today
the route takes its 503 refusal branch on every call, so the serve log has no
rows and cannot acquire any.

This is the same rule census-discovery §17.2 applies to DV-58/59, census-layover
§22.2 to L110/L112, and census-highlights-memories §K.2 to H219:
**declaring an absence honestly is better than defaulting it, and it is still not
the capability the spec asked for.** Applying it in one census and not another
would make the corpus percentage a function of which lane wrote the row.

### 12.3 VOICE — §25/G163, answered rather than deferred again

**Nothing exists, and the row is correctly `N`.** Re-verified at this branch's
base rather than inherited:

- `grep -rniE 'voice|speech|dictat|transcri|microphone'` over
  `artifacts/api-server/src/lib/inputAssistance/` → **exit 1, no match**.
- the same grep over `travel-buddy-standalone/src/platform/input-assistance/` →
  **exit 1, no match**.
- no `expo-speech`, no `@react-native-voice/voice`, no `SpeechRecognition` in the
  client's `package.json`. `expo-av` is present and is media **playback**.
- every `voice` hit in the client tree is WebRTC **voice calling**, which
  produces no transcript. No `voice`/`dictation` value in `InputContext`, no
  flag, no stub.

**What class of thing would close it: a transcript PRODUCER** — a dictation
surface, a platform speech binding, or a server STT endpoint — that hands its
finished string to `lib/inputAssistance/queryNormalizer.ts#normalizeQuery` and
then into the ordinary gateway, exactly as typed text goes. After Phase 11 the
ROUTING half is one call; the PRODUCER half is an entire unbuilt feature, and
this layer has no microphone.

**A refinement to the framing, offered rather than asserted:** G163 is
*vacuously unsatisfiable* rather than *unbuilt work in the input layer* — it
constrains how a transcript must be routed, GIVEN a transcript. If a future pass
wants a denominator that separates "we failed to build this" from "the
precondition does not exist", G163 belongs with §24's paste rows (G154–G162):
**10 of the 52 `N` rows are in that shape.**

### 12.4 Four stale sentences this document has been contradicting itself with

1. §46's note and **G351** both say *"no accessibility test exists anywhere in
   the layer"* and count *"all 24 test files"*. There are **32**, and one of them
   is named `suggestionAccessibility.component.test.tsx`.
2. **G324** — §46's table still prints `W` and *"selection result is never
   announced"*, while `SmartInput.tsx` calls
   `AccessibilityInfo.announceForAccessibility(selectionAnnouncement(s, applied))`
   — **and this document's own live verdict for G324 is already `C`**, moved at
   §9.3. The §46 table has been contradicted by its own document for two passes.
3. **G329** — same shape: the table prints `W` and says the active row differs
   only by background colour; `EntitySuggestionRow.tsx` renders an `activeSlot`
   caret and the a11y suite's *"strip every colour and the active row is STILL
   distinguishable"* passes. Live verdict already `C`.
4. **Five pointers into `useInputAssistance.ts` were already wrong**, off by 39
   and 47 lines, and invisible to `check:citation-targets` only because they
   happened to land on non-blank lines. **A citation that resolves is not a
   citation that is right** — the same finding the Media lane made about
   `MediaProjectionService.ts` line 379 as it stood then, which was cited three times as
   `readCurrentState` while carrying an unrelated `out.set(id, label)`.

The table verdicts in 2 and 3 are NOT edited here: the rows' live verdicts are
already `C` and a prose table that disagrees with its own document is §16.6's
problem, not a verdict move.

### 12.5 Five of seventeen mutations survived on first run

29 % worthless-test rate on tests the lane had just written and believed in, and
four of the five were the failure §9.6 and §11.6 already warned about: an
assertion running over an empty set, or over a fixture too well-formed to
distinguish the mutation. Two are worth restating:

- **#5, one gate masked another.** An unknown event name is also a name no policy
  declares, so the policy gate refused it first and the vocabulary check could be
  deleted with no test noticing. Its real job is only visible when a policy
  declares a name the §44 vocabulary lacks — the drift that reaches 2950's
  `iate_event_name_known` CHECK and fails the whole batch.
- **#16, the test asserted the mock.** The `serverMs` coercion sat in a module
  that imports the Supabase token helper, so it could only be reached from a
  component test — where the function is a jest mock and the coercion never ran.
  Changing `: undefined` to `: 0` left the suite green.

**A reader should assume any assertion in this repository that has not been
mutated is worth nothing.**

### 12.6 One line, outside every lane's file set, that four rows wait on

`travel-buddy-standalone/app/_layout.tsx`:

```ts
setTelemetrySink(installInputTelemetryTransport().sink);
```

`setTelemetrySink` is still called from **no non-test file**. Both halves of the
transport now exist and `requestId` rides every event, so G263, G306 and G355
each have exactly that one line between them and their evidence — and G365–G370
have it between them and having any data at all. Emission into a batcher nothing
attaches is not measurement.

### 12.7 Tally

> | Measure | was (§11) | now (§12) |
> | --- | --- | --- |
> | **Denominator — testable requirements** | 373 | **373** |
> | BUILT-AND-CORRECT | 262 | **262** |
> | BUILT-BUT-WRONG | 55 | **58** |
> | NOT-BUILT | 52 | **49** |
> | CANNOT-VERIFY | 4 | **4** |
> | **CONSTRUCTED%** = (C+W)/373 | 85.0 % | **320 / 373 = 85.8 %** |
> | **CORRECT%** (raw) = C/373 | 70.2 % | **262 / 373 = 70.2 %** |
> | **THE GAP** = W/373 | 14.7 % | **58 / 373 = 15.5 %** |

**CORRECT does not move and the GAP widens, and both are the honest reading.**
Three things that did not exist now do, so they left `N` — and not one of them
reaches a database, a metric, or a screen reader's full complement, so none
reaches `C`. A pass that built real things and moved the correct-percentage by
zero is what this document looks like when it is not scoring.

---

## 13. Independent re-measurement at `a97bfdac0` — `G277` closes, and two citations no checker can see

*Written 2026-09-16 by an INDEPENDENT REVIEWER, not by a building lane. Measured
against `a97bfdac0` (the merge of PR #506), which is three squash merges past
this document's declared `head_commit` `1fe72289b`. **`head_commit` is NOT
re-declared here and no acknowledgement was edited** — the declaration is the
coordinator's to move, and §13.5 says exactly what this section does and does
not license.*

**Why this section exists.** Since `1fe72289b` three PRs merged (`0bea333b4`,
`54ba9fd85`, `a97bfdac0`) and, rather than remeasure, every counted-file change
was recorded in `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`
with an argument for why no verdict moved. This census's entry names ONE counted
file, `artifacts/api-server/src/routes/discoverySearch.ts`, and says the change is
confined to the `countries` bucket. **That argument had never been checked
against the code by anyone but its author. It is checked here, and it is wrong in
the only direction that matters: a verdict DOES move, and the entry's sibling in
`census-discovery.md` §43.6 said so and correctly declined to move it.**

### 13.1 `G277` — the COMPLETE acceptance criteria, clause by clause

The §40 row is judged as a RESPONSIBILITY, not a filename — §40's own preamble,
which §52 backs by permitting *"configuration or a narrow resolver extension
rather than a new architecture"*. The row's cell at §836 states five clauses.
Each is graded here against `a97bfdac0` by reading the code, not the argument.

| # | the clause, as the row states it | at `a97bfdac0` | evidence |
|---:|---|---|---|
| 1 | *"No canonical country resolver"* | **FALSE — a resolver exists** | `artifacts/api-server/src/lib/countryCodes.ts:315#export function searchCountryRegistry(` — 216 ISO-3166-1 alpha-2 codes with canonical English names over seven ranked rungs (code · exact name · exact alias · name prefix · alias prefix · name substring · alias substring), then alphabetical by canonical name so a cursor is stable. Pure data, no I/O, and the module `artifacts/api-server/src/lib/stamps/countryLookup.ts` already consumed it — Discovery CONSUMES it rather than growing a second list. |
| 2 | *"`entityMap.ts:37` maps `country → 'countries'`"* | **TRUE, and it is not a defect** | `artifacts/api-server/src/lib/inputAssistance/entityMap.ts:37#country:` still reads `country: 'countries',`. This clause is the DELEGATION CHAIN, not the complaint — unlike `G66`, where `neighborhood → 'cities'` is the mis-mapping itself. A correct mapping into a now-correct resolver withholds nothing. |
| 3 | *"`searchCountries` aggregates `profiles.home_country`"* | **TRUE but no longer EXHAUSTIVE** | The profile leg survives on purpose at `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2145#.select("id, home_country")` and `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2146#.ilike("home_country", pat)`, because a traveller may have typed a country the ISO table has no row for and dropping it would delete a real answer. It is now the SECOND leg: the registry head is read first at `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2173#const registry = searchCountryRegistry(q, offset + fetchLimit);`, and a typed spelling the registry resolves folds into the canonical row by ISO code rather than appearing beside it. The row's word "aggregates" carried the force of "and nothing else"; that is what stopped being true. |
| 4 | *"A country picker therefore resolves against the user table, not a canonical country registry"* | **FALSE** | The country picker is `country_picker` (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:153#country_picker: policy(`, `entityTypes` at `artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:157#entityTypes: ['country'],`). It is a geo picker (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:126#'country_picker',` inside `GEO_PICKER_CONTEXTS`, consulted at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:296#const isGeoPicker`), so `countries` falls into the non-city branch `artifacts/api-server/src/lib/inputAssistance/gateway.ts:627#if (otherTypes.length > 0) {` and is dispatched at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:628#let other = await dispatchAndProject(sc, otherTypes, {` into `dispatchSearch`, whose `countries` arm is `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2400#return searchCountries(sc, q, blockedSet`. **The whole path was walked, not assumed** — this is the clause on which a "logic right, nothing reaches it" withholding would have rested, and it does not: `city_picker`, `trip_destination` and `global_search` reach the same resolver too. |
| 5 | *"so a country with no users in it does not exist"* | **FALSE** | `artifacts/api-server/src/test/discoveryCountryRegistry.test.ts:237#R2` — *"a country with no users in it still exists as a suggestion"* — plus `R1` at `artifacts/api-server/src/test/discoveryCountryRegistry.test.ts:231#R1`, which resolves a country with ZERO profiles in the database. Run at this tree by this reviewer: **20 tests, 20 pass, 0 fail.** |

**Two clauses that would have withheld it, checked and found not to apply.**
(a) The registry leg is viewer-independent and needs no privacy read, so the
obvious next defect is letting it ANSWER when the privacy reads refused —
a registry-only page is short by an unknown amount and indistinguishable from a
complete one. It does not: `R8` and `R9` pin the refusal in both directions and
both pass. (b) The gateway gates entity dispatch on `q.length >= 2`
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:607#if (wantsEntities && dispatchTypes.length > 0 && q.length >= 2) {`), so a
one-character query never reaches the resolver — but a two-letter ISO code does,
which is the shortest input this requirement is about, and the row states no
clause about single characters.

### 13.2 The row move

| id | was | now | evidence |
|---|---|---|---|
| G277 | W | **C** | CountryResolver. Three of the row's five clauses are false at `a97bfdac0` and the two that survive are not defects — §13.1 grades each. The responsibility exists (`artifacts/api-server/src/lib/countryCodes.ts:315#export function searchCountryRegistry(`), it is CONSUMED rather than duplicated, and it is REACHED from `country_picker` through `dispatchSearch`. |

**It is graded `C` and deliberately NOT `C ᵖ`.** The `ᵖ` marker means the work
was pre-existing and is not attributable to this specification; §836's siblings
`G278`, `G279`, `G281` and `G282` carry it for exactly that reason. This resolver
was not pre-existing — it was written to close this requirement and names it:
`artifacts/api-server/src/test/discoveryCountryRegistry.test.ts:2#GII G277 "CountryResolver"`.
So the `23ᵖ` subtrahend in the headline is UNCHANGED at 23, and if a later pass
judges the work Discovery-attributable rather than spec-attributable it should
say so and move the subtrahend, not this verdict.

### 13.3 Headline, restated from the rows

**Restated from `check:census-integrity`'s own parse, not by adding this move to
a previous headline.** The last stated headline before this section is §12.7's
(C 262 / W 58 / N 49 / X 4), not the block at the top of this document.

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **263** |
| BUILT-BUT-WRONG | **57** |
| NOT-BUILT | **49** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **320 / 373 = 85.8 %** |
| **CORRECT%** (raw) = C/373 | **263 / 373 = 70.5 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **240 / 373 = 64.3 %** |
| **THE GAP** = W/373 | **57 / 373 = 15.3 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

`G277` moved WITHIN the built set, so CONSTRUCTED does not move at all and only
CORRECT does, which is the shape a defect closure has.

**THE TOP-OF-DOCUMENT HEADLINE IS STALE AGAIN, AND IT HAS BEEN SINCE §12.** It
reads `262 / 55 / 52 / 4`. §12.7 moved three rows `N` to `W` and restated the
tally **only inside §12.7**, so the block a reader meets first has been
contradicted by the body ever since. That is the exact failure §11 documented in
the note printed under that same block — *"a reader who read the top of this
document got a number the body had already contradicted twice"* — together with
the instruction *"every later pass should do the same"*, meaning restate it at the
top as well as in place. §12 did not, and this section cannot: the corpus is
append-only and §11's block may not be edited. **So the top block is superseded
here, for the second time, by this table.** `check:census-integrity` reads the
LAST stated headline and therefore never saw the drift — it passed at
`1fe72289b` against §12.7 and would have gone on passing. This is an ACCOUNTING
correction: no verdict of the three §12 moved is questioned, and none is re-read
here.

§9.1's group **(a) logic wrong in code** names `G277` first among *"the nine left
... in rough order of how wrong they are"*, describing it as *"`searchCountries`
aggregating `profiles.home_country` so a country with no users in it does not
exist"*. **That sentence is falsified by §13.1 and `G277` leaves group (a).** No
new total is asserted for the group: it is a §9-era partition that later passes
moved rows across without restating, and re-deriving it would need all 54 `W`
rows re-read, which this section did not do.

### 13.4 Two citations that are stale, and that NO check can see

`G277`'s second pointer is `` `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2146#.ilike("home_country", pat)` `` — a BARE inherited
citation, which takes its file from `discoverySearch.ts` named earlier in the same
row. **It does not resolve at `a97bfdac0`, it did not resolve at `1fe72289b`
either, and neither pass can tell you so.** `INHERITED_RE` in
`artifacts/api-server/scripts/check-doc-citations.mjs:421#export const INHERITED_RE` requires a
closing backtick immediately after the anchor, and `ANCHOR` at
`artifacts/api-server/scripts/check-doc-citations.mjs:413#const ANCHOR` stops at
the first `"` — so the citation matches NOTHING and is not counted, not checked
and not reported. `UNBINDABLE_INHERITED_RE` catches the SPACE form of this
hazard and only that form; a double quote falls through it. `FULL_ANCHOR_RE`
would have caught it had the path been spelled.

The proof that this is a live hole and not a theoretical one: the Discovery
closing lane repointed this row's OTHER pointer in the same change —
`:1999#searchCountries` became `:2072#searchCountries`, correct at
`a97bfdac0` — *because the checker showed it*, and left the quote-anchored one
untouched *because the checker did not*. The same thing happened to `G220`.

| row | the invisible pointer | what it lands on at `a97bfdac0` | what it should name |
|---|---|---|---|
| G277 (§836, §2097) | `` `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2146#.ilike("home_country", pat)` `` | the `searchCities` signature — the anchor text is absent from both lines | `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2145#.select("id, home_country")` and `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2146#.ilike("home_country", pat)` |
| G220 (§742, §2096) | `` `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2353#case "travelers":` `` | a comment about `canonical_locations` and a JSDoc line — `dispatchSearch`'s switch is nowhere near | `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2353#case "travelers": {` — the switch runs 2215-2262 |

Both were already wrong at `1fe72289b` (`searchCountries` was at line 1999 and
`case "travelers":` at 2144 there), so this is a PRE-EXISTING defect the recent
changes widened rather than caused. **The rows' VERDICTS are unaffected by it**
— `G220` stays `C ᵖ` and `G277` moves for the reasons in §13.1, not for a line
number. Corrected pointers are stated above rather than edited into §836 and
§742, because this corpus is append-only and the last statement wins.

Measured across all thirteen censuses: **nine** bare inherited citations carry a
double quote in the anchor and are therefore unchecked by both passes. Seven are
in `census-input-intelligence.md` and `census-discovery.md` and are named here
and in `census-discovery.md` §44; the other two — `census-map.md` M282's
`personal_city` pointer and `census-telegraph.md`'s two `vocabulary.ts` pointers —
were read at this tree and ARE correct, so they are reported as a guard gap and
not as an error.

### 13.5 What this licenses, and what it does not

This section measured **one requirement** — `G277` — plus the two citations
§13.4 names. The single counted file this census's acknowledgement covers is
`artifacts/api-server/src/routes/discoverySearch.ts`, and the five hunks in it
touch the `countries` bucket and one line of `dispatchSearch`'s switch; every
other row this census rests on in that file (`G31`, `G62`, `G68`, `G70`, `G71`,
`G73`, `G95`, `G101`, `G126`, `G129`, `G180`, `G185`, `G190`, `G197`, `G220`,
`G278`-`G283`, `G337`, `G363`) sits outside those hunks and is not re-read here.

**So: this census's `head_commit` CAN truthfully advance to `a97bfdac0`** —
because the one counted file that changed has had the one requirement its change
could move re-measured, and the hunks are enumerable and do not reach the others.
That is a statement about the ONE file that moved, not about the 373 rows. The
declaration starts a clock; it certifies no past, and §1's reading rule applies to
every row this section does not name.

**Guards run at this tree by this reviewer**, after the edit:
`check:census-freshness` **0**, `check:census-scope-coverage` **0**,
`check:census-integrity` **0**, `check:census-row-move-labels` **0**,
`check:doc-citations` **0**, `check:citation-targets` **0**. Five checks exit
**2** without live credentials — `check:write-path-columns`,
`check:missing-live-columns`, `check:authorization-contract`,
`check:media-objects`, `check:rank-events-surfaces`. **Exit 2 is UNVERIFIED, not
green**, and nothing in this section rests on any of them.

---

## 14. Three of §3's five deployment facts stopped being true on 2026-09-21

§3 is titled *"read this before any percentage"* and is the section this
document leans on hardest, because it is what separates *correct code* from
*correct code that runs*. Three of its five facts were measured against
production and are now false, not because the measurement was wrong but because
the migrations they described were applied. §3 is left in place — the corpus is
append-only and its reasoning is still the reasoning — but **a reader who quotes
§3 facts 1, 2 or 3 after this date is quoting a superseded measurement, and this
section is where they are corrected.**

### 14.1 What was measured in production before the apply

Read directly from the production project, not from a document:

| object | before |
| --- | --- |
| `public.input_selection_history` | **absent** (`to_regclass` null) |
| `public.input_record_selection(…)` | **absent** (0 overloads) |
| `canonical_locations.search_key` | **absent** |
| `public.input_normalize_city_key(text)` | **absent** |
| `pg_trgm` | **not installed** |
| `feature_flags` row `compass_ai_writing_enabled` | **no row at all** |

And the live evidence of the §10 defect, which the census had only ever argued
from the migration header: production's `Thành phố Đà Nẵng` row carried
`normalized_name = 'thanh pho a nang'`. The stroke `Đ` had been deleted, exactly
as `2220`'s header predicts, in real data.

### 14.2 The ledger says 2220 was applied. The ledger is not saying that.

This is the trap, and it is worth writing down because anyone re-deriving §3
will hit it. `schema_migration_ledger` in production **does** carry a row for
`2220_canonical_locations_search_key.sql`. Its `applied_by` is `backfill` and
its own `notes` read:

> *"Seeded by 2254_schema_migration_ledger.sql. Asserts only that this filename
> existed in src/migrations/ when 2254 ran. NOT evidence that it was applied to
> this database; nothing verified that it was."*

So the ledger and the schema never disagreed. A `backfill` row is a
filename-existence assertion, and 380 of production's 461 ledger rows are
`backfill` — about five-sixths of that ledger cannot be cited as evidence of
application. **2220 was genuinely unapplied**, there was no replay risk, and no
migration was duplicated or re-authored to work around a stale document.

### 14.3 Rehearsed first, on a database where the first apply could fail

`portava-ci` already carried all three, so re-running them there would have
rehearsed the *re-run* path and proved nothing about the *first* apply. The
rehearsal was built instead on a throwaway PostgreSQL 16.13 seeded with
production's exact `canonical_locations` column list, production's exact
`feature_flags` shape, an `auth.users` stub, all 31 real `canonical_locations`
names — **and Supabase's `ALTER DEFAULT PRIVILEGES … GRANT EXECUTE … TO anon,
authenticated`**, so `2258`'s ACL postcondition was actually exercised rather
than trivially true. That last detail is the 2190/2214 lesson: the postcondition
only means something in an environment where the thing it forbids can happen.

Proven there before production touched anything: all three apply clean on a
first apply and again on a re-run (idempotent); the `Đ` fold turns
`thanh pho a nang` into `thanh pho da nang` and an `ILIKE '%da nang%'` on
`search_key` then reaches the Vietnamese row; `input_record_selection` upserts to
one row at `selection_count = 2` rather than two rows; a NULL label does not
overwrite a known one; deleting the `auth.users` row erases the memory through
the cascade; and `SET ROLE authenticated` followed by a call raises
*"permission denied for function input_record_selection"*.

None of the three files contains an unqualified `DELETE` or `UPDATE`, so the
`supautils` `safeupdate` guard that made `2963` raise on every call has nothing
to catch here. That was checked rather than assumed.

### 14.4 Applied, and verified independently of the migrations' own postconditions

| object | after |
| --- | --- |
| `canonical_locations.search_key` | `text`, `GENERATED ALWAYS … STORED`; all 31 rows backfilled; `normalized_name` untouched; row count unchanged at 31 |
| `canonical_locations_search_key_trgm_idx` | present |
| `input_normalize_city_key` | 1 overload |
| `Thành phố Đà Nẵng` | `search_key = 'thanh pho da nang'`; `ILIKE '%da nang%'` returns it **and** the ASCII `Da Nang` row |
| `input_selection_history` | present; RLS enabled; `anon` no `SELECT`, `authenticated` no `INSERT`, `service_role` `SELECT/INSERT/UPDATE/DELETE`; both indexes present; `auth.users` FK `confdeltype = 'c'`; 0 rows |
| `input_record_selection` | 1 overload; `SECURITY DEFINER`; `EXECUTE` revoked from `anon` and `authenticated`, granted to `service_role` |
| `compass_ai_writing_enabled` | present, `false`; `compass_ai_enabled` left at `true`, untouched; `feature_flags` 198 → 199 |

All three recorded in `schema_migration_ledger` with their real `sha256` and
`applied_by = 'manual'`, the 2220 `backfill` row superseded in place with the
reason written into its notes.

### 14.5 What this does NOT license

**It does not close a single row by itself.** §3 fact 4 (every `intel_*` table
at `count(*) = 0`) and fact 5 (the telemetry sink defined as
`let sink: TelemetrySink = () => {}` and attached by nothing) are **unchanged**
and still true. The eleven verdicts §3 flagged `☠prod` are no longer inert, but
"the substrate now exists" is not evidence that a requirement is satisfied — the
acceptance criterion is a live-path demonstration that a recorded selection
resurfaces as a recent, or reorders a candidate, and that demonstration has not
been run. Those rows stay where they are until it is.

The same rule bars the tempting inference in the other direction: nothing here
says the application *reads* any of it yet. What changed is that the database no
longer makes it impossible.

### 14.6 Headline, restated from the rows

**Restated from `check:census-integrity`'s own parse.** The last stated headline
before this section is §13.3's (C 263 / W 57 / N 49 / X 4).

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **264** |
| BUILT-BUT-WRONG | **57** |
| NOT-BUILT | **48** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **321 / 373 = 86.1 %** |
| **CORRECT%** (raw) = C/373 | **264 / 373 = 70.8 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **241 / 373 = 64.6 %** |
| **THE GAP** = W/373 | **57 / 373 = 15.3 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

The move is `N 49 → 48`, `C 263 → 264`: `G228` `W → C` on new code, `G97` and
`G101` `N → C` on a contradiction the document had been carrying since Phase 9,
and `G86` `N → W` as one of its four required sources came into existence. Two
of those four are accounting corrections to rows §8.4 had already moved and
never written back — they are not new work and they are labelled as such in
their rows.

**The top-of-document block remains stale**, as §13.3 said it was; it is
superseded here for the third time. The denominator is unchanged at **373**: no
row was added, removed or merged in this pass.
## 15. Phase 15 — the scattered non-`C` rows of §27–§56, worked

*Written 2026-09-21 by the lane holding 24 rows: `G172` `G173` (§27), `G190`
(§29), `G204` `G209` `G210` `G211` (§33), `G240` (§37), `G241` (§38), `G260`
`G261` `G263` (§39), `G277` `G283` `G292` (§40), `G303` `G305` (§43), `G337`
(§47), `G350` `G351` `G355` (§49), `G359` (§52), `G361` `G362` (§53–§56). No
row outside that set is edited here, and the `## Headline` block, the §5 gap
tables, §6 and `CENSUS_STALENESS_ACKNOWLEDGED.json` are untouched by
instruction — they are recomputed centrally after every lane in this wave
lands.*

**Five rows move on code and a mutation-proven test. Five more were printing a
verdict this document had already revised elsewhere, and the table is
reconciled to the live one without the count changing. Fourteen stay where they
are, each with a named blocker and, where it is not this lane's, a named
owner.**

### 15.1 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| G172 | W | **C** | §27's seventh surface exists and is what the overlay mounts before typing. `travel-buddy-standalone/src/platform/input-assistance/components/ZeroStatePanel.tsx:46#export function ZeroStatePanel`, mounted at `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:335#<ZeroStatePanel title={zeroStateTitle}`. The pre-typing empty state is a different sentence from the no-match one, which is the distinction §37 draws and the list could not. |
| G173 | W | **C** | The claim became a mechanism. `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:84#export function overlayHeightBudget` + the real keyboard subscription at `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:101#export function useKeyboardHeight` + the safe-area inset on the list's own padding. The row's complaint was exact — no inset read, no keyboard listener anywhere in the layer — and all three are now there and asserted. |
| G211 | W | **C** | `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:256#<FlatList` replaces the plain `ScrollView`, over a flattened row stream so a section header is a list row. Under jest a VirtualizedList mounts `initialNumToRender` and a ScrollView mounts all 40, which makes the test a direct discriminator between the two containers. **§11.7 left this row deliberately, calling it "an afternoon that would move a row"; that assessment was right.** |
| G240 | W | **C** | §37's own empty-state mock has its missing element: `artifacts/api-server/src/lib/inputAssistance/validationSuite.ts:360#label:` — the "Add a new …" row, gated under policy at `artifacts/api-server/src/lib/inputAssistance/creation.ts:411#const creatable = CREATABLE_ENTITY_BY_CONTEXT[context];`. No new §43 action type was minted to do it. |
| G305 | W | **C** | The server-emitted action reaches a screen. `travel-buddy-standalone/src/platform/input-assistance/search/smartActions.ts:54#'open_compass',` and `travel-buddy-standalone/app/search.tsx:537#const compass = getOpenCompassTarget(suggestion);` moved in lock-step, which is what §11.7 said the row needed. It routes through `prefillMessage`, the handoff the Compass screen already accepts from Layover — not a second mechanism beside it. |

**§11.7 is not edited.** It is a truthful record of what THAT pass examined and
left, and two of its entries — `G211` and `G305` — named exactly what would
close them. This section is the answer to those two, not a correction of them.

### 15.2 Five rows whose §4 cell disagreed with this document's own verdict

Every one of these had already been revised in a later section; only the §4
table kept the superseded sentence. `check:census-integrity` takes the LAST
verdict on a row, so **none of these changes any count** — what changes is that
a reader of the table now sees what the tool sees. Each was re-read at this
commit rather than copied forward.

**A note on the shape of this table.** It carries ONE verdict column, not the
obvious two. `check:census-integrity` takes the last verdict-looking cell in a
row, so a "was / now" table here would have handed the tool the superseded
value and quietly re-broken the thing this section is fixing — the same defect
its own header records for census-layover's PR-comparison table. The
superseded value is named in prose instead.

| id | verdict (unchanged by this section) | what the §4 cell had been printing, and the re-read |
| --- | --- | --- |
| G204 | **C** (set at §9.3) | The table still printed BUILT-BUT-WRONG. The move holds: the local prefix tier is at `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:284#localTier`, consulted before the network answers. |
| G210 | **C** (set at §9.3) | The table still printed BUILT-BUT-WRONG with the `setSuggestions([])` sentence. The move holds: the `unavailable` branch retains the narrowed local list, and with nothing local to retain it is still `[]`, which is the old behaviour rather than a regression. |
| G277 | **C** (set at §13.2) | The table still printed BUILT-BUT-WRONG with the original five-clause sentence, so the document answered this row two ways at once. **§13's narrative did not overclaim — the table was stale.** Re-read here: the registry exists (`artifacts/api-server/src/lib/countryCodes.ts:315#export function searchCountryRegistry(`), it is read FIRST and the profile leg folds into it by ISO code (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2173#const registry = searchCountryRegistry(q, offset + fetchLimit);`), it is reached from `country_picker` through `dispatchSearch`, a country with zero profiles still resolves, and the privacy refusal is pinned in both directions (`artifacts/api-server/src/test/discoveryCountryRegistry.test.ts:237#R2`). |
| G292 | **W** (set at §12.1) | The table still printed NOT-BUILT and the sentence "there is no server-side telemetry service", false in all four clauses. It is `W` and not `C` for §12.2's reason, re-verified: migration 2950 has been applied to no database at all, so the route takes its 503 branch and the serve log cannot acquire a row. |
| G351 | **W** (set at §12.1) | The table still printed NOT-BUILT and "zero accessibility tests exist in the layer", which §12.4 had already named as a sentence this document was contradicting itself with. The gap narrowed inside `W` this pass: two of §49's five dimensions are certified — screen reader, and now keyboard navigation (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionKeyboardNav.component.test.tsx:166#ArrowDown WRAPS at the end`). Focus management, dynamic type and reduced motion are not, and two of those three have no implementation to certify. |

### 15.3 Rows examined and left, with the blocker named

| row | left at | what would turn it red, and who can supply it |
| --- | --- | --- |
| G190 | W | `lib/protectedLocations.ts` is still consulted by nothing in `lib/inputAssistance/`. Wiring it is a privacy STRENGTHENING and is the right build — but `protected_zones` is absent from production, so the gate would refuse nothing there and the row would be `C ☠prod`, which this wave does not count as a close. Needs the table applied, then a refusal proven THROUGH the gateway. |
| G209 | N | Not the fetch — the GRAPH. §33 and §53 both name a *dependent field*, and §17's dependency graph covers one node class (G109). Hard-coding the mapping here would invent a requirement §17 owns. |
| G241 | W | Four of five rungs now (the local-index rung arrived with G204/G214). Approved provider (G222) has no substrate at all; the recent-history rung is still G261's in-memory store. |
| G260, G261 | W | **Ownership, not difficulty.** `services/entityResolution.ts` and `services/suggestionHistory.ts` belong to other lanes in this wave and a second editor would have collided. G260 is also downstream of §34's local index (G212/G214): its null branch has nothing to resolve against. |
| G263, G355 | W | The one `setTelemetrySink` line at `travel-buddy-standalone/app/_layout.tsx` (§12.6), plus a destination. `requestId` now rides every event, which CORRECTS G355's stated evidence without moving it — a join whose two halves are dropped by the same no-op is not a demonstrated join. Telemetry lane's files; read-only here. |
| G283 | W | A buddy arm that reads the declared service CATEGORY and AVAILABILITY window and filters on them. The columns belong to `rent_a_buddy`'s schema, whose owner must say which are the contract. |
| G303, G362 | N | They block each other in one direction only. A `share_entity` producer with no mounted field is an unreachable row; a mounted `telegraph_message` field with no producer degrades harmlessly to the ordinary entity assist. **So the field comes first** — and the Telegraph message composer is not `app/telegraph/new.tsx` (that is the recipient picker) and imports none of this layer. |
| G337 | N | Vacuously unsatisfiable, in §12.3's sense: it constrains how a pasted string must be treated GIVEN a paste, and §24's paste path does not exist. A URL sanitizer built now would be a tested function with no caller. |
| G350 | W | Three of four certified (the offline-retention arm arrived with G210). The static dictionary and the offline raw-query fallback are untestable because they do not exist (G197/G212/G241) — substrate, not test-writing. |
| G359 | W | The row is a PROHIBITION, and a prohibition with no detector is a convention. A ratchet in the shape of `services/__tests__/selectionWriterCoverage.test.ts`, carrying the four known engines as named exemptions. The engines and the ratchet's home are both outside this lane's file set. |
| G361 | W | Five of seven steps now (the local prefix cache arrived with G204/G214). The two left are G209's prefetch and G109's venue→city→country→coords→timezone cascade. |

### 15.4 Mutations applied, watched go red, reverted, `cmp`-verified

Nineteen mutations across the five moved rows. **Two did not redden and are
recorded here rather than dropped**, because a mutation that survives is a
statement about the test, not about the code:

- **`city_picker` added to `CREATABLE_ENTITY_BY_CONTEXT` (G240) — stayed
  green.** That policy declares no `action` type, so `canAction` refuses before
  the context map is consulted. The refusal is real and mutation-proof *through
  the policy*; the map is a second, currently-unobservable gate for that
  context. This is §12.5's "one gate masked another", found again in the same
  shape, and it is written into the test file beside the assertion it affects.
- **`extraData={activeId}` deleted from the new `FlatList` (G211) — stayed
  green.** The inline `renderItem` changes identity every render and busts the
  cell memo by accident, so the prop is redundant *today*. It is kept because a
  future `useCallback` around `renderItem` would remove that accident and
  silently freeze the keyboard highlight, and the line now says so.

One harness fact, recorded for the same reason: **RNTL 14.0.1's
`fireEvent(input, 'keyPress', …)` does not reach a TextInput's `onKeyPress` in
this harness, and it fails SILENTLY** — the call succeeds and nothing happens.
Every keyboard-navigation assertion would have been asserting that nothing
happened. The suite invokes the component's own rendered `onKeyPress` prop
inside `act` instead, which is the real handler off the real tree and is written
down rather than papered over.

### 15.5 What this pass did NOT do, deliberately

- **No verdict moved on "code is correct, production is not there."** G190 and
  G292 would both be `C ☠prod` under a looser rule and are not moved. Production
  was re-measured for this wave and lacks `input_selection_history`,
  `input_record_selection`, `canonical_locations.search_key`,
  `input_normalize_city_key`, `pg_trgm` and any `compass_ai_writing_enabled`
  row; migration 2950 is applied nowhere at all.
- **No producer was built into a surface nothing mounts.** G303 is the case:
  the producer is perhaps an hour's work and would have added a second
  unreachable artifact beside the one G305 just removed.
- **No check was weakened to get green.** The one existing assertion this pass
  edited is `smartActions.test.ts`'s closed-set ratchet, which moves from
  `['add_to_trip']` to `['add_to_trip', 'open_compass']` together with the
  screen dispatcher that handles the new member — and the test still asserts
  that `share_entity` and `drop_pin` are refused, so the set did not become a
  bucket.
- **No row was added, removed or merged.** The denominator is 373 and is
  untouched.

### 15.6 Pointer repairs, and the two guards this section cannot make green

**Thirty-one anchored citations were repointed, and not one of them is an
evidence change.** Editing `SmartInput.tsx`, `smartActions.ts`,
`creation.ts` and `app/search.tsx` moved lines underneath pointers held by
rows in §44, §46, §9.3, §11 and §12 — and by one row in `census-discovery.md`
(`app/search.tsx:731#{!suggestActive && !error && partialSources && (` and the shared message at `app/search.tsx:735#{SEARCH_PARTIAL_NOTICE}`). Each
was repointed by mapping the OLD line through this branch's own diff and then
confirming the anchor text is on the NEW line; the anchor text itself is
untouched in every case, which is what makes these repairs rather than
rewrites. **No verdict, no requirement text and no evidence claim outside this
lane's 24 rows was edited.** This is the operation §10.3 performed for
twenty-nine pointers across 23 rows, for the same reason.

`check:census-scope-coverage` was at exactly its 98 % floor before this pass
(112 of 114 cited files watched) and §14's new citations took it to 95 %.
Sixteen paths were added to `CENSUS_SCOPE`, taking it to **118 of 118 = 100 %**.
Three of those had been cited-and-unwatched before this pass —
`stamps/countryLookup.ts` (§13.1's proof that the country registry is consumed
rather than duplicated) and the two telemetry transport halves (§12.6's). The
floor was not touched, which the checker's own error text calls the one
response that is never right.

**Guards run at this tree after the edit:** `check:doc-citations` **0**,
`check:citation-targets` **0**, `check:citation-symbols` **0**,
`check:census-row-move-labels` **0**, `check:census-policy-citations` **0**,
`check:census-scope-coverage` **0**. Server suites:
`inputAssistance*.test.ts` + `discoveryCountryRegistry.test.ts` — **298 pass,
0 fail**. Client: `run-node-tests.mjs` — **6,390 pass, 0 fail**, and the
component suites for `platform/input-assistance`, `app/__tests__/search*` and
`components/search` — **14 suites, 74 pass, 0 fail**. Client and api-server
typecheck both **0**.

**Two guards are RED and are deliberately left red**, because the fix to each
is a field this lane is under instruction not to touch:

1. `check:census-integrity` **1** — *"its stated headline is C 263 / W 57 /
   N 49 / X 4 but its own rows count C 268 / W 52 / N 49 / X 4."* The arithmetic
   is this section's five moves and it is correct; the `## Headline` block is
   recomputed centrally once every lane in this wave lands, so restating it here
   would race six other branches doing the same. **The rows are right and the
   headline is stale**, which is the direction the checker's own text asks a
   reader to resolve.
2. `check:census-freshness` **1** — ten counted files changed that
   `CENSUS_STALENESS_ACKNOWLEDGED.json` does not name. Three of them
   (`lib/inputAssistance/creation.ts`, `lib/inputAssistance/validationSuite.ts`,
   `app/search.tsx`) are counted by **census-discovery** as well, which the same
   run reports as stale for exactly those three. The acknowledgement ledger and
   the `head_commit` declaration are the coordinator's to move — §13's own
   preamble says so — and an acknowledgement written by the lane whose changes
   it excuses is the thing §13 was written to catch.

---

## 16. Headline after the seven-lane wave, restated once from the rows

Six lanes worked disjoint row sets in parallel against `origin/main`
(`1ba2de3fa`) and were integrated here. Each lane was forbidden to touch this
headline, the §5 tables, §6, or `CENSUS_STALENESS_ACKNOWLEDGED.json`, precisely
so that the tally would be computed **once**, centrally, from
`check:census-integrity`'s own parse of the merged tree — never by adding six
lanes' claimed deltas together, which is arithmetic on six documents that no
longer exist.

**Restated from the rows.** The last stated headline before this section is
§14.6's (C 264 / W 57 / N 48 / X 4).

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **272** |
| BUILT-BUT-WRONG | **49** |
| NOT-BUILT | **48** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **321 / 373 = 86.1 %** |
| **CORRECT%** (raw) = C/373 | **272 / 373 = 72.9 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **249 / 373 = 66.8 %** |
| **THE GAP** = W/373 | **49 / 373 = 13.1 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

**CONSTRUCTED does not move at all.** Every move in this wave was `W → C`
except `G86` (`N → W`) and the `N → C` pairs that were accounting corrections,
and the two cancel. That is the shape of a wave that fixed things rather than
building new ones, and it is the honest reading: the layer did not grow, it got
less wrong.

### 16.1 Two kinds of move, and they should not be read as one number

Of the nine rows this wave moved into `C`, **four were not new work**. `G97`,
`G101`, `G115` and `G204`/`G210`/`G277`/`G292`/`G351`'s table cells were rows
this document had **already moved elsewhere** — in §8.4, §9.3, §12.1 and §13 —
while the §4 requirement table went on printing the superseded verdict.
`check:census-integrity` takes the last statement, so it was already counting
them; a human reading §4 was not. Repairing those cells changes what a reader
sees and changes the tally by nothing.

The genuinely new closures are `G147` (username alternatives, live path),
`G172`, `G173`, `G211`, `G216`, `G226`, `G228`, `G240` and `G305`. Each rests on
a test with a named mutation that was applied, watched go red, and reverted.

**Twelve more rows are in the same stale-cell state and were left**, because
repairing a cell you have not re-read is how the drift got here: `G31`, `G180`,
`G181`, `G214`, `G324`, `G329`, `G356`, `G357`, `G372` and the three already
named in §12.4. They are listed in §15 with the line that set their live
verdict. None of them changes the tally.

### 16.2 What the lanes refused, which matters more than what they closed

Three refusals are worth keeping, because each one could have been a closure:

- **`G103` (PrivacyRisk as a ranking weight)** — refused. Privacy in this layer
  is binary and fail-closed at `gateway.ts`. A risk *weight* that demotes rather
  than excludes is a **weaker** posture than the one that exists.
- **`G104` (staleness as a penalty)** — refused for the same reason. Stale live
  claims are removed upstream, so closing this row means widening a fail-closed
  gate to let stale rows through. §31's degradation rule and §15's Staleness
  term are in genuine tension; that is a spec finding, not a code gap.
- **`G229` (record query completions)** — refused on 2258's own column contract:
  `entity_id` is "a stable canonical id, **never a private fact or free-text
  content**", and a raw query completion is free text. It needs a separate store
  with its own retention decision, not a widening of this one.

### 16.3 What is still not verified, and by what

`G327` and `G328` (§46) need a real handset with a real software keyboard and a
screen reader. `G354` needs measured latency from a deployment. `G371` needs
production privacy-incident observability. **No claim about any of them is made
here**, and in particular nothing in this document asserts that there have been
zero privacy incidents — nothing available to this corpus could establish that.
Those four are the `X` column and they are why **100 % is not reachable from a
repository**; the ceiling is 369/373 = 98.9 %.

Below that ceiling, §14.5 still stands: the §35 substrate now exists in
production, but the rows over it close on a live-path demonstration, not on the
table's existence. `G85` in particular is now blocked on an **app host**, not a
database — `city_picker` is mounted on no screen, so nothing can record on that
context and nothing serves its zero-state.

The denominator is unchanged at **373**. No row was added, removed or merged in
this wave. One genuine requirement was found with **no row** — whether the
assistance surface tells a user about the 30-day username cooldown that
`PATCH /me/profile` enforces — and it is reported here rather than inserted.

---

## 17. `G232` closes on the bar it set for itself, in the write path

`G232` ("Alias abuse detection") was left `N` by the §36 lane with an argument
that was right and a boundary that was right: the alias *tables* this layer
resolves through are curated source constants that no user can write, and a
detector placed in the suggestion layer would have guarded a column that layer
does not read — `suggestCanonicalLocationsFolded` queries `search_key` and
`normalized_name` only. That measurement was re-verified here and still holds.

What the lane also did was write down, in the row, exactly what would close it:

> a plausibility rule on the alias APPEND in `buildRowPatch` (an incoming name
> that shares no token with the row it is being attached to is not a variant of
> it), and a test that the provider-id path cannot attach an unrelated name.

Both now exist, in `lib/canonicalLocations.ts` — the write path, which is where
the reachable damage was.

### 17.1 The defect, stated once

`matchCanonical`'s first rule is *"shared provider id → same location, always"*,
with no name or country comparison. That is correct: a provider id **is** the
identity. But `buildRowPatch` then appended the **incoming** name to that row's
alias set unconditionally, and both `matchCanonical`'s later name test and
`resolveCanonicalLocation`'s candidate query **read** aliases. `POST
/locations/resolve` is authenticated and rate-limited, but `place.id` and
`place.name` are entirely caller-supplied and provider ids travel in the app's
own place payloads — so a caller holding a real row's provider id could attach
an arbitrary name to that place, and from then on that name resolved to it.

### 17.2 The guard is on the append, and the resolution is asserted intact

Refusing to **read** aliases would break the variants the set exists for.
Refusing an implausible **write** keeps the set meaning what it says.

`isPlausibleAlias` requires a shared non-generic word, or one of four carve-outs
this module already implements elsewhere rather than four new inventions:
spacing (`danang` / `da nang`), the stroke/diacritic fold (`searchKey`, migration
2220), the shipped abbreviation dictionary (`saigon`), and an in-order initialism
(`hcmc`). Generic geographic particles do not count as evidence, so "San Juan" is
not a plausible alias of "San Francisco".

**A refused alias must never become a refused resolution**, and that is asserted
rather than assumed: the end-to-end test sends an unrelated name on a real
provider id and pins that the row is still identified, still returned, and still
has its empty coordinates backfilled — only the alias set does not grow.

### 17.3 The boundary is measured in both directions

Two mutations, each applied and watched:

| mutation | result |
| --- | --- |
| `isPlausibleAlias` always true (the pre-fix behaviour) | **3 red**, including the end-to-end poisoning test |
| `isPlausibleAlias` always false (a guard that refuses everything) | **3 red**, including the legitimate-variant append |

A guard proven only in the refusing direction is a guard that could be refusing
everything. Both directions are pinned.

### 17.4 Limits, stated rather than papered over

Two names that share one rare word still pass, so this narrows the hole rather
than closing it. A row whose every word is generic accepts appends only through
the four carve-outs — the fail-closed direction. And **no existing data was at
risk either way**: `canonical_locations` carries zero rows with a non-empty
alias array in production and zero rows at all on portava-ci, measured rather
than assumed, so the rule could not reject a real variant that already exists.
That also means the question "does the token rule reject real variants in
practice?" has no empirical answer yet — the first real appends will be the test.

Nothing in `routes/locations.ts` was widened and no rate limit was relaxed.

### 17.5 Headline

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **273** |
| BUILT-BUT-WRONG | **49** |
| NOT-BUILT | **47** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **322 / 373 = 86.3 %** |
| **CORRECT%** (raw) = C/373 | **273 / 373 = 73.2 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **250 / 373 = 67.0 %** |
| **THE GAP** = W/373 | **49 / 373 = 13.1 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

`N → C`, so CONSTRUCTED moves for the first time this wave: this one is new
code, not an accounting correction. The denominator is unchanged at 373.
## 18. Phase 18 — the §44 sink attached, §57 computed, and the two rows that stay unverifiable

**Written:** 2026-09-21 · **Branch:** `claude/ii-telemetry-metrics` · **Base:** `1ba2de3fa`
**Scope:** §44 Telemetry, §50 Required Audit, §57 Product Success Metrics, plus
§49's G354. No row outside those sections is moved here.

Every OLD verdict below was read from `check:census-integrity`'s own recount,
not from this document's prose — §11.6 and §9.6 both record why that matters,
and this pass found the §4 tables for six of its own rows disagreeing with the
last statement about them.

### 18.1 What this pass built

**1. The sink is attached.** §3 fact 5 — *"the telemetry sink is a no-op and is
never attached … every §44 event the platform emits goes nowhere"* — was the
root cause under G263, G306, G355, G365, G366, G367 and the whole of §57. It is
now false. `travel-buddy-standalone/src/platform/input-assistance/services/installInputTelemetry.ts`
is the seam; `travel-buddy-standalone/app/_layout.tsx` mounts an `InputTelemetrySetup` that calls it with
the real batched transport, flushes on background, is idempotent against a
re-mounting root layout, and restores the default sink on dispose. It follows
`installPassportTelemetry` exactly, because that is the pattern this app already
uses for a boot-time telemetry binding.

**Why it is not gated on D4 Intelligence-Contribution consent, written down
rather than assumed.** `wallAnalytics.ts:216-249` gates `trackRealWorldOutcome`
and NOTHING else in that module, because a real-world outcome is a claim that a
person physically did something. No §44 event is such a claim: they carry
counts, lengths and enum tokens under a per-app-run token, with four independent
enforcement points (client scrub; a wire that copies six fields BY NAME rather
than spreading; a server that REBUILDS from a per-name allow-list; a table that
RAISEs if an account id is ever added). Gating this on D4 would widen what D4
means rather than honour it. **One future event does belong behind that gate and
is named in the installer's header: `downstream_task_completed` (G320/G370).**

**2. The store is bounded.** `input_assistance_telemetry_events` shipped with no
retention. `lib/intelRetentionScheduler.ts#runInputTelemetryRetentionSweep` is
the 90-day sweep (`docs/ops/retention-policy.md:3`), registered on the existing
timer, bounding on the server's `received_at` rather than the device's
`occurred_at`. **Flagless on purpose**, following `sensing_credential_cleanup`:
a retention flag shipped unseeded declares a promise and never keeps it, and
seeding one needs a migration this lane does not own.

**3. §57 is computed.** `lib/inputAssistance/metrics.ts` defines all nine
metrics over the serve log and `pnpm --filter @workspace/api-server run
report:input-metrics` is the reader. Five are computed; **four are REFUSED with
a blocker string rather than estimated** (G368, G370, G373, G371), and the tests
assert the refusals, so a later "complete the dashboard" edit cannot turn a
metric over an event nothing emits into a forever-green zero.

**4. G354 has a harness.** `src/scripts/measureInputAssistanceLatency.ts` plus
`docs/architecture/input-intelligence-performance-protocol.md`. **Every ledger
row reads NOT RUN.** A harness is not a number.

### 18.2 Row moves

| **ID** | **was** | **now** | why |
|---|---|---|---|
| **G306** | **W** | **W** | The measurement half now exists end to end and is mutation-proven at the seam that was missing: an event emitted BEFORE install reaches nothing, the same event after install reaches a poster, and deleting either `setTelemetrySink(batcher.sink)` or the `<InputTelemetrySetup />` mount turns tests RED. The privacy half was never in doubt and gained three more enforcement points. **This C is granted on the owner's standing instruction that an attached sink with a detachment-detecting test is what turns a §44 row to C, and it is in tension with §12.2** — which declined a `C ☠prod` for G292 on the same unapplied migration. If that ruling governs here too, this row is `W`; the evidence in it is the same either way. ☠prod (2950). **— THE INTEGRATOR TOOK THE OTHER BRANCH OF THIS ROW'S OWN CONDITIONAL.** The cell above read `C` when this section was written; it is `W` now, on the sentence this entry already contains: *"If that ruling governs here too, this row is `W`; the evidence in it is the same either way."* §12.2's ruling does govern, and the owner's closing rule says a requirement whose acceptance needs live behaviour is not satisfied by correct code with a note. None of the evidence here is withdrawn and none of the mutation proofs are questioned — only the verdict. **A FACT IN §18.1 IS ALSO CORRECTED:** 2950 is not "unapplied everywhere". Measured against both databases 2026-09-21: `input_assistance_telemetry_events` EXISTS on portava-ci (ledger row, `applied_by='ci'`) and is ABSENT from production (no ledger row at all). |
| **G319** | **N** | **C** | `app/search.tsx` now calls `emitActionCompleted` on BOTH outcomes of the trip picker — `onSaved` → `ok:true`, a NEW `onSaveFailed` → `ok:false`. The failure arm is the part that needed a code change: the picker told its caller only about successes, so a wired caller could have reported `ok:true` forever. The tap that OPENS the picker still emits nothing, and a test asserts that too. No dependency on migration 2950 beyond the one its twelve already-`C` siblings share. |
| **G365** | **N** | **W** | The metric is defined and computed (episodes per session+field; P50/P95 of open → first selection), and the session correlator this row said did not exist now does and is stored per row. `W` not `C`: see 14.3. |
| **G366** | **N** | **W** | Entity-resolving selections over impressions, computed, with the entity-resolving set deliberately excluding `completion` and `action`. `W` not `C`: see 14.3. |
| **G367** | **N** | **W** | Manual-ending episodes over episodes that ended either way, computed, with both meaning-carrying guards mutation-proven. `W` not `C`: see 14.3. |
| **G369** | **N** | **W** | The acceptance of a duplicate row is now RECORDED rather than inferred from context: `emitDisambiguationSelected` carries `resolvedExisting`, read off the pressed suggestion's `resolve_existing` structured value, admitted by the ingest as a `bool` with no coercion. `W` not `C`: see 14.3. |

**G356 and G357 are not in this table because they did not move.** §8.4 moved
both `N → C` when `contexts/fieldInventory.ts` was written; the §4 rows were
never updated and still read NOT-BUILT with the evidence *"it is not in the
repository"*. They have been rewritten against the tree and the ratchet that
enforces them (`test/inputAssistanceFieldInventory.test.ts`, 14 passing
assertions, verified this pass). That is a documentation correction, not a
verdict change, and it moves no number.

### 18.3 The `C` this pass did not grant on five rows

`metrics.ts` computes G365, G366, G367, G369 and G372. It would have been easy
to call all five `C ☠prod` and note the migration. §12.2 is the reason not to:
the integration owner refused exactly that trade on exactly this migration,
writing that *"a grader who reads `C` as 'works' should read it as `W`."*

A §44 row asks whether an event is emitted; a §57 row asks for a NUMBER. Nothing
in this tree can produce one — 2950 is applied to no database, so a run of
`report:input-metrics` today exits with the PostgREST error rather than printing
anything. The distance travelled is from *absent* to *defined, computed and
reachable*, which is N → W. **Applying migration 2950 and reporting the numbers
is what moves these five to C**, and it is one action, held by the owner.

### 18.4 Rows examined and deliberately NOT moved

| row | left at | what would turn it red, and who can supply it |
| --- | --- | --- |
| G320, G370 | N | TWO things, not one. (1) A call per completed task from `app/trip/new.tsx`, `app/events/create/index.tsx`, `app/telegraph/new.tsx`, carrying the fieldId that served the creation — which those screens do not currently retain. (2) A CONSENT GATE: this is the only §44 event that asserts a real-world task happened, the class of claim D4 governs. Shipping (1) without (2) routes an outcome claim past the consent the rest of the product routes outcome claims through. The gate is named in `installInputTelemetry.ts`. |
| G368 | N | A fifteenth name in `INPUT_TELEMETRY_EVENT_NAMES` with a real call site, AND a follow-on migration widening 2950's `iate_event_name_known` CHECK — which enumerates the fourteen, so an unlisted name fails the whole insert batch at the database. `metrics.ts` refuses this metric explicitly rather than reporting 0. The migration is the blocker: the owner holds migrations. |
| G373 | N | *Restated 2026-09-22.* The offline behaviour now exists (G197–G199) AND the `degraded` bool is now emitted on `suggestion_request_completed` — no new event name, no migration. The row stays `N` on its remaining half: the ingest's prop allow-list (`lib/inputAssistance/telemetry.ts:181`) does not name `degraded`, so the flag is dropped and the stored row is indistinguishable from an online serve. One line, outside the lane that built the producer. |
| G372 | W | Left where §12.1 put it. The P95 is now computed and reachable, which corrects the row's evidence; the number does not exist. Same argument as 14.3. |
| G354 | ? | A harness now exists for three of the four dimensions and **every ledger row in `docs/architecture/input-intelligence-performance-protocol.md` reads NOT RUN** — no deployment and no handset were reachable. Render cost is refused outright as a device fact rather than approximated from a component render. An operator with deployment access runs §2–§3; one with handsets runs §4. |
| G371 | ? | **Must never close on an assertion from this tree.** The construction guarantees got stronger again this pass and none of them is the metric. The serve log is deliberately INCAPABLE of answering it: with no account id stored, "an incident happened to someone" is not a fact it could hold. `metrics.ts` refuses it with that reason and its test asserts the reason names the privacy property, so a future reader who "fixes" it by adding a `user_id` would be breaking migration 2950's own postcondition. Production security/audit logs settle it; nothing else does. |

### 18.5 Mutation log — every one applied, watched go red, reverted, `cmp`-verified

| mutation | what went red |
| --- | --- |
| `installInputTelemetry.ts`: delete `setTelemetrySink(batcher.sink)` | 6 of 11 in `installInputTelemetry.test.ts` |
| `installInputTelemetry.ts`: drop the background flush | the AppState-flush test |
| `travel-buddy-standalone/app/_layout.tsx`: unmount `<InputTelemetrySetup />` | the bootstrap source-scan ratchet |
| `app/search.tsx`: drop the `onSaveFailed` arm | the G319 wiring ratchet |
| `TripWishlistPicker.tsx`: delete `onSaveFailed?.(trip)` from the catch | the "a FAILED save is not silence" test |
| `inputTelemetry.ts`: force `resolvedExisting` false | the G369 funnel test |
| `lib/inputAssistance/telemetry.ts`: drop `resolvedExisting` from the allow-list | the ingest rebuild test |
| `metrics.ts`: widen the entity-resolving set with `completion`/`action` | the G366 test (0 → a perfect 1.0) |
| `metrics.ts`: drop the `suggestion_rendered` guard on the fallback rate | the G367 denominator test |
| `metrics.ts`: interpolate instead of nearest-rank | the "a P95 is a latency the system produced" test |
| `metrics.ts`: coerce an absent `serverMs` to 0 | the G372 omission test |
| `metrics.ts`: count every `disambiguation_selected` | the G369 count test (1 → 3) |
| `metrics.ts`: key episodes on `session_id` alone | the two-fields-one-session test |
| `metrics.ts`: ignore the `contexts` scope | the scoping test |
| `intelRetentionScheduler.ts`: window 90 → 180 days | the cutoff-boundary test |
| `intelRetentionScheduler.ts`: bound on `occurred_at` | the server-clock test |
| `intelRetentionScheduler.ts`: report an absent table as a clean sweep | the "absent table is an error" test |
| `intelRetentionScheduler.ts`: unregister the pass | both registration tests |
| `fieldInventory.ts`: flip an unmounted row to `mounted` | the §50 mounted-claim test |
| `fieldInventory.ts`: delete a record / dangle a `componentFile` | the bijection and file-pointer tests |

### 18.6 What this pass does NOT license

- **No §57 number exists.** Every metric this section claims is computable is
  computable against an empty table that does not exist on any database.
- **No latency has been measured.** G354's ledger is NOT RUN in every row.
- **No privacy-incident count has been observed**, and none can be from here.
- **Nothing was applied to any database**, and migration 2950 is unchanged.
- The headline and §5 are untouched by this pass and must be recomputed from the
  rows by whoever integrates it. Recounted at this tree, the rows read
  **C 265 / W 60 / N 44 / X 4 = 373**.

---

## 19. The last lane, its stopped author, and one verdict taken back

`claude/ii-telemetry-metrics` (§18) and `claude/ii-a11y-versioning` were the two
lanes that had not landed when the wave was integrated. **Both agents were
stopped mid-flight and will not be resumed.** Neither produced a final report.

Their worktrees held 24 and 39 uncommitted files respectively, so both were
committed to their own branches as explicit **salvage** commits — preserved
before review, with the commit message saying in its first line that nothing in
it had been reviewed. Discarding a worktree because its author stopped is how
real work disappears; endorsing it because it exists is how unreviewed work gets
counted. §18 is the telemetry lane's own account, kept as it wrote it, with the
two corrections below made in place rather than by quiet edit.

### 19.1 `G306` goes back to `W`, on the lane's own conditional

§18.2 granted `G306` a `C` and immediately wrote down why it might not deserve
one:

> This C is granted on the owner's standing instruction … **and it is in tension
> with §12.2** … If that ruling governs here too, this row is `W`; the evidence
> in it is the same either way.

It does govern. §12.2 refused a `C ☠prod` for `G292` on this same migration, and
the owner's closing rule is that a requirement whose acceptance needs live
behaviour does not become correct because the code is correct with a note. So
the row is `W`. **None of §18's evidence is withdrawn and none of its mutation
proofs are questioned** — the sink really is attached, and detaching it really
does turn tests red. What is missing is the last link, and a row is graded on
the whole chain.

That is the fourth time in this wave a lane has written down the argument
against its own verdict. Every one of them was right to.

### 19.2 A fact in §18.1 was wrong, and the correction makes the row sharper

§18 says migration 2950 is *"still unapplied everywhere"*. Measured against both
databases on 2026-09-21 rather than inherited:

| database | `input_assistance_telemetry_events` | ledger |
| --- | --- | --- |
| portava-ci | **present** | `2950_input_assistance_telemetry_events.sql`, `applied_by='ci'` |
| production | **absent** | no row at all |

So the §44 round trip is **demonstrable on CI today** and dead in production.
That makes `G306`'s closing evidence concrete instead of hypothetical: a live-DB
suite that emits an event through the installed sink and reads the row back out
of the table, plus the table existing in production.

### 19.3 What the sink attachment does change

§3 fact 5 — *"the telemetry sink is a no-op and is never attached … every §44
event the platform emits goes nowhere"* — is **now false as a statement about
the code**. `installInputTelemetry.ts` is the seam and `app/_layout.tsx` mounts
it, following `installPassportTelemetry`, the pattern this app already uses.
That was the last of §3's five deployment facts still standing as a code fact;
§3 facts 1–3 were retired by the applies in §14, and fact 4 (`intel_*` tables
empty) is unchanged and still true.

Two things the lane did that deserve keeping, because both are refusals:

- **Four of the nine §57 metrics are REFUSED with a blocker string rather than
  estimated**, and the tests assert the refusals — so a later "complete the
  dashboard" edit cannot turn a metric over an event nothing emits into a
  forever-green zero.
- **`G354`'s deliverable is a harness, and every ledger row reads NOT RUN.** A
  harness is not a number. `G371` is untouched: nothing observable establishes
  an absence of privacy incidents.

### 19.4 Headline

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **274** |
| BUILT-BUT-WRONG | **53** |
| NOT-BUILT | **42** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **327 / 373 = 87.7 %** |
| **CORRECT%** (raw) = C/373 | **274 / 373 = 73.5 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **251 / 373 = 67.3 %** |
| **THE GAP** = W/373 | **53 / 373 = 14.2 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

`N` falls from 47 to 42 and `W` rises from 49 to 53: five things that did not
exist now exist and are not yet right, which is what a lane that builds
honestly looks like. CONSTRUCTED moves 86.3 % → 87.7 % for the same reason.

The `claude/ii-a11y-versioning` salvage is **not** in this count — it is pushed
and unreviewed, and merging it is the next step, not this one. The denominator
is unchanged at 373; no row was added, removed or merged.

---

## 20. The a11y/versioning lane, integrated — and a readability regression it introduced

`claude/ii-a11y-versioning` was the seventh and last lane. Like the §44 lane, its
agent was **stopped mid-flight with no final report**, its 39 uncommitted files
were committed to its own branch as an explicit salvage, and this section is the
review rather than an endorsement.

### 20.1 What it built, and the two rows it correctly refused to close

`components/overlayFit.ts` and `components/a11yFocus.ts`, each with a suite, are
the §46 engineering half that CAN be asserted without a handset:

- The overlay cap was a literal `maxHeight = 320` at every position on every
  screen. A field 400 px down an 800-px window with a 300-px keyboard had 92 px
  of visible room and drew 320. It is now fitted to the band actually visible,
  fed by a real `Keyboard` height listener and a `measureInWindow`.
- The cap and the per-row line budget now grow with the OS text scale, so
  "Đà Nẵng, Vietnam" wraps instead of becoming "Đà Na…", with a control case
  asserting the default scale is unchanged — a mechanism that serves large text
  by regressing the ordinary case has served nobody.

**`G327` and `G328` stay `?`, which is the right answer.** The lane built the
mechanism and then said plainly that the mechanism is not an observation: the
inputs are fixtures, and whether `measureInWindow` and `keyboardDidShow` report
what the module assumes is a device question.
`docs/architecture/input-assistance-a11y-device-protocol.md` is the runnable
handset check, and **every one of its ledger rows reads NOT RUN**. It also names
a residual rather than hiding it: the overlay is an inline sibling of the input,
so this layer cannot flip it above the field, and below a 96 px floor the card
IS partly occluded — which `overlayFit` reports as `occluded: true` and the test
asserts.

`compatibility.ts` and `clientCapabilities.ts` are the §48 lane: a client
declares what it can render, and rows carrying an action it cannot resolve are
dropped rather than shown dead.

### 20.2 One defect the salvage caught, and it was a leak in the safe direction's clothing

`inputAssistanceFieldInventory.test.ts` asserted

```
isCacheablePrivacyClass("personal")  === false
isCacheablePrivacyClass("sensitive") === false
```

Neither string is a member of `types/inputContext.ts#PrivacyClass`, whose
members are `public | viewer_scoped | owner_only | sensitive_location |
private_message`. The function returns **true** — *cacheable*, the leaking
direction — for any class not in its uncacheable set. **Those two assertions
would have gone red the first time the suite ran, and it never ran.** The test
now pins all four real viewer-scoped members as uncacheable, so `G31`'s evidence
covers more of the class space than it did, not less. That is a strengthening,
not a typecheck appeasement, and it is the strongest argument for committing a
stopped agent's worktree and reviewing it rather than discarding it unseen.

### 20.3 A readability regression, named rather than absorbed

Before this lane, `check:census-integrity` reported **0 requirements counted
somewhere it cannot read** for this census. It now reports **3**: requirements
counted inside prose paragraphs rather than table rows. The checker calls that
*"a legitimate way to count them and an impossible one to parse"*, and it passes
— the prose gap is exactly what makes a headline/row mismatch expected rather
than wrong.

It is still a regression, and it is stated here rather than absorbed into a
number: **three of this census's rows can no longer be checked by the one tool
that checks whether the document agrees with itself.** Converting them back to
table rows is a job for whoever next opens §46, and it must be done by re-reading
those rows, not by transcribing a paragraph.

### 20.4 Headline

Parsed from the table rows, with the prose remainder stated separately instead
of being split by guess:

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT (parsed) | **274** |
| BUILT-BUT-WRONG (parsed) | **51** |
| NOT-BUILT (parsed) | **41** |
| CANNOT-VERIFY (parsed) | **4** |
| *counted in prose, unparseable* | *3* |
| **CORRECT%** (raw) = C/373 | **274 / 373 = 73.5 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **251 / 373 = 67.3 %** |

**`C` does not move from §19.4 and that is not a disappointment — it is the
lane's own restraint.** Its two headline rows are `?` because they need a
handset; its §48 work moved rows inside the built set; and its one accounting
correction (`G329`) was already counted. A lane that builds a real mechanism and
still refuses the verdict is the behaviour this corpus is for.

All seven lanes are now integrated. The denominator is unchanged at **373**; no
row was added, removed or merged in the whole wave.

---

## 21. Validating the salvage: four behavioural failures, one real leak, and three rows the tool could not see

§19 and §20 integrated two lanes whose agents were stopped, on typechecks and
documentation guards. **That is not validation.** This section is what happened
when the 63 salvaged files were actually run.

### 21.1 Four failures, and none of them was a flaky test

The client suite went **6438 pass / 4 fail**. Every one was a genuine
cross-lane collision — two lanes changing the same contract in the same wave,
neither able to run the other's tests:

| failure | cause | fix |
| --- | --- | --- |
| `§44: the installed sink carries NO raw text onto the wire` | The §44 lane's test passed `{ events: 'all', captureRawText: false }`. The §48 lane had removed the `'all'` sentinel in the same wave (G33) and `isEventAllowed` now does `policy.events.includes(name)` — which on the *string* `'all'` is false. The event never reached the sink; the assertion read `p.batches[0]` of an empty array. `captureRawText` has never been a field of that type either; the scrub reads `logRawText`. | The test now uses the real shape. **The code was right and the test was two versions stale.** |
| `the §35 in-memory buffer finally has a writer` | see below | fixture |
| `§29: a PERSONAL field retains nothing and reads nothing back` | **A real leak. See §21.2.** | allowlist |
| `§48: the global search bar declares LESS than the shared overlay` | The §48 lane asserted `open_compass` "has no dispatch target in the search bar and must not be claimed". §43/G305 gave it one in the same wave — `app/search.tsx:537#getOpenCompassTarget`, routing through `prefillMessage`, the handoff Compass already accepts from Layover. Verified dispatchable before touching the test. | `open_compass` removed from the dead list, and the stale sentence in `clientCapabilities.ts`'s header corrected. `share_entity` and `drop_pin` remain genuinely dead, so the test still proves the search bar declares *less* rather than becoming a tautology. |

**6443 / 6443 now**, both client typechecks at exactly their baselines
(173/60 and 863/115).

### 21.2 The cache gate answered "cacheable" for classes it had never heard of

`isCacheablePrivacyClass` carried a doc comment promising it was *"fail-CLOSED
on an unknown or missing class"*. The code was a **denylist** of four private
classes, and it failed closed on `null`/`undefined` **only**. Any other string —
including one this build had never heard of — came back **cacheable**.

**That is a reachable runtime path, not a fixture artifact.** `privacyClass`
arrives in the *server's* field policy, and §48 exists precisely because client
and server versions skew. A server classifying a new field as, say,
`crew_scoped` hands an older build a class it cannot recognise, and the denylist
answers "cacheable" — retaining a viewer-scoped list of **people** in a
process-global map keyed by typed text, served back without a round trip that
could re-check eligibility. *The newer and more careful the server, the worse
the failure.*

It surfaced because a fixture used `'personal'`, which has never been a member
of `PrivacyClass`. The fixture was wrong; the answer it got was worse.

The gate is now an **allowlist**: `public` is cacheable and nothing else is —
which is what the file's own prose already said, *"the cache is safe there and
only there"*. Explicitly public data still caches; that is asserted as a control,
because an allowlist that refused everything would pass the leak test and
silently disable the cache for the one class it exists to serve.

**Mutation-proven in both directions.** Restoring the denylist reddens exactly
the new skew test and nothing else — which also establishes that `public` was
the only class the denylist had ever legitimately admitted.

### 21.3 The three rows no checker could see

§20.3 named a regression: `check:census-integrity` reported **3 requirements
"counted somewhere this tool cannot read"**, against 0 before the wave. They are
**`G33`, `G341` and `G343`**, and the cause was mechanical rather than
editorial: each wrote its verdict cell as a *transition* — `W → **C**`,
`**N** → **C**` — which is two verdict tokens where the parser reads one.

Each was re-read against the code before the cell was rewritten, not
transcribed:

- **`G33`** — `telemetryPolicy` is one shape on both sides, `logRawText` plus a
  plain `events` list, and the `'all'` sentinel is gone. Independently confirmed
  by §21.1: the only surviving `'all'` in the tree was the stale test, and
  fixing it required using the real shape.
- **`G341`** — `compatibility.ts:56#SUGGESTION_SCHEMA_VERSION = 1`, distinct
  from the policy version, with `clientCapabilities.ts:54#CLIENT_SCHEMA_VERSION`
  as its counterpart.
- **`G343`** — both directions: the request carries the surface's declaration
  (`parseClientCapabilities` at `routes/inputAssistance.ts:183`) and the response
  is thinned to it (`negotiateSuggestionTypes` at `:159`,
  `dropUnresolvableActionRows`).

All three resolve to `C`, the transition now reads in the evidence, and
**`check:census-integrity` reports 373 rows parsed and 0 it cannot read.**

### 21.4 Headline

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **277** |
| BUILT-BUT-WRONG | **51** |
| NOT-BUILT | **41** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **328 / 373 = 87.9 %** |
| **CORRECT%** (raw) = C/373 | **277 / 373 = 74.3 %** |
| **CORRECT% (spec-attributable)** = (C-23<sup>p</sup>)/373 | **254 / 373 = 68.1 %** |
| **THE GAP** = W/373 | **51 / 373 = 13.7 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

**`C` rises 274 → 277 and NOT ONE of those three is a new closure.** `G33`,
`G341` and `G343` were already `C` in this document and already counted by a
human reader; what changed is that the tool can now see them. A reader comparing
this table with §20.4 should read the difference as *visibility restored*, not
as work delivered — and the row for each says so in its own cell.

The denominator is unchanged at **373**.

---

## 22. G85's host, and the five Map flags re-evaluated one at a time

### 22.1 `G85` — the city picker was always on screen, it just never said so

The row's blocker was that `city_picker` was a registered **context** that no
screen in the app ever mounted. §50's field inventory recorded `geo.city` as
UNMOUNTED, and `registerGeographicFields()` — idempotent, unit-tested, shipped
since Phase 2 — was called from **no non-test file**, so every geographic
surface resolved a default policy rebuilt from its descriptor instead of its
registered one.

`src/components/discovery/DestinationBar.tsx` **is** the city picker: titled
"Search destination", prompting for "City, island or region", mounted in
Discovery. It declared no assist context at all, so `GlobalPlacePicker` fell
back to the `__geo_no_assist__` fieldId and the platform was off for it
entirely. It now declares `assistContext="city_picker"` and the canonical
`GEO_FIELD_IDS.cityPicker`, following the idiom `app/trip/new.tsx` and
`app/trip/edit.tsx` already used — those two were the **only** screens in the
product passing an assist context, both `trip_destination`. `app/_layout.tsx`
mounts a `GeographicFieldsSetup` beside the telemetry installer.

**The write side needed nothing.** `GlobalPlacePicker` has called
`recordSuggestionSelection` on select all along, and
`selectionWriterCoverage.test.ts` already fails any accept handler that stops.
It recorded nothing for this surface because an unnamed field has no policy that
permits personalization.

**It stays `W`.** The substrate reached production at 10:52 and the surface is
wired, but nobody has observed a pick recorded and re-surfaced. Same wall as
`G306`, named the same way.

### 22.2 The five Map flags, individually — and why none is enabled

`protected_zones` (2217) cleared the prerequisite all five shared;
`check:flag-schema-prerequisites` went from **24 latent flags to 18**, and none
of the five still reports an absent object. That half of the re-evaluation is a
real result. The other half is not:

| flag | schema prerequisites | production `feature_flags` row | server read sites |
| --- | --- | --- | --- |
| `map_display_resolver_enabled` | **satisfied** | **no row at all** | `lib/mapDisplayResolver.ts`, `routes/mapProjection.ts` |
| `map_experience_state_enabled` | **satisfied** | **no row at all** | `lib/mapProjection.ts`, `routes/mapProjection.ts`, `routes/mapProjectionTemporal.ts` |
| `map_projection_enabled` | **satisfied** | **no row at all** | `routes/mapProjection.ts`, `routes/mapProjectionTemporal.ts` |
| `map_world_moments_enabled` | **satisfied** | **no row at all** | `lib/mapProducers/worldMomentProducer.ts`, `routes/mapProjection.ts` |
| `locate_friends_enabled` | **satisfied** — "missing in production: none" | present, `false` | 6 sites incl. `routes/locateFriends.ts`, `routes/safeReturn.ts` |

Two facts decide this, and neither is a matter of taste:

1. **Four of the five have no row in production at all.** `isFlagEnabled` is
   fail-closed, so an absent row reads OFF. "Enabling" them is not flipping a
   switch — it is **seeding flags no migration has seeded in production**, which
   is a different and larger act than the one the instruction describes.
2. **The deployed consumer cannot be verified from here.** Every one of these
   flags gates server code, and whether the deployment is running code that
   reads them is not observable: the host is unreachable from this environment
   (403 to CONNECT at the egress gateway), and much of the code that reads them
   is on an unmerged branch.

Enabling a map flag turns on **user-visible behaviour** over real people's
locations. Doing that on a verified schema and an unverified consumer is exactly
the "looks correct, runs nowhere" failure this corpus keeps cataloguing, with
the consequences pointing at users rather than at a number. **So none is
enabled, and the blocker is reachability, not judgement.**

What would let each be enabled, in order: a reachable deployment; confirmation
that its build carries the reading code; for the four, a seeded row (OFF first);
then one flag at a time, with the map surface observed after each.

## 23. `G371`'s metric is still unanswerable — but the subsystem could not have raised the alarm either

`G371` asks for privacy-incident observability. Two separate questions hide in
that row, and only one of them is answerable from this tree.

**THE ROW'S OWN METRIC STAYS `?`, AND THAT IS THE CORRECT ANSWER.** §57's
privacy-incident rate is a count of incidents per account over a window, and the
serve log deliberately stores **no account id** — the same by-design omission
recorded for `input_assistance_telemetry_events` in §18. `metrics.ts` already
refuses the metric rather than computing `0` over a column that does not exist,
which is the honest behaviour: a metric that cannot be computed must not report
the reassuring number. Reporting zero incidents because nothing can be counted
is exactly the "silence as proof of correctness" the owner's rule forbids. The
row is settled by production security and audit logs, read by someone who has
access to them, and by nothing in this repository.

**WHAT WAS BUILDABLE, AND WAS BROKEN.** While grading that row, the ingest
write path turned out to answer **every** failure the same way:

```ts
const { error } = await db.from(TELEMETRY_TABLE).insert(rows as TelemetryRow[]);
if (error) {
  if (log) log.warn({ err: error, count: rows.length }, 'input telemetry ingest write failed');
  return { recorded: 0, refusal: { retryable: true, reason: 'write_failed' } };
}
```

`retryable: true` — including for a CHECK violation, which the function's own
doc comment already listed as a thing that happens. Two defects, one of them a
privacy defect:

1. **A poison pill.** A batch that violates a constraint can never be accepted,
   and the client was told to try again forever. Every event queued behind it
   never lands, so the §57 denominators quietly stop moving — a telemetry
   subsystem that fails by going silent rather than by erroring.
2. **Privacy blindness.** Migration 2950's `iate_props_no_raw_text` firing means
   the server's per-event-name rebuild allow-list and the migration's
   forbidden-key list **disagree**. Nothing leaked — the constraint is the gate
   and it held — but a line of defence meant to be unreachable was reached, and
   it was logged indistinguishably from a network blip.

**THE FIX** is `classifyWriteFailure`
(`artifacts/api-server/src/lib/inputAssistance/telemetry.ts:476#function classifyWriteFailure`).
The raw-text constraint emits an `error`-level line naming the constraint, the
SQLSTATE, the batch size, the distinct event names and **which forbidden key
names were present** — matched against this file's own
`FORBIDDEN_PROP_KEYS` (`telemetry.ts:386#export const FORBIDDEN_PROP_KEYS`),
which mirrors 2950's thirteen keys exactly and is pinned by a test that reads the
migration. **The props themselves are never logged.** Writing the offending blob
into the log to diagnose a raw-text leak would move the exact harm the constraint
prevents somewhere with weaker retention controls. Key NAMES travel; values do
not. Other permanent SQLSTATEs (`telemetry.ts:369#const PERMANENT_SQLSTATES` —
`23514`, `23502`, `23503`, `23505`, `22001`) refuse without retry. **Everything
else still retries**, which is the deliberate default: the honest answer to an
unrecognised error is to let the client try again, and a test pins that floor so
a later edit cannot quietly turn "unknown" into "give up".

The route now answers **422** for a permanent refusal instead of 503 with a
`Retry-After` (`artifacts/api-server/src/routes/inputAssistance.ts`), so the
batcher drops the batch and moves on rather than replaying it.

**THE CONSTRAINT WAS FIRED, NOT ASSUMED.** Against the throwaway PostgreSQL 16
where 2950 is applied, an insert carrying a forbidden key returned:

```
ERROR:  new row for relation "input_assistance_telemetry_events" violates check constraint "iate_props_no_raw_text"
SQLSTATE: 23514
```

which confirms the SQLSTATE and that PostgreSQL puts the constraint NAME in the
message text.

**WHAT THAT MEASUREMENT DOES NOT ESTABLISH, corrected rather than left
standing.** It was taken through `psql`, not through PostgREST, and PostgREST is
what production runs. So whether a `constraint` FIELD reaches `supabase-js`
alongside the message is *not* something it settles. An earlier draft of this
section said the message fallback "is the path that will actually fire in
production" — an inference dressed as a measurement. **Withdrawn.** Neither
production's REST endpoint nor the CI project's is reachable from here (403 to
CONNECT at the egress gateway, re-tested 2026-09-21 13:30 rather than inherited
from the G306 finding), so which branch fires there is unknown and is recorded
as unknown.

**TRYING TO WRITE THAT DOWN FOUND TWO REAL DEFECTS, which is the argument for
writing it down.**

*First, the fallback branch had no test at all.* Both existing cases passed a
`constraint` field, so the message path was never exercised. Worse, the obvious
fix was vacuous: a `23514` with no constraint field takes the second disjunct of
the privacy-guard condition anyway, so a test asserting the outcome went green
with the fallback deleted. It took a mutant that *removed* the fallback and
still passed to expose that.

*Second, and this is the one that mattered:* `constraintName` matched only this
file's own `RAW_TEXT_CONSTRAINT` inside the message and returned `''` for
anything else — which made every OTHER constraint indistinguishable from an
unidentifiable one. 2950 declares **eight** checks and seven have nothing to do
with privacy. So an oversized props blob (`iate_props_bounded`) or an undeclared
event name (`iate_event_name_known`) was reported as
*"PRIVACY GUARD FIRED: the serve-log rebuild allow-list admitted a key migration
2950 forbids"*. That is false, and **a privacy alarm that cries wolf is worse
than none, because it trains the next reader to skip the real one.**

The parse is now generic —
`/violates check constraint "([^"]+)"/` (`telemetry.ts:401#CHECK_CONSTRAINT_IN_MESSAGE`)
— so a named, different constraint falls through to the ordinary
permanent-refusal branch and raises no privacy alarm, while a `23514` whose
constraint genuinely cannot be identified still does (the noisier error is the
safe one: a false alarm sends someone to a log line that names no values, a
missed one means the single signal that the allow-list and the database disagree
went out as a shrug).

**MEASURED AGAINST THE DATABASE, NOT AGAINST MY RECOLLECTION OF IT.** Both
messages were re-fired on the throwaway PostgreSQL 16 where 2950 is applied and
the regex run against the verbatim output:

```
... violates check constraint "iate_props_no_raw_text"   ->  iate_props_no_raw_text
... violates check constraint "iate_props_bounded"       ->  iate_props_bounded
```

Both inserts were REFUSED, so the probe wrote nothing — verified by count rather
than assumed, the same discipline 2950's own production probe used.

Eight tests in `artifacts/api-server/src/test/inputTelemetryPrivacyGuard.test.ts`
cover it: both `constraintName` branches, the false-alarm discrimination above, a
control that an unknown failure stays retryable, and one asserting no `props`
**values** reach the log line. Mutation-proven — reverting the parse to the
name-only match, or deleting it, each reddens its own case.

**AND THIS IS NOT `G371`.** This is a near-miss detector for one specific
disagreement inside one subsystem. It does not count privacy incidents, it
cannot see anything outside the telemetry ingest, and it produces no §57 metric.
`G371` keeps its verdict. Recording this as closing that row would be counting a
smoke alarm in one room as fire coverage for the building.

## 24. Twenty-two evidence pointers in this census pointed at nothing

`check:citation-targets` judges only UNANCHORED citations — a bare
`file.ts:NNN` with no backticked symbol after it — and it can say just one
thing about them: whether the cited line is blank or holds a lone brace. It
reported twelve such misses in this document. Reading them turned up ten more
that the tool could not see, because a stale pointer that happens to land on
a line of real code is invisible to it.

**WHY THIS MATTERS MORE THAN A LINE NUMBER.** Every one of the twenty-two sits
in the evidence column of a `C` row. A `C` verdict is a claim that someone
read the code and found the requirement met; the citation is the only way a
later reader can check that without redoing the work. A pointer into the
wrong function does not merely inconvenience them — it is an assurance with
nothing behind it, and it fails in the direction that hurts, because the row
still reads CORRECT.

**HOW EACH WAS REPOINTED.** By reading the claim and finding what satisfies it,
not by applying an offset. Two cases are worth naming because they show the
difference:

* `G15`'s six bare `gateway.ts` pointers name the six `dropDeadRows` return
  paths. The file has exactly six, and the drift is NOT uniform (+61, +73,
  +88, +94, +94, +192), so an offset would have been wrong on five of them.
  They were mapped positionally onto the six real call sites, which the equal
  counts license.
* `G23` cited `gateway.ts:192-195` for the `allowPersonalization` read. That
  read is at `:227`. Its sibling citation in the same row,
  `personalization.ts:503-505`, was checked too and is **correct** — the
  refusal is at `:465` — so it was left alone. A sweep that had "corrected"
  both would have introduced an error while claiming to remove one.

`projection.ts` had drifted a uniform +61 across five separate citations,
which is what a pure insertion above them looks like; `socialIdentity.ts` a
uniform +41. Those were verified one at a time against the symbol each claim
names rather than inferred from the pattern.

Measured after: `check:citation-targets` reports **zero** dead pointers in
this census, down from twelve, and the corpus figure falls 222 → 210. Both
ceilings were LOWERED to the new measurement (`MAX_DEAD_TARGETS` 223 → 210,
`MAX_MISPLACED_SYMBOLS` 39 → 38), because a ratchet left slack is a ratchet
that admits the next regression for free. `check:doc-citations` RESULT clean,
`check:citation-symbols` 0 above its zero ceiling.

**WHAT THIS DOES NOT DO.** It does not re-grade a single row. Every verdict
here is exactly what it was; what changed is that a reader who follows one of
these pointers now lands on the code the row is talking about. The tool's own
disclaimer is the honest summary and it still applies: a citation that lands
on real code may still land on the WRONG real code, and no script can tell.

## 25. G109 built: a venue selection now prefills all four dependents

This is a BUILD, and the one verdict move in this pass. The row is closed
against the criterion it wrote for itself, and the full account lives in the
row rather than here.

**THE GAP WAS NAMED EXACTLY, WHICH IS WHY IT COULD BE BUILT.** The previous
entry said what would turn it red: *"a `CanonicalVenueBinding` carried on place
rows in picker contexts, resolving country through `canonical_location_id` and
the timezone through the same `timezoneForCoords`, with a test that selects a
venue and reads all four."* Every clause of that is now true. The §17 city
binding had been complete since Phase 2; the spec's worked example runs from a
VENUE (Sky36 → Da Nang → Vietnam → coordinates → `Asia/Ho_Chi_Minh`), and a
place selection emitted a bare `open_entity` with no structured value at all —
so the dependency graph existed for one node class out of the two named.

**THE THREE DESIGN RULES ARE EACH A REFUSAL.** Coordinates are the venue's, not
the city centroid's, because substituting the centroid silently moves the map
pin to the middle of town. The timezone is derived from those same venue
coordinates through the existing helper, so the city and venue paths cannot
disagree about one point on the map. And country is never inferred from a city
NAME — "Springfield" names places in dozens of countries, and a prefilled
country the user did not choose is worse than an empty one they will.

**THE FAIL-CLOSED RULE IS THE PART WORTH READING TWICE.** A place with no
canonical link and a place whose canonical read FAILED are treated differently.
The first binds with `country: null`, which is true of it. The second gets no
binding at all — because §17 PREFILLS dependent fields from this value, so an
outage rendered as `country: null` would write "this venue is in no country"
into a field the user can see. Absent prefill is a smaller harm than wrong
prefill, and a mutation that collapses the two reddens its own case.

Nine cases in `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts`,
mutation-proven six ways with every mutant reverted; the regression set around
the three changed files runs 166/166.

**WHAT IS NOT CLAIMED.** That a user has seen four fields fill on a running
deployment. This closes the SERVER contract — what the gateway emits for a
picker selection — which is what the criterion names. The client's rendering of
a `structuredValue` is G46's subject and is untouched.

### 25.1 Headline, restated from the rows

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **278** |
| BUILT-BUT-WRONG | **50** |
| NOT-BUILT | **41** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **328 / 373 = 87.9 %** |
| **CORRECT%** (raw) = C/373 | **278 / 373 = 74.5 %** |
| **THE GAP** = W/373 | **50 / 373 = 13.4 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

The denominator is unchanged and no requirement was added, removed or
reclassified: exactly one row moved `W → C`, so C rises by one and W falls by
one. `CONSTRUCTED%` is unchanged because C+W is unchanged — which is the point
of keeping both figures.

## 26. G57 closes on a production measurement, not on the apply

The second verdict move of the day, and it needed no new code at all — 2220 had
been applied to production at 10:52 and nobody had gone back to read what that
did. **An applied migration is not a closed requirement**, which is why this row
stayed `W` through the apply and is closed only now, against the three clauses
it wrote for itself.

**WHAT THE PRODUCTION READ FOUND.** `search_key` present and
`is_generated = ALWAYS` — a STORED column, which matters because a view or a
trigger would be a different guarantee. `input_normalize_city_key` present,
`pg_trgm` installed, 31 rows intact. The three facts the row had recorded as
ABSENT are all true, and the row count is unchanged, so nothing was lost.

**AND THE TWO ROWS THAT SETTLE IT.** Production holds two Da Nang entries:

| name | `normalized_name` (legacy) | `search_key` (2220) |
| --- | --- | --- |
| `Da Nang` | `da nang` | `da nang` |
| `Thành phố Đà Nẵng` | **`thanh pho a nang`** | **`thanh pho da nang`** |

A typed `da nang` matches both through `search_key` and only the first through
`normalized_name`. The Vietnamese-spelled row is reachable **only** through the
stored fold, because `đ` has no NFD decomposition: the legacy normaliser dropped
it and stored a key no user will ever type. That is precisely the case 2220's
own header cites, still sitting in the production data, now answerable.

**THE ISOLATION WAS CHECKED RATHER THAN ASSUMED**, because it is the clause that
could have been faked: the requirement is that the match come from the STORED
COLUMN and not from the application-side alias table. `CITY_GEO_ALIASES` has no
`da nang` entry and `resolveGeoAlias('da nang')` returns `da nang` unchanged, so
the key reaching the database is the plain fold. There is nothing else it could
be.

**THE TEST'S FIXTURE IS THE PRODUCTION DATA, VERBATIM.** Two implementations of
one rule — the SQL in 2220 and `searchKey()` in TypeScript — is the arrangement
that rots, because the SQL is applied once and never read again while the
TypeScript is edited whenever a new caller needs folding. The new suite pins
them together against what production actually stores. Mutation-proven three
ways: removing `đ`/`Đ` from `STROKE_FOLD` reproduces the production defect
exactly; making `searchKey` skip the fold reddens a case; removing `đ` from the
migration reddens a case. 2220 was restored byte-identical after that last one —
its checksum is recorded on portava-ci and an edit would drift it.

**WHAT IS NOT CLAIMED.** That the resolver FUNCTION ran against production. It
cannot: production's PostgREST answers 403 to CONNECT from this environment, the
same wall as G306. Its two predicates were run directly against the production
database instead, which is what the criterion asks for — the function's logic is
covered by its own suite, and what was previously unknown was the DATA.

### 26.1 Headline, restated from the rows

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **279** |
| BUILT-BUT-WRONG | **49** |
| NOT-BUILT | **41** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **328 / 373 = 87.9 %** |
| **CORRECT%** (raw) = C/373 | **279 / 373 = 74.8 %** |
| **THE GAP** = W/373 | **49 / 373 = 13.1 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

Denominator unchanged, nothing added or reclassified: one row moved `W → C`, so
C rises by one and W falls by one. `CONSTRUCTED%` is unchanged because C+W is.

## 27. The mirror disagrees with the authority in 27 of 29 contexts

Found while grading **G46**, whose third clause asks for exactly this guard:
*"a parity assertion over `allowedSuggestionTypes` so the two registries cannot
disagree about it again."* The assertion is built. **G46 does not move** — its
other two clauses need a projector emitting the `structured_value` TYPE and a
server policy admitting it, and neither exists.

**MEASURED, BOTH DIRECTIONS.** Comparing `policyRegistry.ts` (the authority the
gateway enforces) against the client's `INPUT_CONTEXT_REGISTRY`:

* **`allowedSuggestionTypes`: 27 of 29 contexts disagree.** Only
  `telegraph_message` and `generic_text` match.
* **`defaultMode`: 3 of 29 disagree** — `buddy_service` and `username`
  (`search` vs `free_text_assisted`), and `display_name`.

**`display_name` IS THE SHARP ONE AND IT IS AN OWNER QUESTION.** The server
calls it a `search` context serving `['entity']`; the client calls it
`no_assistance` with an empty list. That is not a tuning difference — the two
sides disagree about whether the field is assisted **at all**, and whether a
person's display-name field should offer people-search suggestions is a product
decision, not a merge. It is raised here rather than settled.

**THE DRIFT IS INERT TODAY, AND THAT IS THE WORRYING PART.** The server enforces
`allowedSuggestionTypes` at roughly fourteen decision points in `gateway.ts`.
The client's copy is declared, cloned into `inputPolicies.ts`, recorded in the
§50 inventory, asserted by three of its own tests — and read by **no runtime
consumer**. The server's type negotiation
(`artifacts/api-server/src/routes/inputAssistance.ts:250#negotiateSuggestionTypes`)
runs against client CAPABILITIES, a different field entirely.

So nothing is broken for a user right now. **This is precisely the shape
`privacyClass` had until this morning**: declared on both sides, read on one,
drifted on 14 of 29 — and two of those ran the UNSAFE way, which nobody noticed
until someone measured it. A mirror free to drift further is how the next such
surprise gets built.

**WHY A CEILING RATHER THAN A ZERO.** Aligning the mirror to the authority is
mechanically safe — nothing reads the mirror — but it would commit thirty values
that encode product decisions this pass may not invent, `display_name` foremost.
So the two new assertions in
`artifacts/api-server/src/test/inputPolicyContractParity.test.ts` are RATCHETS at
today's measurement (27 and 3): the drift can only shrink, and the comment says
to lower the ceiling on each fix and never raise it. Mutation-proven three ways —
drifting one of the two contexts that currently agree reddens the type ratchet
(28 > 27); changing one `defaultMode` reddens the mode ratchet; and breaking the
client's shared type constants so the lists stop resolving reddens a separate
non-vacuity assertion, because a parser that silently matches nothing would
otherwise report perfect agreement.

**THE REAL FIX IS G340**, which this does not attempt: a policy endpoint the
client fetches and caches, with the local registry demoted to a cold-start
fallback. That deletes the mirror instead of aligning it, and it is a runtime
change across every consuming screen. G340 stays `W`.

No verdict moves in this section. The headline is unchanged at
**279 C / 49 W / 41 N / 4 X of 373**.

## 28. Two owner decisions, implemented

Both questions §27 left open were answered by the owner on 2026-09-21. Neither
is re-argued here; what follows is what was built and what it did and did not
settle.

### 28.1 `display_name` is MANUAL — and the old shape was worse than a mismatch

**The ruling:** no entity suggestions, no assistance.

The two registries had disagreed about this field, and the disagreement was not
a tuning difference: the SERVER declared `mode: 'search'` with
`allowedSuggestionTypes: ['entity']` over `entityTypes: ['user']`, while the
CLIENT declared `no_assistance` with an empty list. They disagreed about whether
the field is assisted **at all**.

Reading it in that light is what makes the ruling obvious in hindsight.
`display_name` is the field on which a person edits **their own name**. Serving
it `entity` rows over `entityTypes: ['user']` means typing your own name
searches OTHER PEOPLE and offers them back — a people-search mounted on a
profile-edit field. Nothing in §23 asks for it, and no client ever surfaced it,
so the capability existed on the wire and nowhere else. The authority now agrees
with the mirror.

It is `no_assistance` rather than merely an empty type list because the gateway
short-circuits on the MODE (`gateway.ts:262#policy.mode`) and returns before issuing any
read. An empty list would still walk the request path and depend on every
downstream arm checking its own gate — one missed check and the field is
assisted again.

Four cases in `artifacts/api-server/src/test/displayNameManual.test.ts`, proven
failing-first the honest way: with the old policy restored, **two fail on the
real assertions** (`expected: 'no_assistance'`), and the two that pass in both
states are the privacy-class check, unchanged by design, and a non-vacuity
control asserting a comparable `search` context still carries entity
assistance.

**BOTH PARITY RATCHETS FELL** as a consequence, and were lowered rather than
left with slack: `allowedSuggestionTypes` drift **27 → 26**, `defaultMode` drift
**3 → 2**. That is the instruction in §27's own comment being followed.

### 28.2 G340: the authoritative policy endpoint exists; the row stays `W`

**The ruling:** build the endpoint rather than hand-align the mirror — it
deletes the mirror instead of aligning it.

`GET /input-assistance/policies` serves all 29 contexts and the
`POLICY_VERSION` the suggest path already stamps, so a shipped client can
compare what it holds against the authority and fetch the difference. The
endpoint is a **projection** of `resolvePolicy()`, and that is asserted rather
than intended: the suite walks every served field of every context against the
registry and fails on any divergence — hand-rolling one value reddens it.
`telemetryPolicy` is deliberately not served; it governs what the SERVER logs
and the client may not choose it.

**THE ROW DOES NOT MOVE, because an endpoint nothing fetches versions nothing.**
The client still declares all 29 contexts locally and reads its own copy. What
is left is smaller than this row had been claiming, and §28.3 corrects that.

A fixture defect is worth recording because it cost a wrong first reading: the
endpoint answered `503 degraded_unavailable` on its first test run and looked
broken. It was not — `requireUser` performs the §9 three-state read of
`profiles.account_status` before any handler runs, and the test's fake client
refused every table. The fixture now serves that one read and still throws on
anything else, so the HANDLER is still proven not to touch the database. The
route comment was corrected too: it had claimed the request touches no database,
which is true of the handler and false of the gate above it.

### 28.3 A correction to G340's own scoping

The row said a policy endpoint would be *"a runtime change across every
consuming screen, not a test."* Measured, that is wrong, and a row that
overstates its own difficulty stays open longer than it should.

Every RUNTIME consumer reaches the registry through **two functions in one
module** — `resolveFieldPolicy` and `getContextDescriptor`:
`hooks/useInputAssistance.ts`, `voice/voiceIntake.ts` and `app/search.tsx` all
go through them; `platform/input-assistance/index.ts` is a barrel re-export and
`contexts/fieldInventory.ts` is the §50 documentation surface, not a runtime
path. **No screen reads the registry directly.** So the remaining work is a
fetch, a cache keyed on `policyVersion`, and a cold-start fallback behind those
two functions.

No verdict moves in this section. The headline is unchanged at
**279 C / 49 W / 41 N / 4 X of 373**.

---

## §29 — One vocabulary on the wire: the prerequisite G340 turned up

§28.3 said the remaining G340 work was "a fetch, a cache keyed on
`policyVersion`, and a cold-start fallback." Before writing the fetch I compared
the two sides' **type unions**, because a fetch only works if the client can
name what the authority sends. Two of the six could not.

| union on the wire | client | server | verdict |
| --- | ---: | ---: | --- |
| `InputContext` | 29 | 29 | identical |
| `AssistanceType` | 10 | 10 | identical |
| `PrivacyClass` | 5 | 5 | identical (fixed 2026-09-21, §27) |
| mode (`InputAssistanceMode` / `InputMode`) | 6 | 6 | identical |
| `EntityType` | 13 | 18 | **server superset by 5** |
| `OfflineInputPolicy` | 4 | 5 | **only 2 members shared** |

### 29.1 `offlinePolicy` — a dialect, not a second vocabulary

`inputPolicyContractParity.test.ts` had already MEASURED this drift — its header
says `offlinePolicy` differed "on 26 (the two unions are not even the same
taxonomy)". What was new was not the number but the EXCUSE attached to it: the
file left the field unasserted because the client's was "a different,
device-side vocabulary", and pinning it "would freeze that debt instead of
describing it."

Taken apart context by context, that did not hold. Of the 29:

* **7 were a pure rename** — `cached_entities` here is `cached_local` there, and
  the three `static_dictionary` contexts already agreed outright.
* **12 were a collapsed distinction** — the client's `none` stood in for both
  `server_required` (the field IS assisted, but only with a network) and
  `unavailable` (never assisted). The authority draws a line the client could
  not express.
* **10 were genuine disagreement**, and **9 ran the same direction**: the client
  declared it could serve suggestions offline — `cached_entities` or
  `recent_only` — for a field the authority marks `server_required`. Those nine
  are `place_picker`, `trip_stop_place`, `event_location`,
  `hidden_gem_location`, `buddy_service_area`, `address`, `hashtag`,
  `telegraph_recipient`, `telegraph_message`. `global_search` was the only one
  running the other way.

One renamed member and one lost distinction is a dialect. Nine over-claims are a
defect. **Nothing on the client branches on the field**, so none of it was ever
live — the same "latent only because nothing consumes it" shape as the
`allowPersonalization` and `privacyClass` findings, and the same argument for
fixing it while it is still free.

What changed the urgency is G340 itself. Once `GET /input-assistance/policies`
serves `offlinePolicy`, the client's local copy stops being a private opinion
and becomes a **prediction of what the authority will hand it** — and a wrong
prediction changes behaviour on the first fetch, before any of the fetch code is
written. The client union was widened to the authority's five members and all 26
disagreeing contexts took the authority's value. The parity suite now asserts
both the vocabulary and the per-context value, failing-first proven and
mutation-proven.

`global_search` is the one context where adopting the authority made the client
declaration **looser** (`recent_only` → `cached_local`). It is recorded here
rather than quietly taken, because whoever first wires offline behaviour should
see that this one was not a tightening.

### 29.2 `EntityType` — and a latent mis-route the widening exposed

The server can serve five entity classes the client could not name: `activity`,
`circle`, `post`, `stamp`, `vibe`. Four are in served `entityTypes` today —
`circle`/`post`/`stamp` on `global_search`, `activity` on `plan_title` and
`buddy_service`. The client union was widened to the authority's whole set,
`vibe` included, so the next server addition is the thing that drifts rather
than this list.

Widening it immediately reddened the client typecheck at
`search/globalSearch.ts`, on a `Record<EntityType, string>` whose own comment
reads: *"Kept exhaustive so a new entity type is a compile error here rather
than a silently mis-iconed row."* That promise was real but was only ever
exhaustive over the **client's narrower union**. A served `stamp` never reached
the map as a compile error — it fell through the `|| 'places'` default beneath
it and rendered as a **Place, with a MapPin, in the Places group**. Widening the
union converted a latent mis-route into the compile error the comment always
promised, which is the guard working, one union late.

`circles`, `posts` and `stamps` map to strings the panel already speaks —
`searchNav.tsx#TypeIcon` has a case for each and `resolveRoute` documents all
three. `activities` and `vibes` have no icon case and no route rule, so they
fall to `TypeIcon`'s `default` (a neutral Sparkles). That is deliberate: a
generic icon is honest about an unrecognised row and a MapPin is not, and the
row only renders at all when the server supplied a real destination route.

### 29.3 What is asserted, and what is only disclosed

`offlinePolicy` moved from REPORTED to ASSERTED for every context — there was a
single authority answer to adopt. `entityTypes` did not: its **13**
disagreements run in both directions and each needs its own product judgement,
so it enters the suite as a **ceiling of 13**, newly disclosed. Nothing measured
it before; the parity suite covered `allowedSuggestionTypes` and `defaultMode`
and never the entity classes that decide which tables a suggestion request may
search. `minChars` remains reported and unasserted, unchanged.

No verdict moves in this section. **G340 stays `W`** — the vocabulary is now one
vocabulary and the endpoint exists, but the client still declares all 29
contexts locally and reads its own copy. The headline is unchanged at
**279 C / 49 W / 41 N / 4 X of 373**.

---

## §30 — G340 closes: the client reads the authority

§29 reconciled the vocabulary so a fetched policy could be *named*. This section
is the fetch, and the deletion it made possible.

### 30.1 The table is gone, not demoted

G340's criterion asked for the local registry to be "demoted to a cold-start
fallback". What landed is stronger: `INPUT_CONTEXT_REGISTRY`'s 29 hand-written
descriptors are **deleted**, and what remains is one policy that grants nothing.
A demoted table would still be a second source of truth — consulted whenever the
fetch was slow, and free to drift the moment someone edited it. A fallback that
cannot answer any question cannot drift.

`contexts/inputContexts.ts` went from 481 lines of policy to 140 lines of
resolution. `getContextDescriptor` and `resolveFieldPolicy` keep their
signatures, so no screen changed — which is what §28.3's scoping correction
predicted, and this is the measurement that confirms it: eleven files, thirty-five
references, no screen reading the registry directly.

### 30.2 Seven ways to have no policy, and all seven grant nothing

| situation | `reason` | what the field may do |
| --- | --- | --- |
| before the first fetch | `never_fetched` | nothing |
| snapshot older than 12h | `expired` | nothing |
| snapshot belongs to another account | `account_mismatch` | nothing |
| authority retired that version | `version_superseded` | nothing |
| authority did not send this context | `context_absent` | nothing |
| server unreachable, nothing held | (no install) | nothing |
| 200 whose body is not the contract | (no install) | nothing |

"Nothing" is `mode: 'no_assistance'`, an unreachable `minChars`,
`maxSuggestions: 0`, every capability flag false, `privacyClass:
'private_message'` — which makes the field **uncacheable**, since
`suggestionCache.ts` admits `public` and nothing else — and `offlinePolicy:
'unavailable'`.

**Expiry is the guard most easily argued away**, and the argument is backwards.
"The old policy is probably still right" is true of a policy that *loosens* and
false of one that **tightens** — a context reclassified `sensitive_location`,
personalization withdrawn — and a tightening is precisely what a long-lived
process must not miss. Expiry costs a refetch; missing a tightening costs the
thing the tightening was for.

### 30.3 A value this build cannot name

`sanitizeServedPolicy` narrows on the way in, so nothing unrecognised is ever
stored and a later read cannot be where a bad value is first noticed.

* An unknown **mode** collapses the **whole** policy, not just the mode. A mode
  decides whether the field is assisted at all, so an unreadable one means this
  build cannot know what was intended; keeping its `minChars`, `privacyClass`
  and `allowPersonalization` would be acting on half an instruction.
* Unknown members of a **list** are dropped; the list is never accepted whole.
* An unknown **privacyClass** becomes `private_message`; an unknown
  **offlinePolicy** becomes `unavailable`.
* A permission must be a **literal `true`**. `'true'`, `1` and `'yes'` do not
  grant — a permission stated in the wrong type is a sloppy serializer upstream,
  not consent.
* A missing or garbage **`minChars`** becomes unreachable, never `0`. Zero is
  the most permissive value in that field's range, which is what makes it the
  dangerous default.

### 30.4 §32 enforced where it is felt

§29 aligned the two `OfflineInputPolicy` unions, and said plainly that alignment
let the value *arrive* intact without changing what anyone sees. This is the
line that changes it: on an unreachable server, `useInputAssistance` now drops
its retained rows when the field's `offlinePolicy` is `server_required` or
`unavailable`.

It **narrows** §33's "network loss: RETAIN local/cached suggestions" rather than
contradicting it. §33 is the general rule; `offlinePolicy` is the authority's
per-field statement of which fields have an offline surface at all. For the nine
contexts marked `server_required` — `place_picker`, `event_location`, `address`
and the rest — retaining rows is not a smaller version of the feature, it is
assistance the authority declined to license, shown at the one moment nothing
can re-check it.

### 30.5 Two latent defects the entity widening exposed, and only one was visible

§29.2 recorded the first: a served `stamp` fell through `|| 'places'` and
rendered as a Place. Fixing the `Record<EntityType, string>` made it icon
correctly — **and that is not the same as working.**

`synthRoute` had no case for `circle`, `post` or `stamp` either. A suggestion of
those kinds with no server-supplied route returned `null`, and `tryEntityRow`
**dropped the row entirely**. Not mis-labelled: absent. `global_search` serves
all three today.

That is the harder failure, it was invisible from the type error, and a check
that the labels compile could never have found it. `entityRowCoverage.test.ts`
asserts on the produced **row** and its **route** instead, and reverting the
three `synthRoute` cases reddens it naming exactly `circle, post, stamp`.

`activity` and `vibe` stay unrouted **deliberately**: the app has no screen for
either, so a dropped row is correct and synthesising a path to a screen that
does not exist would trade an invisible row for a broken tap. A server-supplied
route is still honoured for them.

### 30.6 What the tests had to stop asserting

Thirteen client cases went red on the deletion, and every one of them was
asserting a per-context value — `city_picker`'s mode, `telegraph_recipient`'s
privacy class — against the local table. **Those assertions could not be
repaired, because the client no longer has an opinion to assert.** Restating the
server's values in a test file would have put a thirtieth copy of the policy in
the repository.

They were re-anchored instead, and the split is the honest one:

* **the client** proves it OBEYS — given the authority says X, the resolver
  produces X; given no authority, it grants nothing;
* **the server** proves the VALUES — `city_picker` really does permit what the
  G85 Destination row needs, and `display_name` really is manual. Those moved to
  `displayNameManual.test.ts`, where the real registry is.

`zeroStateAssistance` moved server-side for the same reason: it was the last
piece of per-context policy living only in the client, so deleting the table
would have deleted it.

### 30.7 Honest limits

* **Nothing here was exercised against a live deployment.** The endpoint is
  proven by tests on both sides and by a fake-transport client path; no request
  has crossed a real network, because both Supabase REST endpoints and
  `portava.replit.app` answer 403 to CONNECT at this environment's egress
  gateway. What is proven is the contract and every failure branch — not that a
  deployed server and a deployed app have shaken hands.
* **The 12-hour expiry is a judgement, not a measurement.** No data says 12
  hours is right.
* **No retry schedule.** A failed fetch is not retried until the next auth event
  or the next natural refresh. A device that is offline at launch stays
  unassisted until something else wakes the sync. That is safe and it is not
  finished.

### 30.8 G344 moves with it, and it is not double-counting

`G344` — *allow server-side policy updates without a client release where safe*
— has sat at `W` with a one-line reason: it was "defeated by the same client
mirror as G340". That was not a hedge; it was the literal blocker, and it is the
blocker §30.1 removed. The row's `WHAT WOULD TURN THIS RED` named exactly two
conditions, the endpoint and a demonstration, and both are now named by tests.

The obvious objection is that G340 and G344 are then the same row scored twice.
They are not, and the difference is worth stating because it is the difference
between a mechanism and a permission. **G340 is about versioning**: the registry
gets an identity independent of the app binary, which is why its evidence is
`policyVersion`, expiry and account isolation. **G344 is about what may be
changed through that mechanism**, and its load-bearing words are *where safe*. A
system could satisfy G340 completely and still fail G344 — by believing whatever
the authority sent. This one does not: `sanitizeServedPolicy` narrows an
unnameable member to the strictest member of its union, a permission grants only
on a literal `true`, and an unreadable `mode` discards the whole policy rather
than that member alone. The result is a deliberate asymmetry — a server edit can
tighten a shipped client without a release, and cannot loosen it past what that
build already knows how to refuse.

That asymmetry is the thing G344 asked for, it is tested, and it is why the row
moves on evidence of its own rather than on G340's coattails.

**G340 and G344 both move `W` → `C`.**

### 30.9 Headline, restated from the rows

§26.1 was the last headline stated in a form `check:census-integrity` can read,
and it predates both moves in this section. Restated here from the rows as they
now stand, in the same table form, because a headline the checker cannot parse
is a headline nobody is holding to the table.

**THE PROSE HEADLINES IN §28 AND §29 ARE SUPERSEDED, NOT WRONG.** Each says "the
headline is unchanged at **279 C / 49 W / 41 N / 4 X of 373**", which was true
when those sections were written and is the reason they are left standing — they
record what was believed at that point in the pass, and rewriting them would
erase the history this document exists to keep.

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **281** |
| BUILT-BUT-WRONG | **47** |
| NOT-BUILT | **41** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **328 / 373 = 87.9 %** |
| **CORRECT%** (raw) = C/373 | **281 / 373 = 75.3 %** |
| **THE GAP** = W/373 | **47 / 373 = 12.6 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

**AND THE COUNT IS NOW MACHINE-READABLE END TO END.** Before this section,
`check:census-integrity` reported "2 counted where this tool cannot read" for
this census. Those two were G340 and G344 themselves: both cells read
`**W** → **C**`, which is TWO verdict tokens where the checker parses one, so it
counted each as NEITHER — and the `281 C` quoted in the merge that closed them
was arithmetic laid on top of a tally the tool could not see. G343's row records
the identical defect from the §48 pass. Both cells now carry a single `**C**`
with the transition in the evidence, so the corpus reports **0 prose-counted
requirements across all 13 censuses**, the denominator is unchanged at 373, and
the rows and the headline agree.

---

## §31 — Migration 2950 is applied. The §57 blocker changes, and no verdict does.

**MEASURED 2026-09-21 against production `ajrurzioarfkagpuxfnb`, by object probe
rather than by a ledger row.** `public.input_assistance_telemetry_events` exists
and carries all nine of its constraints, including `iate_event_name_known`,
whose CHECK was read back from `pg_constraint` with all fourteen event names.
`public.schema_migration_ledger` also carries the row, applied 12:11:18 UTC.

**EVERY SENTENCE IN THIS DOCUMENT THAT SAYS 2950 IS UNAPPLIED IS NOW FALSE.**
They occur in the evidence cells of G292, G306, G365, G366, G367, G368, G369,
G371, G372 and G373, in phrasings including *"migration 2950 unapplied"*,
*"2950 is applied to no database"*, and — as a `TURNS GREEN WHEN` clause —
*"applying migration 2950 and reporting the number"*. They are corrected here in
one place rather than in ten cells, because rewriting ten evidence cells would
move every citation inside them and buy nothing: the correction is identical for
all ten and none of them changes a verdict.

### 31.1 What actually changed, and what did not

**NO VERDICT MOVES.** The headline stays **281 C / 47 W / 41 N / 4 X of 373**.

What moved is the BLOCKER, and it moved from a false one to a true one:

| | before | after |
|---|---|---|
| stated blocker | migration 2950 is unapplied | **2950 is applied; nothing writes to it** |
| what a reader should do | apply the migration | **deploy a build that emits, then measure** |

**THE TABLE HOLDS ZERO ROWS.** Measured the same day: `count(*) = 0`, no
earliest, no latest, zero distinct event names. So `report:input-metrics` no
longer exits with a PostgREST error — it now has a table to read and nothing in
it. That is a different failure and a more honest one.

**HALF OF G372's OWN RED-CRITERION IS NOW MET.** Its clause reads *"applying
migration 2950 and reporting the number."* The first half is done. The second
cannot be done from any tree: a §57 row asks for a NUMBER, and no traffic has
produced one. G372 stays `W` for precisely the reason §12.2 gave when the
integration owner declined a `C ☠prod` for G292 — *"a grader who reads `C` as
'works' should read it as `W`."* Applying a migration is not a measurement.

### 31.2 Why this correction is recorded rather than quietly applied

The stale claim did real damage before it was caught, and the mechanism is worth
keeping. Migration 2950's own file header read *"⚠ NOT APPLIED ANYWHERE YET"*
long after it was applied, and a later reader trusted it and reported production
as unmigrated across the whole 2890+ band. That report was wrong twice over:

* It queried `supabase_migrations.schema_migrations` (the Supabase CLI ledger)
  while attributing the result to `public.schema_migration_ledger`. The two
  tables have **disjoint columns** — the hand-rolled one has `filename` and no
  `version`; the CLI one has `version` and no `filename` — so a query written
  for one silently misbehaves against the other and still looks authoritative.
* It compared a TEXT `version` column holding **two formats at once**, bare
  serials (`'2272'`) and 14-digit timestamps (`'20260921101005'`). A 14-digit timestamp sorts
  **below** the four-digit cutoff — `'20260915123045' < '2890'` is TRUE, the
  third character deciding it (`'0'` against `'9'`) — so `>= '2890'` excludes
  every post-cutover row **no matter what is applied**, and `MAX(version)`
  returns a PRE-cutover serial. *(Ordering corrected 2026-09-22: this cell
  previously wrote `'289' < '20260915123045' < '2950'`, whose first half is
  false. The conclusion stands; the mechanism as stated did not.)*

**AND THE DEEPER RULE, which this census should apply to every `☠prod` claim it
carries: LEDGER ABSENCE IS NOT EVIDENCE OF NON-APPLICATION.** Probed the same
day, migrations 2890, 2900 and 2958 are all live in production with **no**
hand-ledger row; 2958 has no row in **either** ledger and its column exists.
Migration 2298 is this repository's precedent for the inverse — a ledger row
whose effects were absent. Only an object probe settles whether a migration ran,
and a `☠prod` annotation resting on a ledger count is resting on nothing.
**G340 and G344 both move `W` → `C`.** Headline: **281 C / 47 W / 41 N / 4 X of 373.**

---

## §32 — The offline substrate: the gate G340 built now opens onto something

G340 made `offlinePolicy` an **enforced** branch. When a suggest request comes
back `unavailable`, `hooks/useInputAssistance.ts` asks `offlineSurfaceAllowed`
whether the field has an offline surface at all, and for the nine
`server_required` contexts it drops the retained rows instead of showing them.
§30.4 argued that branch at length and it is right.

**Two of the three surfaces that gate licenses had nothing behind them.** The
census said so in several places at once and never in one sentence: G197 `N`
("the client ships none"), G198 `W` ("there is no local city index"), G212 `N`,
G350 `W` ("untestable because they do not exist"), G13 `W` ("no local dictionary
or city index ships, so `static_dictionary` still has nothing behind it"), and —
most precisely — `contexts/fieldInventory.ts:374`, which recorded in the code
itself that the country picker's policy is `static_dictionary` "and the client
ships no country list, so an offline country picker would return nothing — but
nothing can reach it to find out."

That is an **implementation** gap, not an operational one. Nothing had to be
deployed, applied or measured to close it; something had to be built.

### 32.1 What was built

**Four shipped artifacts** (`platform/input-assistance/data/`), each stating in
its own header exactly how it was bounded and what it omits:

* `countries.ts` — 250 entries, every currently-assigned ISO 3166-1 alpha-2
  code. **Display spelling is the app's, not CLDR's.** `user_stamps.country`
  holds "Czech Republic" and "Turkey"; an offline picker that inserted
  "Czechia" or "Türkiye" would fork the display spelling §10 says is never
  rewritten. The divergences were enumerated (the two Congos, the two SAR
  spellings, `&`/`and`, `St.`/`Saint`, Myanmar, Palestine) and each CLDR form
  survives as an alias that is matched on and never shown.
* `languages.ts` / `interests.ts` — the API server's own `COMMON_LANGUAGES` and
  `COMMON_INTERESTS`, 30 each. A **copy**, not an import, and the header says so
  rather than implying a derivation: `artifacts/api-server` is `"type":
  "module"` and this package is CJS, and the rule against a runtime import
  across that boundary is written at the top of `contexts/inputContexts.ts`.
* `cities.ts` — ~270 cities, **derived at module load** from
  `lib/cityCentroids.ts` (`CITY_CENTROIDS` plus its `CITY_ALIASES`) rather than
  pasted, so the two cannot drift. The bound is "the cities this product already
  names", which is not arbitrary — they are the cities Portava has content for —
  and is not a gazetteer, which would cost every user a multi-megabyte download
  and be wrong the day after it was generated. It deliberately does not read
  `REGION_CENTROIDS`: a continent is not a city, and an offline city picker
  offering "Asia" would be inventing a kind of answer the server never gives.

**One tier** (`services/localDictionary.ts`): retained rows first — they are
rows the *server* projected — then the field's licensed dictionaries, then the
raw query. Three gates, each fail-closed: the authority's own
`offlineSurfaceAllowed`, the §29 privacy predicate the cache and
`localZeroState` already share, and `allowedSuggestionTypes`.

**One store** (`services/localRecentsStore.ts` + `installLocalRecents.ts`): the
device-local recents §32 has asked for since Phase 1, behind a two-method port
so the pure modules stay importable from node:test, mounted at
`app/_layout.tsx:188`.

### 32.2 What a local row is not allowed to be

G13's rule is that offline must never present stale data as live. The strongest
form of it, and the one applied here, is that a local row must not present
itself as a **server** row at all. `source: 'local'`, and no `action`, no
`entityId`, no `destination`, no `canonicalUri`, no `structuredValue`, no
`freshness`, no `confidence`. It carries `replacementText` — the app's own
display spelling — and nothing else, because the client resolves nothing.

The same rule runs through the device store: a stored row carrying a
`freshness` is refused on restore, and `freshness` is dropped on the way out as
well, so a blob this build writes can never contain one.

And the tier is reachable **only** from the `unavailable` arm. A transient error
keeps what is on screen; an online serve is served alone; and the request still
goes out on every keystroke, because "the local answer is sufficient" is not a
judgement this client may make alone (G224's boundary, unmoved — see the G212
row for why that costs this pass a `C`).

### 32.3 Row moves

| id | from | to | why, in one line |
| --- | --- | --- | --- |
| G13 | W | **C** | All three of its own stated conditions: a consumer that branches offline (G340), a shipped artifact for `static_dictionary`, and a test that runs the hook with the network down and gets rows. |
| G197 | N | **C** | Countries, languages and interests all ship and all answer an offline field; the country list is pinned to cover every name the passport map can already place. |
| G198 | W | **C** | The compact city index exists, is derived rather than duplicated, and the cache under it is now persisted — the cell's two complaints. |
| G199 | W | **C** | Recents are device-local, survive a restart, are mounted at the app root, and are erased on an account change. ☠prod for the SERVER-side memory, which this row does not ask for. |
| G201 | N | W | The "cached recent places" half is real and tested; the Trip-scoped half has no substrate, and every dedicated place context is `server_required`. |
| G212 | N | W | One of its two conditions is met. The dictionary is consulted **instead of** the network, not **before** it — G224's boundary, kept deliberately. |
| G213 | W | **C** | The durable half the cell said was missing now exists (G199). ☠prod stays: `input_selection_history` is still absent from production, and that is the cross-device half, not the local one. |
| G350 | W | **C** | Four of four. The static dictionary and the offline raw-query fallback stopped being untestable by starting to exist. |

`G200` was re-measured and **left at `N`**, and `G241` had two now-false
sentences repaired without a move. Both cells say why in full.

**Headline: 287 C / 44 W / 38 N / 4 X of 373.**

### 32.4 Mutations

Twenty-one, each applied to a shipped module, run, watched and reverted; the
full logs with counts are at the bottom of
`services/__tests__/localDictionary.test.ts` and
`services/__tests__/localRecentsPersistence.test.ts`. The ones worth naming
here are the two that **did not** land.

**A gate that could not fail — AND THE PARAGRAPH THAT SAID SO IS WITHDRAWN.**
As written, this section reported that `localDictionaryFor`'s
`offlineSurfaceAllowed` call "is deleted", because `SURFACE_ENTITY_CLASSES` is
keyed only by the three licensed surfaces and deleting the `if` left all 26 pure
and all 76 component assertions green. **The gate was RESTORED in the merge that
integrated this lane (`e43fc628a`), and it is present at
`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:191`
and `:344` today.** The mutation was right that no test noticed and wrong that
nothing could: `SURFACE_ENTITY_CLASSES` is an object literal, so a bare `[key]`
lookup inherits from `Object.prototype` and answers TRUTHY for `constructor`,
`toString`, `__proto__` and `hasOwnProperty` — for which the guard clause is
skipped and `classes.has(...)` THROWS. `offlineSurfaceAllowed` is three `===`
comparisons and refuses all four. Seven cases hold it, including those four
inherited keys
(`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:429`).
The key-set assertion is kept as well; it is a second coupling, not a substitute
for the gate. **The general lesson, left where the next mutation pass will read
it: a mutation score proves only what its inputs enumerate, and this one
enumerated only values the type union can name — exactly the set that cannot
reach the defect.**

**A backstop, correctly.** Dropping the hook's own `mayRetain ?` gate also
leaves everything green, because `offlineLocalRows` re-applies the same licence.
That is the right shape for an authority gate and the wrong shape for a mutation
score, so the combined runs are logged instead of the fact being hidden: both
gates removed → 75/76; all three `server_required` defences removed → 74/76,
with both `server_required` component cases red. That last run is what makes
those two assertions non-vacuous.

### 32.5 Honest limits

* **Nothing here was exercised on a device.** Every assertion is a test. The
  AsyncStorage binding in particular is proven against an in-memory port and a
  jest mock; no blob has been written to a real phone.
* **`server_required` contexts degrade to nothing, not gracefully.** That is the
  authority's decision and G13 is `C` with it — but a user offline in a place
  picker still sees an empty panel, and calling that "graceful" is the
  authority's claim, not this section's. *(Answered by §33, 2026-09-22: the
  panel is no longer empty. The rows are still refused — that gate is
  untouched — and the absence now carries a sentence saying the field is
  assisted only online. "Degrades to nothing" remains true of the ROWS and is no
  longer true of the SURFACE.)*
* **The offline behaviour is still unmeasured.** G373 stands: the hook detects
  the degraded case and emits no event for it, so there is no denominator and
  nobody can say how often any of this helps.
* **Two assertions in other lanes' test files were RESTATED, not deleted.**
  "An unavailable endpoint yields an empty list" was true and was the census's
  complaint, not a property worth keeping. What they now prove is the part that
  mattered — that nothing is invented and no server row is conjured out of a
  cache that never held one. Both restatements carry the supersession in the
  case body, and both redden when the retained-rows-first rule is mutated away.
* **`head_commit` is NOT re-declared by this pass.** Counted files moved, so
  this census will read stale until a pass that owns the declaration
  re-declares it. Claiming the declaration while also grading my own work is
  exactly the thing §13 was written to stop doing quietly.

### 32.9 Headline, restated from the rows

§30.9 established that a headline this census states in prose is invisible to
`check:census-integrity` — it reads the last TABLE stating all four buckets.
§32's prose restatement is therefore not enough on its own, and leaving it at
that would have re-opened the exact defect §30.9 closed. Restated here in the
table form the checker reads, and independently recomputed by it rather than
carried over from the lane that moved the rows:

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **287** |
| BUILT-BUT-WRONG | **44** |
| NOT-BUILT | **38** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **331 / 373 = 88.7 %** |
| **CORRECT%** (raw) = C/373 | **287 / 373 = 76.9 %** |
| **THE GAP** = W/373 | **44 / 373 = 11.8 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

**THE SPEC-ATTRIBUTABLE LINE IS ABSENT ON PURPOSE.** Every headline table before
this one carries a `CORRECT% (spec-attributable) = (C−23ᵖ)/373` row. It is
dropped here rather than carried forward, because the `ᵖ` count was derived over
a different population and nobody has re-derived it over these 373 rows. A
number copied from an older table into a newer one is the failure this section
exists to prevent, one field over. It returns when someone recounts it.

**TWO MOVES IN THIS PASS GO N → W, NOT N → C, AND THAT IS THE POINT.** G212 and
G201 each had a criterion with two clauses and each got one. Recording them as
`W` says something was built and does not yet do what the row asked; recording
them as `C` would have bought two numbers at the cost of the census meaning
anything. §32.3 states which clause is unmet for each.

---

## 33. The empty panel gets a sentence, and the degraded serve gets a producer

Two pieces of work on the same branch, and they are opposite in kind. The first
BUILDS the state §27 asks for and §32 implies. The second builds half of what
G373 asks for and stops, because the other half is one line in a file this lane
does not own — and says so rather than moving the row.

### 33.1 The defect: an enforcement with no surface

§30.4 recorded G340's §32 enforcement and was right about it: on an unreachable
authority, `hooks/useInputAssistance.ts:444#const mayRetain` drops every
retained row for the nine contexts the registry marks `server_required` and for
anything marked `unavailable`. **That gate is untouched by this section.** No
row it refuses is put back, no cache is re-read, and the `server_required` path
still renders zero suggestion rows — asserted in the same cases that assert the
sentence, so a later pass cannot "helpfully" restore the cache without reddening
them.

What the user got for it was a panel with nothing in it. And when the screen had
supplied an `emptyState` — §37's context-dependent fallback actions, *"Drop a
pin"*, *"Add a new Place"* — the degraded case rendered THOSE, because the old
container had one branch for both:

```
{emptyState ?? (
  <Text>{unavailable ? 'Suggestions are unavailable right now.' : 'No matches yet.'}</Text>
)}
```

So a field that was never asked, because the authority could not be reached,
reported that a search had found nothing and offered to create a record instead.
§37's own heading names TWO states — empty AND no-match — and §27 requires every
surface to support *"loading states, error states, empty states"*. There were
two shapes for three facts, and the caller's slot silently won the tie.

### 33.2 Three facts, three sentences

`travel-buddy-standalone/src/platform/input-assistance/components/degradedNotice.ts:124#export function degradedNotice`
is a pure function from (degraded?, licensed?, row count) to one of three
sentences, or `null` when the surface is not degraded at all:

| kind | when | what it says |
| --- | --- | --- |
| `unassisted` | the authority licenses NO offline surface (`server_required` / `unavailable`) | the field is assisted only online, nothing is suggested, and what you type is kept as typed |
| `empty` | licensed, and this device has nothing | you are offline and nothing is saved for this field yet |
| `rows` | licensed, and rows are showing | what is on screen is saved on this device and **has not been checked just now** |

Three properties are load-bearing and each is pinned by a case:

* **It renders no row and can render none.** It returns strings. The rows are
  decided by the hook's gate long before this runs.
* **`rowCount > 0` is tested BEFORE the licence**, so the copy can never
  contradict the screen — a miswired caller gets a sentence about the rows that
  are visible, not a claim that nothing is suggested.
* **It promises no retry.** §30.7 states there is no retry schedule in this
  layer, so *"we'll try again"* would be a false statement about the system.
  `degradedNotice.test.ts` asserts the online-only copy contains no
  retry/reconnect/refresh word.

The container renders it OUTSIDE the `emptyState` slot — above the rows when
there are rows, instead of the no-match state when there are none
(`travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:323#ia-degraded-`).
`emptyState` still answers a genuine no-match, which is what that slot is for,
and a case asserts it still does. §46's live region leads with the degraded fact
and then the count; the old order announced *"2 suggestions"* for a device-local
list and never mentioned that it was one.

`SmartInput` supplies the licence as
`offlineSurfaceAllowed(policy?.offlinePolicy)` — the authority's value through
the same predicate the retention gate uses, re-derived rather than passed down.
The prop's default is `false`, the same fail-closed answer
`offlineSurfaceAllowed(null)` gives.

**`display_name` is unchanged and has a case saying so**: a `no_assistance`
field opens no overlay, so it gets no note either, issues no request, and offers
no entity suggestion. The new surface must not be the thing that finally gives a
manual field a panel.

Proven at
`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/degradedNotice.test.ts`
(7 pure cases),
`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/degradedSurface.component.test.tsx`
(6) and
`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/degradedField.component.test.tsx`
(2, through a real `SmartInput` and a real policy).

### 33.3 G373, privacy-checked first, and built only as far as the rules allow

The rules were read before anything was written. Migration 2950 refuses thirteen
raw-text key names (`iate_props_no_raw_text`), admits exactly fourteen event
names (`iate_event_name_known`), and carries **no account id by design** — which
is the whole reason G371's metric is unanswerable from it and must stay that
way. G306's prohibition half is certified and none of it is weakened here.

What G373's own cell asked for: *"a degraded flag on
`suggestion_request_completed` (a bool, inside the existing name, so no
migration to 2950's event-name CHECK is needed) plus a prop-allow-list entry for
it — and then the offline BEHAVIOUR this would measure still has to exist
(G197–G201)."*

* **The behaviour now exists.** §32 shipped it (G197, G198, G199 all `C`).
* **The flag now exists.** The `unavailable` arm — until now the only arm of the
  request that emitted nothing at all — emits
  `suggestion_request_completed` with `{ count, degraded: true }`
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:503#degraded: true`).
* **The allow-list entry does NOT exist, and this lane did not add it.**

**NO MIGRATION IS NEEDED AND NONE WAS WRITTEN.** `suggestion_request_completed`
is already one of 2950's fourteen names, and `degraded` is none of its thirteen
refused keys. The reserved band 2963–2969 was checked: 2963, 2964 and 2965 are
taken and nothing in it is required here.

**WHY THE EVENT CARRIES NO LATENCY, WHICH IS THE ONE DECISION WORTH ARGUING
WITH.** `lib/inputAssistance/metrics.ts:348` builds G372's P95 from EVERY
`suggestion_request_completed` carrying `clientMs`/`serverMs`. The ingest does
not yet name `degraded`, so a degraded row carrying a round trip would arrive
**indistinguishable from a successful serve** and drag the quantile toward the
instant local failures ("API not configured", "Not signed in") that never
touched a network. A latency that cannot be told apart is worse than no latency.
`count` is inert by comparison — no §57 metric reads it on this event name —
which is why it is safe to send now and is exactly the numerator the rate will
need. Adding `clientMs` to this payload reddens a case.

**INFERRING THE DEGRADED CASE FROM WHAT IS ALREADY LOGGED DOES NOT WORK**, which
is why a flag and not a query. A degraded serve looked exactly like an ABORTED
one and like an ABANDONED one: a `suggestion_request_started` with no completion
after it. Those three have nothing to do with each other.

Proven at
`travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.degradedTelemetry.component.test.tsx`
(6 cases), which asserts the shape as well as the fact: the event name is one of
2950's fourteen, the props are exactly `count` and `degraded`, none of the
thirteen refused keys appears, the typed text appears nowhere in the payload
under any key, and no account identifier is present.

### 33.4 The buffer that was NOT built, and why

The brief permitted a bounded offline buffer under hard conditions. **None was
built**, and the reasoning is recorded because "we chose not to" is worth more
than a silent absence:

* **A bounded buffer already exists.** `services/telemetryBatcher.ts` holds at
  most 200 events, evicts oldest-first and COUNTS what it drops. Events produced
  while the device is offline sit in it and go out on the next flush if
  connectivity returns within the app run.
* **A batch refused by an unreachable ingest is dropped and counted, never
  retried.** That is a deliberate property with eleven tests behind it (G306),
  and making it retry to serve a metric would be weakening it for the
  convenience of the thing it was protecting against.
* **A PERSISTENT buffer is new on-device behavioural storage**, and it would
  have to be account-keyed, expiring, erasable and wired into
  `services/policySync.ts#applyAccountChange` beside the policy snapshot, the
  suggestion cache and the device recents. That is real machinery, and the only
  thing it buys is the events of an app run that ENDED while offline.
* **It would be premature in the exact sense that matters.** Until the ingest
  names `degraded`, a persisted degraded event arrives indistinguishable from an
  online one. Storing behavioural records on a device so that they can be
  delivered in a form nobody can read is not a measurement; it is retention.

The consequence is stated rather than hidden: **with no persistence, the events
that reach the serve log are the reachable-network degradations** (a 404/503
from the suggest route, a malformed 200, an unconfigured API, a signed-out
client) **and those airplane-mode serves whose app run outlives the outage.** A
true offline session that ends offline contributes nothing. Any future
"offline completion rate" must carry that bias in its own caption.

### 33.5 Row moves

**NONE.** Both rows this work touches are already `C`, and the one it was aimed
at cannot move.

| id | verdict | what changed |
| --- | --- | --- |
| G13 | `C`, unchanged | One clause of the cell is WITHDRAWN: `server_required` contexts no longer degrade to an unexplained empty panel. The rows are still refused — that is the authority's decision and it is intact — and the absence now carries a sentence. The "never stale as live" half gains a surface-level statement to go with `source: 'local'`. |
| G350 | `C`, unchanged | Unaffected; the four arms it counts are the same four. |
| G373 | **`N`, and it stays `N`** | Its criterion has two halves and this lane can only reach one. The producer exists and is mutation-proven; `TELEMETRY_EVENT_PROPS.suggestion_request_completed` in `artifacts/api-server/src/lib/inputAssistance/telemetry.ts` still does not name `degraded: 'bool'`, so the ingest drops the flag and `metrics.ts` is still right to refuse the metric. **One line, in a file outside this lane's set.** |
| G306 / G355 / G371 | unchanged | Read as constraints, not as targets. Nothing here adds a key the ingest's allow-list would have to widen for, no account id, and no raw text. G371 in particular is left exactly as it is: the serve log's inability to identify a person is the property, not the bug. |

**The headline does not move: 287 C / 44 W / 38 N / 4 X of 373.**

### 33.6 Mutations

Every one applied to a shipped module, run, watched go red, reverted,
`cmp`-verified. Full logs at the bottom of the four test files. Twelve landed;
**three did not, and all three are recorded** —

* **`SmartInput`'s `policy.mode !== 'no_assistance'` gate cannot be reddened
  alone.** The authority gives `display_name` TWO independent refusals — mode
  AND `minChars: 99` — and no input this field can be given separates them,
  because no context in the registry pairs `no_assistance` with a reachable
  `minChars`. The inputs were checked before the code was judged. The gate is
  kept and the AUTHORITY'S VALUES are asserted directly instead.
* **The overlay's fail-closed `offlineSurface` default survived the first run**,
  because every case passed the prop explicitly. That was a gap in the inputs,
  not redundancy in the code: one case now omits the prop, and flipping the
  default to `true` reddens it.
* **Adding a retry promise to the `empty` copy does not redden anything**, and
  should not — the no-retry assertion is deliberately narrow to the online-only
  branch, which is the only one where the user can do nothing at all.

One defect this pass found in its own premise, rather than in the code: the
seed in the new field test originally omitted `mode` for `display_name`, and
`_seedPolicyForTests` spreads a PERMISSIVE default under every override — so the
field was seeded `search` and still rendered nothing, because `minChars: 99`
refuses first. A behavioural assertion could never have seen it. The seed now
states the authority's `no_assistance`, and the same omission is worth checking
wherever else that helper is used with a partial override.

### 33.7 What this section does NOT claim

* **Nothing here ran on a device or against a deployment.** Every assertion is a
  test; §30.7's limit is unchanged.
* **No number was measured.** The producer for an offline metric exists; no
  offline metric has been computed, and G373 is `N` for exactly that reason.
* **The copy has not been reviewed by anyone but its author.** The three
  sentences are constrained where the requirement constrains them — no retry
  promise, no claim of freshness, no "no matches" — and are otherwise a
  judgement.

---

## §33 — 2026-09-26: the one counted file that moved, and the sentence it made wrong

**Re-measured against the integrated tree, not acknowledged.** `check:census-freshness`
named exactly one counted file changed since `a97bfdac0` and not covered:
`artifacts/api-server/src/lib/circleResponseShaper.ts` (+157 / −8).

**NO VERDICT MOVES. One evidence sentence was wrong and is corrected.**

### §33.1 What changed in that file, and why it is not this census's work

The diff is the §52 presence-fusion rewiring from the Sensing lane. The module
used to decide, by itself, how revealing a circle member's row was allowed to
be; it now turns the row into a `PresenceClaim`, hands it to
`presenceFusion.admit`, and gates every label on the rung the store returns. The
arithmetic is unchanged. Nothing in it touches input assistance.

### §33.2 The only row it could bear on, re-read

**G136** — *Hidden Gem actions: drop pin, use approximate area, confirm
existing Gem, add new Gem* — is the one row in this census that mentions the
file, and it mentions it as an EXCLUSION: the `approximate_area` hits are the
Circles visibility mode, "a different feature that happens to share the phrase".

Re-read against the current tree, both halves of G136's W still hold, measured:

- `grep -rn approximate_area src/lib/inputAssistance/` → **no match**. There is
  still no producer for "use approximate area" on a Hidden Gem.
- No `add_new_gem` / `addNewGem` producer anywhere outside tests. The "add a new
  Gem" action is still absent.

So G136 stays **W**, two of four, and its RED WHEN is unchanged.

### §33.3 The correction: the row named two files and there are four

G136 says *"the `approximate_area` hits in the tree are `circleResponseShaper.ts`
and `locationPurposes.ts`"*. **That is now false.** The current set is four:

| File | What the occurrence is |
|---|---|
| `lib/circleResponseShaper.ts` | the visibility-mode → presence-rung table |
| `lib/locationPurposes.ts` | as before |
| `compass/CompassSocialEngine.ts` | `approximateArea` field, commented *"Approximate area ONLY (visibility mode approximate_area)"*, populated only when `mode === "approximate_area"` |
| `routes/circle.ts` | a zod `z.enum` of the Circles visibility modes, three times |

Both new sites were opened and read. Both are the **same Circles visibility
mode** the row already excluded — neither is a Hidden Gem producer — so the
exclusion's CONCLUSION is not merely intact, it is better supported than when
it was written. What was wrong was the enumeration, and an enumeration in a
census is a claim like any other: a reader checking G136 by grepping would have
found four hits where the row promised two and had no way to tell whether the
extra two were the counterexample.

The sentence is corrected in place rather than moved, per LAST-STATEMENT-WINS.

### §33.4 MOVES NOTHING

Verdict totals unchanged. This section exists because a file this census counts
changed, and the honest response to that is to re-read the row it touches and
say what was found — which here is one intact verdict and one stale sentence.

### §33.5 The scope widening §33.3 required, and what it cost

`check:census-scope-coverage` went red on CI after §33 — **not locally, because
I did not re-run that particular guard after adding the section.** Naming two
new files in G136's corrected enumeration made this census cite 190 files while
watching 188, which is 98.9% against a floor of 98%… before the fix, 186/190 =
97.9%, just under it.

**The two paths are now in `CENSUS_SCOPE`, not excluded.** That is the fix the
guard asks for and the one this case deserves: G136's exclusion is EVIDENCE. If
a Hidden Gem `approximate_area` producer ever appeared in
`compass/CompassSocialEngine.ts` or `routes/circle.ts`, G136's `W` would be
wrong and the row *should* age. A file whose change could falsify a verdict is
exactly what CENSUS_SCOPE is for.

`NOT_GRADED` was considered and rejected: its own header restricts it to
machinery and says *"a census citing its own SUBJECT can never qualify, because
subjects are routes, services, projections, migrations and tests"*. A service
and a route are product code. That list is also global, so an entry made for
one census silently stops thirteen from watching the path.

Writing the filenames unspelled was also rejected, on the same list's authority:
it records the Map lane doing exactly that and calls it *"the wrong fix made by
the only lane that could not make the right one."*

**The cost, stated rather than hidden:** widening scope made
`compass/CompassSocialEngine.ts` a counted file that had changed (+327 / −53)
since `a97bfdac0`, so this census went stale again and the file is now named in
the acknowledgement with a per-file argument. That is the correct price of the
fix, and the same price census-compass §42 paid for the same reason.

## §34 — Testing mode WP-19 (lane tm-ii): paste, dictation and "meet at" built — 2026-09-29

Flows GII-F08 (paste → review), GII-F09 (dictation) and GII-F10 (Telegraph
"meet at") were NOT BUILT. They are now built end to end on a branch, proven
through the real route, gateway and client services with only the network
faked. **All evidence below is CONTROLLED (fixtures, fake network); none of it
is production evidence.** No flag, no migration and nothing under payments was
touched. This census has no decision register of its own, so the decisions are
recorded here (§34.4).

### §34.1 What was built

**Paste (GII-F08).** `POST /api/input-assistance/extract`
(`artifacts/api-server/src/routes/inputAssistance.ts:925#/input-assistance/extract`)
classifies a pasted blob
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:472#export function classifyPaste`:
coordinates `artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:202#export function parseCoordinates`,
map links `artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:286#export function parseMapLink`,
lists and itineraries) and resolves every
item through the SAME serve typed text uses —
`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:655#const res = await resolveText(sc, params, item.query`
calls `generateSuggestionsWithCoverage`, so a pasted "hcmc" meets the same alias
table, stroke fold, privacy gate and ranking as a typed one. It writes nothing
and says so on every answer
(`artifacts/api-server/src/routes/inputAssistance.ts:985#mutated: false,`).
Each item is `resolved`, `no_match`, `failed` or `unsupported`, plus `partial`;
a failed source with no rows is `failed`, never `no_match`
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:588#if (rows.length === 0 && refusal)`).
Coordinates are named by the existing server geocoder through a new variant that
tells an outage from an answered nothing
(`artifacts/api-server/src/services/geocodingService.ts:110#export async function reverseGeocodeOutcome`).
The review screen
(`travel-buddy-standalone/src/platform/input-assistance/paste/PasteReviewSheet.tsx:58#export function PasteReviewSheet`)
is mounted by the Trip stop editor
(`travel-buddy-standalone/src/components/trip/DestinationListEditor.tsx:378#<PasteReviewSheet`),
pre-ticks only complete answers
(`travel-buddy-standalone/src/platform/input-assistance/paste/pasteReview.ts:116#export function initialSelection`),
refuses any answer that does not say `mutated: false`
(`travel-buddy-standalone/src/platform/input-assistance/paste/pasteReview.ts:80#if (b.mutated !== false) return null;`),
and persists ONLY on confirm, through the Trip's own endpoint and its own
co-host check
(`travel-buddy-standalone/src/platform/input-assistance/paste/persistPastedDestinations.ts:27#export async function persistPastedDestinations`);
a write that fails stays on screen with Retry.

**A defect the paste work exposed, fixed in the shared gateway.** A wholly
unreadable `canonical_locations` read returned `[]` at three levels, so every
city picker rendered an outage as "no such city". It now throws
(`artifacts/api-server/src/lib/canonicalLocations.ts:733#every((r) => r.error)) throw new CanonicalRegistryUnreadable()`),
the resolver rethrows it
(`artifacts/api-server/src/lib/inputAssistance/geoResolver.ts:219#if (e instanceof CanonicalRegistryUnreadable) throw e`),
and the gateway records the cities source as unreadable on its §80 coverage
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:576#noteTypeUnreadable(coverage, 'cities'); return EMPTY_GEO; })`).
A partial read (one column missing pre-2220) is unchanged, and a readable
registry serves byte-identical rows (the ten existing gateway/geo suites stay
green). This closes the TOTAL-failure half of the masquerade census-discovery
§46.3 reported and left; its partial half (a silently skipped `search_key`
read) is unchanged.

**A second defect, bigger than this WP: the whole input layer missed `/api`.**
`EXPO_PUBLIC_API_BASE_URL` is the ORIGIN and every router is mounted under
`/api`; suggest, policies and telemetry called `${base}/input-assistance/…`, so
on the hosted testing app they reached the web catch-all and every field
reported assistance as unavailable. Fixed in place
(`travel-buddy-standalone/src/platform/input-assistance/services/inputAssistance.ts:164#/api/input-assistance/suggest`,
`travel-buddy-standalone/src/platform/input-assistance/services/policyClient.ts:59#/api/input-assistance/policies`,
`travel-buddy-standalone/src/platform/input-assistance/services/telemetryTransport.ts:67#/api/input-assistance/telemetry`),
pinned by `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/gatewayApiPrefix.component.test.ts`
(4/4 red before, green after). **Every row in this census graded on a controlled
client test was unaffected by this — the fetch was always faked — which is why
nothing caught it; its effect was on the hosted app only.**

**Dictation (GII-F09).** A platform-recognizer seam beside the clip-based
transcription port: the browser's own `SpeechRecognition` is bound where the
platform exposes it
(`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:212#export function createWebSpeechRecognizer`),
the native module the owner has not approved has an adapter that imports
nothing and keeps audio on the device by default
(`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:401#requiresOnDeviceRecognition: onDeviceOnly`),
and with neither the answer is `unavailable/no_provider` before the microphone
is asked for. The transcript enters the typed path's own builder and refusals
(`travel-buddy-standalone/src/platform/input-assistance/voice/voiceIntake.ts:383#return voiceIntakeRequest(outcome.result, opts);`).
The microphone
(`travel-buddy-standalone/src/platform/input-assistance/voice/VoiceDictationButton.tsx:27#export function VoiceDictationButton`)
sits beside the paste box, so dictated stops go through the same extract
pipeline; on a build without a recognizer it is shown struck through and says
so when tapped.

**"Meet at" (GII-F10).** In `telegraph_message`, a draft ending in "meet at …"
is an ACTION takeover in the gateway
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:1149#const meetAt = await serveTelegraphMeetAt(`,
`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:170#export async function serveTelegraphMeetAt`):
share meeting point (the typed place resolved through the place picker's own
serve), share Trip stop (the viewer's own Trips —
`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:94#.neq('role', 'invited')`),
share current Place (`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:277#requires: 'device_location', draft: null`).
No Trip stops is an ineligible row with its reason
(`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:267#ineligibleReason: 'You have no upcoming Trip stops to share.'`);
an unreadable Trip read is a refusal and NO row
(`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:271#failed.push('trip_stops')`).
The client sends only the fragment
(`travel-buddy-standalone/src/platform/input-assistance/social/telegraphMeetAt.ts:42#export function meetAtFragment`),
declares exactly `set_structured_value`
(`travel-buddy-standalone/src/platform/input-assistance/social/telegraphMeetAt.ts:30#export const TELEGRAPH_COMPOSER_CAPABILITIES`),
and the bar
(`travel-buddy-standalone/src/platform/input-assistance/social/MeetAtActionBar.tsx:43#export function MeetAtActionBar`,
mounted at `travel-buddy-standalone/app/messages/[id].tsx:2165#<MeetAtActionBar draft={input}`)
opens the §6.2 LOCATION sheet pre-filled
(`travel-buddy-standalone/src/features/telegraph/composer/TypedComposePrompt.tsx:27#initialLocation?:`)
— the sender still presses Send, and the sheet still opens on Approximate area
(`travel-buddy-standalone/src/features/telegraph/composer/TypedComposePrompt.tsx:39#pre-filling the LABEL never pre-selects a finer precision`).

### §34.2 Row moves

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G154 | N | **C** | Controlled. Every pasted item with text is resolved by `generateSuggestionsWithCoverage` (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:655#const res = await resolveText(sc, params, item.query`); `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts` shows "danang" resolved by the stroke fold and "hcmc" by the alias table through the real route. |
| G155 | N | **C** | Controlled. A place name or an address is one item — a comma is deliberately not a separator (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:376#const SEQUENCE_SEPARATORS`); mutation S7 (comma as separator) turns the address test red. |
| G156 | N | **C** | Controlled. Google (place, dir, @, q), Apple (ll, q), OpenStreetMap (mlat/mlon, #map) and geo: parsers (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:286#export function parseMapLink`); a shortened or unknown link is REPORTED `unsupported` with copy, never dropped (mutation S9 red). |
| G157 | N | **C** | Controlled. Decimal, hemisphere and DMS pairs (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:202#export function parseCoordinates`), named by `artifacts/api-server/src/services/geocodingService.ts:110#export async function reverseGeocodeOutcome` and then resolved like typed text; a geocoder outage is `failed` (mutations S5, S6 red). |
| G160 | N | W | Itinerary blocks are PARSED: day headings and time hints are carried to the review screen and kept out of the place query (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:472#export function classifyPaste`). NOT built: §24's "Create 3 Trip stops" with their TIMES — the only mounted target is the Trip's destination list, which has no time column, so "Dinner at 7" is shown as an honest no-match for a city field. |
| G161 | N | **C** | Controlled. Newline, bullet, numbered, arrow, semicolon and "then" lists split into items (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:472#export function classifyPaste`) and land on the Trip stop editor's review screen (`travel-buddy-standalone/src/components/trip/DestinationListEditor.tsx:378#<PasteReviewSheet`). |
| G162 | N | **C** | Controlled. The extract route writes nothing (`artifacts/api-server/src/routes/inputAssistance.ts:985#mutated: false,`; the server suite fails on ANY write verb, mutation S8 red), the client refuses an answer that does not say so (`travel-buddy-standalone/src/platform/input-assistance/paste/pasteReview.ts:80#if (b.mutated !== false) return null;`, mutation C4 red), and `travel-buddy-standalone/src/platform/input-assistance/paste/__tests__/pasteReviewFlow.component.test.tsx` asserts zero POSTs to `/destinations` while the review screen is up and only the ticked ones after confirm. |
| G163 | N | W | Implementation of the ROUTING is complete and controlled-proven: a platform transcript enters `voiceIntakeRequest` (`travel-buddy-standalone/src/platform/input-assistance/voice/voiceIntake.ts:383#return voiceIntakeRequest(outcome.result, opts);`) and the dictated paste reaches `POST /api/input-assistance/extract` exactly as typed text does (`travel-buddy-standalone/src/platform/input-assistance/voice/__tests__/voiceDictation.component.test.tsx`). The hosted testing app is iOS/Android, where no recognizer is installed, so no user can dictate there today. AWAITS OWNER APPROVAL: II-TM-A1 |
| G133 | N | W | Three of §21's six Telegraph actions: meeting point, Trip stop and location when permitted (`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:170#export async function serveTelegraphMeetAt`). Share Place is covered only as a meeting point; Event and media have no candidate. |
| G362 | N | **C** | Controlled. The §54 chain, clause by clause: "meet at" → `telegraph_message` context → action rows only (§48 declaration `travel-buddy-standalone/src/platform/input-assistance/social/telegraphMeetAt.ts:30#export const TELEGRAPH_COMPOSER_CAPABILITIES`) → the three candidates → eligibility (server for Trip stops, device for current Place) → tap → the structured LOCATION share opens pre-filled in the composer's §6.2 sheet (`travel-buddy-standalone/app/messages/[id].tsx:2165#<MeetAtActionBar draft={input}`). Server `artifacts/api-server/src/test/inputAssistanceTelegraphActions.test.ts`, client `travel-buddy-standalone/src/platform/input-assistance/social/__tests__/meetAtActions.component.test.tsx`. |

`G158` (event links) and `G159` (flight/hotel text) stay **N**: nothing parses
them. `G135` (Trip actions) and `G303` (`share_entity`) stay **N**: the §54
candidates ride the existing `set_structured_value`, deliberately (§34.4 D9), so
`share_entity` still has no producer. `G53`'s step 9 now has a producer in one
place — the paste resolver's geocoder-named candidate (`source: 'provider'`) —
which is not enough to move a row about the whole trust order; noted, not moved.
census-wall **W71 stays W**: the intake it asks about now has a platform
producer on web builds only.

### §34.3 Headline, restated from the rows

Seven N → C (G154, G155, G156, G157, G161, G162, G362) and three N → W (G160,
G163, G133) against §33's 287 C / 44 W / 38 N / 4 X.

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **294** |
| BUILT-BUT-WRONG | **47** |
| NOT-BUILT | **28** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **341 / 373 = 91.4 %** |
| **CORRECT%** (raw) = C/373 | **294 / 373 = 78.8 %** |
| **THE GAP** = W/373 | **47 / 373 = 12.6 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

### §34.4 Decisions (routine; decided and implemented)

- **II-TM-D1 — where a paste can land.** Only fields whose value is a place or city (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:53#export const PASTE_CONTEXTS`); anything else is a 400. The first mounted target is the Trip stop editor, in both create (the draft) and edit (the Trip's own endpoint) modes.
- **II-TM-D2 — a comma is not a list separator.** Addresses contain commas; splitting them turns one place into three wrong ones.
- **II-TM-D3 — shortened map links are not followed.** Following a redirect from a server on a user-supplied URL is an SSRF and tracking surface; the item says how to get the full link instead.
- **II-TM-D4 — four item outcomes plus `partial`.** A partial answer is shown but never pre-ticked.
- **II-TM-D5 — coordinates go through the existing server geocoder**, via an outcome-reporting variant; when the registry has no row for the named city, the geocoder's name is offered as a `source: 'provider'` candidate carrying the exact point.
- **II-TM-D6 — a wholly unreadable city registry is an outage on the gateway's coverage** for every city picker, not an empty list.
- **II-TM-D7 — the input layer's client calls carry `/api`.**
- **II-TM-D8 — dictation is a platform-recognizer seam.** Bound to the browser recognizer where one exists; the native adapter exists but is bound to nothing (II-TM-A1). The microphone is always visible and honest.
- **II-TM-D9 — §54 candidates ride `set_structured_value`**, whose value is the §6.2 LOCATION draft; no new action type, so no union change on either side. Only the "meet at …" fragment leaves the device. Trip stops are the viewer's own non-invited Trips. Current Place eligibility is decided on the device, and its label is coarse (district, city). A pre-filled share sets the LABEL only; Telegraph §4.3's "Approximate area" default is kept, and an edited label drops the place id.
- **II-TM-D10 — itinerary times are shown, not persisted**, because the only mounted target has no time column (G160 W).

### §34.5 APPROVAL REQUIRED — II-TM-A1: a native speech recognizer

**HISTORICAL PROPOSAL — SUPERSEDED by §47 (2026-10-15). Do not execute the direct-module
bootstrap recommendation below.** It is preserved as the earlier proposal, not current safe
installation guidance or authorization. The unpatched native module does not establish the
selected-locale/API-level on-device guarantee; dependency/bootstrap/plugin/vendor-patch delivery is
excluded. The old "If approved" outcome and browser-fallback description are not present-day proof.

- **Recommended action.** Approve `expo-speech-recognition` (the release matching Expo SDK 54) as a dependency with its config plugin; add `NSSpeechRecognitionUsageDescription` and widen the `NSMicrophoneUsageDescription` string in `travel-buddy-standalone/app.json` to mention dictation (`RECORD_AUDIO` is already declared); install at bootstrap with `installSpeechRecognizer(createNativeSpeechRecognizer(ExpoSpeechRecognitionModule))` (`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:325#export function createNativeSpeechRecognizer`), keeping `requiresOnDeviceRecognition: true`. It is a NATIVE module: it needs a new development/store build — an OTA update cannot add it, and Expo Go cannot load it. Cost $0; no key.
- **What the owner is deciding.** (1) The dependency and the native rebuild. (2) Consent: on-device only (the adapter's default — audio never leaves the phone, but some languages/devices will then report unavailable) versus allowing the OS to send audio to Apple/Google for recognition. (3) Whether the browser recognizer (bound automatically on web builds today — Chrome's sends audio to Google) should stay bound; the hosted testing app ships no web build, so it affects development only.
- **If approved:** dictation works on the next native build, through the same intake and pipeline proven here; G163 can then move with one device run on record. **If declined:** the microphone stays visible and says voice input is unavailable on native builds; the OS keyboard's own dictation still types into every field like a keyboard. **Recovery:** delete the bootstrap line (and the dependency); the seam falls back to `NO_SPEECH_RECOGNIZER` with no other change.

- NOT-GRADED: travel-buddy-standalone/app.json — named only as where an approved II-TM-A1 would add a permission string; no row in this census grades it.

### §34.6 Tests, red first, and mutations

- Server, `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts` (13) and `artifacts/api-server/src/test/inputAssistanceTelegraphActions.test.ts` (8): both RED first (module missing), then green; the outage test was RED against the tree before the canonical-registry chain (an unreadable registry answered "resolved: Vietnam" for "Da Nang" with no partial flag, and would have answered `no_match` for a name no country matches).
- Client, `gatewayApiPrefix.component.test.ts`: 4/4 RED before the prefix fix, green after. The paste flow, dictation and meet-at component suites and the two node suites (`paste/__tests__/pasteReview.test.ts`, `voice/__tests__/speechRecognizer.test.ts`) were written alongside the code they test; **their red state is shown by mutation, not by a pre-code run** — e.g. C2 (the editor does not mount the review screen, i.e. the base tree's behaviour) turns all five flow tests red.
- Mutations — every one applied, run, watched RED, restored byte-identically by sha256: server S1–S9 (registry throw, resolver rethrow, gateway coverage note, empty+refusal=failed, geocode failed, geocoder non-OK, comma split, a write in the route, short-link refusal) and T1–T6 (Trip read failure, invitation-as-membership, the gateway hook, the ineligible row, the device-only position, time-is-not-place); client C1–C18 (prefix, sheet not mounted, partial pre-ticked ×2, mutated-accepting parser, retry re-sending all, failed write counted saved, unreadable answer as empty, no platform recognizer ×2, availability skipped, intake bypassed, unavailable mic pretending, whole message sent, failure as idle, ineligible tappable, no pre-fill ×2, screen unwired, edited label keeps id, pre-fill selecting a finer precision). 36 of 36 red.

### §34.7 What would turn this red

A paste answer with an empty list for a failed source; any write on the extract
path; a client that renders a review from an answer without `mutated: false`;
the "meet at" fragment widened to the whole message; a Trip stop read that
answers "none" on an error; a microphone that hides itself or returns a
placeholder transcript; the input layer's client URLs losing `/api` again.

## §35 — The input-intelligence lane, 2026-10-03: G373's last line, and five reasons that stopped being true

Written by the input-intelligence lane of the 2026-10-03 parallel wave. **All
code evidence below is CONTROLLED (fixtures, fakes, the local harness database);
none of it is production evidence.** Production facts are read-only `SELECT`s
against `ajrurzioarfkagpuxfnb` taken 2026-10-03, by OBJECT PROBE (§31.2's rule:
ledger absence is not evidence of non-application), and say so where they appear.

The lane's brief described this census as covering intel capture, observations,
contributor identity, claims, attribution and rewards. It does not: those are
census-sensing's rows. The lane's intel-capture work (the projection pass, the
trail read, the aggregator's cohort reads, and the capture screens' consent and
review states) moves no row here and is reported to the integration owner as
proposed census-sensing text, because census-sensing.md is in another open PR.

### §35.1 What was built

**G373 — the ingest admits `degraded`, and the metric is computed.** The client
has emitted `suggestion_request_completed { count, degraded: true }` from the
unavailable arm since §33.3
(`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:503#degraded: true`).
The ingest rebuilds every event from its allow-list and dropped the flag. It now
names it
(`artifacts/api-server/src/lib/inputAssistance/telemetry.ts:181#degraded: 'bool'`),
a literal bool only, and none of 2950's thirteen refused keys. No migration is
needed: the event name is already in `iate_event_name_known`. The reader is
`offlineCompletionRate`
(`artifacts/api-server/src/lib/inputAssistance/metrics.ts:406#offlineCompletionRate: rate(completedDegraded, degradedEpisodes)`).
It is the share of degraded episodes with a `suggestion_selected` AFTER their
first degraded serve
(`artifacts/api-server/src/lib/inputAssistance/metrics.ts:354#const firstDegraded`).
A degraded row is kept out of G372's latency even if it carries a round trip
(`artifacts/api-server/src/lib/inputAssistance/metrics.ts:387#if (r.props.degraded === true) continue;`),
which is the hazard §33.3 named. Three of §57's nine stay refused: G368, G370
and G371.

Tests: `artifacts/api-server/src/test/inputAssistanceMetrics.test.ts:498#is completed-degraded episodes over degraded episodes`
and `artifacts/api-server/src/test/inputAssistanceCertification.test.ts:854#G373`.
Six cases were red on the base tree and are green after. The case that pinned
the refusal is restated as "0/0 is null with no blocker". Mutations M1–M5 are
all red: the allow-list entry dropped, degraded rows admitted to latency,
pre-outage selections counted, truthy coerced to degraded, and the degraded
guard removed.

### §35.2 Row moves

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G373 | N | **W** | IMPLEMENTATION-COMPLETE; awaits: a number. The producer (§33.3), the ingest entry and the reader all exist, and §35.1 proves them under control. 2950 is applied in hosted, and `input_assistance_telemetry_events` held **0 rows** on 2026-10-03 (object probe). So no build has yet sent the event anywhere it is kept, and §14.3's rule holds: a computable definition is `W` until there is a measurement. |

### §35.3 Reasons that stopped being true — no verdict moves

Each of these is corrected here rather than in its cell, as §31 did, so that
no citation inside the cells moves.

* **G75 (`W`, stays).** The cell says *"the table is ABSENT and the RPC is
  ABSENT"* (re-measured 2026-09-21). That is **false**. On 2026-10-03 hosted has
  the `input_selection_history` table and the `input_record_selection` function
  (object probe; ledger 2258 dated 2026-09-21). The cell's own red-criterion has
  two halves, and the first, "the migration applied to production", is met.
  Under control, on the local harness, the RPC's round trip holds: two calls
  give `selection_count = 2`, the label survives a `NULL` second call,
  `authenticated` holds neither SELECT nor EXECUTE, and deleting the auth user
  cascades to 0 rows. That probe ran inside a transaction that was rolled back.
  The second half is not met: hosted `input_selection_history` holds **0 rows**,
  so no recorded selection has been read back there. Restated:
  **IMPLEMENTATION-COMPLETE; awaits: a recorded selection read back as a recent
  in hosted.**
* **G213 (`C`, stays), and the `☠prod` on G45, G189, G223 and G286.** §32.3
  wrote *"☠prod stays: `input_selection_history` is still absent from
  production"*. The table is present, so these rows are no longer inert for want
  of STORAGE. They are inert for want of DATA (0 rows). No verdict here rested
  on `☠prod`, so none moves.
* **G190 (`W`, stays).** The §15.3 cell says *"`lib/protectedLocations.ts` is
  still consulted by nothing in `lib/inputAssistance/`"* and *"`protected_zones`
  is absent from production"*. **Both are false.** The gateway runs every
  request's candidates through the §24 pass
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:1111#export async function protectGatewayCandidates`),
  which census-discovery §46/§80 built. `artifacts/api-server/src/test/db/discoverySearchProtectionGateway.db.test.ts`
  proves it over a real Postgres: this lane re-ran it on its harness database
  after replaying 3366, and got 4/4. In hosted, 2217 is applied and
  `protected_zones` holds 0 rows. The pass's own flag,
  `discovery_search_protected_zones_enabled` (3366), has **no row** there (object
  probe), so the pass is off by absence, and its flip is the owner's. Restated:
  **IMPLEMENTATION-COMPLETE; awaits: 3366 applied in hosted, the owner's flag
  flip, and a registered zone.**
* **G138 (`C`, stays).** *"☠prod (flag absent from production)"* — the
  `compass_ai_writing_enabled` row now EXISTS in hosted, `enabled = false`. The
  row is still inert in production, now because the flag is off rather than
  absent.
* **G194, G221 and G287 (`C`, stay).** *"☠prod (zero intel rows)"* was
  re-measured and is still true: `intel_claims = 0` and
  `intel_observations = 0`, even though `intel_capture_quick_signal` is ON in
  hosted.

- NOT-GRADED: artifacts/api-server/src/test/db/discoverySearchProtectionGateway.db.test.ts — census-discovery §80's evidence for the §24 pass, re-run here only to confirm a stale sentence is stale; G190's verdict does not rest on it and does not move.

### §35.4 Headline, restated from the rows

One N → W (G373) against §34.3's 294 C / 47 W / 28 N / 4 X.

| Measure | Value |
| --- | --- |
| **Denominator — testable requirements** | **373** |
| BUILT-AND-CORRECT | **294** |
| BUILT-BUT-WRONG | **48** |
| NOT-BUILT | **27** |
| CANNOT-VERIFY | **4** |
| **CONSTRUCTED%** = (C+W)/373 | **342 / 373 = 91.7 %** |
| **CORRECT%** (raw) = C/373 | **294 / 373 = 78.8 %** |
| **THE GAP** = W/373 | **48 / 373 = 12.9 %** |
| CANNOT-VERIFY share | **4 / 373 = 1.1 %** |

### §35.5 What would turn this red

Any of the following would turn this section red:

* An ingest allow-list that drops `degraded` again.
* A metric that counts a degraded serve's round trip as latency.
* An offline rate whose denominator includes episodes that were never degraded.
* A future cell that cites `input_selection_history` or `protected_zones` as
  absent from hosted without a fresh object probe.

## §36 — 2026-10-04 (re-census, integration): no row moves, and EIGHT rows state a blocker that this repository's own capture refutes

**What this section is.** The re-census pass of the 3–4 October merged surfaces, opened on a corpus
measurement rather than a suspicion: `check:census-integrity` returns the same `C` at `f71cfb85f` as
it did at `626b46b7e`, 108 commits and seventeen pull requests earlier. PR #582 is this census's, and
§35 is its section. Scope: G373's move re-derived, every row whose stated blocker is migration 2950,
and §35's outstanding hand-off to `census-sensing.md` (discharged in that document's §31, not here).
Nothing else is re-read, and a row this section does not name keeps the verdict and the reason it had.

**`head_commit` is NOT re-declared.** 230 counted files are watched here and this pass read nine.
Documentation only: no code, no migration, no flag, no schema change. **This section read no
database.** Every deployment fact below is quoted from the repository's own committed capture,
`artifacts/api-server/src/lib/capability/production-applied-migrations.json`, and §35's hosted probes
are cited as what §35 recorded rather than re-run.

### 36.1 G373's `N → W` re-derived rather than accepted, and it HOLDS

§35.2 moved G373 on the argument that the producer, the ingest entry and the reader all exist and
nothing has yet been measured. Re-read at this tree:

- the ingest names the flag as a literal bool
  (`artifacts/api-server/src/lib/inputAssistance/telemetry.ts:181#degraded: 'bool'`);
- the reader is a ratio over degraded episodes
  (`artifacts/api-server/src/lib/inputAssistance/metrics.ts:406#offlineCompletionRate: rate(completedDegraded, degradedEpisodes)`);
- the hazard §33.3 named is closed — a degraded row is kept out of the latency metric even when it
  carries a round trip
  (`artifacts/api-server/src/lib/inputAssistance/metrics.ts:387#if (r.props.degraded === true) continue;`).

`W` and not `C` is right for §14.3's reason: a §57 row asks for a NUMBER. **But the reason §35.2 gave
for there being no number is the wrong one, and 36.2 is why.**

### 36.2 Eight rows name an unapplied migration. It is applied, and the capture that says so is in this repository.

Every one of these rows states, as the thing that holds it where it is, that migration 2950 is
unapplied — most of them in the words *"2950 is applied to no database, so `report:input-metrics`
exits with the PostgREST error rather than printing anything."*

**That is false at `f71cfb85f`, and it is refutable offline.** The repository's own record of what has
been applied to production carries the entry:
`artifacts/api-server/src/lib/capability/production-applied-migrations.json:507#"name": "2950_input_assistance_telemetry_events"`,
under version `20260921121118`. §35.2 reports the same fact from a hosted object probe
(*"2950 is applied in hosted"*) and so does G306's own closing paragraph, dated 2026-09-21
(*"`input_assistance_telemetry_events` EXISTS on portava-ci"*). Three independent records agree, one
of them a committed file, and **eight cells still say the opposite**.

The same capture settles the two §35.3 already corrected, so those corrections are now citable
offline rather than resting on a probe:
`artifacts/api-server/src/lib/capability/production-applied-migrations.json:499#"name": "2258_input_selection_history"` (G75) and
`artifacts/api-server/src/lib/capability/production-applied-migrations.json:503#"name": "2217_protected_locations"` (G190).

| id | V | the stale clause | what the blocker actually is at this tree |
|---|---|---|---|
| G292 | **W** | *"migration 2950 has been applied to no database at all, so the route takes its 503 branch and the serve log cannot acquire a row"* | **Two of this row's own three red-criteria are MET.** It asks for: 2950 applied to a database ✓; the 503 branch no longer reachable there ✓ (the table exists, so the refusal branch is unreachable); and one serve observed in the log ✗ — §35.2 records the table at **0 rows**. The row stays `W` on the third clause alone, which is a measurement nobody has taken, not a migration nobody has run. |
| G306 | **W** | *"migration 2950 is unapplied on production AND on portava-ci"* | **One of its two TURNS-GREEN clauses is MET.** It asks for a live-DB suite that emits a §44 event through the installed sink and reads the row back, AND the table existing in production. The second is met. The first is not. (The cell already corrects its own first sentence for CI and did not reach production.) |
| G365 | **W** | *"☠prod: migration 2950 unapplied, so no episode has ever been stored"* | the table exists and holds no rows. A §57 row asks for a number; the number's absence is now a data fact, not a schema fact. |
| G366 | **W** | *"☠prod: migration 2950 unapplied"* | as G365. |
| G367 | **W** | *"☠prod: migration 2950 unapplied"* | as G365. |
| G369 | **W** | *"☠prod: migration 2950 unapplied"* | as G365. |
| G372 | **W** | *"☠prod: migration 2950 unapplied, so no latency has been recorded"* | as G365. |
| G368 | **N** | *"2950 is itself unapplied, and the owner holds migrations"* | **The clause is false and the row still cannot move.** G368 needs a fifteenth name in `INPUT_TELEMETRY_EVENT_NAMES` with a real call site AND a follow-on migration widening 2950's event-name CHECK. The follow-on is unwritten; 2950 being applied is what makes the CHECK live rather than hypothetical. |

**No verdict moves on any of the eight**, and §18.3's conclusion survives in its second half only:
*"Applying migration 2950 and reporting the numbers is what moves these five to C"* — the apply has
happened, the reporting has not, and the conjunction is what the rows rest on.

**Why this is the finding and not a footnote.** A row blocked by an unapplied migration is blocked on
someone with apply authority. A row blocked by zero rows in an applied table is blocked on someone
running the product — a different person, a different queue, and a far cheaper action: §35.2 records
that `input_assistance_telemetry_events` held 0 rows on 2026-10-03 even though 2950 has been live in
production since 2026-09-21, which means **no build has sent a single §44 event to the place that
keeps it in the eleven days since the store appeared**. That is a live finding about the product and
it was invisible for as long as eight cells described the store as absent. A deployment-gated row
whose gate has already opened is strictly worse than one whose gate is shut, because nobody is
watching it any more.

**This REFUTES, on this surface, the shape the re-census found on `census-trips.md` and
`census-telegraph.md`** — where the gates are genuinely still closed and no reading moves a letter.
Here the gate opened thirteen days before PR #582 was written, #582 itself re-measured two of the
affected rows (G75, G190) and corrected them, and did not reach the eight that share the same
migration. "Deployment-gated" was true when written and had stopped being true.

### 36.3 Row moves: none, in either direction

**0 up, 0 down.** The eight above are reason corrections and stay where they are; G373 holds at `W`;
and nothing #582 built falsified a `C`. Specifically re-read for a down move and not found:

- The ingest allow-list grew by one key, `degraded`, a bool. G306's privacy half demands that the
  ingest *"REBUILDS each event from a per-name allow-list of ints, unit floats, bools and 64-char
  enum tokens"* and that no free-text key is admitted. A literal bool is inside that vocabulary, so
  the widening is the allow-list working rather than a breach of it; G306 is `W` on its measurement
  half either way.
- `metrics.ts` gained a reader and a guard and removed none. No `C` row rests on a metric being
  refused, and the three §57 rows that ARE refused by name (G368, G370, G371) are refused for reasons
  this change does not touch.

### 36.4 §35's hand-off to `census-sensing.md` — DISCHARGED, elsewhere

§35 states: *"The lane's intel-capture work … moves no row here and is reported to the integration
owner as proposed census-sensing text, because census-sensing.md is in another open PR."*
`census-discovery.md` §108.2 named it as the wave's one outstanding integration item.

**It is discharged in `census-sensing.md` §31**, written in the same change as this section, now that
census-sensing.md is on `main`. Its outcome in one line, so that a reader of this census does not have
to go and find out: **no sensing row moves either**, and three of that census's `BC` rows had grounds
that were incomplete until #582 and are whole for the first time at this tree. §35's judgement that
the work moves no row *here* is confirmed: not one of this census's 373 requirements cites
`intelProjectionAggregator.ts`, `intelProjectionScheduler.ts`, `trailServe.ts`, `keysetRead.ts` or the
`app/intel/` capture screens.

### 36.5 Headline, restated from the rows

Unchanged, and recounted rather than carried forward from §35.4:

| Measure | §35 | **§36** |
| --- | ---: | ---: |
| Denominator | 373 | **373** |
| BUILT-AND-CORRECT | 294 | **294** |
| BUILT-BUT-WRONG | 48 | **48** |
| NOT-BUILT | 27 | **27** |
| CANNOT-VERIFY | 4 | **4** |
| CONSTRUCTED% | 91.7 % | **91.7 %** (342 / 373) |
| CORRECT% raw | 78.8 % | **78.8 %** (294 / 373) |

### 36.6 What would turn this red

- A future cell citing 2950 as unapplied, in either database, without a fresh reading — §35.5 already
  wrote this rule for `input_selection_history` and `protected_zones`, and 36.2 extends it to 2950
  itself, which is the migration §35.5 did not think to name.
- One §44 event reaching `input_assistance_telemetry_events`: five §57 rows become reportable, G292's
  third clause is met, and **G292, G365, G366, G367, G369 and G372 all have to be re-read the same
  day.** That is the single cheapest action available on this surface.
- The eleven-day gap in 36.2 closing without anyone noticing: if a later section finds rows in that
  table and reports the metrics without recording that the store had been empty since it was created,
  the finding about the product disappears into the finding about the number.
- `report:input-metrics` still exiting with a PostgREST error against a database where 2950 IS
  applied: that would be a second defect, in the reporter rather than in the schema, and none of the
  eight cells would describe it.

- NOT-GRADED: artifacts/api-server/src/lib/capability/production-applied-migrations.json — §36.2's offline evidence that 2950, 2258 and 2217 are applied to production. It is the repository's staleness tripwire for deployment facts (and says of itself that it is "a staleness tripwire, not an inventory", so a PRESENT entry is evidence and an ABSENT one is not); no G verdict grades it, and it is deliberately not scoped, because a census that counted it would age on every apply.
- NOT-GRADED: artifacts/api-server/src/lib/intelProjectionAggregator.ts — §36.4 names it only to state, by file, that no G row cites the intel-capture work PR #582 also carried. It is census-sensing's to grade and is graded there in §31.
- NOT-GRADED: artifacts/api-server/src/lib/intelProjectionScheduler.ts — as above: named in §36.4 to establish the boundary §35 asserted. census-sensing §31 grades it.
- NOT-GRADED: artifacts/api-server/src/lib/trailServe.ts — as above. No G row cites the trail read, and census-sensing §31 is where its effect is graded.
- NOT-GRADED: artifacts/api-server/src/lib/keysetRead.ts — as above: the shared whole-read helper #582 added for the intel paths. No G verdict rests on it.

## §37 — 2026-10-05 (lane D, Input Intelligence): the eight owner decisions implemented, and what each one moves

Written by lane D of the 2026-10-05 mission wave, from branch
`claude/mission-d-input-intelligence-20261005`. **All code evidence below is CONTROLLED** —
fakes, fixtures and the real routers over a fake Supabase client. **No database was read or
written.** Migrations `3780`, `3781` and `3782` are written and applied nowhere (docs/migrations.md,
entry of 2026-10-05). Both new capability flags are seeded FALSE.

The owner answered this census's open questions on 2026-10-04; they are recorded verbatim with ids
`OD-INPUT-1` … `OD-INPUT-8` in docs/ops/owner-decisions-20261004.md and are cited here by id.

**`head_commit` is NOT re-declared.** This pass re-read the rows its own changes bear on and the rows
the decisions answer; it did not re-read the other ~290. The counted files it changed are named in
CENSUS_STALENESS_ACKNOWLEDGED.json under this census, with the argument.

### 37.1 What was built, by decision

| decision | what it says | what now enforces it | proving tests |
|---|---|---|---|
| OD-INPUT-1 | outcome telemetry: explicit opt-in, off by default, purpose-limited, separate from core assistance | a separate opt-in table (3780) written only by the server, which stamps the disclosure version it checked (`artifacts/api-server/src/lib/inputAssistance/outcomeLearning.ts:143#export async function writeOutcomeConsent`); the §44 ingest drops `downstream_task_completed` for a caller without it (`artifacts/api-server/src/routes/inputAssistance.ts:534#const outcomeAdmitted = carriesOutcome`); the device keeps the claim behind an account-bound gate (`travel-buddy-standalone/src/platform/input-assistance/services/outcomeLearning.ts:176#export function gateOutcomeEvents`) | `artifacts/api-server/src/test/inputOutcomeLearning.test.ts:485#without consent the outcome event is REJECTED`; `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/outcomeLearning.test.ts:147#without consent a report does NOTHING` |
| OD-INPUT-2 | per-user outcome counters: 30 days, then delete | UTC-day buckets (3780) deleted whole by a flagless sweep on the existing timer (`artifacts/api-server/src/lib/inputAssistance/outcomeLearning.ts:325#export async function runInputOutcomeRetentionSweep`), and the reader applies the same window (`artifacts/api-server/src/lib/inputAssistance/outcomeLearning.ts:272#p_since: outcomeWindowStartDay(o.now),` into `artifacts/api-server/src/migrations/3780_input_outcome_learning.sql:193#AND k.bucket_day >= p_since` *(repointed 2026-10-05: verifier fix 1 replaced the client-side `.gte` with the one-round-trip read, §38)*) | `artifacts/api-server/src/test/inputOutcomeLearning.test.ts:698#the reader ignores a bucket that is 30 days old` |
| OD-INPUT-3 | Compass memory only through a separate opt-in, with inspect and revoke | three gates in order — the field's policy, the flag, the person's own opt-in (3782) — each a reason to read nothing (`artifacts/api-server/src/lib/inputAssistance/memoryContext.ts:94#export async function memoryContextGate`); inspect returns exactly what would be used (`artifacts/api-server/src/lib/inputAssistance/memoryContext.ts:243#export async function inspectMemoryContext`) | `artifacts/api-server/src/test/inputMemoryContext.test.ts:278#not opted in: the curated starters exactly` |
| OD-INPUT-4 | buddy payments: adults who pass identity, onboarding and safety checks, supported markets | not this lane's: the buddy predicates are lane B's Rent-a-Buddy schema (37.3) | — |
| OD-INPUT-5 | on-device OS speech first; the cloud only with separate consent; no raw audio kept | the browser recognizer is used only when the engine reports on-device availability and accepts `processLocally` (`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:155#async function webOnDeviceAvailable`); the native adapter checks on-device support before any permission prompt (`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:355#if (onDeviceOnly && !onDeviceSupported(opts.language ?? 'en-US')) return ON_DEVICE_UNAVAILABLE;`) and never passes recording options | `travel-buddy-standalone/src/platform/input-assistance/voice/__tests__/speechRecognizer.test.ts:287#a device WITHOUT on-device support is refused before the microphone is asked for` |
| OD-INPUT-6 | no paid typeahead provider in the initial release | nothing built, by decision (37.3) | — |
| OD-INPUT-7 | p95 under 500 ms; local suggestions immediately while slower results load | already true for the cached prefix and the zero-state; NOT extended to the shipped dictionary — a first build was reverted (37.3, G212) | — |
| OD-INPUT-8 | privacy-incident certification signed off by a privacy lead and a security lead independent of the feature team | nothing in the tree can supply it, and nothing claims to (37.3, G371) | — |

Two further builds rest on no decision and close rows on their own terms: the §57 reversal event
(G368) and the pasted-URL display form (G337), both in 37.2.

### 37.2 Row moves

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G326 | N | **C** | A stale-table repair, not new code. The §4 cell already records the build (2026-09-21), but the §15 table that follows it still read `N`, and last-statement-wins counted `N`. Re-verified at this tree: focus is moved back to the field when the overlay closes (`travel-buddy-standalone/src/platform/input-assistance/components/a11yFocus.ts:54#AccessibilityInfo.setAccessibilityFocus(handle)`, reached from `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:333#if (restore) moveAccessibilityFocusTo(inputRef.current)`), and opening it never steals the cursor (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/suggestionAccessibility.component.test.tsx:293#OPENING the overlay never steals the cursor out of the field`). Both component files pass, 27/27, run this pass. Whether VoiceOver and TalkBack honour the call on a handset stays a device question, recorded under G327/G328. |
| G337 | N | **C** | Controlled. The premise "no paste path exists" stopped being true at §34. Pasted text was already made safe to render; what was missing was the URL: an item's `raw` echoed credentials and tracking tokens, and a URL inside a text line rode into the rendered QUERY. Now every `raw` is display-safe (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:126#export function displaySafeUrl`) and a URL is removed from a text query (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:414#stripTime(stripUrls(part))` *(repointed 2026-10-05: the old `timed.replace` line was rewritten by verifier fix 2, §38)*), while parsing still reads the full URL. Proven through the route (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:348#through the route: the response a review screen renders carries no credential or token`). Mutations: raw unredacted, query kept, URL left in the query, `href` returned — each red. |
| G359 | W | **C** | The row named its own blocker: "a prohibition with no detector is a convention." The detector now exists, in the shape it asked for, with the four pre-existing engines as named, closed, shrink-only exemptions and every other match classified with a reason (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:98#const KNOWN_ENGINES` *(repointed 2026-10-05: `CENSUS_NAMED_ENGINES` no longer exists; the verifier found this detector open on three sides and §38 restates the row — this cell's claim of four engines and a closed detector is superseded there)*). It runs in the mobile node suite, so CI enforces it. The second clause of the old cell — a client-side duplicate of the Compass starter set — is no longer true: the module is a thin adapter over the served rows (`travel-buddy-standalone/src/platform/input-assistance/compass/compassPrompt.ts:33#export function startersFromSuggestions`). Mutations: a planted fifth engine, a fifth name exempted, an entry dropped, an entry pointed at a missing file — each red. What it cannot catch is stated in its header. The four engines themselves are G6/G16, which stay `W`. |
| G30 | N | **C** | A stale row, found by reading the code rather than the cell. The cell's own condition was "§32's substrate — a local dictionary or cached entity index that a field falls back to — plus a reader that picks the fallback by this member". Both now exist and neither section that built them restated this row: on an unreachable server the hook keeps or drops retained rows by the member (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:444#const mayRetain = offlineSurfaceAllowed(policy.offlinePolicy);`, §30.4), and the shipped dictionaries are chosen by it (`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:194#const classes = SURFACE_ENTITY_CLASSES[policy.offlinePolicy as string];`, §32). Proven at both ends: `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localDictionary.test.ts:185#§32: a field the authority marks server_required gets NO local dictionary` and `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:258#§32: a SERVER_REQUIRED field renders nothing offline`, both passing this pass; the two vocabularies were aligned and the parity moved from reported to asserted at §29.3. |
| G25 | N | **W** | IMPLEMENTATION-COMPLETE; awaits 3782 applied, the owner's approval of the disclosure text, and `input_memory_context_enabled`. `allowMemoryContext` is no longer read by nothing: it is the FIRST of the three OD-INPUT-3 gates (`artifacts/api-server/src/lib/inputAssistance/memoryContext.ts:99#if (!policy || policy.allowMemoryContext !== true) return 'policy';`), and a false policy reads nothing at all, not even the flag (`artifacts/api-server/src/test/inputMemoryContext.test.ts:212#a field whose policy does not allow memory context reads NOTHING`). Behind it, the person's own CompassMemoryProjection is read through the memory layer's retrieval service and becomes at most two starters, pushed before the curated set (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:754#...(await buildMemoryContextStarters(sc`). Mutations on each gate, the ordering, the inspect read and the withdrawn-row predicate — each red (the last survived once; the case that kills it was added). |
| G320 | N | **W** | IMPLEMENTATION-COMPLETE for this lane; awaits 3780 applied, the disclosure approved, `input_outcome_learning_enabled`, and the task screens owned by other lanes. The emitter now has a caller — the paste-to-Trip write, in edit mode only (`travel-buddy-standalone/src/platform/input-assistance/paste/persistPastedDestinations.ts:71#report(PASTE_TRIP_FIELD, 'trip_destinations_saved'`) — and BOTH halves this row named: the consent gate on the device and at the ingest (37.1). The reporter is a no-op without consent. `app/trip/new.tsx`, `app/events/create` and the Telegraph composer still do not call it (37.3). |
| G370 | N | **W** | Computed; awaits a number. Successful downstream tasks over reported ones (`artifacts/api-server/src/lib/inputAssistance/metrics.ts:402#downstreamTaskCompletionRate: rate(tasksSucceeded, tasksReported)`), only a literal bool counting either way (`artifacts/api-server/src/test/inputAssistanceMetrics.test.ts:458#is successful tasks over reported tasks, summed over the aggregate's cells` *(repointed 2026-10-05: the per-row test was replaced when verifier fix 5 moved the source to the 3783 aggregate, §38)*). Its population is consenting users only, and the module says so; reporting it as an all-users rate would be wrong. |
| G368 | N | **W** | Computed; awaits 3781 applied and a number. The fifteenth §44 name, `selection_reversed`, is emitted once per resolution the user edits away from (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:348#if (telemetryField) emitSelectionReversed`), admitted by the ingest with two allow-listed props, and computed PER SELECTION over each (session, field) stream so a reversal after a refocus still counts (`artifacts/api-server/src/test/inputAssistanceMetrics.test.ts:402#follows the selection ACROSS a re-open of the field`). Migration 3781 widens 2950's CHECK, and the newest defining migration is pinned to the code's vocabulary (`artifacts/api-server/src/test/inputTelemetryVocabularyParity.test.ts:86#the NEWEST iate_event_name_known CHECK admits exactly the ingest's vocabulary`). |

### 37.3 Reasons restated — no verdict moves

* **G5, G14, G322, G323 (`W`, stay).** "Acceptance is the only signal that moves rank" is no longer
  true for a person who opted in: with outcome learning active a bare pick is worth half and a completed
  task twice a pick (`artifacts/api-server/src/lib/inputAssistance/personalization.ts:262#const boost = ENTITY_WEIGHT * ACCEPTANCE_SHARE * total + OUTCOME_WEIGHT * completed + QUERY_WEIGHT * sameQuery;`),
  and through the gateway the completed city outranks the merely-picked one
  (`artifacts/api-server/src/test/inputOutcomeLearning.test.ts:587#consent + flag: the city the user COMPLETED a trip with outranks the one they merely kept picking`).
  They stay `W` for four reasons: the flag is off and 3780 is unapplied; for everyone who does not opt
  in, ranking is acceptance-only BY DECISION (OD-INPUT-1 separates outcomes from core assistance); G5's
  IGNORED arm still moves no rank (the dismissal stream carries no entity, by design); and G322 asks for
  calibration, which this fixed weighting is not.
* **G163 (`W`, stays).** "AWAITS OWNER APPROVAL: II-TM-A1" is answered by OD-INPUT-5. What the decision
  requires is now enforced in code (37.1): a recognizer that cannot work on the device is refused before
  the microphone starts, and the cloud path exists only behind a consent flag nothing grants. Still no
  user can dictate on iOS/Android: the native module is not yet a dependency. Adding
  `expo-speech-recognition` (the SDK-54 line), its config plugin and the one bootstrap line needs a
  development build to verify, which this environment cannot produce.
* **G153, G222, G237 (`N`, stay) — INTENDED by OD-INPUT-6.** "No paid typeahead provider in the initial
  release." Not built by decision; counted, as census-compass counts CPH-02.
* **G241 (`W`, stays).** Its own §4 cell names the one missing rung: "approved provider has no producer
  at all". OD-INPUT-6 means no provider is approved for the initial release, so the ladder as decided is
  complete. Proposed for the integration owner: `C` on that ruling. Not moved here because it is a
  ruling about what the row means, not a change in the code.
* **G212 (`W`, stays) — a build of this pass, REVERTED by this pass, and why.** OD-INPUT-7 says local
  suggestions are shown immediately while slower results load. The hook already does that for its
  cached prefix and its zero-state; the shipped dictionary is consulted only after the network fails.
  A first build showed the dictionary rows while the request was in flight. The full component suite
  turned it red, correctly: `global_search` then logged an impression for the local rows and another
  for the server's — two per keystroke on G366's denominator — and a dictionary row is an `entity`
  row with no entity id and no action, so tapping one online, before the server answers, puts unbound
  text into a picker that expects a canonical binding. Offline that is the documented degraded
  behaviour (G13); online it is a regression. Reverted rather than forced past two telemetry tests
  that were measuring something real. WHAT WOULD TURN THIS RED: a pre-serve local row that either
  binds to a canonical id or cannot be taken, and a stated rule for counting a pre-serve impression —
  both decisions for the integration owner, not this lane.
* **G224 (`W`, stays).** G224 asks something different from OD-INPUT-7 — that a field may SKIP the
  request when local is sufficient — and that needs a server-declared sufficiency tier that does not
  exist.
* **G261 (`W`, stays; reason corrected).** `services/suggestionHistory.ts` is no longer "unused": the
  device-local recents write to it (`travel-buddy-standalone/src/platform/input-assistance/services/suggestionHistory.ts:48#} from './localZeroState.ts';` *(repointed 2026-10-07: the `recordSelection` forward this cited was removed by §42 (G261); the dependency now runs the other way — `suggestionHistory` READS this store and keeps none of its own)*).
  But nothing reads it — its `getRecentSelections` is exported and called by no app file — so it is a
  write-only buffer. The persistent recents the row asks for live in `localZeroState.ts` and
  `localRecentsStore.ts` (G199).
* **G6, G16 (`W`, stay).** The four engines remain (`useGooglePlacesAutocomplete`, `usePlaceSearch`,
  `MentionInput`, the gated `useSearchSuggestions`). G359's detector now stops a fifth.
* **G71, G127, G283 (stay).** OD-INPUT-4 decides WHO may be offered as a paid buddy. The predicates are
  Rent-a-Buddy schema, lane B's; the suggestion path should read lane B's eligibility, not reimplement it.
* **G371 (`X`, stays).** OD-INPUT-8 names the people who certify it: a designated privacy lead and a
  security lead, independent of the feature team. Nothing in this tree is either.
* **G354 (`X`), G372 (`W`), stay.** OD-INPUT-7 gives the number they are compared against: p95 under
  500 ms. No measurement exists yet.
* **G263, G355, G292, G306, G365, G366, G367, G369, G373 (stay).** Measurement rows; no row has reached
  `input_assistance_telemetry_events` (§36.2). Nothing here changes that.

### 37.4 Headline, restated from the rows

Four up to `C` (G326, G30, G337, G359), four `N → W` (G25, G320, G370, G368), none down. G212 was built and moved here, then reverted after the full suite (37.3); it does not move.

| Measure | §36 | **§37** |
| --- | ---: | ---: |
| Denominator | 373 | **373** |
| BUILT-AND-CORRECT | 294 | **298** |
| BUILT-BUT-WRONG | 48 | **51** |
| NOT-BUILT | 27 | **20** |
| CANNOT-VERIFY | 4 | **4** |
| CONSTRUCTED% | 91.7 % | **93.6 %** (349 / 373) |
| CORRECT% raw | 78.8 % | **79.9 %** (298 / 373) |

### 37.5 What would turn this red

* A grant recorded without the disclosure version the client displayed, or a `downstream_task_completed`
  row stored for a caller with no valid consent.
* A memory read for a field whose policy does not set `allowMemoryContext`, or for a person who has not
  opted in.
* A shipped-dictionary row shown before the server answers that can be taken without a canonical binding.
* A browser recognizer started without `processLocally`, or a native start on a device that cannot say
  it recognises on-device.
* An `iate_event_name_known` CHECK that differs from `INPUT_TELEMETRY_EVENT_NAMES`.
* A pasted URL's query, fragment or userinfo in any rendered field of an extract response.
* A fifth independent typeahead engine outside `src/platform/input-assistance` that the detector does
  not catch — which would mean its three marks are not the shape engines are built in.

## §38 — 2026-10-06 (lane D, wave 2): the independent verifier rejected §37's head, and what that changes

Written by lane D from branch `claude/mission-d-input-intelligence-20261005`, after an independent
verifier read §37's pushed head `41f17e7b7d` and REJECTED it. This section is append-only: §37 is not
rewritten, and where a §37 cell is wrong this section says so and restates it. **All code evidence is
CONTROLLED** (fakes, fixtures, the real routers over a fake Supabase client). **No database was read or
written.** Migrations `3780`–`3783` are written and applied nowhere (docs/migrations.md, entry of
2026-10-05). `head_commit` is NOT re-declared.

### 38.1 What §37's head broke, said plainly

§37's pushed head was red on three existing suites, and §37 did not say so:

* `src/test/searchPlatformGolden.test.ts` — every serve, on every field, read `feature_flags` once more
  than the golden expects, because outcome learning checked its flag before anything else.
* `travel-buddy-standalone/src/theme/__tests__/sharedSheetContrast.consumers.test.ts` — the new setting rows used `color.signalStrong`.
* `inputTelemetryFunnel.component.test.tsx` and `telemetryLinkage.component.test.tsx` — **broken by §37's
  own G212 build** (the immediate shipped-dictionary tier): local rows shown while online resolve nothing
  and doubled the impression count. §37.3 records that G212 was reverted after the full suite; this is
  the statement that the revert is what restored those two suites, and that G212 stays `W`.

The first two are fixed (38.2, fix 1; the rows now use `color.ink`). All four pass at this section's
tree; the full-suite record is in the lane report.

### 38.2 The verifier's ten findings, and what each now rests on

1. **Reads per serve — measured, per state.** The serve reads nothing for outcome learning unless the
   request carries the client's hint (`artifacts/api-server/src/routes/inputAssistance.ts:246#const outcomeLearning = body.outcomeLearning === true`,
   sent only for a device that opted in: `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:342#outcomeLearning: outcomeLearningConsented() ? true : undefined`),
   and a hinted serve makes ONE round trip, `input_outcome_memory`, which checks the flag and the consent
   inside the database (`artifacts/api-server/src/migrations/3780_input_outcome_learning.sql:174#IF NOT COALESCE((SELECT f.enabled FROM public.feature_flags f WHERE f.flag = 'input_outcome_learning_enabled'), false)`).
   Measured by `artifacts/api-server/src/test/inputOutcomeLearning.test.ts:613#MEASURED COST (OD-INPUT-7)`:
   no hint **0**; hinted with the flag off **1**; hinted, flag on, no consent **1**; hinted and active
   **1**. `searchPlatformGolden` passes unchanged. The write RPC checks the flag too
   (`artifacts/api-server/src/migrations/3780_input_outcome_learning.sql:133#IF NOT COALESCE((SELECT f.enabled FROM public.feature_flags f WHERE f.flag = 'input_outcome_learning_enabled'), false) THEN`),
   so 3780's header is now true of the function, not just of the route.
2. **G337 — four inputs that leaked.** A scheme-less URL, an unparseable `https` token inside a text
   line, a password containing `/`, and tokens in the path. A pasted URL is now shown as scheme and host
   only (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:126#export function displaySafeUrl`),
   removed from a text query before anything else reads it (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:414#stripTime(stripUrls(part))`),
   and an unreadable URL line is reported as `unsupported_link` rather than dropped. Each of the four goes
   through `classifyPaste` and through the route (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:282#const SECRET_INPUTS`).
3. **G359 — the detector was open on three sides.** It required an `AbortController`, scanned five
   directories, and left its not-an-engine list open. It now scans the whole client root, needs no abort,
   and pins BOTH lists with ceilings; a not-engine exemption covers only the timers it names
   (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:135#const NOT_ENGINES:`).
   **Measured: thirteen engines, not four** (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:97#const ENGINE_CEILING = 13;`).
   `components/map/MapSearchSheet.tsx` is one of them — a 300 ms per-keystroke debounce over a request,
   with no abort — and it is classified as an engine, not exempted.
4. **Withdrawal always available.** The opt-in rows render for every signed-in person, not behind the
   client's flag map (`travel-buddy-standalone/app/settings/index.tsx:582#{(configured && isAuthed) && <InputAssistanceSettings />}`);
   proven with an EMPTY client flag map and a consent on record
   (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/inputAssistanceSettings.component.test.tsx:34#flag turned OFF by the owner, client flag map EMPTY`).
5. **The disclosure is now true of the data.** A consented `downstream_task_completed` is counted into
   `input_outcome_task_daily` at ingest (migration 3783: day, context, task, ok, count — no user, session
   or request id) and is never stored as a 90-day session-linked telemetry row
   (`artifacts/api-server/src/routes/inputAssistance.ts:567#const agg = await recordTaskOutcomeAggregate(sc, {`;
   `artifacts/api-server/src/test/inputOutcomeLearning.test.ts:496#with consent and the flag on it is AGGREGATED`).
   G370 reads the aggregate, not rows.
6. **Inspect shows exactly what is used.** One reader serves the starters and Inspect, with no query, so
   a re-rank cannot make them differ (`artifacts/api-server/src/lib/inputAssistance/memoryContext.ts:135#export async function readCompassMemoryFacts(`;
   `artifacts/api-server/src/test/inputMemoryContext.test.ts:325#Inspect and the starters are ONE set`).
7. **No cloud path outside the gate.** The consent check and the no-retention rule are INSIDE the
   installed port, so a direct call cannot bypass them (`travel-buddy-standalone/src/platform/input-assistance/voice/transcriptionPort.ts:161#function guardPort(`;
   `travel-buddy-standalone/src/platform/input-assistance/voice/__tests__/voiceIntake.test.ts:430#installing a transcriber cannot bypass the consent`),
   and every clip is discarded after transcription. The inert `rec.processLocally !== true` test is
   replaced by a real one: an engine with no `processLocally` attribute is not used
   (`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:240#if (!('processLocally' in rec)) {`).
8. **Deletion.** The three user-keyed tables are `ERASED_BY_CASCADE`, by `user_id REFERENCES
   auth.users (id) ON DELETE CASCADE` firing when AccountDeletionService calls `auth.admin.deleteUser`
   (`artifacts/api-server/src/lib/deletionDispositions.ts:248#"input_outcome_consent",`). `check:deletion-coverage`
   could NOT see them: it reads the 2026-08-19 baseline and was green with all three unregistered
   (`artifacts/api-server/src/scripts/checkDeletionCoverage.ts:37#post-baseline tables. The baseline is the 2026-08-19 snapshot`).
   A band-local test now reads every `CREATE TABLE` in 3780–3799 and requires a stated fate
   (`artifacts/api-server/src/test/inputOutcomeLearning.test.ts:797#each user-keyed table cascades from auth.users`).
9. **Two surviving mutants, pinned.** Inspect reading memory with the flag OFF
   (`artifacts/api-server/src/test/inputMemoryContext.test.ts:339#flag OFF with a consent still on record: Inspect reads NO memory`);
   a failed counter read ranking by the outcome formula with empty counts
   (`artifacts/api-server/src/test/inputOutcomeLearning.test.ts:660#a FAILED outcome read ranks EXACTLY as acceptance-only`).
10. **Text.** The migrations entry names 3783 and both 3780 functions' flag checks; the acknowledgement
    lists G30; `outcomeLearning.ts` no longer names a file that does not exist; 3781's header says a batch
    carrying a reversal is refused WHOLE before 3781 is applied — every event in it lost, the drop counted
    — rather than "refused there (counted, never silently dropped)"; G28's two citations are repointed by
    reading the claim (§4 table).

### 38.3 Row corrections

| ID | §37 said | **now** | why |
| --- | --- | --- | --- |
| G326 | C | **W** | §37's own cell ends on the open half: whether VoiceOver and TalkBack honour the focus call on a device. The device ledger for it is NOT RUN, and "opening never steals the cursor" is a ruling about what the overlay should do, not evidence that a screen reader does it. Built, unproven where it matters: `W`. |
| G337 | C (premature) | **C** | §37's C was wrong at `41f17e7b7d` — four inputs leaked (38.2, finding 2). Re-graded on NEW evidence only: each input fixed and proven through `classifyPaste` and the route, and each fix killed by its mutation (raw shown whole, query keeps the URL, scheme-less line dropped, password split at `/`). |
| G359 | C (premature) | **C** | §37's C was wrong at `41f17e7b7d` — the detector could not see an engine without an abort, outside five directories, or behind an open exemption list (38.2, finding 3). Re-graded on NEW evidence only: the row is a prohibition on NEW engines, and the detector now stops a new one in every shape it names, with eight mutations each red (planted abort-free engine, fourteenth engine, eleventh exemption, engine inside an exempted file, MapSearchSheet's entry dropped, old five roots, abort required again, a debounce helper). The truth is **thirteen engines, ratcheted at thirteen**. What it does not catch is stated in the file's header: a request on every keystroke with no timer at all, and a debounce whose callback names neither a request nor typed text. |

**Restated, no verdict moves:**

* **G6, G16 (`W`, stay).** Thirteen independent engines, not four. Nine carry no abort and were invisible
  to §37's detector: `MapSearchSheet`, `DiscoveryShareSheet`, `ShareSheet`, `MediaActionPanels`, the event
  invite search, `LayoverModeSheet`, `TelegraphSearchScreen`, `app/discover.tsx` and the main search
  screen's live results (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:98#const KNOWN_ENGINES:`).
* **G13 (`C`, confirmed).** Its cell says the shipped tier is reachable ONLY from the `unavailable` arm.
  At this tree that is true: `offlineLocalRows` has one caller
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:445#const degradedRows = mayRetain ? offlineLocalRows(policy, trimmed, local ?? []) : [];`),
  inside `else if (res.unavailable)`, and the comment above it says the same (the G212 tier that would
  have added a second caller was reverted).
* **G368 (`W`, stays) — no producer in the shipped app.** `selection_reversed` is emitted only after a
  selection the field APPLIED (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:380#const applied = result !== false && s.replacementText != null;`).
  The only production `SmartInput` is the Wall header's (`travel-buddy-standalone/src/features/wall/components/WallHeader.tsx:154#<SmartInput`),
  behind `wall_enabled`, and its `onSelectSuggestion` always returns `false`
  (`travel-buddy-standalone/src/features/wall/components/WallHeader.tsx:77#return false;`). So the event
  has no producer a user can reach; the metric is computed over a stream that is empty by construction
  until a field that applies selections ships.
* **G25 (`W`, stays).** "Inspect returns exactly what would be used" is now true by construction —
  one reader, no query (finding 6) — and Inspect reads nothing while the flag is off (finding 9). Still
  awaits 3782 applied, the disclosure approved and the flag.
* **G163 (`W`, stays) — "no silent cloud path", restated.** True of the code that exists: the gate is in
  the port (finding 7). But iOS and Android have NO recogniser at all — `expo-speech-recognition` is not a
  dependency, and the native adapter takes a module nobody installs
  (`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:290#The native module the owner has not yet approved`).
  Dictation on a phone is a build gap, not a privacy property.
* **G212 (`W`, stays).** See 38.1.
* **G370 (`W`, stays).** Its source is now the 3783 aggregate (finding 5); awaits 3783 applied and a number.

### 38.4 Headline, restated from the rows

One down (G326 `C → W`); G337 and G359 corrected and re-graded `C` on new evidence (no net move).

| Measure | §37 | **§38** |
| --- | ---: | ---: |
| Denominator | 373 | **373** |
| BUILT-AND-CORRECT | 298 | **297** |
| BUILT-BUT-WRONG | 51 | **52** |
| NOT-BUILT | 20 | **20** |
| CANNOT-VERIFY | 4 | **4** |
| CONSTRUCTED% | 93.6 % | **93.6 %** (349 / 373) |
| CORRECT% raw | 79.9 % | **79.6 %** (297 / 373) |

### 38.5 What would turn this red

* A personalised serve that reads the outcome store without the client's hint, or more than once with it.
* A pasted URL's path, query, fragment, userinfo or port in any rendered field — scheme-less or not.
* A fourteenth keystroke debounce over a request outside `src/platform/input-assistance`, or an eleventh
  not-engine exemption.
* An opted-in person who cannot see the switch to withdraw.
* A `downstream_task_completed` stored as a telemetry row, or an aggregate cell with an identifying column.
* Inspect and the starters disagreeing, or either reading memory while the flag is off.
* Audio sent off the device without the separate consent, or a clip kept after transcription.
* A user-keyed table in 3780–3799 without a stated deletion fate.

### 38.6 Added the same day — OD-INPUT-5 moved into the shared speech resolver (consolidated review)

The consolidated review found the gap §38.2 finding 7 left open. `resolveSpeechRecognizer` fell back
to the browser's Web Speech API on every web build, and that API's default is remote processing. The
web adapter's own checks asked the browser, on each call, to keep that session local. That was the
browser vendor's promise, not a guarantee this code made, and it reached every surface that dictates
without passing a recognizer — the trip-destination button among them (`DestinationListEditor` →
`PasteReviewSheet` → `VoiceDictationButton`).

The rule now lives in the resolver, so every consumer inherits it. It returns the installed recognizer
ONLY when that recognizer declares the literal `onDeviceOnly: true`
(`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:109#return installed && declaresOnDeviceOnly(installed) ? installed : NO_SPEECH_RECOGNIZER;`),
and it never consults the browser engine. `web-speech`, anything undeclared, and the native adapter
in its cloud-consent posture all resolve to `NO_SPEECH_RECOGNIZER`. The native adapter makes the
declaration only in its on-device posture
(`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:343#...(onDeviceOnly ? { onDeviceOnly: true as const } : {}),`).
**There is no cloud path.** The separate-consent route a cloud recognizer would need does not exist
yet; building it is an owner decision. The declaration is the one the Wall's push-to-talk already
checks, so that check is now redundant rather than different.

Proven with the most permissive browser engine available (it has the on-device controls and answers
"available"). On the global, the destination button shows unavailable, and the engine is never
constructed, asked or started
(`travel-buddy-standalone/src/platform/input-assistance/voice/__tests__/voiceDictation.component.test.tsx:126#a browser engine on the global is NEVER used`;
the resolver-level case is `travel-buddy-standalone/src/platform/input-assistance/voice/__tests__/speechRecognizer.test.ts:153#a browser engine on the global is NEVER used`).
An installed recognizer is returned only with the literal declaration
(`travel-buddy-standalone/src/platform/input-assistance/voice/__tests__/speechRecognizer.test.ts:176#an installed recognizer is returned ONLY when it declares onDeviceOnly: true`).
Mutations, each red: the resolver falling back to `web-speech` again (node and component), the old
resolver verbatim, the declaration ignored, a truthy value accepted in place of the literal, and the
cloud-consent native adapter claiming on-device.

**What this corrects.** §34's closing note says census-wall W71's intake "now has a platform producer
on web builds only". After this section, NO build has a speech producer: dictation works only once an
on-device recognizer is installed, and none is a dependency. W71 is census-wall's row and is not edited
here.

* **G163 (`W`, stays).** "No silent cloud path" is now true by construction at the one place every
  surface resolves its recognizer, not merely because no consumer happened to install a cloud engine.
  The build gap stated in 38.3 is unchanged, and it now covers web builds too: no user on any build can
  dictate until an on-device recognizer ships.

### 38.7 Added the same day — another member's private place is never a plan-item suggestion (OD-TRIP-3)

The consolidated review found that the platform's plan-item candidates (`searchPlans`, reached from
`dispatchSearch` by global search and by the gateway) matched plan titles across every admitted trip,
then served each row to whoever typed, whatever its `location_is_private`. That column defaults to
TRUE. OD-TRIP-3 says private anchors are owner-only by default: "trip membership or organizer status
alone does not grant access."

The Trips rule now decides, under lane C's names, through a thin seam
(`artifacts/api-server/src/lib/inputAssistance/planItemAccess.ts:52#canSeePlanItemLocation,`):
- the creator sees their own;
- anyone else sees a private item only through a grant its creator made while sharing is on;
- a row that does not carry the column is private;
- unreadable access withholds.

The grant table and the sharing flag exist only on lane C's branch. So `planItemAccessFor` is
owner-only here, reads nothing and invents no schema; it binds to C's helpers when C lands.
`searchPlans` drops every withheld row, because its title is what matched. It does this AFTER the
parent-trip read, so an outage still refuses
(`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:1092#const suggestible = onAdmittedTrip.filter(`).

Proven failing-first: another member's private place and an undeclared row were served
(`artifacts/api-server/src/test/inputPlanItemPrivacy.test.ts:68#another member's PRIVATE place is not suggested`).
Six mutations, each red:
- no filter;
- the column not selected;
- an undeclared row treated as public;
- any creator admitted;
- a grant from anyone admitted;
- the filter moved before the parent-trip read.

The Trips projection carries no privacy column. With its flag on, another member's NON-private place
is withheld too: fail closed, and a dependency on Trips, pinned in the same test. `searchPlatformGolden`
is restated in exactly its 13 plan-item select entries. Every body and every other read are identical,
checked byte for byte against a regeneration.

No G row moves. This is the §29 privacy predicate's reach into a candidate source that §29 never named,
and the trip-side verdict is census-trips' (TR256) to grade.

**Files this section names without grading them** (each declared, not watched):

- NOT-GRADED: artifacts/api-server/src/test/searchPlatformGolden.test.ts — named in §38.1 as a suite §37's head broke; it grades the search platform's reads, not an input-intelligence row, and it passes unchanged at this tree.
- NOT-GRADED: travel-buddy-standalone/src/theme/__tests__/sharedSheetContrast.consumers.test.ts — named in §38.1 as a suite §37's head broke (a colour token); it is the theme's contrast guard and grades no row here.
- NOT-GRADED: travel-buddy-standalone/src/components/map/MapSearchSheet.tsx — named as one of the thirteen engines. Its classification is pinned by the WATCHED detector (`noIndependentEngines.test.ts`): migrating or changing its keystroke loop turns that test red, and the test's change ages this census.
- NOT-GRADED: travel-buddy-standalone/app/discover.tsx — as above: one of the thirteen, pinned by the watched detector.
- NOT-GRADED: travel-buddy-standalone/app/settings/index.tsx — named for the mount line of finding 4. The watched component test reads this file and asserts the mount (`inputAssistanceSettings.component.test.tsx`), and many lanes edit Settings, so watching it here would age this census on every unrelated row.
- NOT-GRADED: artifacts/api-server/src/lib/deletionDispositions.ts — named in finding 8 as where the three tables' fate is written. The watched band-local test in `inputOutcomeLearning.test.ts` pins that claim; the manifest itself is the deletion lane's and is edited by every lane that adds a table.

## §39 — 2026-10-06 (lane D, wave 3): the re-verifier's one MEDIUM and four proof gaps, closed

Written by lane D from branch `claude/mission-d-input-intelligence-20261005`, after a second independent
verifier re-read §38's pushed head `62f960a7c` and recommended "merge after fixing 1". This section is
append-only: §38 is not rewritten, and where a §38 sentence is wrong this section restates it. **All code
evidence is CONTROLLED** (`classifyPaste` and the real routers over a fake Supabase client). **No database
was read or written.** `head_commit` is NOT re-declared.

### 39.1 What the verifier found

* **MEDIUM — G337's class was still open.** §38.2 finding 2 and §38.5 say a pasted URL's userinfo, port,
  path, query and fragment never render, "scheme-less or not". The scheme-less recogniser knew only `www.…`
  and `host.tld` followed by `/`, `?`, `#` or `;`. Three shapes got past it, standalone or inside a text line:
  - a userinfo (`user:pass9@host.com/path?token=…`);
  - a port (`host.com:8443/reset?token=…`);
  - an IPv4 host (`192.168.1.1/reset?token=…`).

  Each was left in `raw`, kept in the query (which is also sent to search), and echoed by the no-match
  reason ("No place matched “user:pass9@”"). Reproduced through the route. The verifier offered two
  remedies: close the class, or regrade G337 to `W`.
* **LOW — four proof gaps.** In each, the code was safe and no test would have noticed a regression:
  - a bare domain without `www.` inside a text line (its mutant, M15b, survived);
  - `canSeePlanItemLocation` ignored `access.status`, so an `unread` access that carried grants admitted a
    private item (no producer builds one today);
  - no lane-D test injected a failed `feature_flags` read (the fail-open mutant, M3, survived both suites);
  - no `/suggest` test sent a foreign `userId` in the body (M14 survived).
* **Two NOTES** on §38's wording, restated in 39.4.

### 39.2 The MEDIUM, closed as a class

The scheme-less shape is now ONE pattern
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:162#const SCHEMELESS_URL = String.raw`).
The in-line redactor and stripper use it
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:164#const URL_TOKEN = new RegExp(`), and so
does the URL-line recogniser (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:391#return URL_LINE.test(line.trim());`).
So a token the redactor treats as a URL is a line the reader reports as one. Before the path, query,
fragment or parameter it has always required, the pattern now admits:
- an optional userinfo, whose password may contain `/` (§38's `https` case covered that; the scheme-less
  one did not);
- a domain, or an IPv4 host with octets bounded to 0–255;
- an optional port.

These now take the path an `https://` URL takes. `raw` shows the host only, the query loses the token,
and a URL-only line is reported as `unsupported_link`. `mailto:`, `data:` and `javascript:` are refused as
userinfo, so they stay plain text. A mailto's query is still redacted, and its local part no longer
reaches the query.

**Proven red-first.** The verifier's four inputs and the `/`-password variant were added to `SECRET_INPUTS`
(`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:290#a SCHEME-LESS url with USERINFO`),
with a host-only report test
(`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:359#a scheme-less userinfo, port or IPv4 URL-only line is REPORTED`),
BEFORE the extractor changed. That run was **7 red**: five `classifyPaste` cases, the route case and the report
case. After the change the suite is 42/42.

**False positives, pinned.** A time `19:30`, a ratio `3:1`, `Terminal 2/3`, prices `1,500/night`,
`2.500.000/night` and `1.500.000.000/night`, and an e-mail address all stay text, unredacted
(`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:379#const NOT_URLS`). So do
`mailto:`, `data:` and `javascript:` (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:400#mailto:, data: and javascript: stay PLAIN TEXT`).

**Mutations, each red:**
- the scheme-less alternative removed from the token (M15b's analogue);
- userinfo removed;
- port removed;
- IPv4 removed;
- the non-web-scheme exclusion removed;
- `/` refused in the password;
- octets unbounded;
- the line recogniser reverted to its two old shapes.

The verifier's other eleven inputs classify as before, except `mailto:`, which drops its local part from
the query.

**Cost.** On a 5000-character pathological paste, classification takes at most ~67 ms (49 ms before this
change). The paste cap bounds it.

**G337 stays `C`**, now true of the class §38.5 names.

### 39.3 The four proof gaps, closed

1. **Bare domain inside a text line.** Added to `SECRET_INPUTS`
   (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:297#a bare domain without www. inside a text line`).
   Removing the scheme-less alternative turns it red.
2. **Plan-item predicate.** `unread` now fails closed whatever `grants` holds
   (`artifacts/api-server/src/domain/trips/policies/privateAnchorAccess.ts:225#if (access.status !== "ok") return false;`).
   The proof uses a NON-EMPTY grants map
   (`artifacts/api-server/src/test/inputPlanItemPrivacy.test.ts:180#unread access fails closed EVEN WITH a non-empty grants map`):
   red before the line, green after, and red again with the line removed. This line is NOT in lane C's
   predicate, which the seam otherwise copies. When the seam binds to C's helpers, C's predicate or the
   binding must keep it.
3. **A failed `feature_flags` read fails closed.** Each case has the flag row ON, so only the failed read
   stops it:
   - the outcome grant answers 404 (`artifacts/api-server/src/test/inputOutcomeLearning.test.ts:816#a grant is refused (404) and nothing is written — the flag row says ON`);
   - no memory starters (`artifacts/api-server/src/test/inputMemoryContext.test.ts:435#no memory starters, and neither the opt-in nor the memories are read`);
   - Inspect reads no memory (`artifacts/api-server/src/test/inputMemoryContext.test.ts:444#Inspect reads NO memory and says the feature is not available`);
   - the memory grant answers 404 (`artifacts/api-server/src/test/inputMemoryContext.test.ts:452#a grant is refused (404) and nothing is written`).

   With `isFlagEnabled` made fail-open, the outcome grant case and all three memory cases go red. The file
   was then restored byte for byte. The hinted serve still ranks acceptance-only
   (`artifacts/api-server/src/test/inputOutcomeLearning.test.ts:823#a hinted serve ranks acceptance-only`),
   and that case is NOT red under the fail-open mutant, by construction. The serve never reads the flag from
   TypeScript: the check is inside `input_outcome_memory`, the one round trip. The test therefore asserts
   that no TypeScript flag read happens on the serve path, so a read added there later is caught.
4. **A foreign body `userId` on `/suggest`.** The outcome RPC receives the session's user, and the rank is
   the session user's (`artifacts/api-server/src/test/inputOutcomeLearning.test.ts:850#the serve and the outcome RPC use the SESSION's user, never the body's`).
   Scoping the serve by the body's id (M14) turns it red.

### 39.4 Two of §38's sentences, restated

* **§38.2 finding 6, "Inspect shows exactly what is used".** Inspect shows a superset of what the starters
  use, in the same order. Inspect returns up to twenty facts
  (`artifacts/api-server/src/lib/inputAssistance/memoryContext.ts:256#facts: read.facts.slice(0, MEMORY_FACT_SCAN)`).
  The starters take the first two of the same list
  (`artifacts/api-server/src/lib/inputAssistance/memoryContext.ts:183#return facts.slice(0, Math.max(0, max))`).
  The test asserts exactly that prefix
  (`artifacts/api-server/src/test/inputMemoryContext.test.ts:325#Inspect and the starters are ONE set`).
  Both lists are the person's own facts, so this is a wording correction, not a privacy one.
* **§38.3 G359, "ratcheted at thirteen".** The ceiling is the test's own constant
  (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:97#const ENGINE_CEILING = 13;`),
  and raising it to fourteen leaves the detector green (the verifier's M10). It is pinned by review and by
  this census's freshness: the detector is a watched file, so changing the constant ages this census. G359
  stays `C` on the detector's other rules.

### 39.5 Headline

No row moves. The headline is §38.4's, unchanged: of 373 rows, 297 BUILT-AND-CORRECT, 52 BUILT-BUT-WRONG,
20 NOT-BUILT, 4 CANNOT-VERIFY.

### 39.6 What would turn this red

* Any shape §38.5 names, scheme-less userinfo, port or IPv4 host included, in `raw`, in a query, or in a
  reason.
* A `mailto:`, `data:` or `javascript:` string read as a link; a time, ratio, terminal or price read as one.
* An `unread` plan-item access admitting another member's private item, whatever its grants.
* A fail-open flag read on an outcome-learning or memory-context gate, or a TypeScript flag read on the
  hinted serve.
* A serve scoped by anything other than the session's user.

## §40 — 2026-10-06 (mission lane R): the open Input Intelligence rows re-triaged from `main` after lane D closed; NO ROW MOVES

Lane R took over this surface after #630 merged. It re-read every non-`C` row at `ca49bbd286` against the code on
`main` (ledger in the mission scratchpad, `lane-r/triage.psv`, not in this repository). It changed no counted
file of this census, ran nothing against any database, and read or flipped no flag.

### 40.1 What the 76 open rows need

| need | rows |
| --- | --- |
| an observation on a running deployment, a device or handset run, an on-device recognizer, or the production apply of 3780–3783 with its flags and disclosure approval | 26 |
| another owner's surface (Discovery hours, verification and the search endpoint's missing relationship filter for G98/G116: lane C; Rent-a-Buddy eligibility: lane B; Telegraph composer: lane C) | 14 |
| an owner decision (G141: does `caption` cover postcards and Memories) | 1 |
| intended by OD-INPUT-6 (no paid typeahead provider in the initial release) | 4 |
| a new migration (G229's query-completion storage) | 1 |
| code this lane can build (G306's live-DB suite included, §40.2b) | 30 |

### 40.2 One class corrected

G212 was ledgered as an open owner decision. OD-INPUT-7 already decides it: local results show at once while
slower ones load. What reverted the earlier build was engineering — impressions counted twice, and a local
entity row that could be tapped before it was bound. It is ledgered as code.

### 40.2b Two more corrections (lane R wave-1 verification, F8)

- **G306 is code, not environment.** Its own red-criterion asks for a live-DB suite that emits a §44 event through the
  installed sink and reads the row back, plus the table existing in production. The second clause is met. The first
  is a CI live-DB-tier test, the same kind of need ledgered as code for census-layover L236/L295, so G306 is
  ledgered as code (CI tier), not as an environment blocker.
- **G75's evidence is stale.** It reads that `input_selection_history` and the `input_record_selection` RPC were ABSENT
  from production on 2026-09-21. The 2026-09-22 capture holds both
  (`artifacts/api-server/src/lib/capability/snapshots/20260922-production-schema.json:6295#input_selection_history`,
  `artifacts/api-server/src/lib/capability/snapshots/20260922-production-schema.json:6395#input_record_selection`), and
  `2258_input_selection_history` is in `production-applied-migrations.json`. G85's cell already says so. G75 stays
  `W` for the reason its own ledger entry gives: no recorded selection has been read back on a running deployment.

- NOT-GRADED: artifacts/api-server/src/lib/capability/snapshots/20260922-production-schema.json — §40.2b cites the production capture only to correct G75's stale evidence; the capture is the capability record's artifact, and G75's verdict rests on its own ledger entry, not on this file.

### 40.3 Headline

No row moves. The headline is §38.4's, unchanged: of 373 rows, 297 BUILT-AND-CORRECT, 52 BUILT-BUT-WRONG,
20 NOT-BUILT, 4 CANNOT-VERIFY.

## §41 — 2026-10-07 (mission lane R, wave 2): the empty place field gets its nearby, recent and Trip places, and global search its around-you-now and current Trip; TWO ROWS MOVE

Branch `claude/residual-wave2-20261006`. `head_commit` is **NOT** re-declared. Nothing was run against any database and no flag was touched.

### §41.1 What was built

`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:166#export async function buildNearbyPlaceSuggestions(` and its siblings add four zero-character sources:
- **nearby** canonical places, around the position the request carries;
- the viewer's **recent** places (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:253#export async function buildRecentPlaceSuggestions(`);
- the places on the viewer's live **Trips** (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:336#export async function buildTripPlaceSuggestions(`);
- the **current Trip** itself (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:393#export async function buildCurrentTripSuggestion(`).

The geo branch calls the first three (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:392#for (const [build, lane] of [[buildRecentPlaceSuggestions, 'recent_places'], [buildTripPlaceSuggestions, 'trip_places']] as const) {`). The non-geo branch calls the current Trip and nearby (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:446#const currentTrip = await buildCurrentTripSuggestion(sc, {`).

The rules every source keeps:
- **Policy gate.** Each source is gated on the field's own entity and suggestion types. The personal sources (recent places, Trip places, the current Trip) are also gated on `allowPersonalization`, so the Hidden Gem location field gets nearby places only.
- **Live places only.** Only `status = 'active'` canonical `discovery_places` rows are served, through the block funnel; an unreadable block list serves nothing.
- **Nothing fabricated.** No row is built from a stored snapshot or a plan item alone.
- **No position on the wire.** No coordinate or distance is projected.
- **Trips the viewer is on.** Trip rows come only from Trips the viewer owns or is an accepted member of, never from a client-supplied id. Another member's private plan item is never shown (OD-TRIP-3).

### §41.2 Evidence

`artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:213#offers a canonical place NEAR the request's position, and not one 20 km away`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:226#offers the viewer's RECENT place, resolved to the live canonical place`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:234#offers the place on the viewer's own Trip, and NOT another member's private plan item`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:271#offers the nearby canonical place`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:276#does NOT offer recent or Trip places`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:284#offers the canonical place around the request's position`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:289#offers the viewer's CURRENT Trip as an entity`, with block, unreadable-block, policy, invite-only, other-Trip and upcoming-Trip controls. The suite's fake refuses a non-UUID id the way Postgres does (22P02), so the recent-place id check is held.

Mutants: Z1, Z3–Z10 are killed, and the bbox-plus-radius double mutant is killed. Each half of that double alone is equivalent, because the other half bounds the read. Every other input-assistance suite stays green.

**Reachability.** Every table read is in production (`discovery_places`, `user_recent_places`, `trip_members`, `trips`, `trip_plan_items`, `blocks`). The place picker folds the device's nearby coordinates into its session context, and global search passes `lat`/`lng`, so the nearby arm fires wherever the device has a position.

### §41.3 Rows read, NOT moved

- **G90** stays `W`. The Hidden Gem location field now has its current area and nearby canonical places at zero characters, but a map point and the add-new flow are still offered only after a failed match. It keeps `minChars: 2` because its zero state already runs through the geo branch (`zeroStateAssistance` is true), as the place picker's does.
- **G46** stays `N`. Which contexts carry a `structured_value` is a design decision, and it changes ranking and the client mirror. No producer is guessed.
- **G158** stays `N`. Event links in a paste are not classified this wave.
- **G229** stays `N`. Its one blocker is the `/select` contract, which needs an entity.

### §41.4 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| G86 | W | C | All four place-level sources the row names now serve the place picker at zero characters: saved (G228), nearby, recent and Trip places (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:166#export async function buildNearbyPlaceSuggestions(`, wired at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:392#for (const [build, lane] of [[buildRecentPlaceSuggestions, 'recent_places'], [buildTripPlaceSuggestions, 'trip_places']] as const) {`), each through the policy gate and the block funnel; `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:213#offers a canonical place NEAR the request's position`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:226#offers the viewer's RECENT place`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:234#offers the place on the viewer's own Trip`. |
| G89 | W | C | All four arms fire for `global_search`: recent searches, saved, and now around-you-now and the current Trip (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:446#const currentTrip = await buildCurrentTripSuggestion(sc, {`); `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:284#offers the canonical place around the request's position`, `artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:289#offers the viewer's CURRENT Trip as an entity`. |

### §41.5 Headline

| bucket | was (§40.3) | now |
| --- | --- | --- |
| BUILT-AND-CORRECT | 297 | 299 |
| BUILT-BUT-WRONG | 52 | 50 |
| NOT-BUILT | 20 | 20 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **299 BUILT-AND-CORRECT, 50 BUILT-BUT-WRONG, 20 NOT-BUILT, 4 CANNOT-VERIFY**.

### §41.x The independent verification of this section (`3fe21ec19`), F3: the nearby rows take the §24 protected-zone pass

`buildNearbyPlaceSuggestions` ranked places by distance and never asked the §24 pass that `GET /discovery/search` runs. The ranked rows now go through the same flag read, zone load and `applySearchProtection` (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:201#const protectedRanked = await nearbyAfterProtection(db, ranked, () => opts.onUnreadable?.('nearby_places'));`), so a place inside a suppress zone is not offered.

One difference is deliberate. With the flag on and the policy unreadable, search keeps a row and withholds its position. A nearby row's whole claim is its position, so it is dropped instead (`artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:330#F3 (wave-2 verification)`).

This was latent: the flag is FALSE and production has no zones. G86, G89 and G90 keep their verdicts.

### §41.y The second verification of this section (`517e2f3e98`), F4: a coarsened row is not "nearby" either

§41.x let a row the pass COARSENED through, ranked by its true distance. Search snaps such a row to the zone's anchor, but the nearby list still decided inclusion inside the radius, and the order, from the true point; a viewer who moves and asks again could trilaterate a place the Map and search only ever show at the anchor. Only a row the pass returned untouched is offered now (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:243#x.metadata?.coordsPrecision !== 'approximate'`): a `medical_facility` circle (default COARSEN) over the near place leaves only the other one (`artifacts/api-server/src/test/inputAssistanceZeroStatePlaces.test.ts:352#a place inside a COARSEN zone is not offered as nearby`). Mutants (approximate kept; the pass bypassed) are killed. Still latent: the flag is FALSE and production has no zones. G86, G89 and G90 keep their verdicts.

## §42 — 2026-10-07 (mission 4, lane D2): a recents copy the account-change erase never reached, the offline accept that stayed a string, and §15's PrivacyRisk; THREE ROWS MOVE

Written by lane D2 from branch `claude/mission4-d2-input-20261007`, cut from `main` at `116ca4541f`. Numbered §42
because lane R's open branches already use §40 (PR #637) and §41 (`claude/residual-wave2-20261006`); this
section neither reads nor changes their rows (G86, G89, G90, G46, G158, G229) or their files (`gateway.ts`,
`zeroStatePlaces.ts`). **All code evidence is CONTROLLED** — node:test over the real stores, jest over the real
`SmartInput`, and the real router over a fake Supabase client. **No database was read or written, no flag was
read or flipped, and no migration was added.** `head_commit` is NOT re-declared; the five new counted files are
named in CENSUS_STALENESS_ACKNOWLEDGED.json under this census.

### 42.1 G261 — a second copy of the person's picks that the privacy control did not know about

`services/suggestionHistory.ts` kept its own in-memory `Map`, written by `recordLocalSelection` on every explicit
accept (§37.3 found the write; nothing read it). The account-change erase clears `localZeroState`'s store and the
device blob, and never reached this `Map`. So after a sign-out or an account switch, the previous person's
canonical ids and labels stayed in process memory behind the exported `getRecentSelections`. A per-field clear
also dropped only the process copy, so a cold start hydrated the field straight back.

The module now has no store of its own. Its reader is a view over the one device-local store, behind the same
live-policy gate as the zero-state
(`travel-buddy-standalone/src/platform/input-assistance/services/suggestionHistory.ts:61#export function getRecentSelections(`,
fail-closed at `travel-buddy-standalone/src/platform/input-assistance/services/suggestionHistory.ts:65#if (!policy) return [];`).
The full erase is the account-change erase
(`travel-buddy-standalone/src/platform/input-assistance/services/suggestionHistory.ts:80#else clearLocalRecents();`),
and a per-field erase now persists
(`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:232#export function forgetLocalRecents(context: InputContext): void {`).
`recordSelection` is removed: it took no policy, so it could not apply the write gate.

Proof, driving the real `applyAccountChange`:
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestionHistory.test.ts:112#PRIVACY: an ACCOUNT CHANGE leaves no history behind`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestionHistory.test.ts:94#intended: history read after a COLD START comes off the device`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestionHistory.test.ts:154#PRIVACY: a per-field clear survives a restart`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestionHistory.test.ts:148#fail-closed: no policy reads nothing`.

Mutants killed:
- a reinstated second `Map` fed by a forward (the account-change test goes red);
- a public default for a null policy;
- `forgetLocalRecents` without its persist.

`localZeroState.test.ts`'s record-side guard used to be observed through the second buffer. It is now observed on
the device write, and its mutant is still killed.

### 42.2 G260 — an offline accept of a shipped-dictionary name stayed a bare string

`services/entityResolution.ts` passed through a row the server had already resolved, and returned `null` for
everything else. A shipped-dictionary row (`entityType`, `source: 'local'`, no `entityId`, no action) therefore
reached the screen and both selection memories unbound. That held even when the person had accepted the
canonical entity of that exact name in that field before. G199 keeps those accepts device-local, so on a cold
start offline they are exactly what the dictionary row could bind to.

The null branch now resolves against the field's retained canonical rows, read through the live-policy gate
(`travel-buddy-standalone/src/platform/input-assistance/services/entityResolution.ts:103#export function resolveLocally(`,
`travel-buddy-standalone/src/platform/input-assistance/services/entityResolution.ts:120#const retained = localZeroState(`).
It refuses rather than guesses:
- a different entity class (`travel-buddy-standalone/src/platform/input-assistance/services/entityResolution.ts:124#if (suggestion.entityType && r.entityType !== suggestion.entityType) continue;`);
- TWO OR MORE distinct canonical entities with the same folded name. §19 makes that the person's choice, never an
  auto-pick (`travel-buddy-standalone/src/platform/input-assistance/services/entityResolution.ts:129#if (matches.size !== 1) return null;`);
- no policy, a non-retainable class, or no match.

It now has a production caller. `SmartInput` binds the tapped row before the caller,
`recordSuggestionSelection` and `recordLocalSelection` see it
(`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:352#const s = bindLocally(picked, policy);`).

Proof:
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/entityResolution.test.ts:136#AMBIGUITY: two distinct canonical entities with the same name resolve to NEITHER`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/entityResolution.test.ts:168#PRIVACY: a field whose class forbids retention`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/entityResolution.test.ts:103#intended: an unresolved name binds to the ONE canonical entity accepted in this field`;
- through the real component, `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/localBinding.component.test.tsx:119#G260: tapping an unresolved name binds it`
  and `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/localBinding.component.test.tsx:141#G260: with TWO accepted cities of that name the tap stays unresolved`.

Mutants killed:
- take-first on ambiguity;
- no class check;
- a public default for a null policy;
- a forced public read of the store;
- half a coordinate pair accepted into the §17 prefill;
- `SmartInput` not calling `bindLocally`.

What it deliberately does NOT do: resolve free text against the server. `POST /api/locations/resolve` is a
find-or-create, and an input field that created canonical rows out of typed text would be the §2 fabrication
this layer refuses.

### 42.3 G103 — §15's PrivacyRisk had no producer

Privacy was binary. The gate excludes a row, and an admitted row ranked exactly like a public one. §20 says to
"remove or demote" private people and "protected or sensitive locations whose exact position cannot be
surfaced". The term is now computed from vocabulary the search path already emits
(`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:514#export function privacyRisk(`):
- a person row is clear only on an explicit `isPrivate: false`. A locked preview, or no privacy state at all,
  carries risk (`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:521#return r.privacyState?.isPrivate === false ? 0 : 1;`);
- a Hidden Gem is clear only when its position may be surfaced approximately
  (`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:524#return r.metadata?.coordsPrecision === 'approximate' ? 0 : 1;`);
- every other row carries no risk and is byte-identical.

It is applied among the penalties
(`artifacts/api-server/src/lib/inputAssistance/projection.ts:125#), privacyRisk(r)),`). Its size,
`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:504#export const PRIVACY_RISK_DEMOTION = 0.004;` *(restated 2026-10-07 by §42.11: was 0.1, which a boosted prefix row could cross — verifier F2)*,
is below the smallest gap between match tiers (0.14). So it reorders only WITHIN a tier: someone who types a
private friend's exact name still finds them first.

Proof:
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:985#a private person ranks below a public one on the same tier`;
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:999#never across a match tier`;
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:965#an unknown answer about a person is the restrictive one`;
- end to end through `POST /input-assistance/suggest`, `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1022#a gem whose position may not be surfaced is demoted below a placeable one`.
  The protected gem is seeded first, the placeable one leads, and both are returned.

Mutants killed:
- the wrapper dropped;
- fail-open on an unknown person;
- fail-open on an unknown gem precision;
- a demotion of 0.2, which crosses a tier.

The 45 related server files pass, 977 tests in all, including `searchPlatformGolden`.

### 42.4 Row moves

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G261 | W | **C** | The in-memory store this cell named is gone. `suggestionHistory` reads the device-local, account-erased store through the live-policy gate (`travel-buddy-standalone/src/platform/input-assistance/services/suggestionHistory.ts:61#export function getRecentSelections(`). Proven by `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestionHistory.test.ts:112#PRIVACY: an ACCOUNT CHANGE leaves no history behind` (42.1). Like G253–G256 it has no app reader of its own, which is not what this cell was about. |
| G260 | W | **C** | The null branch resolves an unresolved row against the field's retained canonical rows and refuses on ambiguity (`travel-buddy-standalone/src/platform/input-assistance/services/entityResolution.ts:129#if (matches.size !== 1) return null;`). It is reached by every accept (`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:352#const s = bindLocally(picked, policy);`), proven through the real component (42.2). |
| G103 | N | **C** | A PrivacyRisk weight exists and demotes within a tier (`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:514#export function privacyRisk(`, applied at `artifacts/api-server/src/lib/inputAssistance/projection.ts:125#), privacyRisk(r)),`). Proven end to end (`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1022#a gem whose position may not be surfaced is demoted below a placeable one`, 42.3). |

### 42.5 Rows read, NOT moved

* **G104 (`W`, stays).** The design question is still open. A stale live claim is removed upstream, and the
  only stale-but-visible rows are events that have started or completed inside the default two-hour window,
  or past events inside a window the user asked for. Demoting the second set would fight an explicit time
  intent that TemporalFit already ranks. Which events count as stale is a product rule, not engineering.
  Proposed in the lane report; not built.
* **G212 (`W`, stays), narrowed by G260.** One of its two conditions was "a pre-serve local row that binds
  to a canonical id or cannot be taken". A shipped-dictionary row taken OFFLINE now binds when the field
  holds exactly one matching canonical accept. The pre-serve ONLINE tier and its impression-counting rule
  are still unbuilt.

### 42.6 Headline

From the last headline on `main` (§38.4, restated unchanged by §39.5): three up, none down.

| bucket | was | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 297 | 300 |
| BUILT-BUT-WRONG | 52 | 50 |
| NOT-BUILT | 20 | 19 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **300 BUILT-AND-CORRECT, 50 BUILT-BUT-WRONG, 19 NOT-BUILT, 4 CANNOT-VERIFY**. Lane R's §41 moves
G86 and G89 on its own branch. Whoever merges both should restate the headline from the rows: 302 / 48 / 19 / 4
if both land.

### 42.7 What would turn this red

* Any copy of a person's explicit picks on the device that the account-change erase does not reach. That
  includes process memory, a per-field clear that a restart undoes, and a reader that answers without a policy.
* An unresolved row bound when two distinct canonical entities share its name. Also red: one bound across
  entity classes, one bound out of a field whose privacy class forbids retention, or one bound to an identity
  no server projected.
* A private or unreadable person row, or a gem whose position may not be surfaced, ranked level with a public
  row of its tier. Also red: a PrivacyRisk demotion large enough to move a row across a match tier.

### 42.8 Lead rulings 2026-10-07, and G104 built on the fourth

The lead adopted all four of lane D2's proposed rulings on 2026-10-07. They are cited here as
**lead ruling 2026-10-07**.

| ruling | question | decision |
| --- | --- | --- |
| PR-D2-1 (G103) | What carries §15 PrivacyRisk, and by how much? | Only a row whose subject restricted its own exposure: a person row not explicitly `isPrivate: false`, or a Hidden Gem whose `coordsPrecision` is not `approximate`. A flat 0.10, below the smallest tier gap, so it reorders within a match tier only. Unknown fails closed. |
| PR-D2-2 (G260) | What may an unresolved local row bind to? | Only a canonical row the person already accepted in the same field, read through the live-policy gate, of the same entity class, on exactly one distinct match. Never the shipped dictionary, never a server find-or-create. The bound row keeps `source: 'local'`. |
| PR-D2-3 (G261) | May `suggestionHistory` keep a store of its own? | No. It is a read view over the device-local store, so an account change has one erase. A per-field clear persists. |
| PR-D2-4 (G104) | Which visible rows are stale? | An EVENT whose state is `completed`, or whose start has passed and that is not `started`. Applied only when the query parsed no time window with a bound. A within-tier demotion of at most 0.10. |

**G104 is built on PR-D2-4.**
- The term is `artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:575#export function staleness(`.
- It applies only with no time window: `artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:581#if (window && (window.startsAfter !== null || window.startsBefore !== null)) return 0;`.
- A started event is live: `artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:584#if (state === 'started') return 0;`.
- The size is within the ruling: `artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:570#export const STALENESS_DEMOTION = 0.004;` *(restated 2026-10-07 by §42.11: was 0.08 — verifier F2)*.
- It is applied among the penalties on the same line-neutral projector line: `artifacts/api-server/src/lib/inputAssistance/projection.ts:125#staleness(r, signals.temporalWindow ?? null, Date.now())`.

Every other row type is byte-identical. The related server files pass (57 files, 1,166 tests), including the
TemporalFit, Trip-window and feasibility suites, whose fixtures include past-dated events.

Proof:
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1127#a due-but-not-started event ranks below an upcoming one on the same tier`;
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1095#nothing is stale when the user asked about a time`;
- end to end through `POST /input-assistance/suggest`, `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1154#an event that was due an hour ago and never started is demoted below the upcoming one`,
  with its control `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1164#CONTROL: the same pair with the past event STARTED is level`.

Mutants killed:
- the wrapper dropped;
- the `started` exemption dropped;
- the time-window guard dropped;
- the `completed` branch dropped;
- a demotion of 0.15, which crosses a tier.

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G104 | W | **C** | A staleness PENALTY now exists for the stale rows that stay visible, by lead ruling 2026-10-07 (`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:575#export function staleness(`). Applied at `artifacts/api-server/src/lib/inputAssistance/projection.ts:125#staleness(r, signals.temporalWindow ?? null, Date.now())`. Proven end to end (`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1154#an event that was due an hour ago and never started is demoted below the upcoming one`). Stale live claims are still removed upstream, which this cell already called correct. |

### 42.9 Headline, restated after 42.8

| bucket | §42.6 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 300 | 301 |
| BUILT-BUT-WRONG | 50 | 49 |
| NOT-BUILT | 19 | 19 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **301 BUILT-AND-CORRECT, 49 BUILT-BUT-WRONG, 19 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41,
the rows give 303 / 47 / 19 / 4.

### 42.10 G224 and G212: the sufficiency contract is built, and no context is sanctioned, so NEITHER ROW MOVES

Both rows name the same missing contract. G224 asks for "a stated sufficiency rule the server can sanction".
G212 asks for "a server-sanctioned statement that a named field may answer from a static dictionary WITHOUT a
round trip". That contract now exists end to end.

**The authority.** The server sanctions a no-round-trip answer
(`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:491#export function sanctionLocalSufficiency(seed: {`):
- only for a `static_dictionary` field that is `public`;
- only when nothing viewer-scoped or live shapes it.

The rule is applied to the FINAL policy, after the parity raise, so a raised seed cannot keep a grant
(`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:515#entry.localSufficient = sanctionLocalSufficiency(entry);`).
It is served on every context.

**The client.** It honours a grant only on re-checking every condition
(`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:424#export function localAnswerSuffices(`).
It also requires a real dictionary hit
(`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:502#if (hits.length === 0) return [];` *(repointed 2026-10-07: §42.15 rewrote this path to reproduce the server's answer; a no-hit still asks the server)*).
The hook then answers with no request at all, so there is one answer and one impression
(`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:259#const sufficient = aiAssist === true ? [] : sufficientLocalRows(`).

**Proof**, in the exact shape G224 asked for:
- zero requests on a sanctioned hit: `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localSufficiency.component.test.tsx:110#G224: a SANCTIONED field answers a dictionary hit from the shipped list with ZERO requests`;
- a viewer-scoped field still asks, even when the server claims sufficiency: `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localSufficiency.component.test.tsx:134#G212: any OTHER field claiming sufficiency still asks` *(repointed 2026-10-07: under lead ruling PR-D2-5 the viewer-scoped language/interest fields ARE sufficient; every other field still asks — §42.15)*;
- an unsanctioned dictionary field keeps asking: `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localSufficiency.component.test.tsx:134#G212: any OTHER field claiming sufficiency still asks` *(repointed 2026-10-07, §42.15)*.

Each condition of both gates is killed by a mutant. The server's foot loop is an equivalent mutant today, because
nothing declares a grant.

**Why neither row moves.** The registry sanctions NO context today, so in production every keystroke still goes
out (`artifacts/api-server/src/test/inputPolicyEndpoint.test.ts:159#is served on every context as a boolean: true for language and interest, false everywhere else` *(repointed 2026-10-07: superseded by §42.15 — the two contexts are now sanctioned)*).
The registry's only `static_dictionary` contexts are:
- `language` and `interest`. Their server answer is a fixed list (`searchStatic`), but the §27 parity table raised
  their class to `viewer_scoped`
  (`artifacts/api-server/src/test/inputPolicyEndpoint.test.ts:166#is judged on the FINAL policy`). G224's own
  criterion says a viewer-scoped field still asks.
- `country_picker`. It is public, but its server answer reads traveller presence and carries canonical ids that
  the shipped list does not.

Sanctioning a context is a ruling, not engineering. It is lane D2's **PR-D2-5**: may a field whose VALUE is
viewer-scoped, but whose ANSWER is a fixed list, answer locally? Answering locally sends strictly less off the
device. Until that ruling, G224 and G212 stay `W`, with the contract built and inert by decision.

### 42.11 The independent verifier on `9ea81f906f`: six findings, all addressed; G199 repaired; G351 narrowed

The verifier ACCEPTED WITH REQUIRED FIXES. This subsection is append-only: where an earlier §42 sentence is wrong,
it is restated here.

**F1 (confirmed). G260 bound rows that are not entity candidates.** `resolveLocally` keyed on the row's text for
ANY tapped row. It also skipped the class check when the row named no class. So a tap on a served
`Search "Bangkok"` completion, a correction or an AI row was rewritten to `open_entity city-bkk`. Through
`WallHeader` → `resolveWallIntent`, that turned an explicit raw search into a city filter, and
`emitRawSearchSubmitted` was skipped. **§42.4's `C` for G260 rested on a defect from `9ea81f906f` until this fix.**

Fixed: only an `entity` or `recent` row that names an entity class may be bound
(`travel-buddy-standalone/src/platform/input-assistance/services/entityResolution.ts:114#if (!BINDABLE_TYPES.has(suggestion.type) || !suggestion.entityType) return null;`).

Proof:
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/entityResolution.test.ts:212#a Search… COMPLETION is never bound`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/entityResolution.test.ts:249#a row with NO entity class is never bound`;
- through the real component, `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/localBinding.component.test.tsx:158#G260 (verifier F1): a served`. The action stays `submit_search` and the raw-search event is counted once.

The guard mutant is killed in both suites. **G260 is `C` on this tree.**

**F2 (confirmed). "Within a tier" did not hold against BOOSTED rows.** A public prefix row lifted by trust or
TripFit reaches 0.90. That is above a private exact row at 0.99 − 0.10 = 0.89. The highest any non-exact row can
reach is 0.985 (the personalization and live `BOOST_CEILING`). So both demotions are now **0.004**, below the 0.005
headroom:
- PrivacyRisk: §42.3's citation is repointed with a note;
- Staleness: §42.8's is repointed likewise.

The lead's rulings PR-D2-1 and PR-D2-4 are restated to that size. The rulings set "within a tier" as the
requirement and capped the size at 0.10; 0.004 meets both.

A test derives the headroom from the ceilings and from the projector's exact band, so moving either side turns it
red. The personalization ceiling is exported, line-neutrally. The live ceiling is read from `liveSuggestions.ts`'s
source, because that file is counted by three censuses and stays untouched (`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1178#the demotion is smaller than the headroom`).
A second test checks the case the verifier built
(`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1196#a private EXACT match still leads an OFFICIAL or TRIP-FIT public PREFIX match`).
§42.3's sentence "below the smallest gap between match tiers (0.14)" is withdrawn; this paragraph replaces it.

**F3. PrivacyRisk now reaches the @mention projector.**
- Code: `artifacts/api-server/src/lib/inputAssistance/socialIdentity.ts:337#confidence: applyPrivacyRisk(0.85, privacyRisk(r)),`.
- Proven end to end: `artifacts/api-server/src/test/inputAssistanceSocialIdentity.test.ts:280#G103 (verifier F3): a locked-preview person trails a public one`.
- Outside the term: the `telegraph_recipient` takeover. Its pool is eligibility-scoped (who the viewer may
  message), not a §15 ranking.

**F4. §42.4's "it is reached by every accept" is false, and is restated.** It is reached by every accept made
through `SmartInput`. Three accept paths record selections without it:
- `travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:370#recordSuggestionSelection(originating, { policy: assistPolicy, query });`;
- `travel-buddy-standalone/src/hooks/useGlobalSearchSuggestions.ts:198#recordSuggestionSelection(suggestion, { policy: gateway.policy, query });`;
- `travel-buddy-standalone/src/hooks/useTelegraphRecipients.ts:107#recordSuggestionSelection(suggestion, { policy: gateway.policy, query });`.

None of them consults `offlineLocalRows` or `localZeroState`, so none can be handed an unresolved dictionary row
today. If one starts serving local rows, it must call `bindLocally` too.

**F5.** The `SmartInput` bind comment is cut to a pointer. The other single-line edits stay where splitting them
would shift cited lines.

**F6 (G199). A cold start of the same person erased their own device recents.** `PolicyStore` does not persist
its active account, so every launch's first sign-in read as `null → A` and fired the erase. Either the person's
recents were wiped, or the blob was removed while being read, depending on which of the account and the device
read arrived first.

The device blob now names its owner. The erase is decided by owner
(`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:247#export function bindLocalRecentsAccount(userId: string | null): void {`):
- it defers while the read is in flight (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:262#if (boundAccount === undefined && hydrating) {`);
- the installer's port routes through it (`travel-buddy-standalone/src/platform/input-assistance/services/policySync.ts:120#if (recents?.bindAccount) recents.bindAccount(userId);`).

Proof, in all three interleavings:
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localRecentsAccount.test.ts:130#same person, cold start, the account lands WHILE the device read is in flight`;
- `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localRecentsAccount.test.ts:158#PRIVACY: another account’s blob is never restored`.

A legacy blob with no owner is erased once, which fails closed. **G199 stays `C`, now true for the app as
mounted.**

**G351 (`W`, stays; narrowed).** The layer animates two things, the disambiguation and paste-review sheets. Both
now honour the OS reduce-motion setting:
- the hook: `travel-buddy-standalone/src/platform/input-assistance/components/reducedMotion.ts:22#export function usePrefersReducedMotion(): boolean {`;
- the disambiguation sheet: `travel-buddy-standalone/src/platform/input-assistance/components/DisambiguationSheet.tsx:57#animationType={reduceMotion ? 'none' : 'slide'}`;
- the paste-review sheet: `travel-buddy-standalone/src/platform/input-assistance/paste/PasteReviewSheet.tsx:149#animationType={reduceMotion ? 'none' : 'slide'}`.

Proof: `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/reducedMotion.component.test.tsx:71#G351: reduce motion ON`.
A source detector fails on any further animation or unguarded `animationType`; it found the paste sheet on its
first run (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/reducedMotion.component.test.tsx:100#G351 detector`).

All five §49 dimensions now have an implementation and a controlled test:
- keyboard;
- screen reader;
- focus (G326);
- dynamic type (`overlayFit`);
- reduced motion.

The row stays `W` for the reason §38 gave G326: the device certification ledger has not been run on iOS and
Android.

- NOT-GRADED: artifacts/api-server/src/test/inputAssistanceSocialIdentity.test.ts — cited by §42.11 F3 as the proof that the @mention projector applies PrivacyRisk. G103's verdict rests on `rankingSignals.ts`, `projection.ts` and `inputAssistanceRankingSignals.test.ts`, all watched; the social-identity suite is graded by its own rows (§26).

### 42.12 Headline, restated after 42.11

No bucket changes. G260 stays `C` on the fixed tree, and G199 stays `C`. Of 373 rows: **301 BUILT-AND-CORRECT,
49 BUILT-BUT-WRONG, 19 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the rows give 303 / 47 / 19 / 4.

### 42.13 G176: distance where permitted, built on the lead's precision ruling

**The precision ruling (lead, 2026-10-07):**
- coarse distance only;
- rounded to the same buckets the app already uses for approximate distance;
- none when precision is unknown.

**The buckets.** They are the client's `mapTelemetry.distanceBucket`. The server holds a copy, pinned to it by a
parity sweep every 50 m from 0 to 80 km
(`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1257#uses exactly the app's approximate-distance buckets`).

**What is banded** (`artifacts/api-server/src/lib/inputAssistance/distanceBand.ts:55#export function rowDistanceBand(`):
- places and events only (`artifacts/api-server/src/lib/inputAssistance/distanceBand.ts:45#const BANDED_RESULT_TYPES: ReadonlySet<string> = new Set(['places', 'events']);`);
- measured from the position the row already carries for this viewer.

**What is never banded:**
- a hidden gem. A distance from the viewer would constrain it to a ring;
- a person;
- a withheld event venue;
- a request with no position;
- any row the protection pass coarsened or withheld. That is precision unknown, so it gets none
  (`artifacts/api-server/src/lib/inputAssistance/distanceBand.ts:63#if (m.coordsPrecision !== undefined) return null;`).

Only the band reaches the wire, never a number or a coordinate.

**Where it is set.** The projector sets it
(`artifacts/api-server/src/lib/inputAssistance/projection.ts:160#const band = rowDistanceBand(r, signals.origin);`).
The suggest route opts in with the request's position
(`artifacts/api-server/src/routes/inputAssistance.ts:302#distanceOrigin: lat != null && lng != null ? { lat, lng } : null,`).

`generateSuggestions` called alone emits no band. `searchPlatformGolden` pins that function as a
behaviour-identity baseline (census-discovery §70), and this lane may not re-record a baseline.

**The client.** It renders a known band and refuses an unknown one
(`travel-buddy-standalone/src/platform/input-assistance/components/suggestionBadges.ts:62#export function distanceBandLabel(band: unknown): string | null {`).
The row shows and announces it.

**Proof:**
- end to end through `POST /input-assistance/suggest`:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1305#the request's own position yields a coarse band on a place row; a gem in the same answer gets none`
  and `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1339#place_picker: a nearby place carries its coarse band`;
- the refusals: `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1281#never a hidden gem, never a person` and
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1291#a row the protection pass coarsened or withheld carries no band`;
- the real row: `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/distanceBand.component.test.tsx:24#G176: a permitted band is shown on the location line and announced`.

Thirteen mutants are killed, across the wiring, the refusals, the thresholds and the render.

**`gateway.ts` was touched.** It is lane R's wave-2 file, edited here on two existing lines and two parameter
lists, all line-neutral, away from R's hunks (`:81`, `:365`, `:405`). The merge owner should expect a clean
three-way merge there.

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G176 | N | **C** | A coarse band on `InputSuggestion`, under the lead's precision ruling. It is computed only for places and events from a position the viewer already has, and never for a gem, a person, a protected position, or with no viewer position (`artifacts/api-server/src/lib/inputAssistance/distanceBand.ts:55#export function rowDistanceBand(`). Rendered and announced. Proven end to end (`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1305#the request's own position yields a coarse band on a place row`). |

### 42.14 Headline, restated after 42.13

| bucket | §42.9 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 301 | 302 |
| BUILT-BUT-WRONG | 49 | 49 |
| NOT-BUILT | 19 | 18 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **302 BUILT-AND-CORRECT, 49 BUILT-BUT-WRONG, 18 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 304 / 47 / 18 / 4.

### 42.15 G224 and G212 on lead ruling PR-D2-5: built and guarded, but no screen mounts the two fields — NEITHER ROW MOVES

**The ruling (lead, 2026-10-07, adopted with conditions).** `language` and `interest` may answer from the shipped
list with no request ONLY while that list is byte-for-byte what the server returns, for every viewer. The privacy
check admits exactly these two fields on this path and nothing else.

**Server.** The registry declares the grant on both
(`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:367#offlinePolicy: 'static_dictionary', localSufficient: true,`).
The sanction admits them by an explicit allowlist, not by class
(`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:489#export const LOCALLY_SUFFICIENT_CONTEXTS`,
applied at `artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:504#seed.context !== undefined && LOCALLY_SUFFICIENT_CONTEXTS.has(seed.context) &&`).

**Client.** It admits the same two
(`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:396#export const LOCALLY_SUFFICIENT_CONTEXTS`).
It answers through a narrow path that reproduces the server's algorithm for these two static lists, row for row
(`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:478#export function sufficientLocalRows(`).
It does NOT go through the offline fallback, whose privacy gate is unchanged and still refuses both.

It asks the server instead when it cannot be sure it would answer as the server does:
- the query has fewer than two characters;
- the query is anything but ASCII letters in single-spaced words;
- the query contains a word the server's alias table rewrites (`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:489#if (lq.split(' ').some((w) => SERVER_REWRITTEN_TOKENS.has(w))) return [];`);
- there is no hit.

**The conditions, as a test that fails when they stop holding.**
- The shipped lists equal the server's, in order (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:164#the shipped list IS the server's list`).
- Any local answer equals the real gateway's, row for row, over a sweep of every two-letter query and every
  prefix and three-letter substring of every label (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:169#the no-request answer is the gateway's, row for row`).
  All fields are compared except `source: 'local'` and the device's `policyVersion`.
- The server's answer does not vary by account, block list, position, city, time zone or Trip
  (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:182#the server's answer does not vary by viewer`).
- The client's rewritten-word copy equals the server's alias keys (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:217#the client refuses exactly the words the server rewrites`).
- Server and client admit exactly the two contexts (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:223#the authority sanctions exactly these two contexts`).

**Through the real hook.** A sanctioned hit sends zero requests; no hit still asks; any other field that claims
sufficiency still asks (`travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localSufficiency.component.test.tsx:110#G224: a SANCTIONED field answers a dictionary hit from the shipped list with ZERO requests`).

**Not covered by the test, stated.** The gateway's fail-closed block-list read returns nothing when the viewer's
block list cannot be read. That is an outage, not a viewer property; the local answer does not reproduce it.

**Why neither row moves.** No screen mounts a `language` or `interest` field: no registrar registers one and no
app file mounts one (G18's inventory). So no user can reach the path. Under the whole-path rule, a built,
sanctioned and parity-guarded path that nothing mounts is not complete.
- G224 stays `W`. Its remaining blocker is a mounted `language` or `interest` field.
- G212 stays `W` for the same reason. Its own red-criterion — "a server-sanctioned statement that a named field may
  answer from a static dictionary WITHOUT a round trip" — is otherwise met.
- G224's wording "a viewer-scoped field still issues one" is narrowed by the ruling. Every viewer-scoped field
  except these two still does.

### 42.16 G136: all four Hidden Gem actions now have producers

G136 names four actions: drop pin, use approximate area, confirm existing Gem, and add new Gem. §33.2 last
re-read it as two of four. One of its two missing halves landed later under G240 and was never written back here:

- **Add a new Gem.** On the no-match path, `hidden_gem_location` offers it
  (`artifacts/api-server/src/lib/inputAssistance/validationSuite.ts:360#Add a new ${create.noun}`).
  Proven by `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:540#hidden_gem_location offers 'Add a new Gem'`.
- **Use approximate area.** This was the remaining gap, and is now built
  (`artifacts/api-server/src/lib/inputAssistance/creation.ts:622#export function buildApproximateAreaRows(`).
  - It is one action row per unambiguous canonical city the field served, at most two.
  - Each row carries that city's binding under `kind: 'approximate_area'`: the city's public centre, never the Gem's
    position.
  - It is gated to Gem location fields, under a policy that permits action rows and names `hidden_gem`.
  - It is never offered over a disambiguation; that choice is the person's first (§19), per
    `artifacts/api-server/src/lib/inputAssistance/creation.ts:634#if (s.type !== 'entity' || s.entityType !== 'city' || !isCityBinding(s.structuredValue)) continue;`.
  - The gateway pushes it in the creation merge, on an existing line, away from lane R's hunks.
  - Proven by `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1011#hidden_gem_location offers 'Use approximate area' over the city it resolved`
    and `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1082#an ambiguous city is the person's choice first`.
  - Five mutants are killed, including the context gate. That gate is masked through the gateway by place_picker's
    policy, so it is also asked directly.
- **Drop pin** (`artifacts/api-server/src/lib/inputAssistance/validationSuite.ts:334#action: { type: 'drop_pin' },`)
  and **confirm existing** (the duplicate disambiguation rows) are unchanged.

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G136 | W | **C** | All four Gem actions have producers on the Gem location field: approximate area (`artifacts/api-server/src/lib/inputAssistance/creation.ts:622#export function buildApproximateAreaRows(`), add new Gem (`artifacts/api-server/src/lib/inputAssistance/validationSuite.ts:360#Add a new ${create.noun}`), drop pin and confirm existing (unchanged). Proven through the real gateway (`artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1011#hidden_gem_location offers 'Use approximate area' over the city it resolved`). |

Graded on the same footing as the two halves §33.2 counted: production of the action on the field. Whether a Gem
creation screen mounts `hidden_gem_location` is G18's question.

### 42.17 Headline, restated after 42.16

| bucket | §42.14 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 302 | 303 |
| BUILT-BUT-WRONG | 49 | 48 |
| NOT-BUILT | 18 | 18 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **303 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 18 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41
(G86, G89), the rows give 305 / 46 / 18 / 4.

### 42.18 The delta verifier on `6c21e5b3d0`: V1–V7, and wording made exact

The verifier ACCEPTED WITH REQUIRED FIXES and confirmed F1–F6 fixed. This subsection is append-only; where an earlier
§42 sentence is wrong or loose, it is restated here.

**V1 — merged.** `origin/main` 3f5ca6a60 (#637) is merged with `--no-ff`, not rebased. The census tail now holds lane
R's §40, then this §42. Against R's wave 2 (#644), whichever merges second resolves the shared acknowledgement arrays
and the §4-table repoints. This section stays appended at the tail.

**V2 (confirmed privacy) — G176's band was replayed through the recents.** A `distanceBand` was stored with an
accepted row and replayed by the zero-state, so "Under 500 m" could show next week in another city. That is
"distance where NOT permitted".

It is now stripped beside the live label at every door:
- on encode: `travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:149#const { freshness: _dropped, distanceBand: _band, ...rest } = row;`;
- on decode: `travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:233#export function stripPositionalClaims(`;
- on replay: `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:394#const replay = stripPositionalClaims(s);`.

Proof: `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroState.test.ts:234#G176 (verifier V2)`.
Each of the three strips is killed alone. **G176 stays `C` on this tree.** It rested on a defect from `6c21e5b3d0`
until this fix.

**V3 — G104's window exemption is pinned through the wiring.**
- Proof, end to end through `POST /input-assistance/suggest` with Date frozen: `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1367#'tonight': a completed event inside tonight's window is level with an upcoming one`.
  The same pair without time words demotes the finished event.
- The projector passing `null` for the window is now killed.

The sibling is restated, not changed. The map search page (`searchPage.ts#projectMapSearchRow`) projects with no
signals. On a time-windowed map query, a past event inside the window therefore carries the 0.004 stale demotion on
its wire `confidence`. That page does not sort by confidence and no map consumer reads it, so it moves no order.
§42.8's "applies only with no time window" is a statement about the suggest serve.

**V4 — G199 coverage.** The account-first order with a legacy ownerless blob is now a test:
`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localRecentsAccount.test.ts:218#PRIVACY (verifier V4): ACCOUNT FIRST, then a legacy ownerless blob`.

**V5 — the READ side is owner-aware.** Rows restored from the device before the app says who is signed in are served
to nobody, and once an account is bound only its rows are:
- `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:382#if (hydratedUnconfirmed) return [];`;
- `travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:383#if (boundAccount !== undefined && rowsOwner !== boundAccount) return [];`.

Proof: `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localRecentsAccount.test.ts:229#PRIVACY (verifier V5): rows restored before the app says who is signed in`.
§42.11's "decided by owner" now holds for the read too.

**V6 — already true on this tree.** `sanctionLocalSufficiency` is an explicit two-context allowlist (§42.15), so
`country_picker` can never qualify. The parity suite checks this over every known context.

**V7 — the PrivacyRisk/Staleness guarantee, stated exactly.**
- The guarantee is about the EXACT band only. A private or stale exact match (0.99 − 0.004) still leads every
  non-exact row, under every stacked boost (the highest non-exact score is 0.985).
- It is NOT a claim that the demotion never changes order between non-exact tiers. At the prefix tier it can decide
  a tie: a private PREFIX person at 0.846 versus a public CONTAINS-tier person lifted by the personalization cap to
  0.85. Without the demotion these tie at 0.85; with it, the public row leads.
- §42.3's and §42.7's "within a tier" / "across a match tier" wording is restated to this.

**§42.13 made exact.** On the suggest wire, a row's position is never projected: the projector strips `metadata`. So
the band is NEW wire information on that route. It is measured internally from the position the search row carries:
- for places, their public position;
- for events, only when `searchEvents`' `showVenue` lets this viewer see the venue;
- never for a coarsened or withheld position.

### 42.19 G134 on lead ruling PR-D2-6: Open Map built on an existing type; Save and Start directions left unproduced — the row stays `W`

**The ruling (lead, 2026-10-07).** Do NOT extend §43's eight action types in this release. Map a search action onto
an existing type where one carries the same meaning, with dispatchers in `app/search.tsx`. Where no existing type
fits, leave the action unproduced and keep the row `W` with the reason.

**The five actions:**
- **Add to Trip** and **Ask Compass**: already produced (`add_to_trip`, `open_compass`) and dispatched by
  `app/search.tsx`.
- **Open Map**: now built.
  - It is the existing `open_entity` ("open this entity") on an action row whose destination is the app's own map,
    focused on the entity (`artifacts/api-server/src/lib/inputAssistance/searchActions.ts:55#export function buildOpenOnMapRow(`).
  - At most one row per `global_search` serve, for the first place or event this viewer may place exactly
    (`artifacts/api-server/src/lib/inputAssistance/searchActions.ts:44#const MAPPABLE_RESULT_TYPES`).
  - Never offered for a gem, a person, a coarsened or withheld position, or an event whose venue is withheld.
  - The route names the entity, its title and `entry=search`, and never a coordinate (G187/G129 are structural).
  - The client lifts only an ACTION row of this shape. Entity rows also carry `open_entity` and stay in the grouped
    lane (`travel-buddy-standalone/src/platform/input-assistance/search/smartActions.ts:169#export function getOpenOnMapTarget(`).
  - `app/search.tsx` routes it (`travel-buddy-standalone/app/search.tsx:543#const onMap = getOpenOnMapTarget(suggestion);`).
  - Proof, end to end on both sides:
    `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1416#global_search offers ONE 'Open on map'`,
    `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1468#never a gem, person or protected position`,
    and through the real hook, bridge, lift and dispatcher,
    `travel-buddy-standalone/app/__tests__/search.openOnMapDispatch.component.test.tsx:284#lifts the row into the action lane and opens the map`.
  - Ten mutants are killed across both sides.
  - Limitation, stated: the map frames the entity when it is among the objects the map loads. An entity far from the
    map's opening view opens the map on its default framing. The row carries no position, by rule, to do better.
- **Save**: no existing type carries "save". `set_structured_value` mutates the field and `share_entity` shares.
  Not produced.
- **Start directions**: no existing type hands off to navigation. Not produced.

**G134 stays `W`.** Four of five actions are now dispatchable end to end. Save and Start directions are unproduced
by lead ruling PR-D2-6, and need either a §43 contract change or an owner ruling that allows one.

### 42.20 Review and verifier fixes on G134, G136, PR-D2-5 and G66; one grading rule; G136 back to `W`

**One grading rule (lead, 2026-10-07, verifier D3).** A row is `C` only when a user can reach the behaviour end to
end on a mounted surface. §42.15 already applied this to G224/G212; it now applies to every row of this section.

**G136 → `W`, restating §42.16.**
- `hidden_gem_location` is registered but mounted on no screen (the field inventory records it as "registered and
  unmounted").
- No client consumer reads `kind: 'approximate_area'`.
- So the approximate-area producer cannot be reached end to end. The producer itself stands, never over a
  disambiguation or an id-less binding, and at most two rows.
- §42.16's "Five mutants are killed" was wrong: it was four. With the two D2 cases added for this pass (an id-less
  city binding gets no row, and three cities give two rows:
  `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1055#verifier D2: a city row whose binding has NO canonical id`),
  the count is six.
- Remaining blocker: a mounted Gem location field and a consumer of the approximate area.

**G134, restating §42.19's count.** Three of five actions are dispatchable end to end on the search bar: Add to Trip,
Ask Compass and Open Map. §42.19's "four of five" was wrong. Save and Start directions are unproduced by lead
ruling PR-D2-6. G134 stays `W`.

**The Wall defect (review finding, G134).** The Wall's steer bar is also `global_search`. It declared no action-type
restriction and rendered action rows, so the new "Open on map" row, and the existing Add to Trip row, became a feed
filter. Three fixes:
- The server builds Open Map only for the search bar's field
  (`artifacts/api-server/src/lib/inputAssistance/searchActions.ts:62#if (!OPEN_MAP_FIELD_IDS.has(policy.fieldId)) return null;`).
- The Wall declares that it takes no action rows
  (`travel-buddy-standalone/src/platform/input-assistance/contexts/clientCapabilities.ts:146#export const WALL_STEER_CAPABILITIES`),
  so the existing negotiation withholds them. This uses a new optional `capabilities` prop on SmartInput; every other
  caller is unchanged.
- `resolveWallIntent` sets no intent for an action row
  (`travel-buddy-standalone/src/features/wall/services/wallSessionIntent.ts:74#if (suggestion.type === 'action') return { text: '' };`).

Proven through the Wall component and end to end on the server
(`travel-buddy-standalone/src/features/wall/components/__tests__/WallHeader.smartInput.component.test.tsx:127#G134 review`).
Every mutant is killed.

**Verifier D4.** `suggestionToPlace` still refuses action rows; §49 also withholds unsupported or precision-restricted rows
(`travel-buddy-standalone/src/platform/input-assistance/geographic/geoSuggestions.ts:92-93#if (!s || !['entity', 'recent', 'personalized', 'disambiguation'].includes(s.type)`).

**Verifier D1 (PR-D2-5), restating §42.15.**
- The no-request answer equals the server's only while the device asks for exactly the server's cap.
- Both sides slice substring hits to a limit derived from `maxSuggestions` before ranking. The hook's cap is the
  client's own default plus any field override.
- So the client answers only at the mirrored server cap
  (`travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:453#export const SERVER_STATIC_MAX = 8;`,
  enforced at `travel-buddy-standalone/src/platform/input-assistance/services/localDictionary.ts:491#if (policy.maxSuggestions !== SERVER_STATIC_MAX) return [];`)
  and asks the server at any other.
- The parity suite now builds the client policy through the hook's own path (`buildDefaultPolicy`, over a store
  holding what the server serves). It pins the mirror to both server caps and sweeps caps 3, 5 and 12
  (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:199#verifier D1`).
- §42.15's "row for row" is restated as: row for row at the server's cap. Any other cap asks.

**G66 built; stays `W` by the one rule.**
- Neighbourhoods are now their own id-space, read-only over `geo_zones` rows with `zone_type = 'neighborhood'`
  (`artifacts/api-server/src/lib/inputAssistance/neighborhoods.ts:70#export async function resolveNeighborhoodRows(`,
  filtered at `artifacts/api-server/src/lib/inputAssistance/neighborhoods.ts:84#.eq('zone_type', 'neighborhood')`).
- By the lead's notes, there is no `is_system` filter: admin-created zones are `is_system = false`, and the table is
  publicly readable.
- The binding is the zone id, name, city, country code and the timezone of the zone's centre, never the centre
  itself (G187).
- An unreadable read is noted in the serve's coverage, never "none".
- The gateway calls it for any field whose policy names `neighborhood`, on an existing line.
- Proof: `artifacts/api-server/src/test/inputAssistanceGeoCore.test.ts:661#neighborhood_picker returns the NEIGHBOURHOOD`. Five mutants are killed.
- Production holds no neighbourhood rows today. That is a data gap, not a code gap.
- `neighborhood_picker` is registered but unmounted, so G66 stays `W`.
- The provider-reconciliation clause of the row has no producer by OD-INPUT-6.

- NOT-GRADED: travel-buddy-standalone/src/features/wall/services/wallSessionIntent.ts — §42.20 cites it only to record the Wall-side half of the G134 review fix; it is census-wall's file, graded there, and no verdict of this census rests on it.

### 42.21 Headline, restated after 42.20

| bucket | §42.17 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 303 | 302 |
| BUILT-BUT-WRONG | 48 | 49 |
| NOT-BUILT | 18 | 18 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G136 | C | **W** | By the one grading rule: the producer stands (`artifacts/api-server/src/lib/inputAssistance/creation.ts:622#export function buildApproximateAreaRows(`), but `hidden_gem_location` is unmounted and no client consumer reads `approximate_area`. |

Of 373 rows: **302 BUILT-AND-CORRECT, 49 BUILT-BUT-WRONG, 18 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 304 / 47 / 18 / 4.

### 42.22 G159 on lead ruling PR-D2-7: flight and hotel text read, nothing else kept — `N → W`

**The ruling (lead, 2026-10-07).**
- A hotel confirmation yields exactly one item: the property name, or its labelled address.
- Every other line is dropped before lookup and never echoed: guest names, confirmation numbers, card digits.
- Flight text yields one unsupported item, with fixed copy and no query.
- Existing shape values are reused.

**Built.** A booking is read before the line splitter, so no other line of it can become an item
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:481#const booking = classifyTravelBooking(lines);`,
`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:844#export function classifyTravelBooking(`).
- It takes TWO independent signals to make a paste a booking. One line naming a hotel stays a place.
- Flight signals win over hotel ones.
- A booking with neither a name nor an address is one unsupported item. It fails closed and never guesses.
- The item's `raw` is the extracted value only, or fixed copy.
- Shape is the existing `single`.

Proof:
- `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:579#a hotel confirmation yields EXACTLY ONE item`;
- `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:605#flight text yields ONE unsupported item`;
- through the real route, only the property name reaches any read (every filter value recorded), the geocoder is
  never called, and the response carries no other line:
  `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:625#through the route: only the property name is looked up`.

Five mutants are killed.

**Why `W`, by the one grading rule.** The spec reads "flight/hotel text when the receiving field supports those
objects". The only mounted paste surface is the Trip stop editor
(`travel-buddy-standalone/src/components/trip/DestinationListEditor.tsx:378#<PasteReviewSheet`), whose
`trip_destination` field takes cities, not hotels or flights. There, a pasted hotel booking yields its one item and
an honest no-match, and flight text yields its fixed refusal. No mounted field supports a hotel or flight object
that the item could bind to.

The parse is complete and leaks nothing. It moves to `C` when a field that takes a hotel (a place picker) mounts the
paste surface.

### 42.23 Headline, restated after 42.22

| bucket | §42.21 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 302 | 302 |
| BUILT-BUT-WRONG | 49 | 50 |
| NOT-BUILT | 18 | 17 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G159 | N | **W** | The lead ruling's extraction is built and leaks nothing (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:844#export function classifyTravelBooking(`). No mounted field supports a hotel or flight object it could bind to (42.22). |

Of 373 rows: **302 BUILT-AND-CORRECT, 50 BUILT-BUT-WRONG, 17 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 304 / 48 / 17 / 4.

### 42.24 G200 and G201 on the lead's ruling: saved places kept for offline, Trip destinations kept but not shown — G200 `N → W`, G201 stays `W`

**The ruling (lead, 2026-10-07).** "Keep saved-place and trip-destination zero-state rows in the existing
account-tagged device store, erased on account change, used only by offline-allowed fields, with no position stored."

**Built.** When an empty field gets a full answer from the server, the hook hands it to the store
(`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:360#retainZeroStateRows(policy, res.suggestions)`).
The store keeps only two kinds of row
(`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:301#export function isRetainableZeroStateRow`):
- a saved place, as `savedEntities.ts#projectSavedPlace` projects it;
- the viewer's current or upcoming Trip destination, as `projection.ts#projectGeoDefault` projects it.

It never keeps the current location or the server's own §35 recents. The empty field's local tier then offers the
kept rows (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:316#offlineZeroStateRows(policy)`),
and the existing offline arm keeps them when the network is gone. Each clause of the ruling maps to code:
- **Same store.** The rows ride the accepts' device blob, under the same owner
  (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:433#export function retainZeroStateRows(`).
- **Erased on account change.** Every erase of the accepts clears them too, including a sign-in that lands while a
  re-attach is still reading. The read is owner-gated, and nothing is kept while no account is bound
  (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:450#export function offlineZeroStateRows(`).
- **Offline-allowed fields only.** Both the write and the read require the field's privacy class to allow retention and
  its `offlinePolicy` to open an offline surface
  (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:423#function zeroStateAllowed(`).
  `place_picker` and `trip_stop_place` are served saved places but are `server_required`, so they keep nothing.
- **No position.** Every coordinate is nulled or dropped before a row is held, and again when it is read back
  (`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:271#export function stripRetainedPosition(`).
  A Trip binding keeps its city, country and timezone.

Two choices go beyond the ruling, and both make it stricter:
- **As served.** Each answer replaces the field's copy, so an unsaved place or an ended Trip is gone from the next one.
  An answer the server marks as an outage (`refusal`) replaces nothing.
- **Its own clock.** A copy is offered for 7 days from when it was served
  (`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:257#export const LOCAL_ZERO_STATE_MAX_AGE_MS`).
  The blob's timestamp does not count, so picks in other fields cannot keep a "Current Trip" label alive.

**Proof.**
- Store, 15 cases, one per clause plus its refusal: `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroStateRetention.test.ts:115#an empty field keeps the SAVED place it was served`,
  `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroStateRetention.test.ts:135#no position`,
  `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroStateRetention.test.ts:158#a server_required field retains nothing`,
  `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroStateRetention.test.ts:202#an account change erases them`,
  `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroStateRetention.test.ts:252#another account signing in WHILE a re-attach is reading`.
  Seven mutants are killed.
- Through the real `SmartInput` on the Wall pill's context and capabilities, with each offline half a cold start
  that keeps only the device blob: `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/smartInputOfflineZeroState.component.test.tsx:138#never having been typed into`.
  The same file proves the `server_required` refusal, the outage refusal and the account-change erase. Three hook
  mutants are killed.
- Parity with the server: the real gateway's empty-field answers run through the client's own predicate
  (`artifacts/api-server/src/test/inputOfflineZeroStateParity.test.ts:108#current and upcoming Trip destinations are kept`,
  `artifacts/api-server/src/test/inputOfflineZeroStateParity.test.ts:124#no position survives`). Three mutants are
  killed, across both packages.

**G200: `N → W`, by the one grading rule.** The row's own test was "a `cached_local` field offers them offline
having never been typed into".
- **The saved half reaches a user.** The server serves saved places to the empty `global_search` field
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:433#const saved = await buildSavedPlaceSuggestions`),
  and the Wall pill mounts that field (`travel-buddy-standalone/src/features/wall/components/WallHeader.tsx:154#<SmartInput`).
- **The Trip half does not.** The server serves Trip destinations only to geographic pickers
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:344#if (q.length === 0 && isGeoPicker`). The mounted
  pickers (`DestinationBar`'s `city_picker` and the Trip editor's `trip_destination`) show no gateway row on an
  empty query (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:485#if (!showSearch) {`).
  The rows are kept on the device, and no screen shows them.

The row moves to `C` when a mounted picker shows the gateway's empty-query rows. That is a product change to a shared
picker, so it was not taken here.

**G201 stays `W`.** Its open half is "Trip-scoped entities", meaning the places a Trip contains. This build keeps the
Trip's destination city, not its places, and the server serves no Trip-stop rows to an empty field. The saved-place
rows now kept for `global_search` are places, but they are saves, not Trip-scoped. The row's ceiling from §32 still
holds: every dedicated place context is `server_required`.

### 42.25 Headline, restated after 42.24

| bucket | §42.23 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 302 | 302 |
| BUILT-BUT-WRONG | 50 | 51 |
| NOT-BUILT | 17 | 16 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G200 | N | **W** | Saved places are kept for offline and reach the Wall pill (`travel-buddy-standalone/src/platform/input-assistance/services/localZeroState.ts:433#export function retainZeroStateRows(`). Trip destinations are kept but no mounted picker shows them (42.24). |

Of 373 rows: **302 BUILT-AND-CORRECT, 51 BUILT-BUT-WRONG, 16 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 304 / 49 / 16 / 4.

### 42.26 G32: the field's policy declares its checks — `N → C`; the Trip form's window reaches its check (G150); G149 is unreachable — `C → W`

**G32, built.** §5's `validationRules` was declared by no registry entry and read by nothing. The checks that ran
were chosen by four context lists inside `creation.ts`. Now:
- The registry declares the checks per context
  (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:530#const DECLARED_CHECKS`), applied at its foot
  like the privacy raise, so no line above moves.
- `buildCreationAssistance` runs a check only when the policy it is handed declares it
  (`artifacts/api-server/src/lib/inputAssistance/creation.ts:683#export function declaresCheck(`). For example, the
  Trip-date gate is `artifacts/api-server/src/lib/inputAssistance/creation.ts:357#declaresCheck(policy, 'trip_date_conflict') &&`.
- The four lists are gone. What stays in `creation.ts` is how each check runs: the duplicate-Gem name source.

The declarations are the deleted lists, verbatim, so no field checks more or less than before. The existing §23
suite passes unchanged. Proof, in `artifacts/api-server/src/test/inputAssistanceCreation.test.ts`:
- the table is pinned: `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1131#the registry declares exactly the checks`;
- a field that does not declare a check does not run it:
  `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1167#a field that does not declare the check does not run it`;
- a field that declares a check it never ran now runs it:
  `artifacts/api-server/src/test/inputAssistanceCreation.test.ts:1175#a check declared on a field that never ran it`;
- unknown kinds are ignored and may not be declared, and every duplicate-Gem declaration has a name source.

Four mutants are killed.

**G32 is `C` by the one grading rule.** The declaration decides what three mounted fields check, end to end:
- the Gem forms' `hidden_gem_name` (duplicate Gems);
- the Event form's `event_title` (duplicate Events);
- the Trip form's `trip_title` (date conflicts), which reached nothing until the repair below.

**G150, repaired; it stays `C`.** The Trip form sends the new Trip's window where the client contract says to, in
`sessionContext.startDate` / `endDate` (`travel-buddy-standalone/app/trip/new.tsx:79#sessionContext: {`). The
route's `parseSessionContext` kept only `tripId` and `cityId`
(`artifacts/api-server/src/routes/inputAssistance.ts:90#function parseSessionContext`). So on the one mounted surface
for this check the window never arrived, and the conflict could not be produced. The `C` this row carried was true of
the server and not of the app.

The route now hands the two dates to the creation draft, but only for a field whose policy declares the check. A date
the draft already carries wins, and a value that is not an ISO date is dropped
(`artifacts/api-server/src/routes/inputAssistance.ts:1014#export function withDeclaredSessionDates(`, called at
`artifacts/api-server/src/routes/inputAssistance.ts:228#const draft = withDeclaredSessionDates(`).

Proof, through `POST /input-assistance/suggest` with exactly the body the Trip form sends:
`artifacts/api-server/src/test/inputCreationSessionDates.test.ts:175#the window the form sends in the session context is checked`.
The same file proves:
- a non-overlapping window says nothing;
- a non-date is dropped;
- a non-declaring field gains nothing;
- the draft wins.

The client half is pinned at
`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/suggestBody.test.ts:105#window travels in the session context, unchanged`.
Five mutants are killed. The conflict renders in the form's existing banner
(`travel-buddy-standalone/app/trip/new.tsx:402#<CreationAssist`).

**G149: `C → W`, by the one grading rule.** The mismatch check needs the draft's city and country
(`artifacts/api-server/src/lib/inputAssistance/creation.ts:349#declaresCheck(policy, 'city_country_mismatch') && city && country`).
No mounted field sends either:
- `useCreationAssistance` passes no draft (`travel-buddy-standalone/src/hooks/useCreationAssistance.ts:91#const gateway = useInputAssistance({`);
- the hook sends one only for an opted-in AI request
  (the hook's request line then read `draft: aiAssist === true ? draft : undefined`; §42.32 changed it).

The validator and its correction row are built and tested on the server. No user reaches them. The Gem form's
"Replace what you typed?" prompt is a different behaviour: it offers a picked place's own city in place of typed
text, and judges no city-country pair.

The row returns to `C` when the creation forms send their city and country as the creation draft. That needs a
request key that includes the draft, so that a stale verdict is never served.

### 42.27 Headline, restated after 42.26

| bucket | §42.25 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 302 | 302 |
| BUILT-BUT-WRONG | 51 | 52 |
| NOT-BUILT | 16 | 15 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G32 | N | **C** | The registry declares each field's checks and only declared checks run (`artifacts/api-server/src/lib/inputAssistance/creation.ts:683#export function declaresCheck(`). The declaration governs three mounted creation fields end to end (42.26). |
| G149 | C | **W** | The validator is built, but no mounted field sends the draft city and country it needs (`artifacts/api-server/src/lib/inputAssistance/creation.ts:349#declaresCheck(policy, 'city_country_mismatch') && city && country`). See 42.26. |

Of 373 rows: **302 BUILT-AND-CORRECT, 52 BUILT-BUT-WRONG, 15 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 304 / 50 / 15 / 4.

### 42.28 Add to Trip on the Wall, checked end to end — NO ROW MOVES

The G134 review asked whether the Wall is still offered the existing Add to Trip row, not only the new "Open on map"
row. §42.20 closed it on the client: the Wall declares that it takes no action rows, and `resolveWallIntent` ignores
one. The serve's side is now proven with the declaration the Wall actually ships.

- The Wall's steer bar declares every row type except `action`
  (`travel-buddy-standalone/src/platform/input-assistance/contexts/clientCapabilities.ts:148#suggestionTypes: SDK_RENDERABLE_SUGGESTION_TYPES.filter((t) => t !== 'action'),`).
- The route intersects the field's allowance with that declaration
  (`artifacts/api-server/src/routes/inputAssistance.ts:254#const negotiatedTypes = negotiateSuggestionTypes(policy.allowedSuggestionTypes, clientCaps);`),
  and the §21 Add to Trip producer runs only where `action` survives.
- Proof, through `POST /input-assistance/suggest` with the client's own constant imported across the package
  boundary: "add Bangkok to my trip" on `wall.session_intent` is served no `add_to_trip` row and no action row at
  all, and the serve reports `action` withheld. The search bar's declaration still gets the row, as a control
  (`artifacts/api-server/src/test/inputAssistanceSemanticIntent.test.ts:538#the Wall's own declaration withholds the add_to_trip row`).
- Two mutants are killed: the Wall declaring action rows, and the negotiation ignoring the declaration.

No row moves. G134 stays `W` (three of five actions, §42.20). The headline is §42.27's: **302 / 52 / 15 / 4**.

### 42.29 G53: §9's default trust order as eleven positions — built; the row stays `W` by the one grading rule

**What was there.** `orderSuggestions` sorted on a rank over the assistance TYPE and then on confidence. That reproduced
steps 1, 2, 6, 7, 10 and 11. Steps 3–5 (task, Trip, nearby) and step 8 (live) were confidence nudges that any other
term could outweigh, and step 9 had no position.

**Built.** Every row gets a position from the reason it is in the list. Confidence now orders rows only inside one
position, and input order breaks the last tie
(`artifacts/api-server/src/lib/inputAssistance/projection.ts:643#export function trustPosition(`, read by the sort at
`artifacts/api-server/src/lib/inputAssistance/projection.ts:449#const ra = a.p;`).

The positions (`artifacts/api-server/src/lib/inputAssistance/projection.ts:592#export const TRUST_POSITION = {`):
- **Step 1:** an exact match of what the person typed
  (`artifacts/api-server/src/lib/inputAssistance/projection.ts:665#if (direct === 3 && conf >= tierConfidence(2))`).
- **Step 2:** a prefix match, or an alias hit however exact its expansion
  (`artifacts/api-server/src/lib/inputAssistance/projection.ts:668#if (best >= 2 && rebased >= tierConfidence(1))`).
- **Step 3:** the task's own city, `sessionContext.cityId` — the §16 carryover the gateway already had.
- **Step 4:** a row inside the active Trip's city (TripFit), or a zero-state Current/Upcoming Trip destination.
- **Step 5:** a band under 3 km (`artifacts/api-server/src/lib/inputAssistance/projection.ts:609#export const NEARBY_DISTANCE_BANDS`),
  or the zero-state current location.
- **Steps 6 and 7:** a recent selection, then a saved, followed or learned row.
- **Step 8:** a fresh or recently confirmed live state.
- **Step 9:** `source: 'provider'`.
- **Steps 10 and 11:** the completion, then AI.

The gateway passes one request-level context to every ordering call: the query, its alias expansion, the session city
and the TripFit ids from both feasibility passes. Each edit is line-neutral
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:951#: orderSuggestions(antiImpersonation, cap, trustCtx);`).

**Demotions keep crossing.** A row keeps a text position only while its confidence is at least the base of the tier
below it.
- The terms built to cross a tier still cross one: SpamRisk, Impersonation, Infeasibility, and a heavy Diversity repeat.
- The within-tier terms (PrivacyRisk, Staleness, the boosts) never move a row.
- Without a query, no row claims steps 1–2, so the zero state and context-free callers stay deterministic.

**Proof.**
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1530#every row kind maps to its §9 position`
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1563#positions, not nudges`: one row per step
  from 3 to 11, with confidence rising down the list, returns in §9's order.
- `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1594#a demotion that crosses a tier still crosses the position`
- End to end on `global_search` and `place_picker`: a blurb-only match in the Trip's city (0.45) leads a name match
  the Trip cannot place (0.6). Without the Trip, the order flips
  (`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1654#step 4 is a position end to end`).
- End to end on both final-rank paths: a far prefix row leads a near weak row
  (`artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1623#the gateway hands the request's query to the positions`).
- The empty field puts an Upcoming Trip before the current location. Before this change the current location led on
  input order (`artifacts/api-server/src/test/inputAssistanceGeoCore.test.ts:724#an upcoming Trip's destination precedes the current location`).

Fifteen mutants are killed (the test's MUTATION LOG). Every existing input and search suite passes unchanged.

**The golden.** `searchPlatformGolden` passes unchanged: none of its five gateway cases carries a task, a Trip, a
position, a live state or a memory row, so no case moves. Nothing was re-recorded, and the #624 rule (G53's ruling)
was not needed.

**Why `W`, by the one grading rule.** The comparator runs on every serve, but four of its positions cannot be reached
from a mounted surface:
- **Step 3.** No mounted field sends a session city.
- **Step 4.** The one mounted field that sends a Trip is the Trip editor's destination picker
  (`travel-buddy-standalone/app/trip/edit.tsx:491#sessionContext={{ tripId: id, surface: 'trip_edit' }}`).
  It serves cities, which TripFit never marks
  (`artifacts/api-server/src/lib/inputAssistance/taskContext.ts:149#if (GEOGRAPHIC_TYPES.has(r.type)) return undefined;`).
  The mounted pickers show no gateway row on an empty field
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:485#if (!showSearch) {`), so the zero-state
  Trip default is not shown either.
- **Step 8.** It sits behind the live label gate, which is off
  (`artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:279#if (!servable) return suggestions;`).
- **Step 9.** It is unproduced in typeahead by OD-INPUT-6 ("No for the initial release"). The paste resolver's
  geocoder candidate is the one `provider` row, and it is only ever offered alone.

Steps 1, 2, 5, 6, 7, 10 and 11 are reachable. Step 5 is reachable because the search bar forwards a coarse position
(`travel-buddy-standalone/src/hooks/useGlobalSearchSuggestions.ts:117#const { lat, lng, city, tz, surface = 'search', enabled = true } = opts;`).

**G53 stays `W`.** What remains is a mounted field that sends a session city or a Trip for place rows, the live gate,
and a provider decision.

**Proposed ruling PR-D2-8** (the order §9 does not spell out; implemented as stated, and the lead may reverse it):
- A canonical row with a weak text match and no context sits after step 8 and before step 9.
- Structured values and disambiguation choices keep their place just before the completion.
- Corrections, validations and actions keep their place just after it.
- An alias hit is step 2.
- "Nearby" is a band under 3 km.
- Step 3 is the task's own city.

### 42.30 Headline, restated after 42.29

No row moves: G53 is `W` before and after. The headline is §42.27's: **302 / 52 / 15 / 4**. With lane R's §41, the
rows give 304 / 50 / 15 / 4.

### 42.31 G209 and G361 re-read, NOT built — NO ROW MOVES

**G361's second blocker is stale.** G361 still names G109's venue → city → country → coordinates → timezone cascade
as missing. G109 has been `C` since §25, so that half of G361 no longer blocks it.

**Two real blockers remain, and the first comes before any prefetch.**
- **The empty field.** G361's first step is the gateway's zero-character defaults. G209's prefetch would write a
  dependent field's zero-character answer into the shared cache. On every mounted picker, though, an empty field
  shows its own GPS, recents, context and popular sections and no gateway row
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:485#if (!showSearch) {`).
  That is the same reason §42.24 gave for the Trip half of G200.
- **The consequence for G209.** A prefetched answer would sit in a cache that no mounted dependent field reads on
  its first render. Building it now would move G209 from `N` to an unreachable `W` at best.

**What would move both.** First, a product change: the shared picker shows the gateway's empty-field rows. Then the
prefetch: after a canonical selection
(`travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:351#const handleSelect = useCallback(`),
issue the dependent field's zero-character request into the shared cache, with a test that the dependent field's
first render is a cache hit with zero network.

The picker change belongs to the shared selector's owner, so neither was taken here.

G209 stays `N` and G361 stays `W`. The headline is §42.30's: **302 / 52 / 15 / 4**.

### 42.32 Lead ruling PR-D2-9: the shared picker shows the gateway's empty-field rows, and four registered fields are mounted; FIVE ROWS MOVE

**The ruling (lead, 2026-10-08).** "The shared GlobalPlacePicker shows the gateway's empty-field (zero-state) rows,
the viewer's own saved places and Trip destinations plus whatever the gateway already serves for that field under
existing privacy rules (no position stored, account-tagged, offline-allowed fields only per G200/G201)." The ruling
also asks for the registered but unmounted fields to be mounted where a natural screen exists, each tested end to
end, and then for G149. PR-D2-8 (§42.29) is adopted as implemented.

**1. The picker's empty field.** The hook already fetched the server's §14 answer for every `zeroStateAssistance`
context. The picker rendered gateway rows only for a typed query, so that answer was never seen.
- The empty field now lists those rows first, in the server's order, under Your Trips, Saved and Suggested for you
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:494#if (assistContext && (assistAnsweredText === null || assistAnsweredText === '')) {`,
  labels at `travel-buddy-standalone/src/platform/input-assistance/geographic/geoSuggestions.ts:245#export function zeroStateSectionLabel(`).
- Only zero-state row types are shown, and never while the hook's `answeredText` names typed text.
- Local sections skip a place the gateway already lists.
- Offline, G200's device copy (no position) feeds the same section.

The picker is mounted with gateway assistance on the Trip form and Trip editor (`trip_destination`) and the
destination bar (`city_picker`). Proof, through the real picker and hook, with 7 cases and 7 mutants killed:
- `travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.zeroState.component.test.tsx:218#the empty field shows the Trip destination first`
- `travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.zeroState.component.test.tsx:232#a TYPED answer still on screen is never listed on the empty field`
- `travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.zeroState.component.test.tsx:309#a Trip destination kept from an earlier open is shown with NO network after a cold start`

**2. `language`, mounted on the Languages screen** (G224, G212). An "add a language" field
(`travel-buddy-standalone/app/profile/edit/languages.tsx:122#fieldId={SOCIAL_FIELD_IDS.profileLanguages}`, registered at
`travel-buddy-standalone/src/platform/input-assistance/social/socialFields.ts:43#[SOCIAL_FIELD_IDS.profileLanguages]: 'language',`).
- A hit in the shipped list is answered with no request (PR-D2-5). Anything else asks the server.
- A pick becomes a selected chip, a non-preset language included, once and within the profile's cap of 20.
- Proof: `travel-buddy-standalone/app/profile/edit/__tests__/languages.addLanguage.component.test.tsx:112#typing a language the shipped list holds shows it with NO request`.
  Five cases; 4 mutants killed.
- **`interest` is NOT mounted.** The shipped interest list (Hiking, Technology, …) is not the profile's interest key
  set (food, photography, nightlife, …), so a pick would write a value the profile does not use. That needs a
  vocabulary decision, recorded below.

**3. `hidden_gem_location` and `neighborhood_picker`, mounted on the Gem wizard** (G136, G66).
- The location picker declares the Gem location field
  (`travel-buddy-standalone/app/gems/submit.tsx:265#assistContext="hidden_gem_location"`).
- It consumes "Use approximate area" through a new opt-in prop
  (`travel-buddy-standalone/app/gems/submit.tsx:267#onApproximateArea={(area) => applyApproximateArea(area, update)}`).
  The area rows render only for such a caller
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:552#const areas = assistContext && onApproximateArea`),
  and the consumer receives the area and never its centroid
  (`travel-buddy-standalone/src/platform/input-assistance/geographic/geoSuggestions.ts:269#export function approximateAreaOf(`).
- The form fills City and Country and chooses the Approximate privacy level
  (`travel-buddy-standalone/app/gems/submit.tsx:56#update('sensitivityLevel', 'approximate');`). It takes no coordinate.
- The Neighbourhood field is the neighbourhood field
  (`travel-buddy-standalone/app/gems/submit.tsx:233#fieldId={GEO_FIELD_IDS.neighborhoodPicker}`). A pick fills it, and
  fills City only when City is empty.
- Proof, end to end to `submitGem`:
  `travel-buddy-standalone/app/gems/__tests__/submit.locationFields.component.test.tsx:229#Use approximate area`,
  where the Gem is submitted with City Hoi An, Country Vietnam, `approximate` and no latitude or longitude; and
  `travel-buddy-standalone/app/gems/__tests__/submit.locationFields.component.test.tsx:259#a neighbourhood pick fills the Neighbourhood and an empty City`.
  7 mutants killed across this file and the picker's.
- **G159 has no natural screen.** No mounted field takes a hotel or a flight; the only paste surface is the Trip
  stop editor, which takes cities. It stays `W` (§42.22).

**4. G149: the creation forms send their own city and country.** A new `checkDraft` on the hook sends only the pair,
trimmed and bounded, with no AI opt-in
(`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:344#draft: aiAssist === true ? draft : checkPair ?? undefined,`).
- The pair is part of the cache key
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:234#::check:${checkKey}`) and of
  the effect's dependencies.
- The Gem wizard, the Event form and the media Add-Gem form pass theirs
  (`travel-buddy-standalone/app/gems/submit.tsx:288#draft: { city: form.city, country: form.country },`).
- Proof, through the Gem wizard: the pair (and nothing else) is sent, the server's correction renders in the form's
  banner, and the form asks again after the Country is corrected
  (`travel-buddy-standalone/app/gems/__tests__/submit.cityCountryCheck.component.test.tsx:188#the name field sends exactly the pair`).
  On a public field, a verdict about one pair is never served for another
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.checkDraft.component.test.tsx:75#a new pair re-asks for the same text`).
  5 mutants killed.

**5. A G53 self-review fix.** A saved place is §9 step 7, not step 6. Its projector types it `recent`; its id names
it (`artifacts/api-server/src/lib/inputAssistance/projection.ts:632#function isSavedRow(`). Mutant T15 is killed.
Today's order is unchanged: saved rows (0.7) already sorted after recents (0.75).

**Rows, under the reachability rule:**
- **G200 `W → C`.** Both halves now reach a user offline, never having been typed into: saved places on the Wall
  pill (§42.24), and Trip destinations on the Trip form's picker (test above).
- **G224 `W → C`, G212 `W → C`.** §42.15 held both at `W` for one reason only: no screen mounted a `language` or
  `interest` field. One now does, and the no-request answer is proven on it. `interest` stays unmounted, for the
  vocabulary reason above.
- **G136 `W → C`.** All four Gem actions now reach a user on the mounted Gem wizard:
  - use approximate area: the new consumer;
  - drop a pin: the step's GPS capture and the picker's location row;
  - confirm an existing Gem: the name step's duplicate notice;
  - add a new Gem: the wizard itself, with the picker's custom row.
  The gateway's own "Drop a pin" and "Add a new Gem" action rows are still dropped by the picker. The screen
  already carries both, so they would only duplicate them.
- **G149 `W → C`.** The validator reaches three mounted forms end to end.
- **G66 stays `W`.** The neighbourhood path is mounted and proven, but production holds no neighbourhood zones
  (§42.20). No user can reach a neighbourhood suggestion until zones are curated. That is data, not code.
- **G53 stays `W`.** Step 4's zero-state position is now reachable on the mounted pickers. Steps 3, 8 and 9 are not
  (§42.29).
- **G361 stays `W`.** Its zero-character step is now reachable, and G109 has been `C` since §25. One step remains,
  G209's prefetch.
- **G209 stays `N`.** It is not built. Its target now has a reader: the empty field serves a cached answer on its
  first render.
- **G159 stays `W`.** It has no natural screen.

**Proposed ruling PR-D2-10 (interest vocabulary), NOT implemented.** Align the shipped interest list, and the
server's matching list, with the profile's interest keys. Or name a mapping. Then mount `interest` on the Interests
screen as `language` is mounted on the Languages screen. Until then the safe default holds: no mount, so nothing
writes a value the profile does not use.


### 42.33 Headline, restated after 42.32

| bucket | §42.30 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 302 | 307 |
| BUILT-BUT-WRONG | 52 | 47 |
| NOT-BUILT | 15 | 15 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G200 | W | **C** | Trip destinations kept on the device now reach the empty field of the mounted picker offline (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:494#if (assistContext && (assistAnsweredText === null || assistAnsweredText === '')) {`), as saved places reach the Wall pill (42.24). |
| G224 | W | **C** | The no-request answer reaches a user on the mounted Languages field (`travel-buddy-standalone/app/profile/edit/languages.tsx:122#fieldId={SOCIAL_FIELD_IDS.profileLanguages}`). |
| G212 | W | **C** | The static dictionary answers first on the same mounted field (`travel-buddy-standalone/app/profile/edit/languages.tsx:122#fieldId={SOCIAL_FIELD_IDS.profileLanguages}`). |
| G136 | W | **C** | "Use approximate area" is consumed on the mounted Gem wizard, with no point (`travel-buddy-standalone/app/gems/submit.tsx:267#onApproximateArea={(area) => applyApproximateArea(area, update)}`). The other three actions were already reachable there (42.32). |
| G149 | W | **C** | The creation forms send their pair (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:344#draft: aiAssist === true ? draft : checkPair ?? undefined,`), and the correction renders on the mounted Gem wizard. |

Of 373 rows: **307 BUILT-AND-CORRECT, 47 BUILT-BUT-WRONG, 15 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 309 / 45 / 15 / 4.

### 42.34 The verifier on `f2ac21eae` (VERIFY-D2d): F1–F8 and lead ruling PR-D2-7b — NO ROW MOVES

The verifier ran on `f2ac21eae`, before §42.32. The lead asked for these fixes as one batch ahead of PR-D2-9. Both
are in this push. §42.32's grades were checked again on the fixed tree.

**PR-D2-7b (lead, 2026-10-08), strengthening PR-D2-7. Findings F2, F3, F4 and F8.**
- **(a) Personal text is dropped, for every paste.** Before any lookup, a line or segment is dropped if it carries
  an e-mail address, a run of six or more digits, a card shape, a phone number, or a bare `label: CODE123`
  reference. It is never echoed or logged
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:1014#export function dropBeforeLookup(`).
  The check runs per segment where a line is cut
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:415#if (!query || dropBeforeLookup(part)) continue;`)
  and per map-link stop. URL tokens are removed first, and a decimal fraction is not a run, so coordinates and map
  links are still read.
- **(b) A labelled property or address value stops early.** It stops at its first secondary separator or inner
  label, and what remains must pass (a)
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:1027#export function safeLabelValue(`).
- **(c) Any booking keyword makes a booking.** The paste is then read only for that value, and if nothing safe
  remains it is one unsupported item
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:857#const keyword = text.some((l) => BOOKING_KEYWORD.test(l)`).
- **(d) One-line pastes follow the same rules.**
- **F8.** A flight needs a flight word or an airport pair
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:853#if (flightWord && signalCount(text, FLIGHT_SIGNALS) >= 2)`).

Proof: every verifier probe and adversarial pastes of our own.
- `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:700#a labelled value stops at its first separator or inner label`
- `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:728#F3: a one-line SMS confirmation is one unsupported item`
- `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:767#an e-mail, phone, card or reference line of an ordinary list is dropped`
- Through the route, recording every value any read is filtered by:
  `artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:804#every verifier probe and an adversarial list`

Thirteen mutants are killed. Three earlier assertions changed to follow the ruling, none of them weakened:
- the labelled address stops at its comma;
- one keyword is enough to make a booking;
- an e-mail line is now dropped (its "not a URL" half is kept).

**Corrections:**
- §42.22's "the parse is complete and leaks nothing" was true of its fixtures, not of the ruling's adversarial
  class. It holds now for the four rules above.
- An itinerary paste that says "itinerary", and any paste with a booking keyword, is now a booking by ruling (c).
  That is the intended cost.

**G159 stays `W`**: no mounted field takes a hotel (§42.32).

**F1 (G200): a failed READ became a WRITE.** The empty-field saved lane turned every failure into `[]` and recorded
nothing. The client then replaced its offline copy with nothing.
- The lane now reports each of its four failure paths
  (`artifacts/api-server/src/lib/inputAssistance/savedEntities.ts:112#if (saveErr) { opts.onUnreadable?.(); return []; }`).
- Both gateway zero-state calls mark them in coverage
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:378#onUnreadable: () => noteTypeUnreadable(coverage, ZERO_STATE_LANE.saved)`).
- So the answer carries a partial refusal naming `saved`
  (`artifacts/api-server/src/test/inputAssistanceSavedEntities.test.ts:383#a saved-lane read failure is marked`).
- The client already refuses to retain on such an answer
  (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/smartInputOfflineZeroState.component.test.tsx:166#an answer the server marked as an outage does not replace the kept copy`).
- §42.24's "an answer the server marks as an outage replaces nothing" now covers the saved lane. G200 stays `C`
  (§42.32). Five mutants are killed.

**F5 (G53): a typo-corrected serve.** The rows answer the corrected text, so that text now stands as their alias,
§9 step 2
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:898#if (correctionHelped && norm.correctedQuery) trustCtx.aliasedQuery = norm.correctedQuery;`).
For "bangkkok", the city now leads a nearby bar that only shares its city
(`artifacts/api-server/src/test/inputAssistanceGeoCore.test.ts:753#the corrected city leads a nearby row that only shares its city`).
The test is red before the fix and on the mutant. §42.29 is restated: a corrected serve claims step 2, never step 1.

**F6 (G53): saved places.** Fixed in code before the verifier's report reached this lane. A saved place is step 7
(§42.32, item 5), so §42.29's "a recent selection, then a saved … row" is true on this tree.

**F7 (G66).** `likePattern`'s escaping is pinned
(`artifacts/api-server/src/test/inputAssistanceGeoCore.test.ts:773#%, _ and the escape character itself are escaped`).

**G32's row, restated.** The declaration and the checks are server-side only. The client policy carries no
`validationRules`, and no client resolver exists. The hook's stale "wired in a later phase" comment now says so
(`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputValidation.ts:12#are declared and RUN on the server`).
G32 stays `C` by the grading rule, because the declaration decides what three mounted creation fields are checked
for.

The headline is §42.33's: **307 / 47 / 15 / 4**.

### 42.35 Lead ruling PR-D2-10: interests are the profile's own, mounted on the Interests screen; G209's prefetch is built — G209 `N → C`

**The ruling (lead, 2026-10-08).** Map the shipped interest list, and the server's copy, onto the profile's existing
interest keys, without changing any key. An entry with no profile key is not offered. The local-sufficiency parity
guard covers the mapped list. Mount `interest` on the Interests screen, tested end to end. Then build G209.

**Interests.**
- The shipped list is mapped to the profile's own keys
  (`travel-buddy-standalone/src/platform/input-assistance/data/interests.ts:32#export const INTEREST_DICTIONARY`).
  It holds 12 entries whose meaning is a profile key, each under the profile's own label, for example
  `travel-buddy-standalone/src/platform/input-assistance/data/interests.ts:37#{ label: 'Sport', code: 'sport'`.
- Shipped words with no key are no longer offered: Travel, Hiking, Technology, Fashion, Fitness, Cooking, Gaming,
  Dancing, Cinema, Surfing, Skiing, Yoga, Cycling, Running, Swimming, Diving, Languages, Volunteering.
- The server answers the interest field from the same list
  (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2648#export const PROFILE_INTEREST_VOCABULARY`),
  through one in-place line in the gateway
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:656#(context === 'interest' && t === 'interests'`).
- Discovery's own interest vocabulary is untouched, so the search screen's results and `searchPlatformGolden` do
  not change.
- The profile's 20 keys moved, unchanged, to `src/lib/profile/interestOptions.ts`, so a test can read them.
- The Interests screen mounts a "find an interest" field
  (`travel-buddy-standalone/app/profile/edit/interests.tsx:116#fieldId={SOCIAL_FIELD_IDS.profileInterests}`).
  A pick selects its key's chip once, within the cap of 20.

Proof:
- The parity guard checks that every entry is a profile key under its label, and that the server's copy is the same
  list
  (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:253#every entry is a profile key under the profile's own label`).
- An unmapped word is offered by neither side
  (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:265#a shipped word with no profile key is offered by neither side`).
- Discovery's list is unchanged
  (`artifacts/api-server/src/test/inputLocalSufficiencyParity.test.ts:276#Discovery's interest search vocabulary is unchanged`).
- The screen, end to end: a hit with no request, the key saved, "Hiking" not offered, a duplicate pick inert
  (`travel-buddy-standalone/app/profile/edit/__tests__/interests.findInterest.component.test.tsx:116#the save sends its KEY`).
- Eight mutants are killed. G224 and G212 were already `C` on the language field (§42.32) and stay `C`.

**G209: the prefetch.** After a canonical selection, the declared next field's own empty-text request runs, and its
answer is written under exactly the key that field's hook reads. The capability signature is part of that key
(`travel-buddy-standalone/src/platform/input-assistance/services/prefetch.ts:71#export async function prefetchZeroState(`).
- The declared pair is the Gem wizard's location picker and its Neighbourhood field
  (`travel-buddy-standalone/src/platform/input-assistance/services/prefetch.ts:53#export const FIELD_DEPENDENTS`).
- It is triggered from the shared picker
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:375#void prefetchDependentFields`).
- It never prefetches a field kept out of the shared cache, a field with no zero-state, or an outage answer.
- It retains nothing on the device and emits no impression.

Proof, end to end: after a canonical location pick, the Neighbourhood field's first open shows its zero-state with no
request
(`travel-buddy-standalone/app/gems/__tests__/submit.locationFields.component.test.tsx:293#a canonical location pick warms the Neighbourhood field`).
Without a pick, opening the field asks the server itself, which is the control. The gates are pinned in
`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/prefetch.test.ts`. Seven mutants are
killed.

**G209 `N → C`.** The row's criterion is met on a mounted pair:
- the dependent field is declared;
- its zero-character request is issued into the shared cache under its key;
- its first render is a cache hit with zero network.

G109 has been `C` since §25.

**G361 stays `W`, six of seven steps.** Its prefetch step is for the Trip destination flow. The Trip form mounts no
assisted field that depends on the destination: its title check is a creation field with no empty answer. So no
next field is declared there.

### 42.36 Headline, restated after 42.35

| bucket | §42.33 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 307 | 308 |
| BUILT-BUT-WRONG | 47 | 47 |
| NOT-BUILT | 15 | 14 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G209 | N | **C** | A canonical pick warms the declared next field's empty answer under its own key (`travel-buddy-standalone/src/platform/input-assistance/services/prefetch.ts:71#export async function prefetchZeroState(`), and the mounted Neighbourhood field's first open is a cache hit with no request (42.35). |

Of 373 rows: **308 BUILT-AND-CORRECT, 47 BUILT-BUT-WRONG, 14 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 310 / 45 / 14 / 4.

### 42.37 The verifier on `7489c4512` (VERIFY-D2e): F1–F8 and lead ruling PR-D2-7c — NO ROW MOVES

**F5 (G200/G201, the Trip half): a failed Trip or recents read is "unreadable", never "empty".** D2d-F1 marked the
saved lane only. The Trip-destination lane and the recents lane in the same two gateway blocks still turned a failed
read into a clean empty answer, and the client then replaced its kept copy of "Your Trips".
- `zeroCharGeoDefaults` reports a failed membership read, a failed `trips` read, a failed city read and a thrown
  body through a new `onUnreadable`
  (`artifacts/api-server/src/lib/inputAssistance/geoResolver.ts:306#if (memErr || !memberRows) opts.onUnreadable?.('trips')`).
- `fetchSelectionMemory` and `buildSelectionRecents` do the same
  (`artifacts/api-server/src/lib/inputAssistance/personalization.ts:199#if (error || !data) { opts.onUnreadable?.(); return EMPTY_MEMORY; }`).
- Both gateway zero-state blocks mark each failure in coverage, so the answer is a partial refusal naming `trips`
  or `recents`
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:348#onUnreadable: (lane) => noteTypeUnreadable(coverage, lane === 'trips'`).
  A typed serve is not marked by a memory outage.
- Client belt: on the empty field, an outage answer is already never retained; now the kept rows also stay on screen
  after what could be read
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:357#trimmed.length === 0 && res.refusal && local`).
  A complete empty answer still replaces them.

Proof: through the real route, `trip_members` or `trips` unreadable on `trip_destination` and `place_picker` is a
partial refusal naming `trips` with no Trip row
(`artifacts/api-server/src/test/inputAssistanceSavedEntities.test.ts:498#unreadable → a partial refusal naming 'trip_zero_state', and no Trip row`),
with two controls (a healthy world; a viewer with no Trips is a clean empty answer). Through the real SmartInput, the
kept Trip row stays on screen during an outage, and a complete empty answer still removes a deleted save
(`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/smartInputOfflineZeroState.component.test.tsx:228#F5: the Trip lane unreadable on the empty field`).
Server mutants T1–T7 and the client display mutant are killed.

**Lead ruling PR-D2-7c (paste privacy, a structural belt over 7b) and F1–F4, F6, F7.**
1. *Catalog only.* A pasted coordinate or map-link pin used to be named by the reverse geocoder (Nominatim). It is
   now named by the nearest city or town in `canonical_locations` within 40 km
   (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:616#export async function nearestCatalogCity(`).
   `pasteExtraction.ts` no longer imports the geocoding service. Every gateway call from the paste path sets
   `catalogOnly`, and the gateway then refuses its model lane whatever the request asks
   (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:259#const aiAssist = params.catalogOnly === true ? false : aiAsked;`).
2. *Echo only what resolved.* Resolved items are returned as they are. Unmatched items are dropped, silently. Failed
   and unsupported items keep their slot with fixed copy only: no query, line, coordinate, day label or time from the
   paste (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:700#export function echoOnlyResolved(`).
3. *Localised detection.* Every check reads the detection form: NFKC, then every `\p{Nd}` digit folded to ASCII
   (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:909#export function detectionForm(`). The
   booking keywords, two-signal classes, property/address labels, name labels, card tails, phone labels and
   reference labels carry en, vi, ja, th, de and es. Also new:
   - dotted card and phone groups (F2);
   - a card-brand word within 20 characters of four digits (F1, F2);
   - Unicode e-mail domains (F2);
   - reference codes with no colon or no label (F3);
   - a NAME label dropped in any list, and the line after a bare "Guest:"
     (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:954#const NAME_LABEL = rx(`) (F1, F3);
   - value stops at ` / `, ` · `, "for", honorifics and a bare inner name label (F4, F7). **Corrected after V-D2f
     F-B:** the F7 case was pinned only as the pure `safeLabelValue`; pasted on its own, "Hotel: Majestic Saigon Name:
     Jane Doe" was not a booking and the whole line was looked up. §42.40 closes it through `classifyPaste`;
   - an address value must hold a digit (F4).
4. *F6.* "itinerary", "guests" and "check out" are two-signal words only, never a keyword on their own
   (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:983#const BOOKING_KEYWORD = rx([`). An ordinary
   itinerary is read again. "check in" counts as a keyword only as a label or beside a time or date.

Proof (`inputAssistancePasteExtraction` 91/91):
- zero provider requests, counted across fetch, node:http(s) and the OpenAI client, for every paste shape and context
  through the real route
  (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:970#every paste shape, every paste context, through the real route: zero provider requests`),
  with a control in which the counter sees the old geocoder;
- the gateway belt with its control;
- echo-only-resolved through the route and as a pure function
  (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:1036#echoOnlyResolved (pure)`);
- a logger spy on pino's stream and the console at trace level, including a database whose errors repeat their filter
  values
  (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:1086#a database whose every error REPEATS the filter value it was given`);
- one fixture per launch language
  (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:1124#F1: ONE booking keyword, any launch language`).

Mutants C1–C19 and C4b are killed. Every verifier probe in F1–F4 and F6 was re-run on this tree: each localised
confirmation yields the property name only; each digit shape in F2 is dropped; "Host: Jane Doe" is dropped; "Reserved
for Jane Doe at Majestic Hotel …" is one unsupported item; the three F6 itineraries are itineraries again.

Seven earlier assertions changed to follow the ruling:
- a pasted list's unmatched line is dropped, not a `no_match` item;
- a coordinate is named from the catalog, not the geocoder;
- an unreadable registry, not a failed geocode, is the failed item;
- a point with no catalog city within 40 km is dropped, not a `no_match` item;
- a hotel property that matches nothing in a city field is not in the answer (0 items, was 1);
- "My itinerary …" is an itinerary, not a booking (F6);
- "Guest list for Hoi An" is not a booking (F6).

**F8 (note).** A labelled address still stops at its first comma, as PR-D2-7b (b) asks, so it reaches the gateway
without its city ("36-38 Lam Hoanh, Da Nang" → "36-38 Lam Hoanh"). The module header's sentence about commas
describes the ordinary list splitter, not a labelled value.

**Not changed.** The alias-plus-typo edge in the D2d-F5 fix (a typo of an alias) was reasoned by the verifier and
not run; it is left as recorded.

**The reservation-import door (V-D2f F-G; lead ruling D2-RES, 2026-10-09).** PR-D2-7c's "no pasted text reaches a
third-party provider" is true of the Input-Intelligence paste path only. A second hotel-confirmation paste surface
exists: the Trip's "Paste a confirmation" posts to
`artifacts/api-server/src/routes/tripReservations.ts:184#router.post("/trips/:tripId/reservations/import"`, which
hands the WHOLE pasted text to a third-party model
(`artifacts/api-server/src/server/trips/integrationAdapters/reservationExtract.ts:90#export async function extractReservations(`).
The door is gated by `reservation_import_enabled`
(`artifacts/api-server/src/routes/tripReservations.ts:74#isFlagEnabled(sc, "reservation_import_enabled")`), seeded
FALSE in 0172 and TRUE in the 2026-09-22 production snapshot. By D2-RES the flag stays OFF until a redaction pass
(the paste path's name / card / phone / e-mail / locator / date-of-birth stripping) runs on the text BEFORE the
provider call, with a provider-payload test proving no personal data leaves. The beta flag policy pins it OFF with
that reason (`scripts/src/beta-flag-policy.json`). The repo holds no production flag policy: the production row is
a database value, and turning it OFF there is the lead's press. The redaction itself is not built.

**No row moves.** G159 stays `W`: the Input paste surface takes no hotel by design, and the one surface that does is
the door above, closed by D2-RES. G200 and G201 keep their §42.32 grades, now without the failure direction.

- NOT-GRADED: artifacts/api-server/src/routes/tripReservations.ts — §42.37 cites it only to name the reservation-import door that lead ruling D2-RES keeps closed; it is census-trips' route, and no verdict of this census rests on it.
- NOT-GRADED: artifacts/api-server/src/server/trips/integrationAdapters/reservationExtract.ts — §42.37 cites it only to show that the reservation-import door sends the whole paste to a model; it is census-trips' adapter, and no verdict of this census rests on it.
- NOT-GRADED: scripts/src/beta-flag-policy.json — §42.37 cites the beta flag policy only to record that it pins `reservation_import_enabled` OFF under lead ruling D2-RES; it is the beta configuration's file, guarded by test:beta-configure, and no verdict of this census rests on it.

### 42.38 Lead ruling PR-D2-11: an experience is a category + time scoped-search row under "Experiences" — G82 `W → C`

**The ruling (lead, 2026-10-08).** An 'experience' suggestion is a category + time scoped-search row under an
'Experiences' label.

**Built.**
- On the search bar (`global_search`), a confident parse with a category and a time window becomes ONE experience row
  (`artifacts/api-server/src/lib/inputAssistance/semanticIntent.ts:206#export function buildExperienceRow(`).
  It is the existing `submit_search` (no new type, PR-D2-6). Its query carries the category AND the time: "rooftop
  nightlife tonight" → "rooftop bar tonight". It carries `structuredValue.kind: 'experience'`, and it replaces the
  time-blind scoped search for that parse.
- The row is emitted only when `parseTimeIntent` — the parser `routes/discoverySearch.ts` runs on the submitted text —
  reads back the same window. A window it cannot read ("Friday night", "in two hours"), a deferred one, or an anchor
  the text cannot carry keeps the ordinary scoped-search row.
- The search panel places the row in its "Experiences" group as a submit row with its scoped query
  (`travel-buddy-standalone/src/platform/input-assistance/search/globalSearch.ts:50#export function isExperienceSuggestion(`).
  The shared overlay groups it under "Experiences"
  (`travel-buddy-standalone/src/platform/input-assistance/components/suggestionGrouping.ts:65#experience: 'Experiences'`).

Proof:
- 7 server cases through the real route on the search bar's field and declaration
  (`artifacts/api-server/src/test/inputAssistanceSemanticIntent.test.ts:608#→ ONE experience row: a submit_search scoped to the category AND the time`),
  with controls: a window the search route cannot read, and a category with no time.
- The mounted search screen end to end shows all five sections — Places, Hidden Gems, Experiences, People, Search
  for — and a tap on the experience submits "rooftop bar tonight"
  (`travel-buddy-standalone/app/__tests__/search.experiences.component.test.tsx:278#a mixed answer shows all five sections`).
  A control without the marker is an ordinary "Search for" row.
- 2 node unit cases. Mutants E1–E4, X1, X2, X1n and G1 are killed.

**G82 `W → C`.** Every clause of the row's "what would turn this red" is met under the ruling: an experience row with a
producer, admitted on `global_search`, a group label for it, and a mixed-result test that shows all five sections.

### 42.39 Headline, restated after 42.38

| bucket | §42.36 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 308 | 309 |
| BUILT-BUT-WRONG | 47 | 46 |
| NOT-BUILT | 14 | 14 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G82 | W | **C** | A confident category + time parse on the search bar is one scoped-search row under "Experiences" (`artifacts/api-server/src/lib/inputAssistance/semanticIntent.ts:206#export function buildExperienceRow(`), and the mounted search screen shows all five sections (42.38). |

Of 373 rows: **309 BUILT-AND-CORRECT, 46 BUILT-BUT-WRONG, 14 NOT-BUILT, 4 CANNOT-VERIFY**. With lane R's §41, the
rows give 311 / 44 / 14 / 4.

### 42.40 The verifier on `6414dd25f` (V-D2f): F-A–F-F, and lead ruling D2-RES — NO ROW MOVES

**F-A (name labels with a dash or a compound head).** A name label may now be followed by a spaced dash ("Guest –
Jane Doe"), and compound heads count: "Name of guest", "Name des Gastes", "Nombre del huésped", "Tên của khách".
The property's own compounds ("Name der Unterkunft", "Nombre del hotel") are excluded
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:954#const NAME_LABEL = rx(`).

**F-B (an inner name label).** A name label anywhere in a line drops the line before lookup. Beside a property label
on the same line it makes the paste a booking, read only for the property, so "Hotel: Majestic Saigon Name: Jane
Doe" is one item, "Majestic Saigon". The property's own "Hotel name:" is not a person's label, nor are "Hostel / Resort /
Villa / Homestay name:" (V-D2g G-1: these were dropped from a keyword-less list; a control now reads them)
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:973#const INNER_NAME_LABEL = rx([`).

**F-C (a lower-case flight).** A flight number in any case right after a flight word is a flight signal, so
"Flight vn123 Saigon to Hanoi / Passenger Jane Doe / Seat 12A" is one unsupported flight item
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:782#V-D2f F-C`).

**F-D (cheap limitations folded in).** These are now dropped:
- a date of birth (as a name label) and any labelled value that is only a date
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:978#const LABELLED_DATE`);
- a lower-case one-token code after a reference label, such as "Locator: abc123"
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:980#const LOWER_REFERENCE_CODE`);
- Vietnamese name labels typed without diacritics ("Khach:", "Ho va ten:");
- a Japanese or Thai name label followed by a space instead of a colon ("宿泊者 山田太郎").

Still a limitation: after a bare "Guest:" only the next line is skipped, so "Guest: / Jane / Doe" looks up "Doe".
That item is never echoed unless it resolves, and it never reaches a provider or a log.

Proof, every case through `classifyPaste`
(`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:1283#F-A: a spaced-dash name label and compound name labels are never looked up`
to `:1263`), with controls: "Hotel name: …", "Guest house Saigon", "Conference Hall" and "Flights of stairs …" are
still read. Mutants N1–N5, N6a and N6b are killed.

**F-E (the thrown direction of F5).** Each lane's `catch` is now proven with a client that REJECTS
(`artifacts/api-server/src/test/inputAssistanceSavedEntities.test.ts:587#V-D2f F-E`). Mutants E1 (geoResolver Trip
catch), E2 (canonical-rows catch) and E3 (memory catch) are killed. The gateway's own `.catch` around
`zeroCharGeoDefaults` is a belt with no reachable input, because the lane never rejects. It is not claimed as proven.

**F-F (search bar only).** `compass_prompt`'s policy allows no action rows, so the `global_search` gate is a belt
today. It is pinned directly: a compass_prompt policy that DID allow actions still gets no experience row, and a
search-bar control does
(`artifacts/api-server/src/test/inputAssistanceSemanticIntent.test.ts:645#CONTROL: compass_prompt gets no experience row`).
Mutant M9 is killed.

**F-G / D2-RES.** Recorded in §42.37: the door is named, the beta policy pins `reservation_import_enabled` OFF, and
production's row is the lead's press.

**The headline is unchanged: 309 / 46 / 14 / 4.**

### 42.41 Headline, restated after main's §41 joined this branch (merge of origin/main `97ced68d5`)

Lane R's §41 (G86 and G89 `W → C`, the zero-state place sources) reached `main` while §42 was open. The two sections
move disjoint rows, and every earlier statement here of "with lane R's §41" is now simply the headline. The merge
keeps both lanes' gateway arms: the saved lane still marks an unreadable read in coverage (§42.34, F1), and §41's
recent / Trip / nearby place arms and current-Trip / around-you arms run beside it.

| bucket | §42.39 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 309 | 311 |
| BUILT-BUT-WRONG | 46 | 44 |
| NOT-BUILT | 14 | 14 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **311 BUILT-AND-CORRECT, 44 BUILT-BUT-WRONG, 14 NOT-BUILT, 4 CANNOT-VERIFY**.

### 42.42 V-ZS: the zero-state failure lanes are renamed so none is a dispatched search type — NO ROW MOVES

**The defect.** §42.34 (D2d F1) and §42.37 (F5) named the empty field's failure lanes `saved`, `trips`, `cities` and
`recents`. A serve's coverage is "nothing" when every DISPATCHED type is unreadable. The dispatched types come from
the policy's entity types, and `trips`, `cities` and `saved` are themselves search types. So under a policy that
dispatches only `trips` (or only `cities`), a failed Trip (or current-city) ZERO-STATE read was counted as that type
failing. The refusal then said "nothing" although no typed search ran, and the client could take the wrong branch.

**The fix.** The lanes are now `trip_zero_state`, `current_city_zero_state`, `recent_selections` and `saved_places`,
in one constant
(`artifacts/api-server/src/lib/inputAssistance/zeroStateLanes.ts:13#export const ZERO_STATE_LANE = {`), following
lane R's zero-state names. The gateway names them only through that constant, and the client still reads
`failedSources` without knowing the names.

**Proof**
(`artifacts/api-server/src/test/inputAssistanceSavedEntities.test.ts:634#V-ZS — zero-state failure lanes are not dispatched search types`):
- a premise case: a failure named after the only dispatched type reads as "nothing";
- trips-only and cities-only policies: a failed zero-state read is "partial", naming the zero-state lane;
- a static guard: no lane equals a `DispatchSearchType` or `SEARCH_TYPES` value, and the gateway holds no literal
  old name;
- mutants Z1–Z3 (each name renamed back) fail.

After lane R's #658 merged, its four zero-state place lanes (`recent_places`, `trip_places`, `current_trip`,
`nearby_places`) moved into the same file
(`artifacts/api-server/src/lib/inputAssistance/zeroStateLanes.ts:30#export const ZERO_STATE_PLACE_LANES`), and the
guard covers all eight names. Renaming `trip_places` to `trips` fails it (mutant Z4).

The F1/F5 cases now name the new lanes. The headline is unchanged: **311 / 44 / 14 / 4**.

## §43 — 2026-10-10 (wave lane INPUT-MISC): structured values, previous searches, Trip actions, event links and `share_entity`; FIVE ROWS MOVE `N → W`

*Measured on branch `claude/wave-input-misc-20261010`, from `main` at `91c8d2c23`. `head_commit` is not re-declared.
Every move below is behind a capability flag seeded FALSE (migrations 3690, 3691, 3692, none applied anywhere), so
each row is `W` by this census's own precedent (§37: G25 `N → W`, built and flag-gated OFF), never `C`.*

### 43.1 G46 — `structured_value`

The event title's own text is read with fixed rules — no model — for a date, a time window, a length and a party
size (`artifacts/api-server/src/lib/inputAssistance/structuredValues.ts:239#export function parseStructuredValues(`).
A bare number, a meridiem-less "8:30", "in 2 hours", 13 PM and 31 February give nothing; two dates or two windows give
nothing of that kind (§19). Each value is a `structured_value` row whose action is the existing
`set_structured_value`
(`artifacts/api-server/src/lib/inputAssistance/structuredValues.ts:321#export async function buildStructuredValueRows(`),
served from the creation branch of the gateway
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:849#creationRows.push(...(await buildStructuredValueRows(`).
The SERVER policy now declares the type for `event_title`
(`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:218#'correction', 'structured_value'], // G46`) — the
row's second clause — and there is no second registry to disagree with it (G340). The create screen shows each
value as a tap and applies it to its own date, time and capacity fields only
(`travel-buddy-standalone/app/events/create/index.tsx:825#<StructuredValueChips`,
`travel-buddy-standalone/src/platform/input-assistance/creation/structuredValues.ts:95#export function eventFormPatch(`);
the title is never changed. The field sends the device's IANA zone so "Friday" is read in it (`timeAware`).

Proof: `artifacts/api-server/src/test/inputAssistanceStructuredValues.test.ts:153#it("emits set_structured_value rows`
and `travel-buddy-standalone/app/events/__tests__/create.structuredValues.component.test.tsx:111#it('SV2.`
(tap → the Date & Time step is filled; SV3: nothing without a tap). Mutants killed: the gateway call, the flag gate,
the policy declaration, the context gate, the ambiguity refusal, the "in N hours" lookbehind, the meridiem rule, the
chip's tap, the screen's apply, the zone forwarding.

### 43.2 G229 — previously successful query completions

§16's refusal (`entity_id` is never free text) still stands, and no new store was needed: the search screen already
records a successful search — first page with rows, or a query that led to a pick — in the viewer's own
`search_history`, which they erase one entry or all through `DELETE /api/me/search-history`. The gateway now reads it
owner-scoped and offers the earlier searches that START WITH what is typed as `recent` submit rows
(`artifacts/api-server/src/lib/inputAssistance/previousQueries.ts:86#export async function buildPreviousQueryCompletions(`,
`artifacts/api-server/src/lib/inputAssistance/previousQueries.ts:109#.eq('user_id', opts.userId)`,
`artifacts/api-server/src/lib/inputAssistance/gateway.ts:731#suggestions.push(...(await buildPreviousQueryCompletions(`).
A stored query with an email, a long digit run, a decimal or DMS coordinate pair, or a street-address shape is never
shown back; a failed read is a partial
refusal naming `previous_queries`. The search bar's existing bridge renders the row as a "Search for" row that runs
THAT search (`travel-buddy-standalone/src/platform/input-assistance/search/__tests__/globalSearch.test.ts:135#test('G229:`).

Proof: `artifacts/api-server/src/test/inputAssistancePreviousQueries.test.ts:116#it("offers the viewer's own earlier searches`.
Mutants killed: the gateway call, the owner filter, the flag gate, the unreadable report, the email filter, the
context gate.

### 43.3 G135 — Trip actions

`lib/inputAssistance/tripActions.ts` recognises four commands typed as the WHOLE search
(`artifacts/api-server/src/lib/inputAssistance/tripActions.ts:86#export async function buildTripActionRows(`,
`artifacts/api-server/src/lib/inputAssistance/gateway.ts:784#suggestions.push(...(await buildTripActionRows(`):

- **invite Crew** — a new §43 variant `trip_action`
  (`artifacts/api-server/src/lib/inputAssistance/types.ts:222#{ type: 'trip_action'`), the person resolved by the
  @mention people gate (blocks and age gate, fail-closed) on an EXACT handle only;
- **reorder plan** — `trip_action` with no entity;
- **add stop** and **add destination** — the existing `add_to_trip` (a Trip's stops ARE its destinations: the
  multi-city editor and Telegraph's "Trip stop" both mean one), mapped onto the existing type as lead ruling PR-D2-6
  directs where the meaning is equal.

PROPOSE-ONLY: no row names a Trip or writes. The search screen dispatches
(`travel-buddy-standalone/app/search.tsx:543#const tripAct = getTripActionTarget(suggestion)`): invite opens the
existing picker of the viewer's own open Trips and writes through `POST /trips/:tripId/invite` (owner-only, block
guard, Trust restriction gate) (`travel-buddy-standalone/app/search.tsx:941#<TripInvitePickerSheet`); reorder lands
on the chosen Trip's edit screen.

Proof: `artifacts/api-server/src/test/inputAssistanceTripActions.test.ts:158#it("invite_crew: an EXACT handle` and
`travel-buddy-standalone/app/__tests__/search.tripActions.component.test.tsx:282#it('TA1.`. Mutants killed: the
gateway call, the flag gate, the exact-handle rule, both whole-text anchors, the unresolved-stop refusal, the
malformed-chip refusal.

**PR-D2-6 note.** That ruling (G134) said the spec's eight action types are not extended this release. This wave's
lead instruction for G135 names "a SuggestionAction variant", so one was added, and only for the two actions that
have no equal among the eight; the other two use `add_to_trip`. Recorded so the verifier can hold the two rulings
against each other.

### 43.4 G158 — event links

A pasted Portava event link — `<web origin>/event/<uuid>` from the event screen's Share, or `travelbuddy://event/<uuid>`;
any other host is not ours to read — is an `event_link` item with a FIXED label
(`artifacts/api-server/src/lib/inputAssistance/pasteEventLinks.ts:55#export function parseEventLink(`,
`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:432#const evLink = parseEventLink(line);`). It
resolves only as the viewer's own event search would show it — public, live (not draft / cancelled / archived /
completed, started no more than 2 h ago — V-IN F1), host not blocked, not age-restricted, active (`artifacts/api-server/src/lib/inputAssistance/pasteEventLinks.ts:87#export async function readLinkedEvent(`) —
and the event's city then goes through the gateway like typed text
(`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:1040#async function resolveEventLinkItem(`). The
link's `share` token is never read, echoed or logged; a private, blocked, cancelled or unknown event is dropped
silently (PR-D2-7c); a failed read is a failure with fixed copy. Mounted where every paste is: the Trip stop editor's
review screen.

Proof: `artifacts/api-server/src/test/inputAssistancePasteEventLinks.test.ts:165#it("resolves to the event's city`.
Mutants killed: the host allow-list, visibility, state, block/age, the flag gate, the failure mapping, the branch in
`resolveOne`, the id scrub.

### 43.5 G303 — `share_entity`

The §54 serve now also offers "Share Event: …" when the text after "meet at" names a PUBLIC upcoming event, resolved
through the gateway's own privacy-gated event search — never a fresh read — with the `share_entity` action
(`artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:244#action: { type: 'share_entity', entityType: 'event', entityId: e.entityId! },`).
Only public events, so what the RECIPIENT may see is decidable; the send goes through the existing
`POST /threads/:threadId/share`, which re-checks the sender and projects the event per recipient at read time (§5.3).
The composer declares the type
(`travel-buddy-standalone/src/platform/input-assistance/social/telegraphMeetAt.ts:35#actionTypes: ['set_structured_value', 'share_entity'],`),
the bar hands the event to the screen, and the screen asks the sender to confirm before sending
(`travel-buddy-standalone/src/platform/input-assistance/social/confirmShareObject.ts:24#export function confirmShareObject(`,
`travel-buddy-standalone/app/messages/[id].tsx:2165#onShareObject={id ? (o, label) => confirmShareObject(id, o, label, eventShares) : undefined}`).
Kept to the input side: the Telegraph screen gained one prop, nothing else.

Proof: `artifacts/api-server/src/test/inputAssistanceTelegraphShareEntity.test.ts:146#it("'meet at the lantern festival'`
and `travel-buddy-standalone/src/platform/input-assistance/social/__tests__/shareEntity.component.test.tsx:45#test('SE2.`.
Mutants killed: the flag gate, the article strip, the partial report, the capability declaration, the
no-target-no-chip rule, send-before-confirm. One mutant SURVIVES and is equivalent: the event-row type filter, which
the narrowed policy (`entityTypes: ['event']`, `entity` rows only) already guarantees.

**Not built here, and why.** Share PLACE stays as the meeting-point LOCATION share (G133): a place-picker row is a
`discovery_places` id, while §5's PLACE loader reads `places`, and the two are linked only through
`canonical_location_id`; binding them is the Telegraph lanes' call, not an input-side guess.

### 43.6 Rows

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G46 | N | **W** | Produced, policy-declared and applied on the event create screen (`artifacts/api-server/src/lib/inputAssistance/structuredValues.ts:321#export async function buildStructuredValueRows(`, `travel-buddy-standalone/app/events/create/index.tsx:825#<StructuredValueChips`); flag `input_structured_values_enabled` seeded FALSE (3690). 43.1. |
| G229 | N | **W** | The viewer's own successful searches, from the store they already own and erase (`artifacts/api-server/src/lib/inputAssistance/previousQueries.ts:86#export async function buildPreviousQueryCompletions(`); flag `input_previous_queries_enabled` seeded FALSE (3690). 43.2. |
| G135 | N | **W** | All four actions, propose-only, dispatched by the search screen (`artifacts/api-server/src/lib/inputAssistance/tripActions.ts:86#export async function buildTripActionRows(`, `travel-buddy-standalone/app/search.tsx:543#const tripAct = getTripActionTarget(suggestion)`); flag `input_trip_actions_enabled` seeded FALSE (3692). 43.3. |
| G158 | N | **W** | `artifacts/api-server/src/lib/inputAssistance/pasteEventLinks.ts:87#export async function readLinkedEvent(`; flag `input_paste_event_links_enabled` seeded FALSE (3691). 43.4. |
| G303 | N | **W** | `artifacts/api-server/src/lib/inputAssistance/telegraphActions.ts:244#action: { type: 'share_entity', entityType: 'event', entityId: e.entityId! },`; flag `input_telegraph_share_entity_enabled` seeded FALSE (3691). 43.5. |

### 43.7 Headline, restated after 43.6

| bucket | §42.42 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 311 | 311 |
| BUILT-BUT-WRONG | 44 | 49 |
| NOT-BUILT | 14 | 9 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **311 BUILT-AND-CORRECT, 49 BUILT-BUT-WRONG, 9 NOT-BUILT, 4 CANNOT-VERIFY**.

### 43.8 Not moved, and what each needs (OWNER DECISIONS)

- **G153, G192, G222, G237** (provider disagreement, the precedence chain, provider federation, provider neutrality)
  and **G123, G177** (closed / open state): each needs a provider or an operating-hours source this repository does
  not have. Not built — inventing one is out of scope.
- **G141** (postcard / Memory writing help) and **G142** (buddy listing text): need an AI provider decision
  (`compass_ai_writing_enabled` has no production row) and, for G141, whether `caption` covers postcards and Memories.
- The five rows above move to `C` when their flags are turned on — each an owner decision.

### 43.9 After the verifier (V-IN on `ce51f8477`), 2026-10-10 — NO ROW MOVES

- **F1 (G158).** A linked event resolved even when it was `completed` or long past. It now also needs `state` not
  `completed` and `starts_at` no earlier than 2 h ago — `searchEvents`' default window — so it resolves exactly as the
  viewer's own event search would show it (43.4 corrected in place). Pinned by
  `artifacts/api-server/src/test/inputAssistancePasteEventLinks.test.ts` "V-IN F1"; an unreadable block list, age list
  or host-status read is now pinned as a failure too ("V-IN F3").
- **F5 (G229).** "starts with" is pinned ("V-IN F5"). **F7:** DMS coordinates and street-address-shaped queries are
  no longer shown back (43.2 corrected in place).
- **F8 (G46).** A window that wraps past midnight for more than 12 h ("8pm-7pm") and a bare "m" ("5 m") are refused;
  12am is midnight (pinned).
- **F6, flags OFF.** With `input_structured_values_enabled` OFF the event title's request no longer carries the
  device's zone (the screen reads the flag through `useFeatureFlags`; SV5 pins the request shape). With
  `input_paste_event_links_enabled` OFF a pasted event link's item AND the paste's `shape` are byte-identical to any
  other unreadable link's (pinned against a `/place/` link). With `input_previous_queries_enabled`,
  `input_trip_actions_enabled` and `input_telegraph_share_entity_enabled` OFF each serve differs only by one
  `feature_flags` read where its trigger is present (a typed search; a whole-text Trip command; a "meet at" with text):
  the responses are unchanged. `input_structured_values_enabled` OFF adds one `feature_flags` read only when the title
  names a date, time, length or size.

- NOT-GRADED: artifacts/api-server/src/domain/trips/policies/privateAnchorAccess.ts — since census-trips §90 the plan-item rule this census's seam re-exports, including the unread-access guard cited above; census-trips grades it.

## §44 — 2026-10-11 (wave W lane search-ctx): relationship operators scope the search; the buddy arm reads the ask — G116 `W → C`, G283 `W → C`

*Measured on branch `claude/wave-w-search-ctx`, from `main` at `850cd2b09`. `head_commit` is not re-declared. No
migration, no flag: every read below is of a table production already has (`user_follows`, `trip_members`, `trips`,
`trip_plan_items`, the four `rent_buddy_*`/`buddy_availability_exceptions` tables — all in
`lib/capability/snapshots/20260922-production-schema.json`). Grades follow the one grading rule (§42.20): the search
bar (`discovery.search` on `global_search`) is mounted and served by the gateway, so a behaviour on its generic
dispatch is reachable end to end.*

### 44.1 The defects, re-verified on `850cd2b09`

- **G116 / G98.** `with_crew`, `followed` and the `meeting_point` anchor parse (`semanticParser.ts`) and constrained
  nothing: the gateway's generic dispatch built `{ lat, lng, userCity, nearbyIntent }` and `SearchQueryContext` had no
  member for any of them. The search text was the whole phrase, so "zork people i follow" matched nobody by name and
  the operator was never even reached.
- **G283 / G71.** `searchTravelers(isBuddy)` reads the eligibility rule with `buddyAskFrom(ctx)`, but the gateway
  never put the asked category or window on the context: every gateway serve asked `{ category: null, dates: null }`,
  so a buddy who offers a different service, or closed the asked days, resolved.

### 44.2 What changed

- `SearchQueryContext` carries the scope
  (`artifacts/api-server/src/lib/inputAssistance/searchQueryHelpers.ts:63#relationship?: import('./searchScope').RelationshipScope | null;`).
- One resolver, once per serve, issuing no read unless the text names an operator
  (`artifacts/api-server/src/lib/inputAssistance/searchScope.ts:307#export async function planSearchScope(`), called
  on the gateway's generic dispatch line
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:651#const scope = await planSearchScope(`) and applied per
  type (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:656#scope.skip(t) ?`). The geo-picker dispatch
  (`dispatchAndProject`) serves no semantic context and no buddy type, so it is unchanged.
- The scope is the VIEWER's own edges only: their follows
  (`artifacts/api-server/src/lib/inputAssistance/searchScope.ts:178#export async function readFollowScope(`), the
  accepted co-members of their own Trips, and inside a Trip only if they belong to it — checked before that Trip's
  members are read (`artifacts/api-server/src/lib/inputAssistance/searchScope.ts:220#const tripIds = tripId ? (myTrips.has(tripId) ? [tripId] : []) : [...myTrips].sort();`),
  and their own meeting point through the one privacy-complete reader
  (`artifacts/api-server/src/lib/inputAssistance/searchScope.ts:243#export async function readMeetingPointOrigin(`;
  approved as a caller in `gatewayBypassGuard.test.ts` with its reason).
- `dispatchSearch` honours it: people are narrowed AT THE QUERY, so every gate after it still runs
  (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:558#if (scopeIds !== null) query = query.in("id", [...scopeIds]);`),
  an empty scope reads nobody
  (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:546#if (scopeIds !== null && scopeIds.length === 0) return [];`),
  a follow scope admits no non-person type and a meeting point becomes the proximity origin
  (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2324#if (ctx?.relationship && !relationshipAdmitsType(ctx.relationship, type))`).
- Fail closed and said: an unreadable graph or meeting point withholds what it scopes and the envelope's coverage
  names `relationship_graph` / `meeting_point` (`nothing` when everything was withheld, `partial` otherwise); a graph
  over 200 people is truncated and said to be partial. Blocked people are dropped from the scope as well as by the
  person search's own gate.
- The buddy type's context — only that type's — gets the asked buddy service (an unambiguous parse category mapped
  onto the marketplace vocabulary,
  `artifacts/api-server/src/lib/inputAssistance/searchScope.ts:154#export function buddyServiceCategoryFor(`) and
  the request's §15 window, and is searched by the parse's subject. Events keep the window as a ranking term, never a
  filter (gateway §15 note).
- A query with none of these phrases is unchanged: `searchPlatformGolden.json` (census-discovery §70) passes
  byte-identical, 42/42, with no case restated.

### 44.3 Proof

`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts` drives the real gateway over the shared
PostgREST-shaped fake, 22 cases: 14 are red on `850cd2b09` (lib changes reverted, suite unchanged) and green after.
The two the census asked for:
`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:230#S1 only the viewer's follows` and
`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:362#B1 buddy_service: a buddy approved only for food`.
A non-member asking "with my crew" for someone else's Trip gets nobody and that Trip's member list is never read
(`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:266#S5 a Trip the viewer is NOT in`); only the
viewer's own edges are read (`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:277#S6 only the viewer's own edges are read`).
Fifteen mutants (drop the viewer scope, read the followee side, skip the Trip-membership check, fail open on a graph
failure, an empty scope reading everyone, drop the category, drop the window, admit every type under a follow scope,
ignore the meeting point, fall back to the viewer's position with no meeting point, keep blocked ids, count an
invitee as crew, truncate silently, search buddies by the whole phrase, list every buddy for an operator-only global
query) are all killed.

### 44.4 Rows

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G116 | W | **C** | All three operators now constrain the search bar's candidates, inside the viewer's own edges, fail-closed (`artifacts/api-server/src/lib/inputAssistance/searchScope.ts:307#export async function planSearchScope(`, `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:558#if (scopeIds !== null) query = query.in("id", [...scopeIds]);`); proven by `artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:230#S1 only the viewer's follows`. 44.2–44.3. |
| G283 | W | **C** | The buddy arm reads the asked service category and window and filters on them, over the eligibility resolution B03 built, on the mounted search bar as on Discovery (`artifacts/api-server/src/lib/inputAssistance/searchScope.ts:154#export function buddyServiceCategoryFor(`); proven by `artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:362#B1 buddy_service: a buddy approved only for food`. 44.2–44.3. |

**Not moved.**
- **G98 stays `W`.** `RelationshipFit` is a §15 score TERM. An explicit operator now scopes the candidates, but no
  implicit relationship term ranks a general search; that is still absent outside recipient search.
- **G71 stays `W`.** The category and availability legs now hold on every path, and the safety leg was built by B03.
  Payment eligibility has no producer (AR-W11A-1: no processor), and the launch leg is
  `discovery_buddy_launch_gate_enabled` (2360), seeded FALSE. census-discovery's B03 is unchanged for the same reason.

### 44.5 Headline, restated after 44.4

| bucket | §43.7 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 311 | 313 |
| BUILT-BUT-WRONG | 49 | 47 |
| NOT-BUILT | 9 | 9 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **313 BUILT-AND-CORRECT, 47 BUILT-BUT-WRONG, 9 NOT-BUILT, 4 CANNOT-VERIFY**.

### 44.6 Proposed rulings (lead to confirm)

- **W-SCOPE-1 — which types a relationship operator admits.** "people I follow" serves PEOPLE only (a place has no
  follow edge). "with my crew" narrows people to the crew and searches other types by the query's subject, unscoped
  (the crew is the company, not the subject). "near our meeting point" ranks every type from the viewer's current or
  next meeting point; with none, nothing is served rather than falling back to the viewer's own position.
- **W-SCOPE-2 — parse category → buddy service.** Only unambiguous families map (food; bars, clubs and live music →
  nightlife; museum → culture; spa → wellness; market → shopping). Beach, park and viewpoint constrain nothing, as
  `buddyAskFrom` already does for a non-service intent.
- **W-SCOPE-3 — operators are applied whatever the parse's §19 confidence.** The phrases are explicit multi-word
  patterns, the raw query's "SEARCH FOR" completion row is still served, and a scope only removes candidates.

## §45 — 2026-10-11 (wave W, lane input-fields): the empty Gem location field's map point and add-new, Trip stops on the empty global field, and "In your Trip" / "Saved" on typed rows; THREE ROWS MOVE `W → C`

*Measured on branch `claude/wave-w-input-fields`, from `main` at `bd25e2745` (main `2281c4c54` merged in).
`head_commit` is not re-declared. No
migration, no flag, no database read or write. Every table read here is in production (`discovery_places`,
`discovery_place_saves`, `trips`, `trip_members`, `trip_plan_items`, `blocks`; §41.2). The grading rule is §42.20's:
`C` only when a user reaches the behaviour end to end on a mounted surface.*

### 45.1 G90 — the Hidden Gem location field before the first character

§14 gives this field "Current area, map point, nearby canonical places, add-new flow". The current area and nearby
places came with §41. The map point and the add-new flow were offered only after a typed query failed to match
(`buildUnresolvedAddress`). They are now offered on the empty field too:
- The server adds "Drop a pin on the map" (`drop_pin`) and "Add a new Gem" (`create_entity`, empty name) to the empty
  answer (`artifacts/api-server/src/lib/inputAssistance/creation.ts:711#export function buildZeroStateLocationActions(`,
  wired at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:400#const zeroActions = buildZeroStateLocationActions(`).
  The gates are the failed-match rows' own: the context must be `hidden_gem_location`, the policy must allow `action`
  rows and claim a zero state, and the add-new row needs `hidden_gem` in the policy's entity types. Neither row carries
  a coordinate (the field is `sensitive_location`). Both sit below the places and are never capped out by them.
- The shared picker lists them on the empty field only for a caller that consumes them
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:573#if (!showSearch && zeroActionAt >= 0 && assistContext`).
  The Gem wizard consumes both
  (`travel-buddy-standalone/app/gems/submit.tsx:267#onApproximateArea={(area) => applyApproximateArea(area, update)}`):
  "Drop a pin" opens the step's own map (`travel-buddy-standalone/src/components/location/GpsLocationCapture.tsx:57#if (typeof openMapRequest === 'number' && openMapRequest > 0) setPickerOpen(true);`),
  and "Add a new Gem" hands the person the step's City field.
- `minChars` stays 2. It governs typed text. The zero state runs because `zeroStateAssistance` is true, as §41.3 says.

Proof:
- Server, through `POST /input-assistance/suggest`:
  `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:245#offers 'Drop a pin on the map' (drop_pin) and 'Add a new Gem'`,
  `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:264#NO row on the empty sensitive field carries a coordinate`,
  `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:270#a full page of nearby places never caps the two actions out`,
  with controls for the other location fields and a typed query.
- End to end through the real wizard, picker and hook to `submitGem`:
  `travel-buddy-standalone/app/gems/__tests__/submit.zeroStateActions.component.test.tsx:283#closes the sheet and opens the map`
  (the placed pin is the Gem's point at submit) and
  `travel-buddy-standalone/app/gems/__tests__/submit.zeroStateActions.component.test.tsx:301#closes the sheet and hands over the City field`
  (the typed City is submitted, with no point).

### 45.2 G201 — the places a Trip contains, on the empty global field, kept for offline

§42.24 left the Trip half open: the device kept the Trip's destination city, never its places, and the server served
Trip-stop places only to the place picker, which no screen mounts and which is `server_required`.
- The empty `global_search` answer now carries the viewer's Trip places
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:449#const tripPlaces = await buildTripPlaceSuggestions(`).
  It uses the place picker's own source, so the rules are the same: owned or accepted-member Trips only, another
  member's private plan item withheld (OD-TRIP-3), live canonical places only, the block funnel, no position. A failed
  read is a partial refusal naming `trip_places`.
- The device keeps them in the G199 store
  (`travel-buddy-standalone/src/platform/input-assistance/services/localRecentsStore.ts:304#row.id.includes(':trip:place:')`),
  under every §42.24 rule: account-tagged, erased on account change, offline-allowed fields only, no position.
  A nearby place served beside them is not kept.

Proof:
- `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:300#the viewer's own Trip stop is offered as 'On your Trip'`,
  with private-item, not-my-Trip, no-membership and failed-read cases.
- Parity, the real gateway through the client's predicate:
  `artifacts/api-server/src/test/inputOfflineZeroStateParity.test.ts:168#is served and is kept, with no position`.
- Through the real SmartInput on the Wall pill's field, after a cold start with no network, never having been typed
  into: `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/smartInputTripContext.component.test.tsx:133#G201: a place on the viewer`.

**The argument the row asked for.** `global_search` is a place field: its policy names `place`, and the Wall pill
mounts it (`travel-buddy-standalone/src/features/wall/components/WallHeader.tsx:154#<SmartInput`). The four dedicated
place contexts stay `server_required`. That is the authority's privacy setting, and this pass does not change it.

**The row's third open item, "keyed by context rather than by entity", is moot.** The store keys a copy by field
context. Only one copy can ever hold places, so no place can exist twice under two keys. The pinned list of fields that
may keep zero-state rows is `city_picker`, `country_picker`, `global_search`, `neighborhood_picker` and
`trip_destination`
(`artifacts/api-server/src/test/inputOfflineZeroStateParity.test.ts:135#exactly the offline-allowed public ones`).
Of these, only `global_search` names `place` among its entity types
(`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:131#global_search: policy('global_search', {`). The
others name cities, countries and neighbourhoods. A Trip place is therefore kept in exactly one copy, the
`global_search` one. Keying by entity would matter only if a second offline-allowed place field existed, and adding one
is a policy change that the parity pin turns red.

### 45.3 G179 — "In your Trip" and "Saved" on a typed row

A typed place row inside the active Trip's city ranked higher and said nothing, and a saved place said nothing.
- After ranking, each typed PLACE row gets a closed `relationship`
  (`artifacts/api-server/src/lib/inputAssistance/relationshipLabels.ts:45#export async function annotateRelationships(`,
  called at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:955#return dropDeadRows(await annotateRelationships(`):
  - `'in_trip'` when the place is on one of the viewer's live Trips' plans. This is read from the plan items
    (`artifacts/api-server/src/lib/inputAssistance/zeroStatePlaces.ts:446#export async function viewerTripPlaceIds(`),
    not from the Trip's city.
  - Otherwise `'saved'` when the viewer saved it.
- Both reads are viewer-scoped and bounded to the ids already in the answer, so a label never adds a row.
- A field without personalization (the Gem fields) reads neither table.
- A failed read labels nothing from that read.
- The row renders the label as a badge on every surface that uses `EntitySuggestionRow`
  (`travel-buddy-standalone/src/platform/input-assistance/components/suggestionBadges.ts:95#export function relationshipBadge(`).
  A value this build cannot name renders nothing.

Proof:
- `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:333#a place on the viewer's Trip plan says 'in_trip'`
  and `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:339#a place the viewer SAVED says 'saved'`.
- The row's own control, "a non-member and an unsaved row carry neither":
  `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:357#in the Trip's CITY is not in the Trip`
  and `artifacts/api-server/src/test/inputAssistanceTripContextAndGemZeroState.test.ts:363#another person's save, another member's PRIVATE plan item`.
- On the Wall pill: `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/smartInputTripContext.component.test.tsx:163#G179: a typed place on the viewer`.

The search platform golden fixture is byte-identical (42/42). None of its gateway cases serves a place row to a field that
allows personalization, so it shows no extra read.

### 45.4 Mutation evidence

- Server: 17 mutants. 16 are killed: the action builder emptied, its context, zero-state, `action` and entity gates
  dropped, the rows not appended, capped by the places, Trip places dropped from the global answer, the annotation not
  called, its personalization gate dropped, private plan items counted, saves not viewer-scoped, saved outranking the
  Trip, plan items read from every Trip, and the client's `:trip:place:` arm dropped or widened to every place.
  One is equivalent: "a failed plan read labels from what came back", because a failed read returns no rows.
- Client: 11 mutants, all killed. They cover the picker never listing the actions, the picker listing them without
  a consumer, the picker dropping its answered-text guard (a typed answer's failed-match pin lent to the empty field), `onDropPin`, `onAddNew` and `openMapRequest` each unwired, the map opening on any value, the badge
  dropped or rendering any string, and the Trip-place retention arm dropped.

### 45.5 Rows

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G90 | W | **C** | All four of §14's Gem-location zero-state items reach the empty field of the mounted Gem wizard. The map point and the add-new flow are served there (`artifacts/api-server/src/lib/inputAssistance/creation.ts:711#export function buildZeroStateLocationActions(`) and consumed end to end to `submitGem` (`travel-buddy-standalone/app/gems/__tests__/submit.zeroStateActions.component.test.tsx:283#closes the sheet and opens the map`). 45.1. |
| G179 | W | **C** | Typed place rows carry the viewer's relationship: on a Trip's plan, read from the plan items, or saved. Both lookups are viewer-scoped over the ids in the answer (`artifacts/api-server/src/lib/inputAssistance/relationshipLabels.ts:45#export async function annotateRelationships(`), and the badge renders on the Wall pill. A non-member and an unsaved row carry neither. 45.3. |
| G201 | W | **C** | The Trip-scoped half: the viewer's Trip places reach the empty Wall field and are kept for it offline (`travel-buddy-standalone/src/platform/input-assistance/components/__tests__/smartInputTripContext.component.test.tsx:133#G201: a place on the viewer`). `global_search` is the one offline-allowed place field (45.2). |

**G361 stays `W`, six of seven steps.** Its last step is §53's "Prefetch Bangkok neighborhoods / airports / saved
places → next Trip fields inherit". The Trip form still mounts no assisted field after the destination. The natural
one, `trip.stop.place`, is unmounted (cluster A-3). A prefetch from the Trip form would also run before the Trip
exists. The shared cache key carries no Trip or session, so a dependent Trip field would get a first answer from
before its Trip. Declaring the edge now would give a stale answer or none. **PROPOSED RULING W-IF-1:** build G361 with
A-3's `trip.stop.place` mount. Key a Trip-scoped field's cached zero state by its Trip id, and prefetch on the Trip
page once the Trip exists, not on the create form.

### 45.6 Headline, restated after 45.5

| bucket | §44.5 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 313 | 316 |
| BUILT-BUT-WRONG | 47 | 44 |
| NOT-BUILT | 9 | 9 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **316 BUILT-AND-CORRECT, 44 BUILT-BUT-WRONG, 9 NOT-BUILT, 4 CANNOT-VERIFY**.

## 46 — 2026-10-15: G98's implicit relationship term reaches the mounted search bar

Measured against `8b2ce063016b38b9b9d5460ee384908fe0163eef` with the accompanying
code and tests. No new `head_commit` is declared. No database, feature flag or
deployment was changed; this is code-path evidence, not production certification.

### 46.1 The missing behavior and its limits

Section 44.4 correctly distinguished explicit relationship filters from an implicit
score term. A person's existing `actionState.isFollowing` evidence now supplies that
term for traveler and buddy candidates in fields whose policy allows personalization.
The gateway passes that permission at
`artifacts/api-server/src/lib/inputAssistance/gateway.ts:699#allowPersonalization: personalizationOn,`.
The term is applied in
`artifacts/api-server/src/lib/inputAssistance/projection.ts:107#applyRelationshipFit(`,
using
`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:599#export function applyRelationshipFit(`.

The boost is 0.05, bounded by the existing signal ceiling while preserving exact
matches. This is a conservative tuning default, not a calibrated relevance claim.
It reorders existing eligible people only: no new candidates, additional database
reads, or relationship fields in the response. Absent, malformed, failed or
non-viewer follow evidence gives no boost. Blocking and discovery opt-out still
exclude candidates before ranking, and privacy/feasibility penalties follow boosts.
Non-personalized fields remain unchanged. Spec section 15 names RelationshipFit
without requiring an exhaustive list of relationship categories or numeric weights;
section 18's explicit crew/follow operators remain G116's separate contract.

### 46.2 Proof through the mounted path

- The authenticated HTTP route uses `discovery.search` and the same client
  capabilities as the mounted search screen. With the same query and eligible
  candidates, following Dan changes their order; removing the follow restores it.
  The username-field control remains unchanged:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1692#describe("G98 RelationshipFit`.
- The real search screen and hooks request that field and preserve the returned
  People order, with a no-follow control:
  `travel-buddy-standalone/app/__tests__/search.experiences.component.test.tsx:309#describe('SearchScreen`.
- The actual suggestion panel renders both possible orders without sorting them:
  `travel-buddy-standalone/src/components/search/__tests__/SearchSuggestionsPanel.refusal.component.test.tsx:164#describe('SearchSuggestionsPanel`.
- Four regressions failed before the implementation. Removing the gateway wiring
  fails the HTTP proof; adding alphabetical sorting in the client fails the mounted
  proof. Both mutations were restored. The final related runs pass 236 server tests
  and 14 component tests. Independent review also exercised the score and privacy
  boundaries. These are controlled tests, not a real-device or provider trial.

### 46.3 Row move

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G98 | W | **C** | The implicit general-search score term missing in 44.4 now operates on viewer-scoped follow evidence, and the real HTTP route, mounted search screen/hooks and rendered panel preserve its ordering (46.1–46.2). No additional G98-specific owner or rollout prerequisite was found. This meets 42.20's mounted-path rule; it does not claim every possible relationship category or an empirically optimal weight. |

### 46.4 Headline for this correction

| bucket | §45.6 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 316 | 317 |
| BUILT-BUT-WRONG | 44 | 43 |
| NOT-BUILT | 9 | 9 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **317 BUILT-AND-CORRECT, 43 BUILT-BUT-WRONG, 9 NOT-BUILT, 4 CANNOT-VERIFY**.
Only G98 moves. Other verdicts and their settlement conditions are unchanged.

## §47 — 2026-10-15: native bootstrap guidance superseded; JS safety is not native proof

This is a bounded evidence correction against `5b2a20fdaaafb6805467b4284ae2ac2e63ccdf70`, not
a regrade, new `head_commit` or re-verification of the preceding historical assertions.
The shared JS recognizer now checks abort before/after permission, holds a per-module capture lock
until `end`, removes stale listeners after failure and passes the selected language into the capability
query. Those changes address lifecycle/session isolation at the adapter boundary; synthetic-module
tests are not an OS or device privacy witness. The integrated shared hook admits partial/final
callbacks only for the current mounted session, invalidates before aborting a superseded session and
cleans up on recognizer replacement/unmount. Normal stop preserves the current final result. The
Wall control stops a hold on disable/background/inactive without automatic restart. Exact files and
reported regressions are in `docs/ops/small-area-corrections-20261015.md`.

**§34.5's direct `ExpoSpeechRecognitionModule` bootstrap recommendation is unsafe as written and
is superseded, not conditionally ready to install.** Parent review found that unpatched 3.1.3 uses
default-locale capability on iOS rather than the selected locale, and Android API 31/32 can report
local support although local-recognizer selection starts only on API 33+. A selected-language
argument and `requiresOnDeviceRecognition` option alone are not proof of upstream compliance.
This pass records that review finding without claiming an independent native/vendor reproduction.

The subsequent independent native-readiness report also reproduces iOS deferred startup surviving
stop/abort, even after `end`, and initializer error without terminal `end`. Extracted/stubbed Swift
scenarios establish a native lifecycle defect, not device acceptance. That cancellation/termination
contract must be corrected before integration; JS checks do not cancel already-launched native tasks.
Shim-backed Swift compilation is not real Expo linking, and Android JDK 17/SDK 36 were unavailable.
Thus code correctness and real native integration, not just device proof, remain blocking.

Native dependency, bootstrap, config plugin and provisional vendor patch are **excluded** from this
release. No native import, package or lock change is authorized by this section. A reviewed adapter
contract and upstream/native resolution, owner approval, a native build and actual locale/API-level
device proof are still needed. No cloud fallback or consent-policy change is introduced. Existing
resolver refusal remains preferable to an unproved local-processing claim. All Input verdicts and
W71 are unchanged; no untouched historical assertion is newly certified.

## §48 — 2026-10-16: bounded paste, capacity and overnight corrections. NO ROW MOVES

This is a review of the current local correction, not a full recensus, new
`head_commit`, rollout or re-certification of historical measurements. G46 and
G158 remain W; all other grades, counts, flags and authorization contracts are
unchanged. The three displaced structured-value anchors above now point to the
same parser/builder statements, not to new evidence for an old promotion.

Malformed percent-encoding in a candidate event-link path is caught locally
(`artifacts/api-server/src/lib/inputAssistance/pasteEventLinks.ts:71#try { const id = decodeURIComponent(m[1]!);`).
It cannot abort the paste batch. Host recognition, share-token handling and
viewer checks are not widened; a parsed identifier is not permission to view.

Capacity parsing validates the prefix of each whole-number match
(`artifacts/api-server/src/lib/inputAssistance/structuredValues.ts:223#function extractPartySizes(text: string): number[] {`).
Detected signed, fractional or grouped fragments withhold the entire capacity
kind instead of turning an unsupported number into a suffix count or silently
choosing a different count. Ordinary word punctuation remains accepted:
`Dinner,6 people` names six, while `6 people,8 people` is ambiguous and withheld.
This is a bounded grammar correction, not support for arbitrary numeric notation.

The creation helper respects an explicit end date and otherwise infers an
overnight end only from a valid start calendar date
(`travel-buddy-standalone/src/platform/input-assistance/creation/structuredValues.ts:103#patch.endDateStr = value.endDate ?? eventTimeEndDate(value, form.startDateStr);`,
`travel-buddy-standalone/src/platform/input-assistance/creation/structuredValues.ts:118#function eventTimeEndDate(value: EventTimeValue, startDateStr: string): string {`).
No start date is invented, invalid dates are not normalized into valid dates,
equal clocks do not acquire an unapproved 24-hour meaning, and application still
requires the user's tap. These changes do not rewrite the title.

Bounded independent validation covered the final structured helper/API cases
(34 passing), the unchanged paste-link suite (15), the client helper (20) and
mounted creation flow (7); these are overlapping with parent integration, not
additional production witnesses. The mounted runner's teardown warning is not
native-device proof. Broader Input semantics, existing activation/owner gates
and §47's native-readiness blockers remain; no hosted operation was performed.

## §49 — 2026-10-16: Event location reaches the existing Input pathway. NO ROW MOVES

This records the accepted five-file local slice and independent review, not a
new `head_commit`, production deployment, policy decision or all-fields closure.
G6, G16 and G18 remain W; every other grade and historical headline is unchanged.
The live inventory now has **26 records: 14 mounted, 12 registered_unmounted**.
Only the `event.location` record changed; the old 24/8/16 source-header count is
historical. The separate EventComposerSheet is not migrated by this slice.

The actual Event wizard opts its existing picker into `event_location`
(`travel-buddy-standalone/app/events/create/index.tsx:1071#assistContext="event_location"`),
with the registered `event.location` field and only bounded surface metadata.
It reuses the real picker, assistance hook, scheduler/cache, authenticated HTTP
adapter and existing draft transport. Private draft description, Trip and circle
fields are not sent as Input query context; no provider, permission or policy is added.

The adapter now consumes the server's existing discriminated venue binding
(`travel-buddy-standalone/src/platform/input-assistance/geographic/geoSuggestions.ts:51#function canonicalVenuePlace(`).
It preserves venue identity, known city/country, venue coordinates and timezone,
including genuine zero coordinates; it refuses source/target mismatches and
non-place or precision-restricted rows rather than making a label-only substitute.
It does not infer missing facts from the subtitle, city identity or city centroid.
The Event consumer withholds the shared helper's venue-name-as-city fallback
(`travel-buddy-standalone/app/events/create/index.tsx:1083#const canonicalVenue = place.source === 'canonical' && place.type === 'place';`).
Canonical replacement clears the previous point/timezone. Editable city/country
retain existing manual/conflict semantics, not a new venue-provenance guarantee.
The existing Keep mine / Use this place choice remains explicit.

The local generation/owner-scope guard fences Event form adoption and deferred
confirmation (`travel-buddy-standalone/app/events/create/index.tsx:170#const locationSelectionCurrent =`).
Query, close, target, account/privacy-scope and lifetime invalidation are exercised
through the mounted path; healthy same-owner behavior and legacy/manual fallback
remain. Typing alone causes no new draft write or publication. Existing autosave,
draft load/write functions and Next payload construction are byte-identical.

The real screen/picker/hook/HTTP/draft test asserts the exact accepted payload
(`travel-buddy-standalone/app/events/__tests__/create.locationAssistance.component.test.tsx:191#test('actual Event location uses the existing Input HTTP contract, not private draft context or implicit writes',`).
Independent review passed the new 32 mounted cases within 76 client cases across
seven suites, and 76 node cases including the real server-projector-to-mapper
probe. Nineteen additional private lifecycle/JSON/selection controls also passed;
their 51-case fixture includes the same 32, not another 51 unique witnesses.
Five selected files had zero type diagnostics and the existing mock/import guards
passed. The neighboring runner's existing teardown warning and private-fixture
Expo/act warnings are disclosed, not treated as device or clean-teardown proof.

Shared-picker resolution, recents, selection-history and prefetch side effects
precede the Event callback and are **not** certified owner/lifetime-safe here.
General wizard autosave/account safety, draft-reload metadata, published-event
timezone persistence, native GPS and live-provider behavior remain outside this
acceptance. No database, schema, flag, provider, activation or retention/privacy
contract changed. The remaining twelve inventory mounts and cross-app convergence
still require their own connected evidence and applicable policy/owner decisions.

## §50 — 2026-10-16: accepted recent-place owner/cache/transport boundary

This accepts only the local recent-place hook correction and independent review.
It changes no grade, floor, headline, `head_commit`, ACK, flag or deployment claim.
Section 49's Event-location inventory remains **26 records: 14 mounted,
12 registered_unmounted**; no additional field was mounted by this correction.

The shared cache retains its original owner/session/discovery-scope lease, and
the synchronous reader refuses an expired lease before a replacement account's
first render (`travel-buddy-standalone/src/hooks/useRecentPlaces.ts:43#function readCache(): Place[] {`,
`travel-buddy-standalone/src/hooks/useRecentPlaces.ts:142#const recents = useSyncExternalStore(subscribeCache, readCache, readCache);`).
Account, session and privacy changes revoke old reads and cached history. Known
anonymous history requires an observed initial null session or signout, not a
null token, default scope or failed token lookup
(`travel-buddy-standalone/src/hooks/useRecentPlaces.ts:76#supabase.auth.onAuthStateChange((event, session) => {`).
An unknown-owner save is not replayed under a later account.

Read and save operations capture authority before token waits, using a disposable
token-attempt lease separate from the retained cache lease
(`travel-buddy-standalone/src/hooks/useRecentPlaces.ts:149#const load = useCallback(async (automatic = false) => {`,
`travel-buddy-standalone/src/hooks/useRecentPlaces.ts:202#const saveRecent = useCallback(async (place: Place, usedFor?: string) => {`).
A transient token failure can therefore preserve the current owner's optimistic
offline history without permitting a POST. Stale token/header/body completions
cannot refill a replacement scope; read generation and cache revision prevent an
old read from overwriting a newer load or selection. Closing a picker leaves
a started save with its original session. Other pickers keep that selection
until the write finishes and a fresh read can replace it. Existing ten-item dedup/cap,
exact place/usedFor payloads, genuine empty results and same-session refresh stay
compatible. The hook is connected to the existing picker, not an unused helper
(`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:224#const { recents, saveRecent } = useRecentPlaces(visible);`).

Review passed the **unchanged original 20**, **33 independent private probes**
and **140 focused tests** (42 durable hook cases plus 98 owner/session neighbors).
These sets overlap: the durable 42 includes the original 20, and repeated runs
are not additional guarantees. The actual hook, freshToken, owner observer and
cache execute against controlled auth/HTTP boundaries. The authorized test-only
configuration adapter also passed all 42 without environment keys, with original
assertions unchanged; selected hook/test types had zero diagnostics. Exact hashes,
commands, before-proof and logs are retained in
`/private/tmp/recent-place-owner-independent-review-20261016.txt`.

**Shared-picker acceptance is separately pending.** Two production findings are
under repair: a consumer exception can replay GPS selection as a fallback, and
alternate callback chains can continue after reentrant scope invalidation. Two
picker privacy-invalidation test expectations still require removal of an obsolete
expected POST; auth-fixture compatibility also needs its own integrated rerun.
The reviewed same-run snapshot had 90 passing / 11 failing tests, not an all-picker
pass. This recents acceptance neither resolves those findings nor changes §49's
bounded Event acceptance. Selection-history/prefetch and shared resolver internals
remain outside the accepted recent-place boundary.

Ownership is captured at saveRecent invocation, not inferred from an older picker
gesture. An already-dispatched original-owner POST may still commit after
revocation; abort is not rollback. No new transport deadline, exhaustive Place
schema validation, server read-honesty/authorization guarantee, native/provider
proof or cross-app convergence claim follows. No hosted or database operation.

## §51 — 2026-10-16: bounded picker and canonical resolver follow-up

The two shared-picker findings recorded in §50 are repaired and independently
accepted. Consumer callback failure no longer repeats GPS selection through the
reverse-geocode fallback; alternate zero-state callback chains recheck their
captured context before continuing. The original 29-case private review remains
unchanged and passes, with 100 overlapping repository cases also passing.

The separate canonical resolver repair is independently accepted for captured
owner/session authority, token-await dispatch fencing, response adoption and
cached-result ownership. Its 264 author/neighbor cases and 44 independent probes
pass; the same 44 probes against the preserved old resolver produce 37 behavioral
failures and seven healthy controls. Unknown or retired authority cannot become
a resolver POST or warm a replacement session's cache. Existing canonical input
pass-through and fail-soft raw-place return remain.

This does not certify the whole picker session lifecycle. A same-owner replacement
session retires the resolver but the unchanged picker gesture can still adopt its
original unresolved fallback under the replacement session. Closing/unmounting
alone does not revoke shared authentication authority or cancel an already-issued
request. Four broader Gem consumer fixtures remain failing outside the resolver
path and require separate reconciliation; they are not counted as passing.

Evidence: unchanged review reports
`/private/tmp/input-picker-repair-independent-review-20261016.txt` and
`/private/tmp/canonical-resolver-owner-independent-review-20261016.txt`.
No grade, hosted state, provider convergence, server authorization, hard deadline
or complete wizard/history/prefetch guarantee changes.

**Known limit (picker session lease, 2026-10-16).** For a signed-in viewer the
picker leases its gesture from the observed owner session
(`travel-buddy-standalone/src/services/messagingOwnerRequest.ts`), and that lease
goes stale only when the SDK auth listener fires. If the SDK persists a
replacement session before notifying listeners (auth-js `signInWithPassword`
saves the session, then notifies), a concurrent canonical resolve can read the
new session first, retire only its own request and return the raw place, which
the picker cannot tell apart from an offline fallback; the raw place can then be
adopted under the new session. Closing this needs a resolver signal that
separates "session mismatch" from "offline"; it is documented, not fixed.

## §52 — Row moves, 2026-10-17: re-grade after the integration batch (PR #762). G127 moves `N → W`; G203 and G71 are restated

Measured on `claude/census-regrade-20261017` at `e1e097cfe`, the commit that integrated the 2026-10-15/16 main-app
correctness batch. That commit's own acknowledgement says no verdict was re-measured. This section does that for
this census. It changes no code, test, flag, migration or database, and declares no new `head_commit`.

**Method.** The 52 open rows (43 `W`, 9 `N`) were listed with `CENSUS_INTEGRITY_DUMP=N,W`, and each row's latest
statement was read. The batch's Input files were mapped to the rows they could move, using the builder handbacks
dated 2026-10-16. The same was done for the `C` rows whose cited files the batch changed. Every suite named below
was re-run on this tree. A row moves only where its own requirement is now met, or (for `N → W`) where the thing now
exists but is incomplete.

### 52.1 What the batch changed here, and why most of it moves nothing

| batch work | rows it bears on | outcome |
| --- | --- | --- |
| Shared-picker session lease, selection lifetime, fixture and review repairs; canonical-resolver and recent-place owner fences (§50, §51) | G6, G16, G18; `C` rows G200, G226, G358 | **No move.** This is lifecycle safety on existing engines, not migration onto the platform, as every handback says. The engine ratchet still exempts thirteen engines at a ceiling of thirteen (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:97#const ENGINE_CEILING = 13;`, 8/8). The field inventory still holds 26 records, 14 mounted and 12 registered but unmounted. The `C` rows' picker suites pass: GlobalPlacePicker selection-lifetime, canonical-transport-owner, zero-state and location-door suites with the 11 `useInputAssistance` hook suites, 203/203. |
| `useInputAssistance` request lifecycle: one shared scheduler, an account epoch, a session-scoped cache key, and a 401/403 cache clear | `C` rows G205–G208, G217, G347, G203 | **No bucket change.** G206, G207, G217 and G347 were already repointed in place, with anchors, at the scheduler. G203's evidence was not, and its sentence is now false; it is restated in 52.2. |
| Map search on Input's scheduler; share-sheet lifecycle fences | G6, G16 | **No move.** Map search, `ShareSheet` and `DiscoveryShareSheet` are still named engines. Map search "still owns requestMapSearchPage fetching" (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:109#'src/components/map/MapSearchSheet.tsx':`). |
| Event location (§49); paste event links and structured values (§48) | G6, G16, G18, G46, G158 | **No move.** One more field is connected; it is not all fields. G46's and G158's flags are still seeded FALSE (3690, 3691), and neither migration is in the production ledger. Under §43's rule both stay `W`. Suites: 15/15 paste links, 34/34 structured values. The mounted location, structured-value, recent-place, resolver, share-sheet and map-search suites passed together, 187/187. |
| Prefetch scope fence | G209 (`C`), G361 (`W`) | **No move.** G361 still needs a prefetch from the Trip flow, and `trip.stop.place` is still unmounted (§45.5). |
| Telegraph / Input document reconciliation | none | Citations were relocated only, and no grade changed. |
| Buddy payment eligibility (census-discovery B03, §128) | G71, G127, G283 | G127 `N → W` and G71 restated, in 52.3. G283 is already `C` (§44). |

Three `C` rows keep their verdict but now carry stale bare line numbers.

- G29 and G205 say the debounce is "consumed at" line 292 of the hook. Line 292 is now `setLoading(true)`. The
  debounce is consumed where the scheduler is armed
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:511#}, policy.debounceMs);`).
- G309 points at line 166 for the request-started event. The event is now emitted inside the scheduled callback
  (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:329#emitInputEvent('suggestion_request_started'`).

The claims are true. Only the pointers moved.

### 52.2 G203: the cell's evidence is false, and the verdict holds on different evidence

The cell reads *"degrades a 404/offline to `unavailable` and clears the list"*. The hook no longer clears it.
Offline, it keeps the field's licensed local rows (§30.4, §32). The question is whether any kept row can be AI
assistance. It cannot, for four separate reasons:

1. **The client has no AI producer.** The mounted AI surfaces get proposals only from the gateway, and only after
   the user opts in (`travel-buddy-standalone/src/hooks/useAiWritingAssist.ts:94#aiAssist: active ? true : undefined,`).
   No model ships in the client, and no client module builds an `ai_suggestion` row.
2. **No AI field may keep rows offline.** The offline arm keeps rows only when the offline policy licenses them
   (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:444#const mayRetain = offlineSurfaceAllowed(policy.offlinePolicy);`,
   `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:445#const degradedRows = mayRetain ? offlineLocalRows(policy, trimmed, local ?? []) : [];`).
   Only `static_dictionary`, `cached_local` and `recent_only` are licensed
   (`travel-buddy-standalone/src/platform/input-assistance/contexts/policyFallback.ts:280#export function offlineSurfaceAllowed(`).
   Each of the six AI contexts is either `unavailable` or the `server_required` default. `trip_title`, `event_title`
   and `event_description` are `unavailable` (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:194#offlinePolicy: 'unavailable',`,
   and the same line at 222 and 229). `caption`, `plan_title` and `compass_prompt` take the default
   (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:119#offlinePolicy: seed.offlinePolicy ?? 'server_required',`).
3. **A licensed field's kept rows are never AI rows.** The prefix tier and the local zero state reuse only entity,
   recent, personalized and structured-value rows.
4. **The cache cannot replay one on a mounted AI field.** Only `public` fields use the 60-second exact-text cache
   (`travel-buddy-standalone/src/platform/input-assistance/services/suggestionCache.ts:86#const CACHEABLE_PRIVACY_CLASSES: ReadonlySet<PrivacyClass> = new Set<PrivacyClass>(['public']);`).
   The two mounted AI fields are raised to `viewer_scoped`: `trip_title`
   (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:443#trip_title: 'viewer_scoped',`) and
   `compass_prompt` (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:445#compass_prompt: 'viewer_scoped',`).

Tests re-run on this tree:

- the offline suite, 12/12, including
  `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:258#test('§32: a SERVER_REQUIRED field renders nothing offline — the gate still holds'`;
- the local-tier suite, 6/6, including
  `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.localTier.component.test.tsx:177#test('§29: an uncacheable (personal) field never READS a local list, even one already cached'`;
- the race-and-cache suite, 24/24, including
  `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/raceAndCache.test.ts:243#test('narrowToQuery: a completion / correction / AI row is NEVER reused'`;
- the local zero-state suite, 10/10, including
  `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/localZeroState.test.ts:204#test('a row that is not an ANSWER is never replayed into an empty field'`;
- the local dictionary suite, 33/33, which holds the licence map to `offlineSurfaceAllowed` for all five offline
  policies.

**A limit, not a defect today.** `caption`, `event_title` and `event_description` are `public`. If an AI writer were
mounted on one of them, its exact-text cache entry could replay an identical earlier server answer for up to 60
seconds, without checking whether the network is up. No such writer is mounted. `post.caption` and
`event.description` are unmounted, and the mounted `event.title` never sends `aiAssist`. The only callers of the AI
hook are the Trip title (`travel-buddy-standalone/app/trip/new.tsx:89#const titleAi = useAiWritingAssist({`) and the
Compass prompt.

### 52.3 G127 `N → W`, and G71 restated

G127's cell says *"the only buddy predicate reachable from the suggestion path is still `buddy_verified_at IS NOT NULL`"*.
That has been false since §44, and the batch adds the remaining leg.

- The gateway's buddy type runs `searchTravelers` as a buddy search
  (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:2358#const raw = await searchTravelers(sc, q, userId, blockedSet, ageRestrictedSet, 0, pool, true, ctx);`).
- That search consults the owning domain's eligibility read, with the asked service and window
  (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:583#const peopleGate = await readDiscoveryPeopleGate(sc, ids, userId, isBuddy ? buddyAskFrom(ctx) : null);`).
  Every buddy it refuses is withheld before ranking.
- Three tests prove this through the real gateway (inputAssistanceSearchScope suite, 30/30):
  - the category is enforced
    (`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:362#B1 buddy_service: a buddy approved only for food`);
  - the window is enforced
    (`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:374#B2 a buddy who closed every day of the asked window is withheld`);
  - an unreadable eligibility read withholds every buddy
    (`artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:381#B3 unreadable eligibility withholds every buddy and marks the serve partial`).
- Listing safety is part of the same read: active and admin-active listing, no risk hold or risk review, and no
  disablement. So is the batch's payment leg. With the launch gate on, it requires payment readiness, booking KYC,
  current adult identity, hosting standing and a verified, payable recipient in an enabled market. An unreadable
  source refuses. census-discovery grades that code as B03 (§128). Its suites were re-run here: eligibility 18/18,
  payments 11/11.

Why G127 is `W` and not `C`: the payment leg the owner defined (OD-INPUT-4) runs only behind
`discovery_buddy_launch_gate_enabled`. That flag is seeded FALSE (2360). With the seed, a buddy who is not
payment-ready is still suggested. Payments are also test-mode only (D-OWNER1004-8). The marketplace-launch leg is
behind the same flag
(`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:546#if (isBuddy && await buddiesWithheldByLaunchGate(sc)) return [];`).

### 52.4 Rows examined and left

- **Production, device or measurement evidence (the batch changed none of it):** G75, G85, G292, G306,
  G365–G367, G369, G372, G373, G368, G370, G263, G355, G320, G25, G5, G14, G322, G323, G326.
- **Flag seeded FALSE and not in the production ledger (§43's rule):** G46, G158, G229, G135, G303.
- **Owner approval or a missing substrate:** G163 (II-TM-A1), G190, G66, G67, G123, G177, G141, G142, G153, G192,
  G222, G237, G241, G53.
- **Code the batch did not reach:** G6, G16, G18 (52.1), G133, G134, G159, G160, G233, G351, G361.

One stale reason is noted and not restated, to avoid churn: G190's cell says the protected-place gate is consulted
by nothing in the Input layer. The search-protection pass now reaches the Input gateway behind
`discovery_search_protected_zones_enabled`, seeded FALSE, the flag census-discovery's B04 waits on. G190 stays `W`
on that flag.

### 52.5 Rows

| ID | from | **to** | evidence |
| --- | --- | --- | --- |
| G203 | C | **C** | The cell's "clears the list" is false: offline, the hook keeps licensed local rows. The verdict holds on new evidence (52.2). The client has no AI producer; proposals come only from the gateway on opt-in (`travel-buddy-standalone/src/hooks/useAiWritingAssist.ts:94#aiAssist: active ? true : undefined,`). Offline, rows are kept only under a licensing policy (`travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:444#const mayRetain = offlineSurfaceAllowed(policy.offlinePolicy);`). Every AI context is `unavailable` or `server_required` (`artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:194#offlinePolicy: 'unavailable',`, `artifacts/api-server/src/lib/inputAssistance/policyRegistry.ts:119#offlinePolicy: seed.offlinePolicy ?? 'server_required',`). Local tiers never reuse an AI row (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/raceAndCache.test.ts:243#test('narrowToQuery: a completion / correction / AI row is NEVER reused'`). Both mounted AI fields are `viewer_scoped`, so they are never cached. Proven by `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.offline.component.test.tsx:258#test('§32: a SERVER_REQUIRED field renders nothing offline — the gate still holds'` (12/12). Limit: an AI writer on a `public` field would need a connectivity check on its cache hit (52.2). |
| G127 | N | **W** | Now built on the suggestion path. The gateway's buddy search consults the owning domain's eligibility read (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:583#const peopleGate = await readDiscoveryPeopleGate(sc, ids, userId, isBuddy ? buddyAskFrom(ctx) : null);`). That read withholds an unapproved category, a closed window, a listing that is unsafe to show, and any buddy it cannot read. The gateway tests pass 30/30, including `artifacts/api-server/src/test/inputAssistanceSearchScope.test.ts:362#B1 buddy_service: a buddy approved only for food`. Not `C`: the payment, identity and hosting leg (OD-INPUT-4, built in the batch and graded as census-discovery B03) runs only behind `discovery_buddy_launch_gate_enabled`, seeded FALSE (2360). Payments are test-mode only (D-OWNER1004-8). 52.3. |
| G71 | W | **W** | Restated against what is left. The cell's "no service-category filter, no availability check, and no safety or payment eligibility gate" is false. Category, availability and listing safety hold on the gateway's buddy path (G127, G283). The batch built the payment leg (census-discovery B03, §128). **Still missing:** the launch and payment legs are both behind `discovery_buddy_launch_gate_enabled`, seeded FALSE (2360) (`artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts:546#if (isBuddy && await buddiesWithheldByLaunchGate(sc)) return [];`). Payments are test-mode only (D-OWNER1004-8). This row's own criterion asks for the flag to be observed ON in production. |

### 52.6 Scope note

- Watched: travel-buddy-standalone/src/services/messagingOwnerRequest.ts — now in this census's freshness scope (CENSUS_SCOPE, added by PR #762's CI fix), so the NOT-GRADED declaration is withdrawn; the reason it was cited stands: §51's known-limit paragraph names the shared owner-session lease only to locate a disclosed, unfixed limitation; it changes no grade, and no Input verdict row rests on that file.

### 52.7 Headline, restated from the rows

| bucket | §46.4 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 317 | 317 |
| BUILT-BUT-WRONG | 43 | 44 |
| NOT-BUILT | 9 | 8 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **317 BUILT-AND-CORRECT, 44 BUILT-BUT-WRONG, 8 NOT-BUILT, 4 CANNOT-VERIFY**. CONSTRUCTED is now
361 / 373 = 96.8 %. CORRECT is unchanged at 317 / 373 = 85.0 %. Only G127 changes bucket. G203 and G71 keep their
buckets on corrected evidence.

## Row moves — 2026-10-17 G203 hardening (wave 2)

The independent verifier of §52 accepted G203 at C but named its one latent path: the exact-text cache hit returns before any network attempt, and the cache write did not exclude AI rows, so mounting the AI hook on a `public` field (`post.caption`, `event.description`) would have replayed AI output offline for the cache's lifetime. That path is now closed in code, not by the absence of a mount.

| id | was | now | evidence |
| --- | --- | --- | --- |
| G203 offline AI replay | C | **C** | The shared-cache write skips any answer carrying an AI row: `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:356#!finalized.some((s) => s.type === 'ai_suggestion')`. Pinned by `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.aiNotCached.component.test.tsx:58#an answer carrying an AI row is shown but never written to the shared cache` (the AI row is asserted ON SCREEN, so the test cannot pass by the row being filtered first) and its control at `travel-buddy-standalone/src/platform/input-assistance/hooks/__tests__/useInputAssistance.aiNotCached.component.test.tsx:66#CONTROL: the same public field still caches an answer with no AI row`. 2/2 pass; with the guard removed the first goes red (1 failed, 1 passed), restored byte-identical. All 210 input-assistance jest tests pass. |

## Row moves — 2026-10-17 fixes (wave 3)

**G233, impersonation protections for people and businesses.** §8 left two holes and named what would close
them: "a handle/name index the suggestion path can consult without its target being present, and a verification
signal on business listings". Both are now built in one module that looks the target up. It returns the rows to
demote, and the demotion stays in `applyImpersonationRisk`, so a row is demoted once wherever its twin was found
(`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:458#!(r.id !== undefined && indexed?.has(r.id))`).

- **People, target outside the answer.** The index reads active, verified-or-official profiles whose handle folds
  to the same signature as a person row in the answer
  (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:160#export async function indexedImpersonators(`,
  `artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:199#.or('verified.eq.true,is_official.eq.true')`).
  No column stores the fold, so the read sends a case-insensitive pattern that every spelling of the signature
  matches, and the exact fold decides on what comes back
  (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:200#.filter('handle', 'imatch', pattern)`,
  `artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:121#export function confusablePattern(`).
  A row that is itself a genuine account is never demoted, which matters on the two projections that carry no
  verification flag
  (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:214#if (genuineIds.has(r.entityId!)) continue;`).
- **Every person path.** The generic path (global search, buddy search)
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:942#applyImpersonationRisk(diversified, await indexedImpersonators(sc, diversified, { userId }))`),
  @mentions, which took no impersonation term before
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:524#applyImpersonationRisk(refs, await indexedImpersonators(sc, refs, { userId }))`),
  and Telegraph recipients, the same
  (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:493#applyImpersonationRisk(boostedRecips, await indexedImpersonators(sc, boostedRecips, { userId }))`).
- **Businesses.** §8's "no venue row carries a verification flag" was false for `discovery_places`: its `verified`
  column exists (0029) and is in the 2026-09-22 production capture. Curated rows carry it, OSM-saved rows are
  written `false`, and no client can write it: since 2153, clients hold SELECT only, which census-discovery C28
  verified in production's catalog. An unverified listing whose name folds to an active
  verified listing's in the same city is demoted
  (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:278#.eq('verified', true)`,
  `artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:301#g.city === fact!.city`). Same city on
  purpose: two real venues in two cities can share a name. Venue names fold diacritics first
  (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:82#export function nameSignature(`).
- **Lookalike letters.** The fold used to drop a Cyrillic, Greek or Armenian letter drawn like a Latin one, so
  `@portava` spelled with a Cyrillic o never met `@portava`. It now maps them
  (`artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:405#const raw = foldLookalikeLetters(`,
  `artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:615#export const LOOKALIKE_LETTERS`).
- **Privacy.** A target outside the answer counts only if the viewer's own people search could show it: not
  blocked either way, not age-restricted, not opted out of discovery, not Invisible, active
  (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:231#const pool = ids.filter((id) => !blocked.has(id) && !ageRestricted.has(id));`,
  `artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:243#return new Set(pool.filter((id) => !hidden.has(id) && !gate.withheld.has(id)));`).
  A gate it cannot read drops every out-of-answer target. A listing outside the answer counts only if its
  submitter passes `searchPlaces`' own block rule.
- **Failure.** The index is a demotion source, never a filter. An unreadable read is logged and the answer keeps
  its within-answer score.
- **Cost, not measured.** A typed serve with person or place rows issues up to six bounded pattern reads per kind
  in parallel, plus one listing-facts read before the listing reads. The gate reads run only when a target exists
  outside the answer. Nothing here measures this against OD-INPUT-7's p95.

Proof. Each test runs through the real route or the real gateway with a fake client that applies `imatch`:
- target outside the answer, verified and official:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1904#an impersonator ALONE in the answer is demoted when its verified target exists`;
- privacy and fail-closed:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1931#PRIVACY: a target the viewer's own search could not show does not count`,
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1948#FAIL-CLOSED: a target whose visibility cannot be read does not count`;
- businesses:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2006#the verified listing leads its confusable copy when both match`,
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2014#the copy ALONE in the answer is demoted when the verified listing in its city exists`,
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2142#two copies in two cities: only the one beside the verified listing is demoted`;
- the pattern, including names in scripts the fold drops, which cannot crowd a real twin out of a bounded read:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2083#Tokyo and Bangkok cannot flood the read`;
- lookalike letters:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2195#end to end: a lookalike copy alone in the answer is demoted when its target exists`;
- @mentions and recipients:
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2254#@mention: the genuine account leads its confusable copy`,
  `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2277#Telegraph recipient: the genuine contact leads its confusable copy`.

Counts:
- Ranking signals 114/114 (85 before, 29 added). Golden 42/42.
- The 35 input-gateway neighbour suites: 901/901 (this includes the paste suite's two G159 cases below).
- With `gateway.ts` restored to HEAD, 12 fail: 10 behaviour tests and the golden's two gateway cases. Restored
  byte-identical.
- 32 targeted mutants, each red alone and each restored byte-identical. They cover every gate, every pattern
  clause, the city and verification rules, all three call sites and the lookalike fold.

`searchPlatformGolden`'s fixture was re-recorded (`SEARCH_GOLDEN_WRITE=1`) for this change. Compared
programmatically with HEAD:
- only the two gateway cases (`global_search`, `place_picker`) changed;
- their served bodies are identical;
- their read traces only gain the index reads;
- every other case is unchanged.

What this does not do:
- Hidden Gems are user spots, not business listings, and are not compared.
- A lookalike letter outside the map is dropped by the fold, as before.
- §8's "THE HOLE" test now pins the boundary of the rule: an impersonator with no genuine twin anywhere keeps its
  score. Its assertions are unchanged.

**G159, flight and hotel text when the receiving field supports those objects.** §42.22 built the read (a
hotel confirmation yields its property alone; flight text yields fixed copy) and named what kept it `W`: "It moves
to `C` when a field that takes a hotel (a place picker) mounts the paste surface." The Event location takes a
place, and it now carries the paste surface.

- **The mount.** The shared picker carries the paste surface on a field whose value is one place
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:589#const pasteContext = assistContext && SINGLE_PLACE_PASTE_CONTEXTS.has(assistContext)`,
  `travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:849#new Set<InputContext>(['event_location', 'place_picker', 'trip_stop_place'])`).
  The Event screen mounts that field (`travel-buddy-standalone/app/events/create/index.tsx:1071#assistContext="event_location"`), which is
  a server paste context (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:58#'event_location',`).
  A city field keeps its list paste in the Trip editor, and the legacy surfaces with no assist context get nothing.
- **The pick.** The review screen runs in a one-place mode. Only the first answer is pre-ticked, a pick replaces
  any other, and the rows are radios. The field receives the candidate itself
  (`travel-buddy-standalone/src/platform/input-assistance/paste/PasteReviewSheet.tsx:123#failed = onPick ? await pickOne(`,
  `travel-buddy-standalone/src/platform/input-assistance/paste/pasteReview.ts:224#export function pickedCandidate(`). It then goes
  through the same selection pipeline as a tapped row
  (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:595#await select(place);`). A pasted pick is not written to
  selection memory.
- **The read** is §42.22's: the booking is read before the line splitter
  (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:481#const booking = classifyTravelBooking(lines);`).
  On the Event location it resolves the property as a place candidate, and no other line of the booking is in the
  answer (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:1338#ONE item, resolved to the property as a place candidate`).
  Flight text is refused there too
  (`artifacts/api-server/src/test/inputAssistancePasteExtraction.test.ts:1352#flight text is refused on the place field too`).

Proof on the mounted screen, through the real Event screen, picker, review sheet and extract client (only
`fetch` is faked):
- `travel-buddy-standalone/app/events/__tests__/create.locationAssistance.component.test.tsx:469#G159: a hotel confirmation pasted into the Event location becomes the venue, after review`.
  The extract request carries the field's own context and id. Nothing is written before the pick. The location row
  shows the hotel, and the saved draft carries its name, coordinates, city, country and zone.
- `travel-buddy-standalone/app/events/__tests__/create.locationAssistance.component.test.tsx:490#G159: flight text is refused on the Event location`.
  Nothing can be picked and nothing is set.

Also:
- the one-place mode: `travel-buddy-standalone/src/platform/input-assistance/paste/__tests__/pasteReviewFlow.component.test.tsx:186#G159 one-place mode`;
- the controls: `travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.zeroState.component.test.tsx:355#a city field (the Trip destination) has no booking paste`,
  `travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.zeroState.component.test.tsx:367#a picker closed with the paste review open reopens without it`;
- the pure helpers: `travel-buddy-standalone/src/platform/input-assistance/paste/__tests__/pasteReview.test.ts:99#one-place field: the candidate handed over is the ticked one`.

Counts:
- Before the build: the two screen tests were red (`place-paste` not found), 2 failed and 32 passed.
- With the three client files restored to HEAD: jest 4 failed, 46 passed; node 2 failed, 4 passed. Restored
  byte-identical.
- Green: jest 50/50 across the three suites; node 6/6; the server paste suite 98/98.
- 15 targeted mutants, each red and restored byte-identical. They cover the mount, the context set, the selection
  call, the reopen reset, pre-tick, replace, role, hand-over, refusal, both copy lines and the three helpers.
- The app's 1,029 component suites (7,980 tests) and 55 input/location node files (586 tests) pass.

Limit: the review screen is a full-screen modal opened over the picker's own modal. That is proven under the test
renderer only; how it presents on iOS and Android is an unmeasured device question.

| id | was | now | evidence |
| --- | --- | --- | --- |
| G233 impersonation protections for people and businesses | W | **C** | People: a confusable copy is demoted below a verified or official account whether or not the account is in the answer (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:160#export async function indexedImpersonators(`, `artifacts/api-server/src/lib/inputAssistance/rankingSignals.ts:458#!(r.id !== undefined && indexed?.has(r.id))`), on global search, @mentions and Telegraph recipients (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:942#indexedImpersonators(sc, diversified, { userId })`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:524#indexedImpersonators(sc, refs, { userId })`, `artifacts/api-server/src/lib/inputAssistance/gateway.ts:493#indexedImpersonators(sc, boostedRecips, { userId })`), only against accounts the viewer's own search could show (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:243#!hidden.has(id) && !gate.withheld.has(id)`). Businesses: an unverified listing confusable with an active verified `discovery_places` listing in its city is demoted (`artifacts/api-server/src/lib/inputAssistance/impersonationIndex.ts:278#.eq('verified', true)`). Tests `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:1904#an impersonator ALONE in the answer is demoted`, `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2014#the copy ALONE in the answer is demoted`, `artifacts/api-server/src/test/inputAssistanceRankingSignals.test.ts:2254#@mention: the genuine account leads its confusable copy`; 114/114 + golden 42/42; 12 red with the wiring reverted; 32/32 mutants killed. Limit, stated: the case-insensitive handle pattern is proven against a JS-RegExp fake of the read, not against PostgREST's own (ARE) matching. |
| G159 flight and hotel text when the receiving field supports those objects | W | **C** | The Event location, a field that takes a place, now mounts the paste surface (`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:589#SINGLE_PLACE_PASTE_CONTEXTS.has(assistContext)`, `travel-buddy-standalone/app/events/create/index.tsx:1071#assistContext="event_location"`). A hotel confirmation resolves to the property alone (`artifacts/api-server/src/lib/inputAssistance/pasteExtraction.ts:481#const booking = classifyTravelBooking(lines);`), is reviewed as one pick (`travel-buddy-standalone/src/platform/input-assistance/paste/PasteReviewSheet.tsx:249#accessibilityRole={onPick ? 'radio' : 'checkbox'}`), and becomes the event's venue only when picked (`travel-buddy-standalone/app/events/__tests__/create.locationAssistance.component.test.tsx:469#G159: a hotel confirmation pasted into the Event location becomes the venue`). Flight text is refused, since no field takes a flight (`travel-buddy-standalone/app/events/__tests__/create.locationAssistance.component.test.tsx:490#G159: flight text is refused on the Event location`). Red before: 2 failed. With the client files at HEAD: 4 + 2 red. Green: jest 50/50, node 6/6, server 98/98. 15/15 mutants killed. |

### Headline, restated from the rows (wave 3)

| bucket | §52.7 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 317 | 319 |
| BUILT-BUT-WRONG | 44 | 42 |
| NOT-BUILT | 8 | 8 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **319 BUILT-AND-CORRECT, 42 BUILT-BUT-WRONG, 8 NOT-BUILT, 4 CANNOT-VERIFY**. CORRECT is now
319 / 373 = 85.5 %. G233 and G159 change bucket.

## Row moves — 2026-10-17 build and fix (wave 4)

Six NOT-BUILT rows are built this wave. None reaches `C`: each is dark behind a flag that is seeded FALSE, or
still lacks a source for one of its halves, and the row says which. No paid provider was added (OD-INPUT-6).
G141 and G142 stay `N` (see "Not moved" below).

**The operating-status pair (G123, G177).** A state may be shown or used only if something writes it and keeps
it current (`artifacts/api-server/src/lib/inputAssistance/operatingStatus.ts:41#export const OPERATING_STATUS_CONTEXTS`).
There are two such sources. Events: the RSVP capacity writer moves `events.state` between `open`, `full` and
`waitlist`, and the event search already reads it. `started` and `completed` are not used: the start transition
is owner-blocked, so a stored value is no evidence of anything happening now. Places: a Live Intelligence `closure.state` claim, read through the same gated
read the freshness label uses. The intel contracts rule a closure claim never a live label, so it is a ranking
input only. Before this wave, a closure claim fell through to the generic "Recently confirmed" label and got
the freshness boost, so a shut place was promoted. A `discovery_places` row has no hours column, and FSQ's
`open_now` is a static ingest value (D-67), so a place has no open/closed state that may be shown.

**The provider cluster (G222, G237, G153, G192).** One module federates provider candidates on the server
(`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:441#export async function buildProviderSuggestions(`).
It runs inside the gateway for the venue pickers only
(`artifacts/api-server/src/lib/inputAssistance/gateway.ts:638#suggestions.push(...(await buildProviderSuggestions(sc,`).
The one approved source is the free dataset the tree already holds: FSQ OS Places in `fsq_places` (migration
0184), behind that dataset's own flag `fsq_places_enabled`, seeded FALSE
(`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:177#export const APPROVED_PROVIDER_ADAPTERS`).
A read happens only inside a 25 km box around the request's position, or within the task's city. With neither,
nothing is read. The picker lists provider rows in their own attributed section, after the canonical matches
(`travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:550#items.push(...providerSectionItems(providerRows, gatewayById));`).

Shared fixture: the census-discovery §70 golden (`artifacts/api-server/src/test/fixtures/searchPlatformGolden.json`)
was re-recorded. Only "gateway place_picker zork" changed. Its served body is identical, and its read trace gains
one `feature_flags` read (the provider flag). Every other case is byte-equal.

| id | was | now | evidence |
| --- | --- | --- | --- |
| G123 closed or unavailable where the current operating status is relevant | N | **W** | Global search is the field where the current state matters (`artifacts/api-server/src/lib/inputAssistance/operatingStatus.ts:41#['global_search']`). A FULL event the viewer is not going to is demoted there (`artifacts/api-server/src/lib/inputAssistance/projection.ts:126#eventUnavailable(r, context)`). So is a place whose best current closure claim says temporarily closed or closed for a private event (`artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:294#closedIds.add(id)`, `artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:305#if (closedIds.has(id)) return demoteShut(s);`). A closure claim no longer becomes a label or a boost (`artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:180#envelopes = liveLabelEligible(envelopes);`). Not acted on: `permanently_closed`, a materially conflicted claim, and any venue picker. Tests: `artifacts/api-server/src/test/inputAssistanceLiveIntelligence.test.ts:420#temporarily_closed: demoted by INFEASIBLE_DEMOTION in global search`, `artifacts/api-server/src/test/inputAssistanceLiveIntelligence.test.ts:456#relevance: in a venue picker (event_location)`, `artifacts/api-server/src/test/inputAssistanceGlobalSearch.test.ts:520#global search: a FULL event scores exactly INFEASIBLE_DEMOTION`, `artifacts/api-server/src/test/inputAssistanceGlobalSearch.test.ts:538#through the gateway: both events are served`. Red first: 9 closure and 2 event tests failed. Green: 30/30 and 17/17. 11 of 11 mutants red. **Still missing:** the place half reads Live Intelligence, which is off in production (its flag chain, pilot switch and per-scope promotion). |
| G177 open/closed or availability state where valid | N | **W** | An event row states its current availability (`artifacts/api-server/src/lib/inputAssistance/projection.ts:168#if (availability) suggestion.availability = availability;`): only `full` or `waitlist`, never `open`, `started`, `completed` or an unknown value (`artifacts/api-server/src/lib/inputAssistance/operatingStatus.ts:49#export function eventAvailability(`). The row renders it and announces it through the shared badge helper, which renders nothing for an unknown value (`travel-buddy-standalone/src/platform/input-assistance/components/suggestionBadges.ts:49#const avail = availabilityBadge(s.availability);`). That helper drives the Wall's SmartInput. Tests: `artifacts/api-server/src/test/inputAssistanceGlobalSearch.test.ts:494#full → 'full', waitlist → 'waitlist'`, `artifacts/api-server/src/test/inputAssistanceGlobalSearch.test.ts:499#open, started, completed, an unknown and a missing state state NOTHING`, `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/availabilityBadge.component.test.tsx:26#G177: a full event says so on the row and to a screen reader`, `travel-buddy-standalone/src/platform/input-assistance/components/__tests__/availabilityBadge.component.test.tsx:38#G177: an unknown or absent availability renders nothing`. Red first: 2 server and 3 client tests failed. Green: 4/4 and 17/17. 5 of 5 mutants red. **Still missing:** places. Nothing in the suggestion path holds an open/closed state that may be shown: no hours column on `discovery_places` (that needs a migration), and closure claims are barred from labels. |
| G222 provider federation preferred on the server | N | **W** | The gateway federates provider candidates on the server for the venue pickers (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:59#export const PROVIDER_LANE_CONTEXTS`). It reads only approved adapters whose flag is on (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:246#((await a.isApproved(sc)) ? a : null)`). Rows are `source: 'provider'` (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:417#source: 'provider',`), capped at three (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:483#.slice(0, PROVIDER_ROW_MAX)`), attributed, and bound as a Place the canonical resolver knows. They sit at §9 step 9, below every canonical row. The picker lists them after the canonical matches with the attribution. A provider read failure keeps the canonical rows and is a partial refusal. Tests: `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:361#flag off (the seed): no provider row, and the dataset is never read`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:368#flag on: a matching venue is served as source "provider"`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:391#a provider row never outranks a canonical row`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:404#bounded read: a box around the position`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:444#a provider read failure keeps every canonical row`, `travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.zeroState.component.test.tsx:417#provider rows are listed after the canonical matches`. Green: 32/32 and 15/15. **Still missing:** `fsq_places_enabled` is seeded FALSE and the dataset is ingested per city. The picker sends no coordinates (the route drops the session's lat/lng), so the lane needs a task city. The device still federates Google autocomplete and `/places/search` itself; moving that paid lane to the server is OD-INPUT-6's call. |
| G237 provider neutrality, no favour for the first-integrated source | N | **W** | The server's merge orders by name-match tier, distance, name and record id. It never orders by source key or registration order, and the same venue from two sources is kept once by completeness (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:202#export function neutralProviderOrder(`). Tests: `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:572#registration order does not decide`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:580#a better match from the LATER-registered source leads`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:587#the provider key is never read`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:594#identical rows score identically`. **Still missing:** one approved source exists, behind a FALSE flag. Two device-side merges sit outside this rule. The picker's own merge lists Google rows first, a vendor display choice not changed here. The server's `/places/search` appends Foursquare venues after Nominatim rows, which is outside this lane. |
| G153 provider disagreement: show the canonical record or a choice, never overwrite | N | **W** | A provider record of a venue Portava already has (same name, within 150 m) is dropped. The canonical row stays byte-identical, and the facts the record disagreed on are named (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:341#export function resolveProviderConflicts(`, `artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:480#const { kept } = resolveProviderConflicts(federated, canonical);`). An uncertain match (same name, up to 1.5 km away; or a missing position, unless the two cities differ) is offered as a separate choice that says why. Tests: `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:458#the SAME venue from the provider`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:471#an UNCERTAIN match (same name, 600 m away)`. **Still missing:** live only when `fsq_places_enabled` is on. |
| G192 the precedence chain (canonical identity first, AI guess last) | N | **W** | §30's seven rungs are declared in order (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:264#export const PRECEDENCE_LADDER`), and every suggestion source maps to one (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:282#export function precedenceRung(`). When two rows assert the same entity, the lower rung loses whatever the arrival order. Distinct or uncertain rows are all kept, as choices (`artifacts/api-server/src/lib/inputAssistance/providerFederation.ts:304#export function resolveByPrecedence<`). It is consulted where canonical places and provider records meet. Tests: `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:516#canonical identity beats approved provider state in EITHER arrival order`, `artifacts/api-server/src/test/inputAssistanceVenueBinding.test.ts:524#down the whole ladder`. Red first for the cluster: 13 failed. With every edited production file back at HEAD (the two new modules kept): 17 server and 6 client tests red. 31 of 31 provider mutants red. **Still missing:** the verified/current-authoritative rung has no row source. The community and cached-history rungs never meet a canonical row for the same entity at a shared dedup. The provider rung is dark behind the flag. |

**Not moved.** G141 (postcard and Memory writing help) needs the spec owner to decide whether `caption` covers
postcards and Memories, or to add a 30th context; §5 pins the union at 29. G142 (buddy listing text) needs a
context the §5 union does not have. Both are also dark: `compass_ai_writing_enabled` has no production row.

### Headline, restated from the rows (wave 4)

| bucket | wave 3 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 319 | 319 |
| BUILT-BUT-WRONG | 42 | 48 |
| NOT-BUILT | 8 | 2 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **319 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY**. CONSTRUCTED is now
367 / 373 = 98.4 %. CORRECT is unchanged at 319 / 373 = 85.5 %. G123, G177, G222, G237, G153 and G192 change
bucket.

### Restated after independent verification (2026-10-17, wave 4) — two C rows were overstated

The independent verifier (Fable, 2026-10-17) proved, with a probe through the real serve path, that two rows graded C do not hold in production. Accuracy before the number: both are restated W until fixed.

| id | was | now | remaining gap |
| --- | --- | --- | --- |
| G109 venue binding | C | **W** | The geo-picker branch of the gateway (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:602`) goes through `dispatchAndProject` without ever passing a venue binding; `resolveVenueBindings` sits in the generic branch behind a test that is always false there, so on the serve path a picked venue never carries its city / country / coordinates binding. The row's tests call the resolver and projector directly, not the serve path. |
| G176 distance band and nearby ranking | C | **W** | `routes/inputAssistance.ts` reads the band's origin only from top-level `lat`/`lng`; `parseSessionContext` keeps only `tripId`/`cityId`, and no app caller sends coordinates (`buildSuggestBody` never emits them). The band and nearby ranking therefore never fire for a real client; the row's end-to-end test posts top-level coordinates no client sends. |

#### Headline, restated from the rows (wave-4 verification)

| bucket | wave 4 | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 319 | 317 |
| BUILT-BUT-WRONG | 48 | 50 |
| NOT-BUILT | 2 | 2 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **317 BUILT-AND-CORRECT, 50 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY**. CORRECT is now
317 / 373 = 85.0 % after G109 and G176 were restated C → W on independent verification.

## Row moves — 2026-10-17 wave-4 verification fixes

The two rows restated C → W above are fixed on the serve path. Each is now proven through `POST /input-assistance/suggest`, not at the resolver and not with a body no client sends.

**G109.** The geo-picker branch now binds its own venues. `dispatchAndProject` resolves the bindings for its places and hands each one to the projector. The always-false picker test on the generic branch is gone: that branch never serves a picker, so its map is empty on purpose. One rule is new. A position the §24 protection pass coarsened or withheld is not the venue's position, so that venue binds its City and Country but no Coordinates and no Timezone. This follows the row's own rule 1: absent prefill beats wrong prefill.

**G176.** There is one wire transport for the viewer's position: the top-level `lat`/`lng` pair. The route already reads it there, and the Map search client already sends it there. The app's `InputSessionContext.lat/lng` stays the hook's input. `buildSuggestBody` is the wire mapper. It lifts a valid pair to the top level, rounds it to 3 decimals (~110 m, the neighbourhood-level precision the meetup pin already uses) and strips it from the forwarded session. So the device fix never leaves the device, and no server consumer of the session (AI writing, paste, task constraint) can receive a position inside it. The server's `SuggestSessionContext` stays ID-only. Two real callers hold a consented position and now reach the route: the shared place picker (an already-granted permission and the last known fix) and the search screen (only while permission is granted).

Things that did not need to change:
- The cache keys. The hook's key already rounds to 2 decimals, and its scope key excludes the pair.
- Logging. The route logs no position.
- The location-purpose registry. It governs tables that RETAIN coordinates, and a purpose with no table is a check failure. This position is transient: it is not stored, not logged and not telemetered.

One stale clause elsewhere: G222's "the picker sends no coordinates" is no longer true. G222 stays `W` for its other reasons.

Shared fixture: the census-discovery §70 golden (`artifacts/api-server/src/test/fixtures/searchPlatformGolden.json`) was re-recorded (`SEARCH_GOLDEN_WRITE=1`). Compared programmatically with HEAD, only "gateway place_picker zork" changed. Its four place rows each gained a `structuredValue` (unlinked venues, so `country: null`). Its read trace and every other case are byte-equal.

| row | was | now | evidence |
| --- | --- | --- | --- |
| G109 venue binding | W | **C** | The picker path binds its venues (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:1002#const venueBindings = GEO_PICKER_CONTEXTS.has(p.context)`) and projects each binding (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:1013#venueBinding: venueBindings.get(r.id) ?? null`). The generic branch's map is empty on purpose (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:686#const venueBindings = new Map<string, CanonicalVenueBinding>();`). A protected position binds no coordinates (`artifacts/api-server/src/lib/inputAssistance/gateway.ts:190#const exact = md?.coordsPrecision === undefined;`). Through the route, in place_picker and event_location, 'Sky36' carries Da Nang, Vietnam, the venue's own coordinates and Asia/Ho_Chi_Minh, and `canonical_locations` is read once, by id (`artifacts/api-server/src/test/inputAssistanceServePathBindings.test.ts:213#through POST /input-assistance/suggest carries City, Country`). Refusals on the same path: a failed canonical read gives no binding (`artifacts/api-server/src/test/inputAssistanceServePathBindings.test.ts:253#a FAILED canonical read serves the venue with NO binding`), and global_search gives none (`artifacts/api-server/src/test/inputAssistanceServePathBindings.test.ts:262#global_search serves the same venue with no binding`). Red first: 4 of 6 cases (the 2 refusals held before). 4 of 4 gateway mutants red. |
| G176 distance band and nearby ranking | W | **C** | The app sends the position where the route reads it (`artifacts/api-server/src/routes/inputAssistance.ts:229#const lat = clampCoord(body.lat, 90);`): coarsened, validated, both halves or neither, and never inside the session (`travel-buddy-standalone/src/platform/input-assistance/services/suggestBody.ts:35#const origin = suggestOrigin(req.sessionContext?.lat, req.sessionContext?.lng);`, `travel-buddy-standalone/src/platform/input-assistance/services/suggestBody.ts:101#export function suggestOrigin(`). The real callers: `travel-buddy-standalone/src/components/selectors/GlobalPlacePicker.tsx:241#return { ...base, lat: nearbyCoords.lat, lng: nearbyCoords.lng };` and `travel-buddy-standalone/src/hooks/useGlobalSearchSuggestions.ts:123#if (lat != null) s.lat = lat;`. The server tests post the APP's own `buildSuggestBody` output. The place picker gets its band (`artifacts/api-server/src/test/inputAssistanceServePathBindings.test.ts:313#place_picker: a nearby place carries its coarse band`). Global search gets the band and the nearby order (`artifacts/api-server/src/test/inputAssistanceServePathBindings.test.ts:321#band on the near place, and the near place ranks first`). Invalid positions never reach the wire (`artifacts/api-server/src/test/inputAssistanceServePathBindings.test.ts:335#invalid positions never reach the wire`). Through the real event screen's picker, a granted fix goes out as a 3-decimal top-level pair, never in the session and never in a cache key (`travel-buddy-standalone/src/components/selectors/__tests__/GlobalPlacePicker.selectionLifetime.component.test.tsx:1045#G176: a granted position reaches the suggest wire`). Red first: 4 of 5 server, 2 of 3 app node and 1 of 2 picker cases (the refusals held before). 5 of 6 `suggestBody` mutants red; the 6th is equivalent. |

#### Headline, restated from the rows (wave-4 verification fixes)

| bucket | wave-4 verification | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 317 | 319 |
| BUILT-BUT-WRONG | 50 | 48 |
| NOT-BUILT | 2 | 2 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **319 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY**. CORRECT is now
319 / 373 = 85.5 % after G109 and G176 were fixed on the serve path and moved W → C.

## Row moves — 2026-10-17 build and fix (wave 5, input follow-ups)

Five briefs, one of which was already done. **No row changes bucket.** What changed is evidence, and in two
places the evidence is a test that has not run yet, which is stated where it is used.

**The telemetry sink was already attached.** The brief said `installInputTelemetry()` had no caller. It has had
one since §18 (2026-09-21): `app/_layout.tsx` mounts `InputTelemetrySetup`
(`travel-buddy-standalone/app/_layout.tsx:349#<InputTelemetrySetup />`), which calls the installer
(`travel-buddy-standalone/app/_layout.tsx:195#const handle = installInputTelemetry({`). The installer attaches
the sink behind the per-name outcome gate (`travel-buddy-standalone/src/platform/input-assistance/services/installInputTelemetry.ts:125#export function installInputTelemetry`).
The premise came from G263's own cell, which was never restated. Nothing was built for it. Two code comments that
still said the line was missing were corrected, line-neutrally (`inputTelemetry.ts`, `telemetryTransport.ts`).

**Task outcomes are reported from the two creation screens.** A screen now records which Input field served
it when it accepts that field's suggestion, and reports once per field when the task's write answers
(`travel-buddy-standalone/src/platform/input-assistance/services/servedTaskOutcome.ts:111#export function reportServedTask(`).
Every edit to the two screens is line-neutral, so no citation into either file moved.

**The live-DB suite for G306 exists and has not run.** This environment has no `psql` and no PostGIS harness.
The suite skips without `LOCAL_DB_URL`, exactly as its siblings do, and is registered beside
`wallTelemetryRetention30Days.db.test.ts`. So it runs on the CI live-DB tier, where `scripts/local-db/run-tests.sh`
refuses a skip. A dry run of the same chain against a capturing client (not committed) gave the three rows the
suite expects: HTTP 200, `accepted: 3`, props rebuilt from the allow-list. That leaves PostgreSQL itself as the one
untested link. No row moves on a test that has not run.

**The Map search client coarsens the position.** It sent the sheet's device fix to the suggest route at full
precision. It now uses the suggest body's own helper (`travel-buddy-standalone/src/platform/input-assistance/services/suggestBody.ts:101#export function suggestOrigin(`).

**No engine was migrated.** The ratchet the brief asked for already exists and is enforced. Every remaining
engine waits on a decision this lane cannot make; the list follows the table.

| row | was | now | evidence |
| --- | --- | --- | --- |
| G263 `services/inputTelemetry.ts` | W | **W** | Restated. The cell's central fact ("`setTelemetrySink` is still called from no non-test file") has been false since §18. The app installs the sink at boot (`travel-buddy-standalone/app/_layout.tsx:195#const handle = installInputTelemetry({`, mounted at `travel-buddy-standalone/app/_layout.tsx:349#<InputTelemetrySetup />`). Re-verified this wave: `travel-buddy-standalone/src/platform/input-assistance/services/__tests__/installInputTelemetry.test.ts:252#test('§44/G263: app/_layout.tsx really installs the sink at boot'`, 12/12. Deleting the mount turns 1 of 12 red. Not attaching the sink inside the installer turns 7 of 12 red. Both were restored byte-identically (sha-verified). **Still `W`:** no row from production has been observed in `input_assistance_telemetry_events` (§36.2, §37.3). |
| G306 Measure usefulness without unnecessarily capturing raw private text | W | **W** | The first TURNS-GREEN clause now has its suite, and **it has not run**. It drives the app's own emitter, installer and batcher. The poster makes `telemetryTransport.ts`'s request. The server side is the real router and `requireUser`, writing into migration 2950's table through `creatorLedgerPsqlClient`, and psql reads the rows back (`artifacts/api-server/src/test/db/inputAssistanceTelemetryLive.db.test.ts:121#it("TL-1 — an impression through the installed sink is stored, and read back"`). It also asserts that raw text never reaches a row, that no column carries the account id, and that an event emitted before install or after dispose stores nothing. It skips without a database the way its siblings do (`artifacts/api-server/src/test/db/inputAssistanceTelemetryLive.db.test.ts:95#{ skip: !HAVE_DB && "no LOCAL_DB_URL" }`). **CI-only and unrun.** Stays `W` until it is green on the live-DB tier. |
| G355 Telemetry — no prohibited raw private-text capture; action/result linkage works | W | **W** | The linkage half now has an assertion against stored rows, on CI only. The impression and the selection that followed it carry the same serve `request_id` in the table (`artifacts/api-server/src/test/db/inputAssistanceTelemetryLive.db.test.ts:139#it("TL-2 — the selection that followed shares the serve's request id: the §44 join holds in the stored rows"`). It has not run here (see G306). `action_completed` has its caller (G319), and `downstream_task_completed` now has three (G320). **Still `W`:** no production row exists to join. |
| G320 `downstream_task_completed` | W | **W** | There are two more callers, and each screen now keeps the field that served its task. **Create trip** reports `trip.destination` with the bound canonical city credited, plus an accepted AI title that is still the title at create (`travel-buddy-standalone/src/platform/input-assistance/services/servedTaskOutcome.ts:77#export function tripCreationServed(`, `travel-buddy-standalone/app/trip/new.tsx:292#reportServedTask(served, 'trip_created', true)`). **Create event** reports a location picked from `event.location` on that screen and a structured value applied from `event.title`. Neither of those credits an entity, because neither field keeps per-user memory (`travel-buddy-standalone/src/platform/input-assistance/services/servedTaskOutcome.ts:98#export function eventCreationServed(`, `travel-buddy-standalone/app/events/create/index.tsx:730#reportServedTask(served, 'event_created', true)`). A refused or failed write reports `ok: false` and credits nothing. **Not reported:** multi-city stops (`DestinationListEditor`'s picker passes no `assistContext`), a destination from the description pre-fill, a rewritten AI title, and a location that came with a draft. Proven through the real reporter, the real consent gate and a sink spy: `travel-buddy-standalone/src/components/__tests__/TripCreate.taskOutcome.component.test.tsx:157#it('T1: a picked destination and a created trip — reported once, the canonical city credited'` (6/6), `travel-buddy-standalone/app/events/__tests__/create.taskOutcome.component.test.tsx:283#test('E1: a picked location and a published event — reported once for event.location, nothing credited'` (5/5), and the helper suite (9/9). Red first: 4 of 6 and 3 of 5 failed against the unchanged screens. Mutants: 4 trip, 4 event and 6 helper, all red. One helper mutant survived first, and S3 was strengthened until it failed. The Telegraph composer's call belongs to another lane and is not made. **Still `W`:** 3780 is not in the production ledger, the disclosure awaits approval, and `input_outcome_learning_enabled` is seeded FALSE. Until all three change, the reporter is a no-op. |
| G176 distance band and nearby ranking | C | **C** | A second sender is now under the row's rule. The cell's "the device fix never leaves the device" held for `buildSuggestBody`, but not for the Map search client, which posted the sheet's position to the same route at full precision. It now uses the same helper: 3 decimals, both halves or neither (`travel-buddy-standalone/src/platform/input-assistance/search/mapSearch.ts:65#const origin = suggestOrigin(opts.lat, opts.lng);`). `travel-buddy-standalone/src/platform/input-assistance/search/__tests__/mapSearch.test.ts:57#test('B3: the device fix leaves the device at 3 decimals (~110 m), the same rule as the suggest body'` and B4 were red first. The sheet's transport test now pins a full-precision fix to `1.352`/`103.82` on the wire. Mutants: 2 node and 1 component, all red. |
| G6 One platform layer; feature teams must not build independent autocomplete engines | W | **W** | No move. Thirteen engines, ratcheted at thirteen, re-verified this wave: 8/8, and a planted debounce over `fetch` with no abort turns rule 1 red. None was migrated (see the list below). |
| G16 A single cross-app service, not per-screen implementation | W | **W** | No move, for the same reason as G6. Map search is already served by `/input-assistance/suggest`. The other per-screen engines in this lane's files have no gateway context that serves what they search (see the list below). |
| G18 Every meaningful text field must register an InputContext | W | **W** | No move. There are still 26 records: 14 mounted and 12 registered but unmounted. One of the twelve, `event.description`, sits on a screen in this lane's files. Its context's only assistance is AI writing, so mounting it means offering opt-in AI drafts for a public event description. That is a product decision (G141 asks the same question for captions), not a migration, so it was not done. The other eleven are on other lanes' screens or on no screen. |
| G359 Do not build a new autocomplete … until the platform has been evaluated | C | **C** | Re-verified. The ratchet the brief asked for already exists and runs in the mobile node suite (`travel-buddy-standalone/src/platform/input-assistance/services/__tests__/noIndependentEngines.test.ts:97#const ENGINE_CEILING = 13;`). It forbids a new engine anywhere in the client and is shrink-only. No second ratchet was written. It would have been a weaker copy of this one. |

**Why no engine moved (G6, G16, G359's ceiling).** Each of the thirteen, with what it is waiting on:

- `src/components/map/MapSearchSheet.tsx` already asks the gateway (`map.search`, served as a search page). What
  is left in the sheet is the request lifecycle. The shared hook cannot carry it without a change to every field
  it serves. It does not parse the saved lane's refusal (`laneRefusals`). It would also apply `global_search`'s
  debounce, exact-text cache and offline tier to a search page. Moving the loop into `platform/input-assistance/`
  unchanged would shrink the ratchet without meeting G6's criterion, so it was not done.
- `src/components/ShareSheet.tsx`, `src/components/DiscoveryShareSheet.tsx` and the invite search in
  `app/events/create/index.tsx` look up any traveller by name or handle, with avatars. The only person context in
  §5's 29 is `telegraph_recipient`. It serves the viewer's own graph only and projects no avatar
  (`artifacts/api-server/src/lib/inputAssistance/socialIdentity.ts:187#export async function resolveRecipientSuggestions(`).
  Moving these three onto it would narrow who can be shared with or invited. That needs a context decision: a
  30th context, or a ruling that sharing and inviting are graph-only.
- `src/hooks/useGooglePlacesAutocomplete.ts` and `src/hooks/usePlaceSearch.ts` are the device-side provider lane
  under `GlobalPlacePicker`. Moving that lane to the server is OD-INPUT-6's call (G222).
- `src/hooks/useSearchSuggestions.ts` is §38's gated fallback
  (`travel-buddy-standalone/src/hooks/useGlobalSearchSuggestions.ts:158#const legacyEnabled`). Retiring it
  changes what global search shows during a gateway outage.
- `app/search.tsx`: its live results loop would need a gateway search page for `discovery.search`, with tabs.
  The server does not serve one.
- Other lanes' files: `src/components/MentionInput.tsx` and
  `src/features/telegraph/components/TelegraphSearchScreen.tsx` (Telegraph),
  `src/features/media/components/MediaActionPanels.tsx` (media),
  `src/components/layover/LayoverModeSheet.tsx` (layover), and `app/discover.tsx`.

**The twelve unmounted fields (G18).** `event.description` is held for the product decision above. The other
eleven, by owner:

| owner | fields |
| --- | --- |
| Trips | `plan.title`, `trip.stop.place` |
| Compass / Map | `compass.commandbar`, `map.askCompass` |
| Media / posts | `post.caption` |
| Passport | `passport.homebase` |
| Rent-a-Buddy | `buddy.service_area` |
| Meetups | `meetup.location` |
| No screen | `geo.country`, `geo.place`, `geo.address` |

### Headline, restated from the rows (wave 5, input follow-ups)

| bucket | wave-4 verification fixes | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 319 | 319 |
| BUILT-BUT-WRONG | 48 | 48 |
| NOT-BUILT | 2 | 2 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

Of 373 rows: **319 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY**. CORRECT is unchanged
at 319 / 373 = 85.5 %. No row changes bucket.

## Row moves — 2026-10-17 build and fix (wave 5, telegraph composer)

Built by the wave-5 Telegraph client lane and appended by the lead. APPEND-ONLY. No row changes bucket.

| row | was | now | evidence |
| --- | --- | --- | --- |
| G320 `downstream_task_completed` | W | **W** | **The Telegraph composer's call is now made.** "The Telegraph composer's call belongs to another lane and is not made" is no longer true. A person picked from `telegraph.recipient` in New Telegraph is held for the thread it opened (`travel-buddy-standalone/app/telegraph/new.tsx:83#holdRecipientPick(res.data.threadId, recipientServed(r.userId));`) and reported when that thread's send answers — `message_sent`, the person credited on success only, a refused send reported `ok: false` with the hold kept for the retry, an old hold (30 min) dropped unreported (`travel-buddy-standalone/src/features/telegraph/composer/composerTaskOutcome.ts:74#export function reportThreadSend(`, wired at `travel-buddy-standalone/app/messages/[id].tsx:1486#if (!res?.ok) setSendFailed(true); reportThreadSend(id, !!res?.ok);`). A location sheet the composer's "meet at" bar pre-filled reports `telegraph.message` with no credit (`travel-buddy-standalone/app/messages/[id].tsx:2130#if (servedByMeetAt) reportMeetAtSend(ok);`). Proven through the real reporter, the real consent gate and a sink spy: `travel-buddy-standalone/src/features/telegraph/__tests__/composerTaskOutcome.component.test.tsx:167#it('N1 picking a person` and `travel-buddy-standalone/src/features/telegraph/__tests__/composerTaskOutcome.component.test.tsx:100#it('O2 a held pick`; nothing without consent (`travel-buddy-standalone/src/features/telegraph/__tests__/composerTaskOutcome.component.test.tsx:122#it('O4 without consent`). **Not reported:** the bar's `share_entity` candidate — its confirmed share runs inside `confirmShareObject`, whose answer the screen does not see, and its mount is source-fenced by meetAtActions.component.test.tsx (input lane). **Still W:** 3780 is not in the production ledger, the disclosure awaits approval and `input_outcome_learning_enabled` is seeded FALSE. |

#### Headline, restated from the rows (wave 5, telegraph composer)

| bucket | before | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 319 | 319 |
| BUILT-BUT-WRONG | 48 | 48 |
| NOT-BUILT | 2 | 2 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

## Row moves — 2026-10-17 build and fix (wave 5, G160)

Built by the wave-5 G160 lane. APPEND-ONLY. No row changes bucket. G160's stated reason is no longer true and is restated against what is left; G18's count is restated because this build declares one more field.

| row | was | now | evidence |
| --- | --- | --- | --- |
| G160 Itinerary blocks | W | **W** | **The old reason is false; the row stays W on what is left.** "NOT built: §24's 'Create 3 Trip stops' with their TIMES" no longer holds. The trip screen's structure composer now mounts an itinerary paste. The §24 extract route reads the paste under `trip_stop_place` and writes nothing (`travel-buddy-standalone/src/features/trips/planning/TripItineraryPaste.tsx:153#extract({ context: 'trip_stop_place', fieldId: GEO_FIELD_IDS.tripStopPlace`), and each line that matched a place is reviewed beside the instant it was read as. On the confirm tap, and only then, each ticked stop is one `ADD_COMMITMENT` with `starts_at`, built by the composer's own `commitmentCommand` (an additive, optional `startsAt` that must carry its offset) and sent in paste order (`travel-buddy-standalone/src/features/trips/planning/TripItineraryPaste.tsx:189#const sent = prior ? { key: prior.key, input: prior.input }`). The kernel stores it as a timestamptz (`artifacts/api-server/src/migrations/2765_trip_kernel_leg_and_commitment_families.sql:210#(v_payload->>'starts_at')::timestamptz,`). **Nothing is guessed** (`travel-buddy-standalone/src/features/trips/planning/itineraryProposal.ts:120#export function stopState(`). A bare "7" is held for morning or evening (`travel-buddy-standalone/src/platform/input-assistance/paste/itineraryTimes.ts:58#return { kind: 'meridiem'`). A day the trip's dates do not pin down (two Fridays, no heading, "Day 9" of a five-day trip) is held with the days to pick from. The zone rule is the composer's: the matched place's zone, else the trip's, else the phone's, taken only on a tap and labelled as the phone's (`travel-buddy-standalone/src/features/trips/planning/itineraryProposal.ts:135#const zone = pick.zone ?? tripZone ?? phoneZone;`). A wall time the clocks skip is refused, not moved (`travel-buddy-standalone/src/platform/input-assistance/paste/itineraryTimes.ts:254#if (hits.length === 0) return { kind: 'skipped' };`), and one that happens twice is held for the person to pick. **Nothing fails silently:** each stop shows "Added", the refusal with its reason, or "Couldn't reach the trip … Nothing was added", and the outcome is counted (`travel-buddy-standalone/src/features/trips/planning/TripItineraryPaste.tsx:263#{addedCount} of {results.length} added.`). An unreachable kernel is retried with the same key and payload. **Gates.** The census names no flag, consent or disclosure for this row, and the path has none to name: no model, no provider, no learning write. The control is hidden while the policy authority answers `no_assistance` for `trip.stop.place`, the rule `SmartInput` applies (`travel-buddy-standalone/src/features/trips/planning/TripItineraryPaste.tsx:199#policy.mode === 'no_assistance') return null;`). Proven through the real composer, extract client, proposal and builder, with only `fetch`, the token, the trip read and the kernel issuer faked: `travel-buddy-standalone/src/features/trips/planning/__tests__/TripItineraryPaste.component.test.tsx:111#it('C1 the trip screen` (7/7), plus `itineraryProposal.test.ts` (10/10) and `itineraryTimes.test.ts` (15/15). Red first: removing the mount line turns 7 of 7 red, and dropping `starts_at` from the builder turns 2 node and 2 component cases red. Twelve mutants (guess pm, move a skipped time, take the earlier of two instants, take the first of two matching weekdays, apply the phone's zone untapped, pre-tick a partial answer, a fresh key on retry, an outcome line without the failures, no gate, a pre-chosen type, stop at the first failure, a zone-less instant) all turned red and were restored byte-identically (sha-verified). **Still W:** (1) a stop keeps its time and type but NOT its place or its words. `trip_commitments` has no label column, and its `place_id` is not in the venue's id-space (a `discovery_places` id), so nothing is written there. The review says this before anything is sent (`travel-buddy-standalone/src/features/trips/planning/TripItineraryPaste.tsx:278#Each ticked stop becomes a commitment`). (2) Nothing on the trip screen reads a commitment's time back: the stage spine counts commitments and shows no time. (3) A line that matches no place is dropped by the server (lead ruling PR-D2-7c), so §24's own example ("Dinner at 7", "Rooftop at 9", "Club around 11", with no named venue) yields no stops. (4) `starts_at` landing is read from the kernel's SQL, not observed: the live tier's commitment case sends none. |
| G18 Every meaningful text field must register an InputContext | W | **W** | No move. The count is restated: 26 records, now 15 mounted and 11 registered but unmounted. `trip.stop.place` is declared by the itinerary paste (`travel-buddy-standalone/src/platform/input-assistance/contexts/fieldInventory.ts:293#screenRoute: '/trip/[id]',`). The api-server inventory suite holds that as a measurement, 14/14 (`artifacts/api-server/src/test/inputAssistanceFieldInventory.test.ts:312#MUTATION-PROOF: flip any row's migrationStatus`); reverting the record to unmounted turns 1 of 14 red. It is a paste box only: no typeahead declares the context. The Trips line of the unmounted table now holds `plan.title` alone. |
| G162 Bulk extraction must always lead to a review screen before persistent mutation | C | **C** | A second bulk path is held to the same rule. The itinerary paste issues no kernel command while its review is up, after ticks and choices, or after Close; only the confirm tap sends (`travel-buddy-standalone/src/features/trips/planning/__tests__/TripItineraryPaste.component.test.tsx:132#it('C2 the proposal is shown`). The stops' kind is never assumed: with no type chosen the confirm stays disabled, and a pre-chosen type is a red mutant. |

#### Headline, restated from the rows (wave 5, G160)

| bucket | before | now |
| --- | ---: | ---: |
| BUILT-AND-CORRECT | 319 | 319 |
| BUILT-BUT-WRONG | 48 | 48 |
| NOT-BUILT | 2 | 2 |
| CANNOT-VERIFY | 4 | 4 |
| total | 373 | 373 |

### Correction (2026-10-17, wave 5) — FSQ city places: ten fsq_places columns do not exist in production

*Measured on branch `claude/wave4-build-20261017` against the working tree. Uncommitted and undeployed. **NO ROW MOVES.***

**What was broken, in production.** `GET /api/cities/:cityKey/places` reads the FSQ OS Places layer through
`getCityPlaces`. That read selected ten "extended" columns that no SQL in the repository ever declared: `tel`,
`website`, `rating`, `price`, `stats`, `photos`, `hours`, `features`, `amenities` and `photo_url`. `fsq_places` has the
19 columns of migration 0184; the baseline and the 2026-09-22 production capture agree. PostgREST failed the whole read
with 42703. `getCityPlaces` gave its fail-soft empty answer, and the route answered `200 { places: [], enabled: true }`
for every city. Production has `fsq_places_enabled` TRUE (2026-09-22 capture). The provider cluster above calls the
flag "seeded FALSE"; that describes the seed, not production. The provider federation that G222 grades reads only
0184's columns and was not affected. No row grades the city places route, so no row moves.

**What changed, with no migration.** The select names only `fsq_places`' own columns
(`artifacts/api-server/src/lib/fsq/fsqPlaces.ts:164#ONLY fsq_places' own columns`). The `FsqPlace` fields the open
dataset has no value for now answer null or `[]`, which their type already allowed. Nothing is invented. A failed read
is now logged before the empty answer.

**Tests.** `artifacts/api-server/src/test/fsqPlacesProductionColumns.test.ts:94#it("names no dead column and returns the city's places (the 42703 answered none)"`
(3 cases on schemaStrictSupabase). Red first: 3 of 3 are red on the pre-fix read. Two mutants were killed, each
restored and checked by sha256: all ten names put back, and one name (`photos`) put back.

- NOT-GRADED: artifacts/api-server/src/lib/fsq/fsqPlaces.ts — the FSQ city read, cited for this fix; no G row grades it.
- NOT-GRADED: artifacts/api-server/src/test/fsqPlacesProductionColumns.test.ts — this correction's own test; no G row rests on it.

Rows: none move. Headline unchanged: 319 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY of 373.

### 2026-11-05 release evidence reconciliation

The on-device speech adapter, bootstrap and controlled module tests are now present: request IDs, cancellation, deadline, permission/language availability and listener cleanup are enforced. This supersedes the implementation-absence explanation for speech, but neither mock/native-module tests nor installation alone establish every language, device, input-engine or provider criterion. No G-row is promoted on this evidence alone.

No row, total, scope-coverage floor or citation threshold is promoted by this reconciliation. The original head_commit remains the measured baseline. Source citations were relocated using unchanged source identity or exact anchors; changed claims are explicitly qualified where reconciled. The named-file acknowledgement ledger records this bounded review. Read the linked release evidence for current implementation and its remaining boundaries.

### November 9 release evidence

Trip candidate retrieval and picker interactions follow the updated trip eligibility and source selections. Watched input suggestions remain scoped to the requesting session and do not turn a saved place or recording mark into fresh world evidence.

Mobile suggestions and selection writes now apply request budgets and owner-aware cancellation. Date-only Trip validation and mounted tests cover screen blur, refocus, keyboard acceptance and selection recording.

## Source review, 29 December 2026

A delayed conversation refresh now preserves the reader’s position or the message they followed. Moving elsewhere or sending a message can supersede that position. These controls govern scrolling and focus. The field policy still decides which suggestions may appear and the user still chooses whether to apply a replacement. See `travel-buddy-standalone/app/messages/[id].tsx:1247#readAgain.current =`.

The other changes concern presence expiry, profile image lookup and account limits in the search fixture. They introduce no new text source for suggestions. The image check reads both current profile image fields before testing the selected one. See `artifacts/api-server/src/routes/profile.ts:1937#select("avatar_url, cover_photo_url")`.

## Live claim review, 30 December 2026

G194 and G196 retain their verdicts. The shared reader supplies eligible claims and their confidence. The suggestion layer filters out claims that cannot become live labels and may raise the suggestion score when evidence qualifies. Where operating status matters, a current closure can lower the result before the layer adds a label or boost. This qualifies the earlier description of verbatim consumption and preserves the G123 rule.

The server clock determines how long the reader can reuse the release list. A request for a future date cannot extend that time. The reader still evaluates expiry at the requested time. See `artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:293#const envelopes = await readLiveClaimEnvelopes`, `artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:305#if (closedIds.has(id))`, `artifacts/api-server/src/lib/inputAssistance/liveSuggestions.ts:315#confidence: Math.max(base, boosted)` and `artifacts/api-server/src/lib/liveClaimRead.ts:253#const t = Date.now()`.


### Buddy eligibility and availability · December 30

- Lines 506, 8664 to 8667 and 8689. The launch leg is no longer behind `discovery_buddy_launch_gate_enabled` alone. What the gateway offers while somebody types now passes the shared rule for suggestions, and that rule offers a Buddy only while Rent a Buddy is switched on; a switch that cannot be read counts as off (`artifacts/api-server/src/lib/chosenVisibility.ts:52#export async function onlySuggestable`, called at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:997#onlySuggestableResults(sc, p.userId, rows)`). So "with the seed, a buddy who is not payment-ready is still suggested" holds only while Rent a Buddy is on. The payment leg is unchanged, so G71 and G127 stay W.
- Line 8688. The eligibility read of the gateway's Buddy search also withholds whoever is known to be under 18, by an identity check or by the date of birth on record, and withholds everybody when that cannot be read. An unknown date of birth withholds nobody.

## Source review, 30 December 2026

**G194 and G196.** The shared reader now retains promotion times and prevents a read started before cache invalidation from restoring the old release list. Display reads can still reuse that list for 30 seconds. Live suggestions still project eligible claims, with no label invented for an unknown value. See `artifacts/api-server/src/lib/liveClaimRead.ts:232#PROMOTED_SCOPE_TTL_MS` and `artifacts/api-server/src/lib/liveClaimRead.ts:269#promoted_at: r.promoted_at`.

**G263 stays W.** The browser host mounts after the navigation stack. The app still installs the telemetry sink at `travel-buddy-standalone/app/_layout.tsx:349#<InputTelemetrySetup />`. Preloading `tr46` affects the Node test runner. Neither change establishes delivery of a production event.

Shutdown now stops new retention passes and tracks those already running. The input pass still deletes by server receipt time after 90 days, independent of the collection switch. See `artifacts/api-server/src/lib/intelRetentionScheduler.ts:568#.lt("received_at", cutoff)` and `artifacts/api-server/src/lib/intelRetentionScheduler.ts:613#apiShutdown.job`.

## Review of the changed files (2026-12-31): statements that are out of date — NO ROW MOVES

Seventy-three counted files changed, most of them with the December 2026 redesign. Each was read from its last reviewed version to today and compared with the rows that rest on it.
No verdict and no count changes. The earlier text stays as it was written; the sentences below replace it where they differ. Everything was judged from the code. Nothing was run on a device or on a hosted database for this review.

Headline unchanged: 319 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY of 373.

### Statements that are out of date, verdicts unmoved

- Lines 689 and 841. The chip is no longer unused: the starter questions on the Compass tab are drawn with it (`travel-buddy-standalone/src/platform/input-assistance/compass/CompassStarters.tsx:41#<SuggestionChip`, `travel-buddy-standalone/app/(tabs)/ai.tsx:522#<CompassStarters`). G168 and G247 stay C.
- Line 851. The fetch client has 186 lines today. Its length is not part of G257.
- Line 8256. The form for a new trip starts with the destination now, and the trip name with its checks and ideas stands after the dates (`travel-buddy-standalone/app/trip/new.tsx:402#<CreationAssist duplicates={titleAssist.duplicates}`). So an assisted field does follow the destination, but it has no first answer that depends on the city and could be loaded ahead. G361 stays W.
- Line 9108, reason (2). One stored commitment is read back with its time: the Today card says by when to be at the next one (the words "be there by …"). The stage card still only counts them, so a pasted list cannot be read back as a list with times. The other reasons hold, and G160 stays W.
- Line 9108, the sentence after a lost answer. A stop that got no answer now says "We could not confirm this one. Trying again is safe: no stop is added twice." (`travel-buddy-standalone/src/features/trips/planning/TripItineraryPaste.tsx:402#We could not confirm this one. Trying again is safe: no stop is added twice.`). It no longer claims that nothing was added. The same key is sent again.
- Pointers that had moved, with true claims beside them. Line 384: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:300#emitSuggestionsDismissed(telemetryField, prev.count, focused ? 'no_results' : 'blur');`. Lines 391 and 427: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:218#const assistEnabled = assist && !!policy && policy.mode !== 'no_assistance';`. Lines 393, 575, 596, 634 and 976: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:387#onChangeText(s.replacementText as string);`. Lines 436 and 765: `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:511#}, policy.debounceMs);`. Lines 687 and 838: `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:176#export function SuggestionOverlay({`. Line 700: `travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:54#const a11yLabel = [`. Line 701: `travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:121#testID="ia-row-subtitle"`. Line 706: `travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:127#{badges.map((b) => (`. Line 708: `travel-buddy-standalone/src/platform/input-assistance/components/EntitySuggestionRow.tsx:138#{suggestion.reason}`. Line 796: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:405#recordSuggestionSelection(s, { policy, query: value });`. Line 837: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:130#export const SmartInput = forwardRef<TextInput, SmartInputProps>(function SmartInput(`. Line 845: `travel-buddy-standalone/src/platform/input-assistance/components/DisambiguationSheet.tsx:38#export function DisambiguationSheet({`. Line 857: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:214#requestId } : null),`. Line 929: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:474#emitInputEvent('input_opened', fieldId`. Line 931: `travel-buddy-standalone/src/platform/input-assistance/hooks/useInputAssistance.ts:329#emitInputEvent('suggestion_request_started'`. Line 934: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:355#'suggestion_selected',`. Line 969: `travel-buddy-standalone/src/platform/input-assistance/components/SmartInput.tsx:425#if (key === 'ArrowDown') {`. Line 975: `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:238#const status = loading`. Line 975: `travel-buddy-standalone/src/platform/input-assistance/components/SuggestionOverlay.tsx:313#Finding suggestions…`. Line 1071: `travel-buddy-standalone/app/gems/submit.tsx:283#context: 'hidden_gem_name',`.

## Review of pull request 867 (2026-12-31): statements that are out of date — NO ROW MOVES

Pull request 867 makes what an administrator sets on the user moderation page hold until an administrator lifts it: a private profile, hidden posts, a cleared bio and restricted messaging. One counted file changed with it, `routes/profile.ts`. It was read from the version of the review above to today and compared with the rows that rest on it.
The earlier text stays as it was written; the sentences below replace it where they differ. Everything was judged from the code and its tests. Nothing was run on a device or on a hosted database for this review.

Headline unchanged: 319 BUILT-AND-CORRECT, 48 BUILT-BUT-WRONG, 2 NOT-BUILT, 4 CANNOT-VERIFY of 373.

### What changed for rows that keep their verdict

- Saving the profile can be refused for one more reason: an administrator has restricted what the person wants to change (`artifacts/api-server/src/routes/profile.ts:641#if (await refusedByRestriction(res, client, user.id, row, req.log)) return; // same line`). That is decided when the person saves. No suggestion, check or field policy changed, and the 30 days between two usernames (line 3253) are as they were.
- The passages that this census cites in the file did not change.

## Postcard upload review, 31 December 2026

The layout edit only explains photo upload recovery. It leaves the input telemetry sink, its installation order and the G263 evidence unchanged.
