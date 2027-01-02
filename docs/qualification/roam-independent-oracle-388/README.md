# Roam independent evaluation package (roadmap 388)

A frozen set of request-to-booking journeys for Roam with expected results, written from the product requirements alone. The author did not read the product code, any earlier oracle, any earlier scenario or any earlier result, and did not run the application. The package is handed to a separate evaluator, who executes it.

**Nothing here has been run against the product. This package is not evidence that Roam passes or fails anything.**

## What is frozen

| Part | Files | Count |
|---|---|---|
| Authored journeys with hand-written expectations | `scenarios/journeys.mjs`, `expected/J*.json`, `expected/J*.txt` | 46 scored journeys, 2 unscored probe sets, 436 steps |
| Simultaneous steps with every legal serial outcome | inside the journeys above | 10 |
| Process deaths and restarts | inside the journeys above | 5 |
| Seeded sequences (fast-check 5.0.1, four seeds) | `scenarios/seeded.json`, `expected/seeded/S*.json` | 40 sequences, 1,137 commands |
| Reference model | `model/roam-model.mjs`, `model/runner.mjs` | version 1.0.0 |
| Comparison rules and execution tool | `tools/compare.mjs`, `tools/execute.mjs` | |
| Live property with shrinking | `property/model-based.mjs`, `property/seeds.json` | 5 seeds × 200 runs |
| Requirements, ambiguities, adapter contract, provenance | `REQUIREMENTS.md`, `AMBIGUITIES.md`, `ADAPTER-CONTRACT.md`, `PROVENANCE.md` | 55 rules, 21 unscored ambiguities |
| Hashes | `SHA256SUMS` | every file above |

The journey list with tags is in [expected/JOURNEYS.md](expected/JOURNEYS.md). Each `expected/Jnn.txt` is the readable history; the `.json` beside it is what the tool compares.

Each step of an expected history gives the reply, the seat counts, every party with its owner, size, state and seats, the pending queue and waitlist in order, each traveler's receipt fields, and the calendar state.

Coverage asked for by the assignment:

| Topic | Journeys |
|---|---|
| Simultaneous actions | J04, J05, J08, J26, J27, J28, J29, J37 |
| Sold-out transitions | J02, J04, J09, J16, J24, J29 |
| Partial groups | J03, J04, J29, J31, J33, J35, J46 |
| Expiry boundaries | J10, J11, J16, J19, J20, J25, J39, J40 |
| Changed consent | J15, J16, J17, J18, J28, J30, J35, J36, J41, J42, J45 |
| Process death | J23, J24, J25, J41 |
| Retries | J01, J03, J05, J06, J07, J21, J23, J24, J32, J38, J41 |
| Waitlist ordering | J09, J11, J12 |
| Calendar state | J01, J09, J15, J18, J21, J32, J43, J44 |

## Rules for the evaluator

1. **Start from the frozen commit.** Check out the commit named in the handoff in two independent Linux checkouts. In each, run `npm ci` in this folder, then `node tools/verify.mjs`. It must report that all files match `SHA256SUMS` and that `expected/` regenerates byte for byte. Record the manifest hash it prints.
2. **Do not change expected results.** `expected/`, `scenarios/`, `model/`, `tools/compare.mjs` and `SHA256SUMS` are read-only from here on. `tools/execute.mjs` refuses to score against an expected file whose hash differs from the manifest. If an expectation is wrong, classify it as a reference-model mistake and leave the file alone.
3. **Write the adapter separately**, following [ADAPTER-CONTRACT.md](ADAPTER-CONTRACT.md), and commit it with its error-class mapping before the first run.
4. **Identify overlap with the 70 consumed journeys before looking at results.** The author has not seen them. `expected/INDEX.json` carries a `signature` for each journey (ordered operations, capacities, party sizes) to help. Pass duplicates with `--exclude`; they are run and reported but kept out of fresh scoring.
5. **Run both checkouts** and compare their result files. A numerical grade needs two independently extracted Linux runs that agree.
6. **Preserve raw failures.** The result file keeps every actual reply and observation for every step, including the steps after a first mismatch (marked `after_divergence`).
7. **Classify every non-pass** in the `classification` field the tool leaves empty: `product_defect`, `reference_model_mistake` or `harness_failure`. Use the requirement cited by the journey ([REQUIREMENTS.md](REQUIREMENTS.md)) to decide. An `unobservable` field and a journey that could not be executed are harness or capability findings, never passes.
8. **Keep three scores apart**: fresh authored journeys, seeded sequences, and the live property. None of them is merged with regression results for consumed batches.

