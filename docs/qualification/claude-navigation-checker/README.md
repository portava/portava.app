# nav-check

An offline checker for links between screens in an Expo Router app. It reads the shipped source with the TypeScript parser, finds every navigation call, works out where each one goes, and compares that with the files under `app/`. It installs nothing, uses no network and never writes to the app it checks.

Findings for the supplied revision are in [REPORT.md](REPORT.md).

## Commands

Run these from this folder. Tested with Node 24.16.

```bash
node nav-check.cjs --root ../snapshot/travel-buddy-standalone --mode report --out results --revision 216ba2797bc2e97f051ad1c509e95a6fc4f99c12
```

```bash
node nav-check.cjs --root ../snapshot/travel-buddy-standalone --mode enforce
```

```bash
node --test test/*.test.cjs
```

| Option | Meaning |
|---|---|
| `--root <dir>` | The folder that contains `app/` and `src/`. Required. |
| `--mode report` | Exit 0 after any completed run. This is the default. |
| `--mode enforce` | Exit 1 when there is at least one confirmed defect. |
| `--out <dir>` | Write `results.json` and `report.md`. A folder inside the app is refused. |
| `--reviews <file>` | Read verdicts from this file instead of `reviews.json`. |
| `--no-reviews` | Use only what the checker can prove by itself. |
| `--config <file>` | Use other settings than `nav-check.config.json`. |
| `--revision <text>` | A label printed in the output. |
| `--quiet` | Print only the totals. |

Exit codes: **0** finished, **1** confirmed defects in enforce mode, **2** could not run. Code 2 is also used if the totals do not add up.

## Replay on another revision

```bash
node nav-check.cjs --root /path/to/another/travel-buddy-standalone --mode enforce --out /path/to/output
```

- The parser is loaded from `../baseline/typescript.js`. If this folder is moved, set `NAVCHECK_TYPESCRIPT` to a TypeScript 5.9 `typescript.js`.
- Each entry in `reviews.json` quotes the source text it was based on. When that text is gone, the entry is listed under "Stale reviews" and has no effect. A fixed defect therefore leaves the confirmed list by itself.
- A review finds its call by `text` (inside the call) or `around` (a longer piece of source that encloses it), never by line number.
- A suspected finding can stay listed after a repair in a file it does not quote.
- A stale review does not prove a repair. The lines may only have been reformatted, so read the place again and then update or delete the entry.

## How to read the result

Every call site gets exactly one status.

| Status | Meaning |
|---|---|
| confirmed | Proven from source, by a rule or by a review that read both ends of the link |
| suspected | A real doubt that source alone cannot settle |
| runtime-only | The destination comes from the server, from state or from a device. The reason is given. |
| intentional | Back and other history calls, external URLs, redirects to a screen that exists |
| excluded | The link goes to RAB or payout screens. Only the link itself was checked. |
| delegated | The inside of a navigation helper. Its callers are counted as call sites instead. |
| valid | A screen answers the path on every platform that ships the call, and no rule raised a doubt |

### Rules

| Rule | Level | Checks |
|---|---|---|
| NAV001 | confirmed | No screen file answers the path |
| NAV002 | confirmed | A `[param]` in the path never gets a value |
| NAV003 | confirmed | The same parameter is sent twice with different fixed values |
| NAV004 | confirmed | The screen is missing on a platform that ships the call |
| NAV005 | confirmed | Redirects that always run lead back to the same screen |
| NAV006 | confirmed | The target file exports no screen |
| NAV101 | suspected | A parameter the target never reads |
| NAV102 | suspected | A parameter the target declares as required is not sent |
| NAV103 | suspected | The id looks like the wrong kind, for example an event id sent to a trip |
| NAV104 | suspected | The id can be null and no check is visible |
| NAV105 | suspected | The same parameter is sent twice with runtime values |
| NAV106 | suspected | A fallback can leave the id empty |
| NAV107 | suspected | A generated web or app link has no matching screen |
| NAV108 | suspected | The path fits only if a runtime value contains a slash |
| NAV109 | suspected | A helper is called without a destination |
| NAV110 | suspected | A shared typed field is somewhere given a path with no screen |

Rules see paths, parameters and types. They cannot see that a button labelled "Create Event" opens the post composer. Those findings come from reading the source and are recorded in `reviews.json`.

`results.json` and `report.md` also list leads: screens with no traced link, redirect loops that depend on state, Back buttons with nothing behind them after a cold start, pushes to the same screen, and route-like text that no call was traced to. Leads that someone has read are kept in `reviews.json` with the verdict `lead`. A lead is a place to look, not a defect.

## Files

| Path | Content |
|---|---|
| `nav-check.cjs`, `lib/`, `stubs/` | The checker. `stubs/lib.d.ts` holds small type stubs written for it. |
| `nav-check.config.json` | Folders, aliases, registry names, excluded destinations, id names |
| `reviews.json` | Verdicts from reading both ends of a link |
| `test/` | Regression tests, and the synthetic apps `good`, `broken` and `cycle` |
| `results/` | Output and logs for the supplied revision |

## Assumptions about Expo Router

The snapshot has no installed packages, so these rules were written from knowledge of Expo Router and were not compared with its code.

- Group folders such as `(tabs)` are optional in a path, but a wrong group name does not match. `index` files answer their folder.
- A fixed name wins over `[id]`, and `[id]` wins over `[...rest]`.
- In `{ pathname, params }`, values are put into the path without encoding. Parameters that are left over become the query.
- `./x` is relative to the folder of the current screen. A path without a leading slash is absolute.
- `router.back()` does nothing when there is no history. An unmatched path opens `app/+not-found.tsx`.

## Limits and known false positives

- **No device, server or flag is consulted.** A valid link can still fail because of permissions, data, timing or a native sheet that stays on top.
- **Runtime-only means unknown, not safe.** Server-built notification and search routes are the largest group.
- **NAV104 is noisy.** A check in a parent component, or a list that was filtered earlier, is not seen.
- **NAV101 can be wrong** when a parameter is read by code the screen does not import.
- **NAV103 judges ids by variable name.** It misses a wrong id in a variable called `id`.
- **NAV110 mixes producers.** It follows a typed field to every place that fills it, also to places this call never uses.
- **A `<Pressable>` without `onPress`, a wrong label and a wrong tab are invisible** to the rules.
- **Screens are linked to source files, not to single components.** A component that is exported but never used still counts as part of the screens that import its file.
- **"No traced link" is not proof** that a screen cannot be opened. Notifications, web links and server data can open it.
- **Duplicate array groups** such as `(a,b)` are supported, but the snapshot contains none, so only a synthetic test covers them.
