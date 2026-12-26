# What is proposed when somebody deletes the account

613 tables in 15 groups. A proposal decides nothing: a group counts only after the owner said yes to it, and until then no table is touched under these proposals.

The numbers in the reasons, such as MON-1 or R3, stand in [earlier-decisions.md](earlier-decisions.md). Paths that begin with `src/` are below `artifacts/api-server/`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## 1. Own things

**Suggestion:** They go with the account: profile, settings, posts, photos, stories, stamps, saved things and friends.

**Why:** They only concern the person who leaves. Almost all of it goes already. What is new: what still stands in the lists of other people goes too.

99 tables: 78 go already, 21 would go. **Approved on 2026-12-24.**

[Every table of this group](proposals/own.md). Digest `df233286199d`.

## 2. Records of use and suggestions

**Suggestion:** They go: what somebody was shown, searched for, tapped or opened, and their number in the suggestions of other people.

**Why:** Nobody else needs them. Today several of these lists keep the number of the account for ever.

138 tables: 72 go already, 51 would go, 10 would stay without the person, 5 would stay as they are. **Approved on 2026-12-24.**

[Every table of this group](proposals/usage.md). Digest `7be1522a028d`.

## 3. Places somebody has been

**Suggestion:** They go: positions, live sharing and check-ins.

**Why:** Where somebody was is the most private thing the app knows, and nobody else has a right to keep it.

28 tables: 18 go already, 7 would go, 3 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/whereabouts.md). Digest `cf5bb06b5c5a`.

## 4. Trips

**Suggestion:** A trip that others are on, or left something on, stays for them without the name, and without the cover if the person uploaded it. A trip that was only theirs goes with everything in it, and so do private notes.

**Why:** The others still travel with it. Today a trip that nobody else was on stays for ever, and shared lists and meeting points vanish with whoever started them.

44 tables: 11 go already, 9 would go, 24 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/trips.md). Digest `b82bcdbc24e6`.

## 5. Events, circles, meetups and shared albums

**Suggestion:** What others take part in stays for them without the name of the host, and without the cover if the host uploaded it. What nobody else joined goes. So does everything the person added to an album of somebody else.

**Why:** The others put their own time, words and pictures into it.

41 tables: 14 go already, 15 would go, 12 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/gatherings.md). Digest `c479f2bbe0c8`.

## 6. Chats

**Suggestion:** A chat with others stays for them, without the name and the messages of the person who left. A chat that nobody else is in goes. Reactions and earlier versions of messages go.

**Why:** The others keep what they wrote themselves.

17 tables: 7 go already, 5 would go, 5 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/chats.md). Digest `90e7945c41e0`.

## 7. Knowledge for everyone

**Suggestion:** Places, prices, guides and Trails stay without the name.

**Why:** It is about a place and not about a person, and everybody uses it.

22 tables: 2 go already, 1 would go, 19 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/knowledge.md). Digest `7efcbbff9823`.

## 8. Reviews

**Suggestion:** For events and Buddies the stars stay, and the words, the photos and the name go. Reviews of places and trips go completely, as today.

**Why:** An average should not change because somebody leaves. The words often show who wrote them.

6 tables: 1 goes already, 3 would go, 2 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/reviews.md). Digest `e58be5fe7a3a`.

## 9. Reports and measures of the team

**Suggestion:** They stay without the name: what was reported and what was decided.

**Why:** The team has to be able to show what it did, and to protect others. It does not need the name for that.

25 tables: 1 goes already, 3 would go, 21 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/reports.md). Digest `8a4d17153fd3`.

## 10. Trust score and restrictions

**Suggestion:** The score and its history go. A restriction ends with the account, and only its kind and its dates stay.

**Why:** Without the account there is nobody left whom they protect others from or whom they describe.

14 tables: 8 go already, 4 would go, 2 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/trust.md). Digest `44f6423ef1ff`.

## 11. Safety

**Suggestion:** Emergency contacts, timers for a safe return and old alerts to contacts go. An alert or a check-in around a Buddy meeting stays without the name.

**Why:** A contact is a private matter. What happened at a paid meeting can still matter to the other person.

13 tables: 4 go already, 4 would go, 5 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/safety.md). Digest `3079881b531c`.

## 12. Buddy bookings, shared fares and payments

**Suggestion:** What was booked and paid stays without the name, for seven years. Everything around it goes. A payment or a refund that is still open stops the deletion until it is settled.

**Why:** The other person keeps the history, and the books have to be complete. Today bookings and tips vanish from the account of the Buddy, or one old booking keeps a Buddy from ever leaving.

67 tables: 3 go already, 21 would go, 41 would stay without the person, 2 would stay as they are. **Approved on 2026-12-24.**

[Every table of this group](proposals/bookings.md). Digest `cb849e689f26`.

## 13. Buddy pages, offers and trials

**Suggestion:** They go: the page, the calendar, tours, requests, applications and who took part in a trial. An empty page without a name stays only where an old booking of somebody else needs it.

**Why:** An offer is worth nothing without the person who makes it.

44 tables: 20 go already, 23 would go, 1 would stay without the person. **Approved on 2026-12-24.**

[Every table of this group](proposals/offers.md). Digest `8fdcc5c3674f`.

## 14. Names of staff in logs

**Suggestion:** When somebody of the staff deletes the account, the name goes from the logs. Only decisions about money keep the number of the account, for as long as the books are kept.

**Why:** What was done stays readable. For money it has to stay visible who decided.

54 tables: 3 go already, 1 would go, 36 would stay without the person, 14 would stay as they are. **Approved on 2026-12-24.**

[Every table of this group](proposals/staff.md). Digest `f5cbdd141edf`.

## 15. Somebody who was banned and comes back

**Suggestion:** Decide later about limits in Rent a Buddy. Until then they end with the account, as today.

**Why:** For people who were banned the owner decided on 25 December 2026: they are recognised for two years and begin with a lower trust score (docs/qualification/returning-after-ban/README.md). It is built and switched off until a lawyer has agreed. A limit in Rent a Buddy is not a ban, and nobody has decided about it.

1 table: 1 waits for the owner. **Waits for an answer of the owner first.**

[Every table of this group](proposals/returning.md). Digest `b8c7d22574fe`.
