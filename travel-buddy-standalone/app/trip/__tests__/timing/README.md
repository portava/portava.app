# Trip Detail and booking timing

Splits opening a trip, pull-to-refresh and booking checkout into parts, and compares matched versions. Roadmap item 47. Measured December 22, 2026 at `d046142d6`. No product code changed.

**These are local Jest renderer times on Node with mocked replies.** They are not network, API, device or frame times, and say nothing about production percentiles.

## Findings

| Question | Answer |
| --- | --- |
| Isolated Trips p95 regression (`903004044` to `97d5d9556`, 29.89 to 46.56 ms) | **Not reproduced.** p95 fell in the warming and warm phases, with the mocked and the real clock. Cold opens are inconclusive. |
| Mixed booking result (`8aff52536` to `f104e165a`) | **No difference found.** Checkout and its service are byte-identical in both, so this compares a screen with itself. |
| Time before a booking is submitted | Re-rendering the form after each edit. The confirm handler takes about 0.2 ms. |
| Compiler repair `265de3865` | Faster when warm, and faster throughout without a JIT. |
| Product change recommended | None. |

p50 / p95 in ms. Warm is mounts 30 to 49 of each process, 580 samples per version over 29 rounds. The intervals are in [results-20261222.md](results-20261222.md).

| Warm workload | Baseline | Candidate |
| --- | ---: | ---: |
| Trip open, before and after the readiness change, mocked clock | 15.34 / 40.10 | 12.34 / 33.47 |
| The same with a real clock | 12.14 / 25.18 | 10.05 / 15.10 |
| Trip open, compiler skipping the screen and as shipped | 8.55 / 18.57 | 6.26 / 9.16 |
| The same without a JIT | 21.28 / 27.09 | 15.30 / 19.47 |
| Form ready to submission, the mixed pair after Trip Detail | 9.96 / 31.46 | 9.74 / 29.62 |
| Form ready to submission, as tests render it and as shipped | 8.33 / 21.48 | 1.50 / 4.46 |
| The same without a JIT | 24.41 / 35.50 | 4.35 / 7.48 |

Cold is the first mount in a process, 29 samples per version, too few for a p95 conclusion. Trip open p50 was 133.68 with the screen skipped and 108.39 as shipped. It includes loading 108 modules, which a phone does differently.

### Where the time goes

Warm p50 as shipped. Medians do not add up exactly.

| Part | Trip open, 6.26 ms | Form ready to submission, 1.50 ms |
| --- | ---: | ---: |
| Event handling | none | 0.36 for four edits |
| Rendering | 5.28, of which the screen's own hooks 0.22 | 0.68 |
| Effects | 0.33 | under 0.01 |
| Commit, scheduling and test renderer | 0.62 | 0.22 |
| Confirm to submission | none | 0.19 |

After submission, "Sending request…" shows in 0.14 ms and the screen settles 0.13 ms after the reply is released. The wait for the reply is held by the test, so it measures nothing.

### Submissions

11,600 timed confirmations sent 11,600 requests, never more than one each. Two taps on the button or on an offer send one. A cancelled offer, a form left before confirming and a form with a missing field send none. Copies of the app that submitted twice, submitted on cancel, or lost the tap guard each failed these tests.

## Fixture effects

Check these before acting on any number from this renderer.

1. **The JIT moves.** V8 finishes optimizing the shipped Trip screen around mount 17, the skipped one around mount 8. Between those mounts the repair looks slower: warming p50 is 14.04 against 9.50. Runs of 14 mounts, as used before, stop inside that window. Without a JIT the repair is faster at every mount.
2. **The mocked clock.** React Native's Jest setup makes `performance.now` a `jest.fn` over `Date.now`. React reads it for every component, 5,900 to 17,000 times a sample here, in whole milliseconds, and the mock keeps every call. It moved warm p95 on the older screen from 25.18 to 40.10. The probe gives React a real clock unless `TRIP_TIMING_CLOCK=stock`.
3. **Tests render uncompiled source.** Ordinary component tests re-render the whole checkout form on each edit. Shipped builds do not.
4. **Forty samples are too few for a p95.** Seven batches of that size from the same older revision gave p95 values from 19.1 to 76.1 ms. Identical booking code differed by up to 17.4 ms.

The likely cause of the original regression is the first of these: its four slowest samples were all mount 4, where the screen is changing JIT stage. That is an inference, since the original run cannot be repeated under its own load.

## Not settled

- Phones. Hermes has no JIT, so the no-JIT runs are the nearest stand-in, but only a release build on a device gives frame times.
- The six-screen run and 200 cold opens per version were later done in a simulator: see [simulator/](simulator/README.md). The p95 for cold opens is still inconclusive there.
- Other work was running on the machine: 1-minute load was mostly 6 to 15 on 14 cores, with a peak of 22. Arms alternate, so both share it.
- The run ended in round 30, when `903004044` sent the second readiness request its old 100 ms timer allows. Round 30 is left out of every set and kept in the raw file.

## Running it

An ordinary test run takes two samples per screen, checks behaviour and never asserts a time. For matched runs, from `travel-buddy-standalone` on Node 24:

```sh
node app/trip/__tests__/timing/run-timing.mjs --out raw.ndjson --cache DIR [--trees DIR] [--rounds 20] [--sets trips-repair]
node app/trip/__tests__/timing/summarize-timing.mjs raw.ndjson
```

`--trees` holds `git archive` exports as `<revision>/travel-buddy-standalone`, with `node_modules` linked; the timing files are copied in. Without it only the sets on the current tree run. Every process runs alone, and a round takes about 50 seconds.

The raw samples (29540 lines, gzipped, kept outside this public repository) have SHA-256 `b591f4b0cc31e19548f646d3eacf2fe4018115c76af3c3c946575415a14ef898`.
