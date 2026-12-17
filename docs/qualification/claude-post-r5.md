# Claude deliveries after R5 · December 17

The three additional packages below passed [156 manifest checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/delivery-hashes.log). The four RAB-05 dependencies matched their recorded hashes. I checked the ordered patches in temporary Git indexes against `bbbcd7005` and `0dfade2f8`. [All eight applied](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/delivery-sequence.log). This establishes compatibility of the text changes. Only the two notification files were applied to the app during this review.

| Assignment | Current status | Remaining work |
| --- | --- | --- |
| [Telegraph W4](telegraph-w4-review.md) | Integrated earlier at `a678b8132` and `bc7390e3a`. The 22 deadline checks stand. | Real device and service qualification. |
| [Grid and Passport](grid-passport-images.md) | Integrated earlier. Private poster delivery and full-screen paging have separate local evidence. | Device measurements, off-screen costs and artwork equivalence remain open. |
| [RAB-06 device removal](/Users/areyouok/build/rumazi-rab06-device-removal-lab/deliver/REPORT.md) | Integrated at `f62482fc5` and `f59b87e52`. RAB-TOKEN-1 and MSG-NOTIF-WK-F3 are the same task. | Concurrent renewal in the interval between writes and actual push delivery remain open. |
| [RAB-05 answer deadline](/Users/areyouok/build/rumazi-rab05-write-deadline/deliver/README.md) | The local repair passed the previously failing cases in Claude’s database. SQL and route patches remain separate from both app branches. | Register the migration, rollback, route dependencies and tests together. Check the installed contract and replay the cases there. Quoted answers remain a separate case. |
| [PAY-P5 release and replacement](/Users/areyouok/build/rumazi-p5-release-lab/run-20261217T1505Z/handoff/README.md) | Investigation delivered. Both frozen comparisons fail. | The funding prerequisite and two Trips and Roam issues below remain open. |
| [Discovery filters](claude-discovery-filter-selection.md) | Only recent assignment with no delivery located in the local handoff and lab directories. Both source revisions still have three button templates without selected state. | Keep the existing assignment reserved. Check for its patch before making any overlapping change. |

## Device removal

The existing notification route clears both profile copies for the same owner and exact address before it conditionally deletes the device. A failed Buddy write leaves the device available for retry. The [source comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/crosscheck.log) matched Claude’s executable statements and test file. Only layout and a comment changed. The device ID, time guard, queue, sender and permission checks are unchanged.

The upgrade passed [63 checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/removal-current.log). Integration passed [499 across 26 files](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/notification-integrated-related.log) with no skips. The 63 overlap the larger run. Claude’s [database evidence](/Users/areyouok/build/rumazi-rab06-device-removal-lab/logs/21-db-patched.out) covers 28 checks including a lost acknowledgement, the local push recorder and a different valid recipient. That lab simulated authentication and scheduled jobs. A concurrent registration written before the clears can still retain its device row but lose both profile copies. A later retry can remove the renewed row. Keep this case visible until one transaction or equivalent fencing covers it.

The invitation failures were reproducible with the handoff’s scalar `env $U` under zsh. The fixture key was absent as a separate environment variable, so the Trips configuration check returned 503. [Negative control](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/invitation-zsh-control.log) and [explicit local test settings](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/invitation-integration.log) distinguish this from a change to invitation logic. The original shell environment is unknown. No production readiness check was relaxed.

## RAB deadline

The old four-patch repair allowed an unquoted request to expire while its write waited. The [new SQL](/Users/areyouok/build/rumazi-rab05-write-deadline/deliver/sql/rab_answer_write_deadline.sql) rechecks eligibility while locked, uses the database clock and rolls back a write that crosses the deadline. Claude’s [fresh export](/Users/areyouok/build/rumazi-rab05-write-deadline/deliver/logs/12-boundary-rab05-fresh-export.log) passed all three forced waits and 14 additional cases. The old version passed seven of those 14. Preserve the separate [rollback result](/Users/areyouok/build/rumazi-rab05-write-deadline/deliver/logs/13-rollback-check.log). These results cover the unquoted fixture. Keep the competing Pulse patches separate and the prior mobile evidence intact.

## Paid replacement

[Claude’s handoff](/Users/areyouok/build/rumazi-p5-release-lab/run-20261217T1505Z/handoff/HANDOFF-CODEX.md) and [source identity check](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/crosscheck.log) locate the remaining work. The base has the known payment status enum failure. With the Payments 4354 overlay, confirmation advances the booking generation to 1 and records 1 in the receipt while the operation remains at generation 0. Trips compares with the reservation generation and never assigns that stop. Correct both assignment and current terms against the matching confirmation receipt. Keep held, older and stale controls.

A replacement registered too early consumes the unique predecessor slot. Roam then retires its unsubmitted link on release, leaving the replacement unable to run and preventing a fresh one. Check both releases before reserving that slot, preserve the consent invalidation and account for existing stranded holds. Require fresh approvals and retain every original receipt. A second withdrawal receipt may record no change. Distinguish receipt count from seat movement without revising the frozen results.

| Recorded scenario with lab-only reader | Matched steps |
| --- | ---: |
| [Buddy first, registered early](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/p5-original-compare.log) | 12 / 21 |
| [Roam first, registered early](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/p5-original-compare.log) | 11 / 19 |
| [Registration after one release](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/p5-addendum-compare.log) | 18 / 20 |
| [Registration after both releases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/p5-addendum-compare.log) | 17 / 17 |

I ran the original checkers against the supplied observations. All judgments matched the delivered reports. No database run or financial transaction was repeated. The lab reader and Payments overlay remain unapplied. [Commands and evidence](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/claude-post-r5-dec17/README.md) are local. Live rescue stays off, ranking stays in shadow and RAB release gates remain open.
