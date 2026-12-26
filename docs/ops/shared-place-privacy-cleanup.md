# Existing rows on the shared place lists: count, and a proposal

Status: **proposal, not applied.** Nothing here has been run against production except the read-only count.

## What this is about

Two lists are shown to everybody: `places` (Discovery serves it by city, without a sign-in) and
`canonical_locations`, the list of towns (`GET /locations/popular` serves it, without a sign-in).

Until this repair the server put points on them that were not meant for everybody:

- every post with a tagged place added its exact point to `places`, also a private one, one for a trip only,
  and one that was held back until its author had left;
- "Use my current location" could make a phone's position the centre of a town, and so could the exact point
  of somebody's trip or event.

New rows follow one rule now (`src/lib/places/postPlace.ts` for posts, `src/lib/canonicalLocations.ts` for
towns). Rows from before are still there. This page says how to count them and what to do about them.

## Order

1. **Deploy the repaired server first.** An older one adds the same rows again.
2. **Count.** Run `artifacts/api-server/sql/audits/shared-place-privacy-count.sql`. It is read-only and prints
   fixed labels and numbers: no id, no name, no position.
3. **Decide** the points below.
4. **Back up** the three tables (`places`, `external_place_references`, `canonical_locations`), somewhere private,
   and delete the backup once step 6 is done: it holds the positions this is meant to remove.
5. **Clean up.** `artifacts/api-server/sql/audits/shared-place-privacy-cleanup.proposal.sql` does it in one
   transaction. As written it ends in `ROLLBACK` and changes nothing; it only shows how many rows each step
   would touch. Compare those numbers with the count, then replace the last line with `COMMIT`.
6. **Count again.** Every line that starts with `TO` must be 0, except TO ROUND: new provider picks keep adding
   exact provider centres there, and those are right.

## What the numbers mean, and what the clean-up does

| Line in the count | What it is | What the clean-up does |
| --- | --- | --- |
| places · TO TAKE AWAY | Only posts that may not list a place stand behind it | Deletes the place. Posts that were matched to it lose the link and nothing else. |
| places · something is built on it | The same, but another person reviewed it, saved it, voted on it, planned it or asked to be shown it, or a hidden gem, a Trail, a listing, a recap, a moment, an observation, a bulletin, reviewed menu terms or a reservation stands on it | Keeps it, removes the post's reference. Look at these by hand. |
| places · nothing stands behind it | No provider and no post names it | Nothing. Look at these by hand. |
| post references · TO TAKE AWAY | A row that says "this post was at this place", for a post that may not list one | Deletes the row. The lines below it say why the post may not. |
| towns · TO CLEAR | A centre that no search provider and no table of ours accounts for: a phone, a trip or an event supplied it | Empties the centre. The town stays, and the next pick from a provider fills it in. |
| towns · TO ROUND | The row has a provider id, but a phone may have set the centre before the provider was known | Rounds the centre to about 1 km. |
| phone labels · TO DELETE | "Current Location", "Unknown" or bare coordinates, listed as if they were a place | Deletes the row. |

What an empty town centre costs until it is filled in: the town is not placed on maps that draw town centres,
and the traveller map falls back to its coarse grid. Nothing fails: every reader already handles a town that
has no centre.

## To decide

- **Towns TO ROUND.** Rounding needs no provider call. The exact alternative is to empty these centres too and
  let the next provider pick fill them in.

## Decided

- **"Publish after I leave" posts add their place when they are released** (owner, 2026-12-24), and it stays. The
  post itself names the place for 24 hours and then only the city; the list names no post and no author. The
  clean-up leaves the places of released posts alone. While such a post is still waiting, it adds nothing.

## What this does not reach

- **Accounts deleted before this repair.** Their posts went, but not the places only those had added. The count
  shows them as "the post no longer exists", and the clean-up takes them. Account deletion now takes each post's
  place off the list before it removes the post (`src/services/accountDeletion/postPlaces.ts`), and an attempt that
  cannot is not reported as done: the post stays, and the next attempt finds the place through it.
- **A route in the calendar of a booking that is cancelled, or on a trip its owner has left.** The database refuses
  to delete a place where such a route starts or ends, and its function takes back only the route of a confirmed
  booking of a member (4295). The place then outlasts the account, without the reference to the post.
- **Three things of the person's own that go only at the end of a deletion.** A recap of an album of theirs, a
  recap of a day that was never published or was taken back, and a Trail that still waits or was refused keep
  their place when the posts go, and are removed after that. The place then outlasts the account. It names
  nobody, and the count shows it as "nothing stands behind it at all".
- **An account that is made private, suspended or deactivated later.** Its posts keep the places they had added
  while it was open, until the next change to the post, or the next clean-up.
- **A place that something else stands on.** Taking the location off a post removes the post's trace, but the
  place stays when somebody else, or a gem, a Trail, a recap, a moment or an observation uses it.
- **A venue with a bulletin.** The server may not read the bulletin tables of migration 4241, so when a post takes
  its place away, a bulletin registered for that place goes too. The clean-up does see them and keeps such a place.
- **Three failed tries.** When the database refuses three times in a row, the server logs `post place could not
  be brought in line with the post` and the place stays behind. The count finds it.

## How it was checked

`src/test/db/sharedPlacePrivacyCount.db.test.ts` fills a local database the way the old server did, asks the
server's own rule about every post, and compares. It also commits the clean-up there and checks that exactly
the counted rows are gone and nothing else.
