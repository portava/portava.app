# Live Pulse actions and viewer changes

December 17, 2026 · Local comparison on `rumazi/master-v2-upgrade` · PR #832

The Pulse button handoff used `5ee88792c`. I verified all 73 entries in its [manifest](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/lab-hashes.log) and tested its patches on a clean export of `97909a9f9`. The original six test files reproduced 28 failures and six passes. The [unmodified donor repair](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/buttons-donor.log) passed all 34. The integration includes additional server, mobile and accessibility changes after independent checks found cases outside that suite.

## What changed

| Revision | Existing owner | Local result |
| --- | --- | --- |
| `3ed5ba0d5` | Compass place picks and the shared contrast guard | Applied Claude’s correction to save failure text. The guard went from [12 of 13](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/contrast-before.log) to [13 of 13](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/contrast-after.log). |
| `3db3e0e38` | Buddy booking detail and dashboard | Integrated Claude’s two route changes and their tests [byte for byte](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/claude-ui-check.log). Cancel opens the existing confirmation. Decline opens the reason sheet. Neither link performs a mutation. Booking and money rules stay with Claude. |
| `e1101c2bf` | Pulse, Trips, Events and Gems | Connected Invite, Respond, Cancel, Decline, Save, Choose City, Circle and people links to their existing destinations. Added current membership, owner, block and receipt checks to the existing reads. |
| `4ff1c1de9` | People suggestions and the existing follow service | A pending request, a friendship and a follow produce different states. Only a receipt for the intended person confirming a follow increases the following count. Viewer changes retire pending actions and Undo. Added accessible names and states for adjacent controls. |

## Checks beyond the handoff

- **Trips.** Pulse checks accepted membership before using a trip or its city. Only the current owner gets Invite. A stale link reaches the destination’s owner and date checks. The old co-host button expectation in the [device checklist](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/inputs/DEVICE-CHECKLIST.md) now applies only to an already-issued link.
- **Buddy requests.** The Pulse reader consumes the dashboard's canonical status set. The current answerable request goes to the appropriate existing sheet. Legacy pending rows retain detail access. An accepted current quote, a retired offer, an invalid or expired deadline and a scheduled booking do not create a pending action. Blocked users are filtered in both directions. When there are blocks, profile owners are resolved in batches of up to 50. A failed or missing mapping withholds affected requests.
- **Event sharing.** An event and its Pulse invitation use the same native share sheet. The existing session-bound client sends an empty JSON object to the host link endpoint. A confirmed guest refusal allows the ordinary landing link. A missing receipt, failed request, screen change or expired viewer context cannot present a stale share sheet. This tightens Claude’s offline fallback. A concurrent press cannot mint a second link.
- **Saves.** A card requires the acknowledged save result. Duplicate saves get no new credit. A missing result permits retry without claiming a failure to persist. Pulse loads the viewer’s saved state for disclosed gems and Compass picks in one query. It uses the existing relationship field. Compass picks still do not emit a Live Pulse conversion. The existing server serve log does not prove actual viewport visibility.
- **People.** Reused the follow receipt contract and viewer checks. An incorrect recipient, rejected request or missing confirmation keeps retry available. Refresh, follow and suggested-user reads check the viewer after token acquisition. An audience change discards the prior card, timer and Undo state. Profile, dismiss and relationship controls are independent targets.
- **Accessibility.** The old unmounted feed received no changes. The static scanner moved five retained targets from open to fixed. Its [comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/combined-accessibility.csv) now has 169 fixed, 206 open in 111 files and 23 requiring manual review. The [strict scan](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/strict-combined/REPORT.md) exits 1 with 13 groups unresolved. Target size, dynamic names, native focus, confirmation wording and narrow phone layout still need device evidence.

## Evidence

| Check | Result |
| --- | --- |
| [Mobile Node suite](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/node-final.log) | 9,104 passed, zero failures, cancellations or skips. The three failures and 12 cancellations in the original lab were loopback restrictions. |
| [Affected mounted suites](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/combined.log) | 2,628 passed across 321 suites in five batches. The counts include the focused runs. |
| [Live Pulse and guards](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/rail-bookmarks.log), [Events](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/event-links.log), [social](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/people-api.log) | 364, 195 and 41 local checks passed respectively. |
| [PostgreSQL and PostgREST](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/pulse-postgrest.log) | Both viewers passed using the real router, local read fixtures and the booking columns from 4202. No shared schema, provider or deployed permission results. |
| [Mobile types and mock guard](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/people-types.log), [API types](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/api-types.log) | Production checks passed. Existing test type baselines remain at 132 diagnostics in 50 mobile files and 859 in 112 API files. |
| [Shadow replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/shadow.log) | Matched 226 concrete ranking cases, 12 owner cases and eight HTTP receipts against the v2 reference. |
| [Repository checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/guards-final.log) | 16 passed after refreshing shifted citations and recording the new Trips test. No change to the historical census grades. |

[Commands](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/COMMANDS.md) · [Raw logs and limitations](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/README.md) · [Outstanding work](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-action-ownership/outstanding.md)

Ranking stays in shadow. Live rescue stays off. All eight RAB gates remain open. No device install, provider exercise, shared CI, release or deployment is evidenced here. The separate Pulse server workspace started from `e1101c2bf`. No patch from that workspace is included.

## December 17 rebook review

The [independent replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-rebook-review/README.md) established that rebooking still creates `pending` rows. The earlier assumption that all such rows were historical was incorrect. Claude’s proposed RAB changes passed the original checks in isolation. The [follow-up](claude-buddy-rebook-followup.md) records one remaining stale dashboard case.

The shared reader at `0ba0e2f74` now uses the earlier of the booking's answer deadline and the reviewed appointment start. For a date-only row with no trustworthy local instant, a card is retired once the calendar date has ended in every timezone. This limits the display without expiring a booking or assigning a historical payment or response rule. Both viewer directions failed before the repair and passed afterward.
