# Claude handoff · Roam Grid signing calls and canceled downloads

Own the remaining **local performance question in roadmap item 55**. Determine which requests during slow scrolling, direction changes and return are avoidable on the current combined code. Keep a production change only if the trace supports it. Use the existing owner and test rig.

Start a separate local branch in an isolated checkout of combined commit `a616a724a43dc8c5d3311783c31a9b228f5fac4b` from the Git repository at `/Users/areyouok/build/rumazi-pr832`. Do not change the two active Codex checkouts. Check for newer equivalent work first. Return the exact commit and applicable results for anything already resolved.

## What is new here

The [existing 120-item comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17/README.md) at `3f81fc769` measured **20 signing calls for 164 references**, 13 queued cancellations and 32 in-flight cancellations. Earlier there were 0 queued and 24 in flight. Partial transfer rose from 3,117,256 to 3,127,821 modeled bytes while total transfer fell from 26,089,650 to 19,796,060. Earlier eager loading took 18 calls, with a different set of references. A queued cancellation may save a download. The count alone cannot justify changing the app.

The [prior work](grid-passport-images.md) already includes batching, poster sizing, player visibility, preparation at the saved offset, paging and viewer invalidation. The later `useGridFeed.ts` uses `trackMediaWindow` and `useVisibleMedia`. The Grid tile, layout and signer modules match the older trace. The unresolved work is attribution by phase and item on this changed reader, followed by a narrowly measured repair if supported. Avoid repeating the previously rejected narrow retention bands, which raised duplicate downloads to 90 and 79.

## Reproduce and attribute

1. Verify the retained hashes below. Work only on a fresh copy of the harness. Keep its 120 items, viewport, density, clock, image/network model, scroll offsets, visibility threshold, synthetic failures, account switch and logout identical. Preserve the originals. Use the original [commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17/COMMANDS.md) under `paging-combined-trace`. Read the raw file `evidence/raw/grid-paging.json` once as historical evidence. Run a current baseline before making changes. Use the same code and instrumentation on both sides.
2. In the fresh lab, join signing batches, bindings, queue starts, network starts, cancellations, completions and later rebinds by phase, item, rendition and viewer. Separate canceled-before-start, partially transferred, superseded size, never revisited, revisit after release, and mandatory viewer retirement. Identify which items, if any, explain the two extra calls during the first drag. Distinguish changes to the set of references from avoidable batch fragmentation. Record any uncertainty.
3. If the cost persists, test one targeted scheduling or retention change in `travel-buddy-standalone/src/components/media/MasonryGrid.tsx` and its focused tests. Reuse the current prepared and released states. If the source is elsewhere, return the measured owner and an isolated recommendation before editing any shared module. Do not change the signer, authorization, viewer scoping, feed, store, player, API, ranking or media caches. No cross-viewer reuse, delayed invalidation, new persistence or speculative broad prefetch.

## Run locally

From the mobile root of the isolated checkout with existing dependencies, use a new output directory. Use `LABEL=before` for the baseline and `LABEL=after` for the proposed change with the same lab.

```sh
set -eo pipefail
SEALED=/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/grid-mode-return-dec17
(cd "$SEALED" && grep -E '  (work/harness/|evidence/raw/grid-paging.json|check-phase.py|compare.py|COMMANDS.md)' SHA256SUMS | shasum -a256 -c -)
LAB="$(mktemp -d /private/tmp/rumazi-grid-cost.XXXXXXXX)"
mkdir -p "$LAB/work" "$LAB/evidence/raw"
cp -R "$SEALED/work/harness" "$LAB/work/"
diff -qr "$SEALED/work/harness" "$LAB/work/harness"
export CI=true EXPO_NO_DOTENV=1 TZ=UTC BABEL_DISABLE_CACHE=1 EVENT_MENU_RANKING_MODE=shadow RAB_LIVE_RESCUE_ENABLED=""
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy
export HARNESS_TREE="$PWD" HARNESS_DEBUG=1
LABEL=before
HARNESS_LABEL="$LABEL" node_modules/.bin/jest --runInBand --ci --watchman=false --no-cache --forceExit --config "$LAB/work/harness/jest.harness.config.js" --runTestsByPath "$LAB/work/harness/grid.trace.harness.test.tsx"
```

If a code change is justified, run the same final Jest command with `LABEL=after`, then run the following checks.

```sh
node_modules/.bin/jest --runInBand --ci --watchman=false --runTestsByPath src/components/media/__tests__/MasonryGrid.*.component.test.tsx src/components/media/__tests__/GridFeed.*.component.test.tsx src/components/media/__tests__/GridTile.*.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
git diff --check
```

## Deliver

Return the base and result commits, lab path, raw JSON hashes, commands, analysis script, item-level cause table and a matched before/after comparison. Preserve first image, initial screen, seven visible items at the restored offset, visibility transitions, paging, no stale frames on account changes or logout, hidden-item behavior and the existing player limit. Report transfer including partial bytes, cancellations, signing calls and references, visible blanks, duplicates, peak mounted images and cost across all phases. Reject a change that shifts the delay to visible items or weakens viewer checks. If no beneficial local change survives, return evidence and leave production code unchanged.

Keep actual device timing, memory, playback, provider costs and staging qualification open. Do not edit shared evidence, release gates, the roadmap or any other Claude work. Do not merge or deploy.
