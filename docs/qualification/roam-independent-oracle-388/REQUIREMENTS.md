# Requirements the reference model implements

Every rule below is taken from written requirements and nothing else. Sources:

- **PDF** — *Roam: Architecture and algorithm*, version 8, 9 December 2026 (18 pages). Cited by page.
- **Master** — *Rumazi Master Architecture, Algorithms and Implementation* v2.0, chapter "Roam v8: shared media, live outings and whole-party recovery" and the sections named below. Cited by section title.
- **Trips** — *Trips: Updated architecture and algorithm* v1.0.3. Cited by section title.

Hashes of these files are in [PROVENANCE.md](PROVENANCE.md). The rule ids are the ones cited in `model/roam-model.mjs` and in each journey's `requirements` list.

## Core

| Id | Rule | Source |
|---|---|---|
| R-01 | An explicit tap on one observed outing creates one pending whole-party request. Opening a card, watching a clip or opening an offer allocates zero seats. | PDF p. 6 step 5; p. 8 "Eligible / open", "Pending" |
| R-02 | Every deadline is exclusive: an action bound by deadline D is valid only while now < D. | Master "Ordinary booking contract": "Deadlines are exclusive"; PDF p. 15 "Check-in closes exclusively" |
| R-03 | Occurrence status, membership status and the next permitted action are separate fields. An outing can be awaiting its host after the scheduled start, and can be happening while new admission is paused. | PDF p. 8 intro; p. 7 "Host plan detail"; Master "Product architecture" last paragraph |
| R-04 | Occupied seats are whole approved and checked-in parties plus held and reconfirmation parties whose deadline is still in the future. Pending and waitlisted parties count zero. Organizers are not counted. | Master "Ordinary booking contract" first paragraph; PDF p. 11 "Party membership" |

## Receipts and intents

| Id | Rule | Source |
|---|---|---|
| R-10 | A receipt carries status, actual party, membership state, current checkpoint, next action and a replay flag. Screens render the returned party, not the submitted one. Reopening loads the current receipt. | PDF p. 11 "Action receipt"; p. 8 "Expired / closed / ended"; Master "Structured receipts" |
| R-11 | A repeated tap for the same action returns a receipt and applies nothing twice. An intent reused with different inputs is refused (`key_conflict`). A retry cannot apply a different party. | PDF p. 8 "Retry uses the same intent"; p. 11 "Action receipt"; Master "Reusing a key for different inputs returns `key_conflict`" |
| R-12 | When the traveler already has a current membership, a new request returns it with no second allocation; the stored party is unchanged. | Master table "Request"; PDF p. 8 "show the stored size before asking again" |
| R-13 | A request, approval or offer made against an older meeting revision is refused and the current revision is shown. An old request cannot attach to a moved meeting. | Master "A meeting checkpoint mismatch requires refresh and review"; PDF p. 14 "When it fails" |
| R-14 | When the whole party does not fit, nothing is allocated, the party is never shrunk, and the unsuccessful capacity decision is kept with the original party and occurrence. | PDF p. 8 "Waitlisted / full"; p. 14 "Avoid silently shrinking the party" |
| R-15 | Changing a pending party needs a pending request at the current revision, an explicit confirmation and the old size just reviewed. A failed edit leaves the request as it was. | Master table "Resize pending"; PDF p. 8 "Pending" |
| R-16 | Only a host or cohost decides. Approval is a host action, never a traveler self-confirmation. | Master "Native Roam approval is a host-authorized operation"; PDF p. 7 |
| R-17 | Host approval rechecks the current meeting revision. | Master table "Host approval / take offer" |
| R-18 | Host approval rechecks capacity and approves the entire party or nothing. After concurrent demand the stored result is shown. | Master table "Host approval / take offer"; PDF p. 7 "Host request queue"; p. 16 "Simultaneous decisions" |

## Waitlist and holds

| Id | Rule | Source |
|---|---|---|
| R-20 | The waitlist exists only when the outing enables it. Turning it off for new parties erases no existing position or offer. | Master table "Waitlist"; PDF p. 8 |
| R-21 | A waitlist position consumes zero seats. The queue is shown in filing order. | PDF p. 7 "Waitlist / offers", "Host request queue" |
| R-22 | A host offer turns a waitlisted party into a hold only after a whole-party capacity check. | Master table "Host offer" |
| R-23 | A hold has an explicit expiry, capped at the reference hold length (six reference ticks) and the other applicable deadlines. | Master table "Host offer"; PDF p. 7 |
| R-24 | A held party consumes seats until it is taken or expires. | PDF p. 7 "Waitlist / offers"; p. 8 "Held" |
| R-25 | Taking an offer rechecks the meeting, the open policy, the time and capacity; the whole party becomes approved. | Master table "Host approval / take offer" |

## Meeting changes and check-in

| Id | Rule | Source |
|---|---|---|
| R-30 | A meeting move increments the checkpoint. Approved parties enter reconfirmation with a deadline capped at ten reference ticks, the new meeting cutoff and the end. Holds tighten to the new cutoff. | Master table "Meeting move" |
| R-31 | A live reconfirmation hold counts against capacity until its expiry. | PDF p. 8 "Meeting changed" |
| R-32 | Explicitly accepting the reviewed revision turns a reconfirmation back into an approval. | Master table "Accept meeting" |
| R-33 | A pending guest who accepts a move stays pending and still needs host approval. | PDF p. 8 "Meeting changed"; Master table "Accept meeting" |
| R-34 | A checked-in guest keeps their state and their old accepted checkpoint when the meeting moves. There is no reconfirmation for them, and the current card checkpoint is never presented as their consent. | Master "Structured receipt's checkpoint" paragraph; "Roam data" |
| R-36 | Check-in is an explicit action by an approved member after the host has started the outing and before the exclusive meeting deadline. | Master table "Check-in"; PDF p. 7 "Guest detail / check-in" |

