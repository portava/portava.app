# Adapter contract

The evaluator writes the adapter. The author of this package has not seen the product, so every command and observation below is stated in product-neutral terms. The adapter's job is to translate, never to decide: it must not repair, retry or reinterpret what the product returns.

Write the adapter and its mapping tables **before the first run** and commit them. A mapping changed after a result was seen must be recorded as a harness change, with the run repeated.

## Module shape

```js
export function createAdapter(options) {
  return {
    async setup(fixture, params) {},   // fresh disposable environment for one journey
    async advance(tick) {},            // move the product's clock to this logical tick (never backwards)
    async command(cmd) {},             // run one command, return the normalized reply
    async concurrent(cmds) {},         // start all at once, return replies in the same positions
    async crash(cmd) {},               // start the command, kill the serving process while it runs, start it again
    async restart() {},                // stop and start the serving process with nothing in flight
    async observe() {},                // normalized observation of the current state
    async teardown() {},               // optional
  };
}
```

`tools/model-adapter.mjs` is a worked example backed by the reference model. It shows the shapes only.

## Environment

- Synthetic fixtures and a disposable database only. One fresh environment per journey.
- `setup` creates the people and outings in `fixture`: capacity in guest seats (organizers excluded), hosts (`host` and `cohost`), schedule, deadlines, waitlist flag, late-admission flag, venue, city, and where present the early-backup and last-call windows. All outings start published, public, open and at meeting revision 1. People carry two separate consents: `consent_early` (early backup) and `consent_late` (last-call offers).
- Time is a logical tick. The adapter needs a controllable clock. Map one tick to one unit of product time and keep the mapping fixed for the whole run. Deadlines in fixtures are ticks.
- If the product cannot express something a journey needs (for example it has no early backup), do not approximate it. Report the journey as not executable with the reason, and keep it out of the pass count.

## Commands

`actor` is who performs the command. `occ` is the outing. `key` is the caller's intent (idempotency key); send it unchanged, and send the same key when a journey repeats it.

| `op` | Fields | Meaning |
|---|---|---|
| `request` | actor, occ, party, checkpoint, key | The traveler taps "request to join" on the card showing meeting revision `checkpoint`, for a whole party of `party`. |
| `join_waitlist` | actor, occ, party, checkpoint, key | The traveler uses the waitlist control. |
| `resize` | actor, occ, party, expect, checkpoint, confirmed, key | Change a pending party to `party`, having reviewed the old size `expect`; `confirmed` is the explicit confirmation. |
| `accept_move` | actor, occ, checkpoint, confirmed, key | Accept the reviewed meeting revision. |
| `take_offer` | actor, occ, key | Accept a host-issued waitlist hold. |
| `check_in` | actor, occ, key | Member check-in. |
| `withdraw` | actor, occ, key | Leave or cancel one's own request or place. |
| `detail` | actor, occ | Read the traveler's current receipt. No side effect. |
| `link` | actor, occ | Save the outing to the traveler's itinerary or calendar. |
| `set_consent` | actor, kind (`early` or `late`), value | Change one consent. |
| `approve`, `decline` | actor, occ, target, key | Host decision on the named party. |
| `offer` | actor, occ, target, key | Host offers a timed hold to the named waitlisted party. The journeys never choose a duration: the product's own hold length applies. |
| `move_meeting` | actor, occ, meet_until, key | Host moves the meeting. `meet_until`, when present, is the new check-in deadline. |
| `pause`, `resume`, `start`, `end`, `cancel` | actor, occ | Host controls. |
| `set_waitlist` | actor, occ, value | Host turns the waitlist on or off for new parties. |
| `grant_backup` | actor, occ | Host opts the outing into early backup at its current revision. |
| `show_backup` | actor, source, opened | The traveler opens the early-backup panel for the ended outing `source`. `opened: false` means the panel was not opened by the traveler. |
| `file_backup` | actor, source, target, revision, tapped, key | The traveler applies for the shown option. |
| `release_backup` | actor, occ, accept, key | Host release naming the accepted applicants. |
| `lastcall_release` | actor, occ | Host releases last-call inventory. |
| `set_entry_minimum` | occ, minimum, all_entry_routes | Publish an authenticated entry bulletin for the outing's public venue. |
| `lastcall_issue` | occ | Run the product's offer issuance for this outing once, now. |
| `lastcall_dispatch` | owner, occ | Run the delivery worker for this owner's offer once, now. |
| `offer_open` | actor, owner, occ | `actor` opens the named offer that belongs to `owner`. |
| `offer_request` | actor, owner, occ, key | `actor` taps "apply" on that offer. |

A step may carry `unscored_step`. Run it and record the result; it is never scored.

## Normalized reply

Return an object with the fields the product actually provides. Leave out what it does not provide; return the string `"__unobservable__"` for a field the harness cannot read (that is reported as a harness limitation, not as a product failure).

