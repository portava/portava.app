# Trial of the shared push allowance

**Protocol version:** `allowance-trial/v1`. **Metric version:** `retention-tasks/v1`. **Status: inactive.** No trial, no policy and no assignment exists, and the switch is off. Writing this down approves nothing.

Question: if people get fewer pushes that Rumazi chose to send, do more of them come back and do something in the real world?

## What is still missing before it can start

The numbers below are decisions or measurements. None is filled in here, because none exists yet.

| Needed | Who or how |
| --- | --- |
| The windows and limits of the treatment (`notification_allowance_policies`) | Owner decision. Look first at what `observe` mode records |
| The D7 baseline of task-qualified returns | `GET /api/admin/ranking/retention?cohort=snapshot&anchor=…` for people who could be assigned |
| The smallest difference worth finding, and the number of people it needs | Owner decision, then a calculation from the measured baseline. It becomes `target_assigned` |
| Approval of the trial | Its reference is stored with the trial. `notification_allowance_trial_start` refuses without it and without a baseline reference |
| The legal basis, what participants are told, and how they object | Owner decision. The code has no consent for research or product trials. `input_outcome_consent` covers something else |
| The record of an objection (`notification_allowance_objections`: the person and the date, no trial, no arm) | Owner confirmation. An earlier ruling says a withdrawn assignment leaves nothing that stands for the person. Without this record the next enrolment would draw the same person again |
| How long assignments and objections are kept after the last reading | Owner decision. Until then they are kept while the account exists |
| The share of people with an open result that is still acceptable | Owner decision, before anybody looks. The report shows the share and the two extremes it allows |

Before a start, run `observe` for at least as long as the longest window. It records what would be over the limit and holds nothing back. That shows how many people the allowance would touch at all. If it is few, a trial of this size cannot answer the question.

While the trial runs, only its participants are recorded. What somebody got before their own assignment therefore counts only as far as `observe` had recorded it. What `observe` recorded counts alike in both arms, so this does not favour one of them, but the limit begins to bite later for people assigned later.

## The two arms

| | Control | Treatment |
| --- | --- | --- |
| Discretionary pushes | as today, each producer with its own cap | as today, and together at most what the policy allows |
| Over the limit | sent and recorded as over the limit | not pushed. The notice stays in the app, where there is one |
| Safety, service, bookings, direct messages | unchanged | unchanged |
| Measurement | the same record at the same point of the sending path | the same |

Two discretionary pushes have no notice in the app, so when they are held back nothing of them reaches the person: the question for a review that the completion of an event sends, and the stamp milestone.

Nothing else differs: no other text, time, ranking or in-app content. What counts as discretionary is the closed list in [notificationAllowance.ts](../../artifacts/api-server/src/lib/notificationAllowance.ts). A producer cannot exempt itself.

## Who takes part, and how arms are drawn

- **Eligible** at the moment of the draw (`notification_allowance_eligible`): an active account of an ordinary user, not official, not recorded as under 18, with a push address, pushes not switched off, and no suspension or restriction. Whether something was sent, shown or opened plays no part.
- **Unit:** the recipient. Each person is drawn independently at `treatment_share`, once, by `notification_allowance_trial_enrol`.
- **Stable:** the arm, the versions and the time are stored in `notification_allowance_assignments` and cannot be changed. Retries, deploys, a stop and a restart leave them alone.
- **Trips and groups assign nobody.** Two members of a trip can be in different arms. There is no second assignment that could contradict the first.
- **One trial at a time.** A unique index allows one running trial.
- This is not the Discovery cohort. Being in that cohort is a feature gate and was never drawn.

## Spillover between the arms

People plan together. Somebody in the treatment arm may get fewer invitations to open the app, and so invite fewer people in the control arm, or be brought back by one of them. Both make the arms more alike, so the trial would rather miss an effect than invent one. Direct messages and invitations are sent in both arms.

`tasks_shared_across_arms` counts the events and trip meetings that people of both arms did together. A booking counts only for its traveler, so a Buddy in the other arm is not seen there. Report the number next to the result. If it is a large part of all tasks, a later protocol should draw whole travel groups. This one does not.

## What is measured

Three things are kept apart:

1. **Assigned.** Everybody who was drawn.
2. **Attempted exposure.** The person had a discretionary push that reached the allowance (`evaluated`). `over_limit` counts those for whom the limit would have made or did make a difference.
3. **What became of it.** `exposures`: `accepted`, `uncertain`, `released` or `refused`. `accepted` means the push provider took it, which is no proof of delivery. `observed`: what the provider's receipts said later, `reached`, `not_reached` or `unknown`. Pushes without a notice have no delivery record and are always `unknown`.

**Primary outcome:** a task-qualified return on day 7, `[168 h, 192 h)` after the person's own assignment. **Durability:** the same on day 28, `[672 h, 696 h)`. Both count 48 hours after the window ends. The definitions are in [4509](../../artifacts/api-server/src/migrations/4509_retention_task_report.sql) and are sent with every report.