## Running

```bash
npm ci
```

```bash
node tools/verify.mjs
```

```bash
node tools/execute.mjs --adapter /abs/path/adapter.mjs --out /abs/path/authored.json
```

Add `--exclude` with the comma-separated ids of journeys found to overlap the consumed set.

```bash
node tools/execute.mjs --adapter /abs/path/adapter.mjs --out /abs/path/seeded.json --seeded
```

```bash
node property/model-based.mjs --adapter /abs/path/adapter.mjs
```

`node tools/selftest.mjs` runs the package against its own model. It is a check of the harness, not of the product.

## Scoring

A step matches when every scored field matches (see "What is compared" in the adapter contract). A journey passes when every scored step matches along one legal history. Verdicts: `pass`, `fail`, `incomplete` (something was unobservable), `harness_error`, `unscored`.

Fresh authored score = passed ÷ scored authored journeys that were executed and not excluded as overlap. Report the denominator. The two `U` journeys and every `unscored_step` are recorded and never counted.

## Parameter binding

The requirements label six numbers as reference or fixture settings rather than product policy. They are parameters of the model (`DEFAULT_PARAMS` in `model/roam-model.mjs`): hold length 6, reconfirmation length 10, early public reserve 2, last-call offer lifetime 6, walk-up buffer 1, ordinary entry minimum 3.

The frozen expectations use those values. If the product's documented configuration differs, the evaluator may, **before any execution and only from documentation or configuration, not from observed behaviour**, record the product's values and either configure the test environment to the reference values (preferred) or regenerate expectations with the bound values in a separate, hashed folder. The frozen files stay as they are, the binding is reported, and results under a rebinding are reported as such. Nothing else is bindable.

## How the expectations were produced

- The model is a deterministic state machine written from [REQUIREMENTS.md](REQUIREMENTS.md).
- Each authored journey carries hand-written expectations (`assert`), 678 in total, written before the model produced output. `tools/generate.mjs` refuses to build when the model disagrees with any of them.
- A simultaneous step is expanded into every serial order; orders with identical replies and state are merged into one legal outcome, and the history continues separately from each.
- A process death has two legal outcomes, committed or not, each followed to the end.
- The self-test runs the harness with the model standing in for the product under every ordering (all journeys pass) and with 15 deliberately wrong rules (each is caught by at least one authored journey). The list is in `tools/selftest.mjs`.

## Limits

- The author has not seen the product. A command may have no product equivalent, and a normalized label may not map cleanly. Those are adapter findings.
- The model is one reading of the requirements. Where the text was not decisive the point is listed in [AMBIGUITIES.md](AMBIGUITIES.md) and not scored; a wrong reading that slipped through must be classified as a reference-model mistake, not fixed in place.
- Feed ranking, search, the Live Plans picker order, media contribution and device delivery are out of scope. Last-call coverage is limited to issuance, expiry, ownership, reachability and delivery recovery.
- The seeded sequences reach few holds (5 offers accepted, 2 taken); holds are covered by the authored journeys.

## Dependency

`fast-check` 5.0.1 (MIT) and its dependency `pure-rand` 8.4.2 (MIT), development only, pinned in `package-lock.json` and installed inside this folder. No production dependency is added and nothing outside this folder is changed.