| Field | Values |
|---|---|
| `outcome` | `ok` (accepted, first receipt), `existing` (a new intent returned the stored result), `replayed` (the same intent returned its receipt), `rejected` |
| `reason` | Only when rejected. One of the classes below. |
| `replayed` | Boolean replay flag of the receipt. |
| `occurrence_status` | `upcoming`, `awaiting_host`, `happening`, `ended`, `cancelled` |
| `membership_state` | `none`, `pending`, `waitlisted`, `held`, `reconfirm`, `approved`, `checked_in`, `capacity_denied`, `declined`, `withdrawn`, `expired` |
| `actual_party` | The stored party size. |
| `plan_checkpoint`, `accepted_checkpoint` | Current meeting revision; the revision this member accepted. |
| `deadline` | Hold or reconfirmation deadline in ticks, else null. |
| `next_action` | `request`, `join_waitlist`, `wait_host`, `take_offer`, `reconfirm`, `check_in`, `none` |
| `target` | For host decisions: the same receipt fields for the named party. |
| `options` | `show_backup`: ordered list of `{ target, party, revision }`. |
| `backup_state` | `filed`, `superseded`, `approved`, or the product's label for not approved. |
| `results` | `release_backup`: map of applicant to `approved` or anything else. |
| `issued` | `lastcall_issue`: sorted list of owners who received a new offer. |
| `job`, `provider_acceptances` | `lastcall_dispatch`: `accepted` or `suppressed`; how many times the provider has accepted this owner's notice. |
| `offer_state`, `actionable`, `party`, `expires` | `offer_open`: `valid`, `expired`, `moved`, `filled`, `withdrawn`. |

Refusal classes: `not_permitted`, `key_conflict`, `invalid_party`, `stale_revision`, `paused`, `closed` (a request or decision deadline has passed), `ended`, `cancelled`, `no_whole_party_fit`, `waitlist_disabled`, `wrong_state` (the action does not apply to the membership's current state), `needs_confirmation`, `party_mismatch`, `expired` (a hold, reconfirmation or offer lapsed), `not_started`, `checkin_closed`, `no_recorded_denial`, `source_not_ended`, `consent_required`, `explicit_action_required`, `too_early`, `unavailable` (neutral: not the owner, or nothing to show), `already_filed`, `offer_invalid`.

Map each product error to exactly one class in a table written before the first run. A product error that fits no class is recorded verbatim and counted as a mismatch for the evaluator to classify.

## Normalized observation

```
occurrences[occ]  status, admission (open | paused | closed), checkpoint, capacity, occupied, free,
                  pending_seats, pending_queue [actors in filing order], waitlist [actors in filing order],
                  waitlist_enabled
parties[occ][actor]  owner, party, state, seats, accepted_checkpoint, deadline, next_action
calendar[actor][occ] linked, confirmed, occurrence_status, needs_reconfirm, shown_checkpoint,
                     accepted_checkpoint, party
backups[]         owner, target, party, revision, status, seats        (in filing order)
offers[]          owner, target, party, revision, expires, state, seats, provider_acceptances
```

- `occupied` is the host-visible count of seats taken out of `capacity`. `seats` is what one party holds.
- `parties` lists every traveler who has a stored record on the outing, including refused, withdrawn and declined ones, read through that traveler's own receipt. The party's `owner` is the booking traveler.
- `calendar[actor][occ].confirmed` is true when the traveler's itinerary or calendar shows the outing as a confirmed commitment. Report every calendar entry the product shows, including ones the journey did not create.
- Fields the product does not expose at all: return `"__unobservable__"`.

## Simultaneous steps

`concurrent(cmds)` must start the commands so that they overlap in the product (separate connections, released together). Return each reply in the position of its command. The expected file lists every legal serial outcome; the tool matches the actual result to one of them and continues along that history. A result that matches none is a mismatch, reported against the closest outcome with the counts for all of them.

Run each simultaneous journey enough times to see more than one order where the product allows it, and report which outcomes were observed. Seeing only one legal outcome is not a failure.

## Process death

`crash(cmd)` starts the command and kills the serving process while the command is being handled, then starts the process again. No reply is expected. The expected file lists two legal outcomes, `not_committed` and `committed`, each a complete observation. Any third state is a mismatch. The journey then continues along the matched history; the next step is usually the retry with the same intent.

For `lastcall_dispatch`, the discriminator is the provider's acceptance count for that owner.

`restart()` stops and starts the process with nothing in flight. Where a journey restarts after a deadline, the process must really be down across it.

## What is compared

`tools/compare.mjs` is frozen with the package and is the definition of a match. In short: accepted versus refused, the refusal class, the replay flag and every receipt field present in the expected reply; every observation field above except internal labels; nothing under an `unscored` path; lists and counts that include a party marked `tainted` are compared without that party or skipped. See [AMBIGUITIES.md](AMBIGUITIES.md).