**Secondary,** each by itself and never in place of the primary: app activity in the window, unique completed tasks, and the share of people whose result is open.

## Analysis

- Everybody is counted in the arm they were drawn into, also when nothing was ever sent to them. Results are never limited to people who received or opened a push.
- The difference in the share of task-qualified returns, treatment minus control, with its 95 % interval. The report also gives the difference if all open results had gone one way or the other.
- **One reading.** The report withholds the comparison until enrolment is closed and every participant is mature for that horizon. Until then it shows how far each arm is, and results only for both arms together. Nobody can stop the trial on a good day. Asking for an earlier `as_of` does not help: whoever was assigned since then counts as not mature.
- **Keep that reading.** Some sources can still be corrected afterwards, for example when a host changes a check-in or a booking is disputed. The report names them. A second reading can then differ a little from the first.
- The comparison is also withheld when the record cannot carry it: the draws miss the intended share, more people left from one arm than the other, open results differ between the arms, or nothing was measured. Each is tested with chi-square, or with an exact test when the numbers are small, at p < 0.001.
- **The treatment has to be there all the time.** The trial must stay running, with its switch on, until the last participant's window has ended: day 8 for D7, day 29 for D28. If it was stopped or switched off for any time before that, the report says since when and for how long, and gives the numbers only as `exploratory_only`. They do not answer the question of the trial.
- The D7 result decides. D28 shows whether it lasted. With two horizons, D28 alone is no proof.
- This answers whether this allowance changed returns with a completed task among eligible people. It says nothing about revenue or growth.

## Guardrails and when to stop

Watch `GET /api/admin/ranking/allowance-trial?trial=<key>` and the notification health pages. Stop when any of these appears:

- A push that is not discretionary was held back by the allowance, or a safety or service notice is late.
- An alarm in the report: `allocation_mismatch`, `removals_differ`, `evaluation_differs`, `versions_differ`, `metric_version_differs`, `running_but_switched_off` or `not_in_effect_throughout`. The last one looks only at the time until the last D28 window has ended, so a trial that is stopped afterwards does not raise it.
- Pushes held back with `allowance_unavailable` or `allowance_misconfigured`. That is a fault, and it hits people by chance.
- Complaints or reports about missed notices that the limit caused.

How many complaints or how much `allowance_unavailable` is too much is an owner decision before the start.

## Starting, stopping, going back

Every step is an operator's. No server role may run the functions, and no endpoint does. The steps run one at a time and need the ordinary isolation level, `READ COMMITTED`.

**Run a stop and each withdrawal in a transaction of its own and commit it at once.** For a list of people, use one statement per person. Until the commit, the deletion of any participant's account waits. After a withdrawal every notice to that person waits too, a safety notice as well, and gives up after 5 seconds. The functions refuse a second step in such a transaction, and the database ends it after 3 idle seconds. Nothing is stored then, so run it again.

1. Add a policy version, then a trial as a draft.
2. `notification_allowance_trial_start(key, approval, baseline, reason)`. It refuses a metric version that the installed report does not count, because nothing can be corrected afterwards.
3. Switch `notification_shared_allowance_enabled` on with `{"mode":"trial","trial_key":"<key>"}`.
4. `notification_allowance_trial_enrol(key, batch)` until the target is reached. It refuses unless steps 2 and 3 are done.

**Stop** with either one. Both are read by the database at each decision, so they work at once, also on servers that still remember the old setting:

- `notification_allowance_trial_stop(key, reason)`.
- The switch off.

From then on treatment gets every push it had before, and no exposure is recorded. A push that waits for a retry is still sent and settled. Assignments stay, so the report still works and a restart continues with the same arms. Units that were spent still count when the trial goes on. The gap stays on record (`notification_allowance_switches` and the trial's history), and the comparison is then exploratory only.

A switch that names an unknown trial holds discretionary pushes back. It never sends without a limit and never touches other pushes.

**Withdrawal or objection** of one person: `notification_allowance_trial_withdraw(recipient)`. It also works for somebody who was never assigned. The assignment is deleted, the trial counts one participant fewer, and the person is never drawn again, in this trial or a later one. Their own pushes stay recorded for the allowance without the trial or the arm.

Three traces are left that can still tell something about the arm:

- A push that was held back keeps the reason `allowance_spent` in `notification_delivery_attempts`, the ordinary delivery record with its own clean-up.
- A push without a notice that waited for a retry and was then held back keeps the same reason in `push_retry_queue`.
- The pushes that stay recorded keep the version of the policy and their time. If there are more of them than the limit allows, it was not applied to this person. They are deleted after 30 days.

Deleting the account removes the assignment and the objection.

## Proof

[notificationAllowance.db.test.ts](../../artifacts/api-server/src/test/db/notificationAllowance.db.test.ts) runs the real router, direct sender and retry worker on PostgreSQL through assignment, both arms, both ways to stop, restart, objection, withdrawal and deletion. [retentionTaskReport.db.test.ts](../../artifacts/api-server/src/test/db/retentionTaskReport.db.test.ts) holds the outcome. Nothing was run with real people or a real push provider.
