# Six-screen simulator timing

Runs matched Release builds of the app in one iOS simulator against a made-up backend, and compares versions by round. The findings are in [the report](../../../../../../docs/qualification/claude-trip-timing-handoff.md), all tables in [results-20261222.md](results-20261222.md), and the phone plan in [device-checklist.md](device-checklist.md).

**Simulator times are not phone times.** "JS frames" are gaps in the JavaScript thread, not native frames.

## What it does

- One native build is copied for every version. Only the JavaScript bundle, its assets and the bundle ID differ.
- `lab-probe.js` opens each screen, stamps the commit that first shows the content and the next JS frame, and records requests, commits, timers, listeners and memory.
- `fixture-server.mjs` answers in 20 ms with fixed made-up facts. Most optional endpoints answer 404, so request counts can differ with a real backend.
- `run.mjs` launches the versions in rotating order and records every launch, failed ones too. Before a round it waits up to 90 seconds for the 1-minute load to fall to 40.
- Nothing here is part of the app: Metro excludes `__tests__`.

## Run

On Node 24. `LAB` holds `src/` (an export of the repository with dependencies and pods installed) and `app/Portava.app` (one Release simulator build of it). The scripts swap source inside that export only, and delete nothing. `fixture-account.json` is described in the checklist.

```sh
export LAB=<work folder> LAB_DEVICE=<simulator UDID> LAB_ACCOUNT=<path to fixture-account.json>
./bundle.sh 903004044 before; ./bundle.sh 97d5d9556 after; ./bundle.sh d046142d6 release
./make-apps.sh before after release
mkdir -p runs
node run.mjs signin 1 runs/signin.ndjson; node run.mjs tutorial 1 runs/tutorial.ndjson
node run.mjs cold 100 runs/cold-1.ndjson
node run.mjs mixed 8 runs/mixed.ndjson
node run.mjs pull 20 runs/pull.ndjson
node run.mjs resume 10 runs/resume.ndjson
START=100 node run.mjs cold 100 runs/cold-2.ndjson
node summarize-sim.mjs runs results.csv
```

It takes about four hours. It stops when free disk falls under 1.5 GB. To continue, write to a new file such as `mixed-2.ndjson` with `START` set to the next round; the summary joins the files and drops any round that is not complete.