## Pause, withdrawal, end

| Id | Rule | Source |
|---|---|---|
| R-40 | Pausing blocks new admission and approval and preserves existing bookings. | Master table "Pause / end / withdraw"; PDF p. 7 "Host plan detail" |
| R-41 | Withdrawal releases the party's seats and cannot be undone by replaying the old request intent. | Master table "Pause / end / withdraw" |
| R-42 | End is terminal for the occurrence. Cancellation suppresses the outing. | Master table; PDF p. 5 |

## Early backup

| Id | Rule | Source |
|---|---|---|
| R-50 | The panel is available only after the original outing has ended, with the traveler's actual recorded whole-party capacity denial, consent and a deliberate open. A full card, a waitlist position or a guessed denial is not enough. | PDF p. 9, p. 14; Master "Early backup" first paragraph |
| R-51 | Early room = max(0, capacity − occupied − protected ordinary pending seats − 2). Only a whole party that fits early room is offered. | PDF p. 14 formula and capacity example |
| R-52 | Filing re-reads consent, the denied party, the target, the actual headroom and the meeting revision at the tap. A filed backup affects ordering and reserves zero seats. The receipt says "Backup application pending". | PDF p. 14 "Traveler files"; p. 9 "Backup pending" |
| R-53 | One ticket per denial and at most one filed backup per traveler. Retrying returns the existing state. | Master "Early backup" third paragraph |
| R-54 | A successful ordinary request supersedes an unallocated backup. A failed manual attempt preserves it. | PDF p. 14 "Host releases"; Master "manual_request and release" |
| R-55 | A moved meeting invalidates the grant and a stale application revision. | Master "Early backup" fourth paragraph |
| R-56 | At release the host names the applications they accept. They are considered in filing order with a recheck of consent, grant, revision, other commitments and current whole-party fit against early room. | PDF p. 14 "Host releases" |
| R-57 | A repeated host batch returns its stored release receipt. | Master "Early backup" fourth paragraph |
| R-58 | Candidates need the same published venue, a current host grant and meeting version, an active public listing and valid windows. Order: declared activity match, then greater early room minus filed backup load, then stable id. | PDF p. 14 "Candidate order" |

## Last call

| Id | Rule | Source |
|---|---|---|
| R-60 | Late offers need their own opt-in, a host release of real inventory and a still-eligible recipient. One offer per original denial. | PDF p. 15 intro and step 1 |
| R-61 | An offer is nonexclusive and allocates zero seats. | PDF p. 15 |
| R-62 | Outstanding manual applications and a one-seat walk-up buffer are protected. | PDF p. 15 |
| R-63 | An offer expires at the earlier of issue + 6 and the fixture cap 181, exclusively. | PDF p. 18 "Values to configure"; p. 15 |
| R-64 | A stricter entry minimum binds only when it is authenticated and covers all permitted entry routes; otherwise the ordinary minimum applies. | PDF p. 15 formula note |
| R-65 | Eligible if max(now + host delay, priority end) + entry minimum < check-in close. With earliest approval 181 and close 190, a minimum of eight is eligible and nine is suppressed. | PDF p. 15 formula and "Exclusive deadline example" |
| R-66 | A forwarded, expired, filled, moved or withdrawn offer cannot file a booking. A revoked consent or expired offer clears its actionable preview. | PDF p. 15 step 3; p. 16 "Consent or schedule changes" |
| R-67 | Delivery recovery looks up the original provider key: a prior acceptance is reconciled without another send, even if consent or time has changed since. With no prior acceptance, current consent and the other conditions must authorize the send. An unsent job that missed its send window expires. | PDF p. 15 step 2; Master "Last call, arrival feasibility and durable delivery" |
| R-68 | A private named offer is owner-bound. | PDF p. 16 "Deep links / back"; p. 11 "Named offer / delivery" |
| R-69 | A fresh tap on a valid offer creates a pending request. The host still decides. | PDF p. 9 "Final offer detail"; p. 15 step 3 |

## Calendar and itinerary

| Id | Rule | Source |
|---|---|---|
| R-70 | An itinerary link refers to the occurrence and creates no membership. | Master "Product architecture" first paragraph; Trips "Request Roam admission" |
| R-71 | An outing is an active, confirmed commitment only with an actual approved or checked-in membership on an active occurrence whose end has not passed. Reconfirm, pending, held and waitlisted are not active admission even when they hold seats. | Master "Roam data" second paragraph |
| R-72 | The current plan checkpoint and the member's accepted checkpoint are separate. An approved, unarrived traveler must reconfirm after a move. | Master "Roam data" third paragraph |
| R-73 | A repaired or refreshed link cannot erase a cancellation, a move or an unresolved request. | Master "Integration with Trips, Compass, RAB and the coordinator" item 6 |

## Simultaneous actions and process death

| Id | Rule | Source |
|---|---|---|
| R-80 | Each command's permission check, state change and receipt commit together. Simultaneous commands therefore end in a state reachable by running them one after another in some order; the journeys list every such order. | Master "`Store.apply` uses `BEGIN IMMEDIATE`"; PDF p. 16 "Simultaneous decisions"; task instruction |
| R-81 | A command interrupted by process death either committed completely or did not commit. A retry with the same intent returns the receipt or performs the action once. | Master "Structured receipts"; "Early backup"; delivery paragraphs |
| R-82 | A repeated tap cannot produce an additional attendance record. | PDF p. 16 "Simultaneous decisions" |
| R-83 | Deadlines depend on the clock, not on a background job having run. State survives a restart. | Master "no background scheduler is supplied"; "held/reconfirm parties whose deadline is still in the future" |
