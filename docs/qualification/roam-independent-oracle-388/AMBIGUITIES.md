# Ambiguous requirements: unscored

These points are not settled by the written requirements. They were identified before any execution and are **never scored**. Where a journey touches one, the expected file marks the exact field (`unscored` paths in the observation, `amb` on a reply) or the whole step (`unscored_step`). The comparison tool records what the product did and leaves it out of every verdict.

No policy is chosen here. Each row is a product decision for the owner; the "model shows" column is only what the reference model prints so the history can continue.

| Id | Open question | Model shows | Where it appears |
|---|---|---|---|
| AMB-01 | Exact wording of replies. The requirements call their strings example or sample copy. | `message_reference` with the sample copy | Never compared |
| AMB-02 | A request that does not fit while the waitlist is on: a denial with a waitlist control, or automatic waitlisting? | Denial; the traveler joins explicitly | U01 step 3; avoided elsewhere |
| AMB-03 | What a pending request is called after the host's approval failed for capacity: still pending, denied or waitlisted? | Still pending | J02, J04, J24, J29 (state label only; seats are scored) |
| AMB-04 | What a membership is called after its hold or reconfirmation lapsed, and whether it returns to the waitlist. | `expired` | J11, J16, J25 (label only; seats are scored) |
| AMB-05 | Which reason wins when several refusal conditions hold at once. | Fixed order in the model | Avoided: every scored refusal has one cause |
| AMB-06 | Whether a new request is allowed after a withdrawal, a host decline or an expiry. | Allowed | U01 step 10 |
| AMB-07 | Resizing a pending party beyond the free places or to the same size; queue position after a resize. | Allowed, position kept | U01 step 11 |
| AMB-08 | Whether the host may offer waitlisted parties out of filing order, while paused, or at an old revision; which other deadlines cap a hold. | Allowed | U01 step 8 |
| AMB-09 | The real lengths of a hold and of a reconfirmation. The requirements give six and ten reference ticks. | Parameters `HOLD_CAP`, `RECONFIRM_CAP` | Bound before execution; see README |
| AMB-10 | The meaning of "late admission". | Off blocks requests after the scheduled start | U02 step 5; every scored request is filed before the start |
| AMB-11 | Whether approval adds the outing to the calendar by itself, and how unconfirmed states are drawn. | No automatic link | Calendar of a traveler who never saved the outing: scored only as "not confirmed" |
| AMB-12 | Whether the host may start, and a guest may check in, before the scheduled start. | Allowed | U02 steps 3 and 4 |
| AMB-13 | Leaving after check-in. | Allowed | U02 step 6 |
| AMB-15 | Early backup: which declared activity tag is compared; how many options a panel shows; release after tick 158; the label of a ticket that was not approved. | One tag per outing; all eligible options; `not_approved` | Options are scored on the first entry and on showing nothing ineligible |
| AMB-16 | The real market times for filing, release, send and check-in windows. The requirements call them fixture values to configure. | The fixture values | Fixtures carry them explicitly |
| AMB-17 | Membership labels after the outing ended or was cancelled. | Unchanged | Label only |
| AMB-19 | Replaying an intent whose first result was a refusal: the stored refusal or a fresh attempt? | Stored refusal | U01 step 4 |
| AMB-20 | What a pending request is called after the host's decision deadline passed. | Still pending | J20 last step (label only) |
| AMB-21 | Delivery job labels while a send is in flight. | `queued` / `accepted` / `suppressed` | Job label in observations is not compared; provider acceptances are |
| AMB-22 | How a reply is labelled when a new intent returns the stored membership (`existing`) as opposed to a first receipt (`ok`). | `existing` | Compared only as accepted versus refused; the `replayed` flag is scored |
| AMB-23 | Whether intents are namespaced per outing. The requirements say a retry cannot apply a different occurrence, which is satisfied both by refusing and by a separate namespace. | Refused | J06 step 6 |

Gaps in numbering are deliberate: ids were not reused after two candidates were resolved from the text during authoring.
