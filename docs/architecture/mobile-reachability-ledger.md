# Mobile reachability ledger

Every backend route the API server mounts, and the mobile path that reaches it:

```
backend route -> client function -> hook/service -> component -> screen
```

**Scope.** The shipped Expo client is `travel-buddy-standalone/`. The repository-root
`app/`, `src/` and `lib/` trees are a dead prototype and are deliberately NOT counted
here: root `package.json` is `travel-buddy-workspace` with zero dependencies and no
react/expo, `pnpm-workspace.yaml` lists only `artifacts/*`, `lib/*`, `packages/*` and
`scripts`, and `scripts/build-production.sh` builds `artifacts/api-server` followed by
`travel-buddy-standalone/scripts/build.js`. Root `app/live-map.tsx` is a 78-line
"coming soon" placeholder; `travel-buddy-standalone/app/map/index.tsx` is 3,464 lines.

The machine-readable companion is `mobile-reachability-ledger.json` in this directory:
same data, one row per route, including the resolved call chain for every wired route.

## Provenance

Derived from commit `22ab17151b98adcaf81b5bc976cf1502043f535f`, read via `git archive` at that commit rather than from
the working tree: several lanes edit `artifacts/api-server/**` concurrently, and the server
route count moved underneath this analysis twice mid-run. Regenerate against a named
commit, never a dirty tree.

## Counts

| Classification | Count |
| --- | ---: |
| WIRED | 849 |
| DEAD ENDPOINT | 196 |
| BACKEND WITH NO MOBILE CONSUMER | 147 |
| LEGACY ROUTE | 0 |
| **Total route shapes** | **1192** |

`DEAD ENDPOINT` and `BACKEND WITH NO MOBILE CONSUMER` are the same measurement split by
audience: both are routes with no client caller, but the second are `/api/admin/*` and
`/api/internal/*` surfaces. The mobile app does carry an admin console (24 screens under
`travel-buddy-standalone/app/admin/`), so these are not excused by category - they are
backend that the admin console never grew a screen for.

`LEGACY ROUTE` is zero: after resolving the indirections below, every URL the client
constructs is served by a route the server mounts. The four candidates a scan reports
are the URL builders' own base templates, not call sites.

## By area

| Area | Routes | Wired | Dead | Admin-only |
| --- | ---: | ---: | ---: | ---: |
| Map | 7 | 5 | 2 | 0 |
| Discovery | 12 | 11 | 1 | 0 |
| Telegraph | 19 | 15 | 4 | 0 |
| Passport | 40 | 18 | 21 | 1 |
| Trips | 98 | 74 | 24 | 0 |
| Rent-A-Buddy | 200 | 144 | 26 | 30 |
| Events | 72 | 44 | 28 | 0 |
| Safety | 42 | 30 | 5 | 7 |

Areas overlap (an `/api/events/:id/safety-summary` counts under both Events and Safety),
so the columns do not sum to the totals above.

## How this was derived, and the four indirections a text scan gets wrong

A naive `grep` for `/api/` is wrong in both directions. Each of these was resolved by
reading the call site, not by matching a name.

### 1. Multi-line route declarations (server side, cost: 45 routes)

Route paths are not always on the same line as `router.get(`:

```ts
router.post(                                   // artifacts/api-server/src/routes/wall.ts:1185
  "/wall/action",
```

A same-line pattern misses every such declaration and reports whole routers - `wall.ts`,
`visuals.ts`, `locateFriends.ts`, `mapProjection.ts`, `mediaActions.ts` - as absent,
which then makes their live client callers look like LEGACY ROUTE. Counting the path on
the following lines takes the routers from 1,145 to 1,190 route shapes (+45), and the two
webhook routes declared directly in `app.ts` (`app.ts:123`, `app.ts:127`) bring the total
to 1,192. It also drops the legacy list from 39 to 4.

### 2. `specAliasRewrite` (11 URL families)

`artifacts/api-server/src/lib/specAliasRewrite.ts`, mounted at `app.ts:159` BEFORE the
`/api` router, rewrites the URL the client sends before routing sees it - e.g.
`/api/buddy-bookings/*` -> `/api/rent-a-buddy/bookings/*`. Rent-A-Buddy routes therefore
look uncalled while being called constantly. The rewrite is an if/else-if chain, so the
first matching family wins; the ledger applies it in source order.

### 3. URL builders the scan cannot see (51 URLs)

| Builder | File | Resolves |
| --- | --- | --- |
| `airportUrl(...parts)` | `src/services/layover.ts:27` | all 17 `/api/airport/sessions/*` routes |
| `planUrl(tripId, ...parts)` | `src/features/trips/planning/tripPlan.ts:24` | 7 `/api/trips/:id/plan*` routes |
| `trustUrl(...parts)` | `src/services/trustAdmin.ts:28` | 11 `/api/admin/trust/*` routes |
| `api(path)` | `src/services/appeals.ts:42` | `/api/appeals*` |
| `api(path)` | `src/services/reviews.ts:67` | `/api/reviews*`, `/api/places/:id/reviews`, ... |
| `${t.baseUrl}/api/locate-friends${opts.path}` | `src/services/locateFriends.ts:207` | 4 `/api/locate-friends/*` routes |
| `INTEL_BASE` constant | `src/services/intelCapture.ts:39`, `intelConsent.ts:14` | 7 `/api/v1/intel/*` routes |

The `reviews.ts` and `INTEL_BASE` families are not in the brief's list - they were found
by searching for the shape (a function or constant whose body holds an `/api/` template)
rather than by name.

Two further subtleties: the builders' own **definition** lines must be excluded from the
literal scan, because a base template like `` `${apiBase}/api/${path}` `` normalises to
`/api/<any>` and matches every single-segment route on the server - left in, it invents
callers for hundreds of routes. And `intelCapture.ts` calls `.../claims:propose`, which is
served by `router.post("/v1/intel/observations/:id/claims:action")`
(`artifacts/api-server/src/routes/intel.ts:302`) - an Express parameter sitting
*mid-segment*, which a "segment starts with `:`" rule does not match.

### 4. A doc comment naming a route is not a caller (76 mentions)

76 `/api/...` mentions in the client sit in comments. Excluding them cuts the legacy list
from 114 to 39. The canonical case, verified at the call site:

- `app/map/index.tsx:1061` and `app/map/__tests__/projectedPlaces.component.test.tsx:7`
  both name `GET /api/discovery/places`. **No such route exists on the server.**
- The real call is `getDiscoveryPlaces()` at `src/services/discovery.ts:474`, which fetches
  `` `${base}/api/discovery?${params}` `` at **`src/services/discovery.ts:521`**.

Stale comment, working code. Counting the comment would have produced a phantom
LEGACY ROUTE and hidden the real `/api/discovery` wiring.

Seven comment-only mentions name no route that exists:

| Mentioned | Where |
| --- | --- |
| `/api/v1/media/contributors/:id` | `src/features/media/components/ContributorTrustChips.tsx:7` |
| `/api/circle` | `src/services/circle.ts:4` |
| `/api/rent-a-buddy/admin` | `src/services/rentABuddyAdmin.ts:5` |
| `/api/threads/:threadId/telegraph` | `src/services/telegraphChat.ts:3` |
| `/api/admin/trust` | `src/services/trustAdmin.ts:4` |
| `/api/visuals` | `src/services/visuals.ts:2` |
| `/api/discovery/places` | `app/map/index.tsx:1061` |

### Reading a chain in the JSON

Each wired route carries `callSite`, `clientFn`, `consumers` (files importing that
function) and `screens`. **`consumers` is one import hop.** A screen two hops away shows
an empty `screens` while `consumers` names the component - worked example:

```
POST /api/threads/:threadId/telegraph/suggestions/:suggestionId/dismiss
  server   artifacts/api-server/src/routes/telegraphChat.ts:255
  client   dismissSuggestion()  src/services/telegraphChat.ts:139 (fetch at :144)
  compnt   src/components/TelegraphSuggestionTray.tsx:263
  screen   app/messages/[id].tsx:2302          <- second hop, not in `screens`
```

So `screens: []` means "not reached in one hop", never "unreachable". 402 of the 849
wired routes reach an `app/` screen within a single hop; the rest reach one through a
component, as above.

## Findings

### MOCK-DATA SEED - fixed

`src/context/AvailabilityStore.tsx` seeded `useState` from `mockAvailability`
(`src/__fixtures__/events.ts`, re-exported through `src/data/events.ts`, whose header
reads "not live user data. Do not use as primary data source in authenticated flows").
`AvailabilityProvider` is mounted app-wide at `app/_layout.tsx:328`, so that seed was the
live value for:

- **signed-out viewers**, permanently - the mount fetch is gated on `isAuthed`
  (`AvailabilityStore.tsx:52`), so it never runs for them at all; and
- **signed-in viewers**, for the whole window before the fetch resolved.

Both saw a fabricated week (Fri/Sat/Sun evening+late) and `openToMeet: true`, which
`app/availability.tsx:90` renders as "Open to meet - shown on your Passport." It was also
writable: `save()` PATCHes whatever is in state, so a toggle landing before the fetch
persisted the fixture's blocks onto the user's real account, and the rollback ref
(`confirmedOpenToMeet`) carried the same seed, so a failed save rolled back to a
fabricated `true`.

All three seed sites now use `EMPTY`, which was already defined in the file.
Guard: `src/context/__tests__/availabilityStore.noMockSeed.component.test.tsx`.

### MOCK-DATA SEED - reported, deliberately not changed

| Site | Gate | Why it stays |
| --- | --- | --- |
| `src/hooks/usePassport.ts:224` | `!isSupabaseConfigured` | Only reachable with no backend configured, where there is no real user to misrepresent. |

City Pulse clears the event list when the authenticated fetch fails. See `src/hooks/useCityPulse.ts:80#if (!cancelled) setBatch`.

### Safe Return entry points

The earlier finding about the missing recipient screen is resolved in the current checkout.
`travel-buddy-standalone/app/safe-return/[shareId].tsx:29` mounts `LiveShareRecipientView`.
The server checks the recipient before serving the share
(`artifacts/api-server/src/routes/safeReturn.ts:1030#requireSafeReturnRecipient`).
The local renderer covers active, ended, forbidden and retry responses.
Opening a real notification on a phone still needs verification.

The sender uses `startLiveShare` and `stopLiveShare` in
`travel-buddy-standalone/src/services/safeReturn.ts:258#startLiveShare` and
`travel-buddy-standalone/src/services/safeReturn.ts:420#stopLiveShare`.
The full card and expanded banner share one session list in
`travel-buddy-standalone/src/components/safeReturn/ActiveSafeReturnCard.tsx:437#SessionShares`.
The list restores individual stop buttons via
`travel-buddy-standalone/src/services/safeReturn.ts:513#getSenderShares`.
Reopening the screen and an unconfirmed start or stop trigger a read.
Local renderer tests simulate fresh mounts. Native process restart still needs a device.
The Buddy screen starts a share in `travel-buddy-standalone/app/(rent-a-buddy)/active.tsx:282#startLiveShare`
and shows the same list, which stops one, in `travel-buddy-standalone/app/(rent-a-buddy)/active.tsx:594#SessionShares`.

The Live Pulse card asks for confirmation and reads the current timer in
`travel-buddy-standalone/src/components/LivePulseCard.tsx:307#reviewSafety`.
A personal check-in or 15-minute extension uses the reviewed session, status and deadline.
An airport return opens its Layover dashboard for the checkpoint.
The rail supplies the refresh callback at
`travel-buddy-standalone/src/components/LivePulseRail.tsx:207#onActionDone`.

### Sign-in persistence

The "Remember me" checkbox starts unchecked (`travel-buddy-standalone/app/(auth)/sign-in.tsx:135#const [rememberMe, setRememberMe]`).
The screen passes that choice to the password, Google and Apple sign-in services
and disables the checkbox during submission (`travel-buddy-standalone/app/(auth)/sign-in.tsx:534#checked: rememberMe`).
The [existing client](../../travel-buddy-standalone/src/lib/supabase.ts#L27)
keeps a temporary login and its refreshes in the app process. A remembered login
uses the existing platform store. Server expiry and revocation still apply.

### The two map leads

`GET /api/map/search` (`artifacts/api-server/src/routes/mapSearch.ts:132`) and
`POST /api/map/compass-command` (`mapSearch.ts:230`) genuinely have no client caller.

**`/api/map/search` was NOT wired, on purpose.** `MapSearchSheet` is not unmounted - it is
mounted at `app/map/index.tsx:3302` - and it already searches, via `searchUnified()`
(`src/services/discovery.ts:793`) against `GET /api/discovery/search`
(`discovery.ts:825`). Re-pointing it would be a regression on two counts:

1. The sheet's own spec (`MapSearchSheet.tsx:3-6`) lists nine searchable types.
   `/api/map/search` normalises three - traveler, gem, event (`mapSearch.ts:174-191`).
2. It is gated on the `map_search_enabled` flag and returns `{enabled: false, results: []}`
   when off (`mapSearch.ts:145`). Wiring it would mean flipping a feature flag.

The honest classification is BACKEND WITH NO MOBILE CONSUMER: a newer, narrower search
backend that the client has not migrated to, not a gap to close by swapping the call.

### Client wrappers that reach a live route but nothing calls

192 exported client functions build a URL that a mounted server route serves, and
are imported by no production file. The route works and the wrapper works; nothing calls it.
The full list is in the JSON under `orphanClientFunctions`. The concentrations:

| Service | Orphaned wrappers |
| --- | ---: |
| `src/services/rentABuddy.ts` | 61 |
| `src/services/rentABuddyAdmin.ts` | 10 |
| `src/services/events.ts` | 9 |
| `src/services/sharedMoments.ts` | 7 |
| `src/services/friends.ts` | 6 |
| `src/services/memories.ts` | 6 |
| `src/services/messaging.ts` | 6 |
| `src/services/stories.ts` | 5 |
| `src/services/layover.ts` | 5 |
| `src/services/hiddenGems.ts` | 3 |
| `src/services/meetups.ts` | 3 |
| `src/services/trips.ts` | 3 |

Counting these needs care in one specific way. `import * as rentABuddy from ...` followed
by `rentABuddy.acceptBooking(id)` (`app/(rent-a-buddy)/buddy-dashboard/requests.tsx:376`)
is a real consumer, and a named-import-only test reports all 86 of that module's wrappers
as orphans. Resolving namespace imports drops the count from 217 to 192.

Spot-checked at the call site, these are genuine but mostly are NOT gaps to wire:

- `getMyQuickStatus()` (`src/services/availability.ts:118`) is redundant, not missing:
  `getMyAvailability()` already returns `quickStatus`, which `AvailabilityStore.tsx:62`
  consumes. Calling it would add a duplicate round-trip.
- `getAvailabilityNudges()` (`availability.ts:172`) has no orphan reader because there is
  no nudges surface - showing them means designing a screen, not wiring a call.
- `leaveLocateFriendsSession()` / `publishLocateFriendsPosition()`
  (`src/services/locateFriends.ts:889,626`) are referenced only by
  `src/features/map/presence/__tests__/locateFriendsService.test.ts`: tested, never shipped.

### Guard reachability: `useMapEntities.gatewayAsymmetry.test.ts`

Reported as failing to load in isolation with `ERR_REQUIRE_CYCLE_MODULE` while absent
from the runner's `KNOWN_BROKEN` list - which would make it a guard that cannot load.
It is not. The file is discovered by `scripts/run-node-tests.mjs`, is not excluded, and
executes 12 assertions across 4 suites, all passing.

The `ERR_REQUIRE_CYCLE_MODULE` is real but belongs to the **runner**, not the file. The
runner spawns `node --import tsx/esm --test` (`scripts/run-node-tests.mjs:122`), and under
Node 22 every one of the 260 discovered files fails to load that way - 257 fail, 3 pass.
Swapping only the loader to `--import tsx` runs the same 260 files to 6,028 passing tests,
exit 0. CI pins Node 24 (`.github/workflows/ci.yml:61`), where `require(esm)` cycle rules
differ, so this is a local-Node artifact rather than a broken suite - but it does mean
`pnpm test` proves nothing on Node 22, and a real failure there is indistinguishable from
the loader error.

## Route-by-route

Full per-route detail, including the resolved chain for each wired route, is in
`mobile-reachability-ledger.json`. The routes with no client caller are listed here.

### DEAD ENDPOINT

| Method(s) | Route | Handler |
| --- | --- | --- |
| GET | `/api/airport/pulse` | `artifacts/api-server/src/routes/airport.ts:1648` |
| POST | `/api/airport/sessions/:id/plan` | `artifacts/api-server/src/routes/airport.ts:812` |
| GET | `/api/appeals/restorations/pending` | `artifacts/api-server/src/routes/appeals.ts:158` |
| POST | `/api/auth/signup` | `artifacts/api-server/src/routes/auth.ts:170` |
| GET | `/api/buddies` | `artifacts/api-server/src/routes/rentABuddy.ts:1072` |
| POST | `/api/circle/contexts/:type/:id/need-help` | `artifacts/api-server/src/routes/circle.ts:1519` |
| POST | `/api/circle/contexts/:type/:id/presence` | `artifacts/api-server/src/routes/circle.ts:949` |
| POST | `/api/circle/internal/cleanup-presence` | `artifacts/api-server/src/routes/circle.ts:2000` |
| DELETE | `/api/circles/:circleOwnerId/members/:memberId` | `artifacts/api-server/src/routes/friends.ts:807` |
| GET | `/api/compass/debug/recommendations` | `artifacts/api-server/src/routes/compass.ts:4008` |
| POST | `/api/compass/graph/cleanup` | `artifacts/api-server/src/routes/compassGraph.ts:50` |
| POST | `/api/compass/graph/rebuild` | `artifacts/api-server/src/routes/compassGraph.ts:32` |
| GET | `/api/compass/graph/status` | `artifacts/api-server/src/routes/compassGraph.ts:65` |
| GET | `/api/compass/me/context` | `artifacts/api-server/src/routes/compass.ts:343` |
| GET | `/api/compass/me/on-this-day` | `artifacts/api-server/src/routes/compass.ts:2591` |
| GET | `/api/compass/me/passport/remembers` | `artifacts/api-server/src/routes/compass.ts:2390` |
| POST | `/api/compass/me/passport/remembers/correct` | `artifacts/api-server/src/routes/compass.ts:2502` |
| POST | `/api/compass/me/passport/remembers/forget` | `artifacts/api-server/src/routes/compass.ts:2443` |
| GET | `/api/compass/me/recaps` | `artifacts/api-server/src/routes/compass.ts:2564` |
| GET | `/api/compass/people/:userId/passport` | `artifacts/api-server/src/routes/compass.ts:4270` |
| GET | `/api/compass/preload-manifest` | `artifacts/api-server/src/routes/compass.ts:796` |
| POST | `/api/compass/report` | `artifacts/api-server/src/routes/compass.ts:3104` |
| POST | `/api/compass/sense/check` | `artifacts/api-server/src/routes/compassSense.ts:101` |
| GET | `/api/compass/sense/nudges` | `artifacts/api-server/src/routes/compassSense.ts:122` |
| GET | `/api/compass/value-delivered` | `artifacts/api-server/src/routes/compassOutcomes.ts:67` |
| GET | `/api/discovery/people/:userId/passport` | `artifacts/api-server/src/routes/discoverySearch.ts:575` |
| GET | `/api/events/:id/activity` | `artifacts/api-server/src/routes/events.ts:5960` |
| GET | `/api/events/:id/attendees` | `artifacts/api-server/src/routes/events.ts:3712` |
| DELETE | `/api/events/:id/attendees/:userId` | `artifacts/api-server/src/routes/events.ts:4934` |
| PATCH | `/api/events/:id/attendees/:userId/status` | `artifacts/api-server/src/routes/events.ts:4900` |
| POST | `/api/events/:id/block-user/:userId` | `artifacts/api-server/src/routes/events.ts:5923` |
| POST | `/api/events/:id/cancel` | `artifacts/api-server/src/routes/events.ts:4578` |
| POST | `/api/events/:id/chat` | `artifacts/api-server/src/routes/events.ts:3826` |
| GET, POST | `/api/events/:id/cohosts` | `artifacts/api-server/src/routes/events.ts:5300` |
| DELETE | `/api/events/:id/cohosts/:userId` | `artifacts/api-server/src/routes/events.ts:5375` |
| PATCH | `/api/events/:id/cohosts/:userId/permissions` | `artifacts/api-server/src/routes/events.ts:5399` |
| GET, POST | `/api/events/:id/comments` | `artifacts/api-server/src/routes/events.ts:5742` |
| POST | `/api/events/:id/complete` | `artifacts/api-server/src/routes/events.ts:4682` |
| POST | `/api/events/:id/join` | `artifacts/api-server/src/routes/events.ts:2839` |
| POST | `/api/events/:id/join-request` | `artifacts/api-server/src/routes/events.ts:4974` |
| POST | `/api/events/:id/join-requests/:requestId/approve` | `artifacts/api-server/src/routes/events.ts:5019` |
| POST | `/api/events/:id/join-requests/:requestId/cancel` | `artifacts/api-server/src/routes/events.ts:5121` |
| POST | `/api/events/:id/join-requests/:requestId/decline` | `artifacts/api-server/src/routes/events.ts:5094` |
| POST | `/api/events/:id/leave` | `artifacts/api-server/src/routes/events.ts:2927` |
| POST | `/api/events/:id/link-circle` | `artifacts/api-server/src/routes/events.ts:6317` |
| GET, POST | `/api/events/:id/media` | `artifacts/api-server/src/routes/events.ts:5643` |
| GET, POST | `/api/events/:id/posts` | `artifacts/api-server/src/routes/events.ts:5534` |
| POST | `/api/events/:id/publish` | `artifacts/api-server/src/routes/events.ts:4447` |
| POST | `/api/events/:id/report-user/:userId` | `artifacts/api-server/src/routes/events.ts:5880` |
| GET | `/api/events/:id/safety-summary` | `artifacts/api-server/src/routes/events.ts:5991` |
| DELETE | `/api/events/:id/share-link/:linkId` | `artifacts/api-server/src/routes/events.ts:5513` |
| POST | `/api/events/:id/telegraph-thread` | `artifacts/api-server/src/routes/events.ts:6363` |
| GET | `/api/events/city/:city` | `artifacts/api-server/src/routes/events.ts:1179` |
| GET | `/api/events/share-link/:token/preview` | `artifacts/api-server/src/routes/events.ts:2050` |
| GET | `/api/healthz` | `artifacts/api-server/src/routes/health.ts:16` |
| GET | `/api/healthz/cleanup` | `artifacts/api-server/src/routes/health.ts:21` |
| GET | `/api/healthz/delayed-publish` | `artifacts/api-server/src/routes/health.ts:53` |
| POST | `/api/input-assistance/select` | `artifacts/api-server/src/routes/inputAssistance.ts:216` |
| POST | `/api/input-assistance/suggest` | `artifacts/api-server/src/routes/inputAssistance.ts:97` |
| POST | `/api/location/reverse-geocode` | `artifacts/api-server/src/routes/location.ts:195` |
| POST | `/api/map/compass-command` | `artifacts/api-server/src/routes/mapSearch.ts:230` |
| GET | `/api/map/search` | `artifacts/api-server/src/routes/mapSearch.ts:132` |
| PATCH | `/api/me/buddy-availability` | `artifacts/api-server/src/routes/rentABuddySpec.ts:2090` |
| GET, PATCH, POST | `/api/me/buddy-availability-exceptions` | `artifacts/api-server/src/routes/rentABuddySpec.ts:254` |
| DELETE, PATCH | `/api/me/buddy-availability-exceptions/:exceptionId` | `artifacts/api-server/src/routes/rentABuddySpec.ts:319` |
| GET | `/api/me/buddy-bookings` | `artifacts/api-server/src/routes/rentABuddySpec.ts:963` |
| GET | `/api/me/buddy-requests` | `artifacts/api-server/src/routes/rentABuddySpec.ts:2051` |
| GET, POST | `/api/me/buddy-services` | `artifacts/api-server/src/routes/rentABuddySpec.ts:80` |
| DELETE, PATCH | `/api/me/buddy-services/:serviceId` | `artifacts/api-server/src/routes/rentABuddySpec.ts:146` |
| GET, POST | `/api/me/crypto-devices` | `artifacts/api-server/src/routes/devices.ts:29` |
| DELETE | `/api/me/crypto-devices/:id` | `artifacts/api-server/src/routes/devices.ts:128` |
| GET | `/api/me/devices/:deviceId/key-packages/inventory` | `artifacts/api-server/src/routes/keyPackages.ts:91` |
| GET | `/api/me/hashtag-follows` | `artifacts/api-server/src/routes/hashtags.ts:718` |
| GET, POST | `/api/me/passport-stamps/gps` | `artifacts/api-server/src/routes/location.ts:218` |
| GET | `/api/me/passport/map` | `artifacts/api-server/src/routes/passportStamps.ts:472` |
| GET, POST | `/api/me/passport/memories` | `artifacts/api-server/src/routes/passportStamps.ts:238` |
| PATCH | `/api/me/passport/memories/:id` | `artifacts/api-server/src/routes/passportStamps.ts:328` |
| GET | `/api/me/passport/stamps` | `artifacts/api-server/src/routes/passportStamps.ts:130` |
| PATCH | `/api/me/passport/stamps/:id` | `artifacts/api-server/src/routes/passportStamps.ts:207` |
| GET | `/api/me/passport/stats` | `artifacts/api-server/src/routes/passportStamps.ts:506` |
| GET | `/api/me/passport/suggestions` | `artifacts/api-server/src/routes/passportStamps.ts:373` |
| POST | `/api/me/passport/suggestions/:id/accept` | `artifacts/api-server/src/routes/passportStamps.ts:413` |
| POST | `/api/me/passport/suggestions/:id/dismiss` | `artifacts/api-server/src/routes/passportStamps.ts:446` |
| GET | `/api/me/phone/status` | `artifacts/api-server/src/routes/phoneVerification.ts:142` |
| POST | `/api/me/phone/verify/confirm` | `artifacts/api-server/src/routes/phoneVerification.ts:86` |
| POST | `/api/me/phone/verify/start` | `artifacts/api-server/src/routes/phoneVerification.ts:33` |
| POST | `/api/me/preferences/events` | `artifacts/api-server/src/routes/preferences.ts:136` |
| POST | `/api/me/preferences/mute-category` | `artifacts/api-server/src/routes/preferences.ts:228` |
| GET | `/api/me/preferences/summary` | `artifacts/api-server/src/routes/preferences.ts:199` |
| PUT | `/api/me/push-token` | `artifacts/api-server/src/routes/profile.ts:1197` |
| GET | `/api/me/reports` | `artifacts/api-server/src/routes/reports.ts:239` |
| GET | `/api/me/safe-return/contacts/:userId/passport` | `artifacts/api-server/src/routes/safeReturn.ts:1273#router.get("/me/safe-return/contacts/:userId/passport"` |
| POST | `/api/me/safe-return/sessions/:id/trigger-missed` | `artifacts/api-server/src/routes/safeReturn.ts:780#router.post("/me/safe-return/sessions/:id/trigger-missed"` |
| GET | `/api/me/saved-messages` | `artifacts/api-server/src/routes/messaging.ts:2820` |
| GET | `/api/me/saves` | `artifacts/api-server/src/routes/saves.ts:124` |
| GET | `/api/me/stamps` | `artifacts/api-server/src/routes/passport.ts:1395` |
| GET | `/api/media/:id/comments` | `artifacts/api-server/src/routes/mediaFeed.ts:2305` |
| POST | `/api/media/:id/view` | `artifacts/api-server/src/routes/mediaFeed.ts:1849` |
| GET | `/api/media/file/:bucket/*path` | `artifacts/api-server/src/routes/mediaFile.ts:139` |
| DELETE, POST | `/api/memories/:id/save` | `artifacts/api-server/src/routes/memories.ts:1186` |
| POST | `/api/memories/:id/share` | `artifacts/api-server/src/routes/memories.ts:1245` |
| GET | `/api/memories/:id/tags` | `artifacts/api-server/src/routes/memories.ts:1026` |
| PATCH | `/api/memories/:id/tags/:userId` | `artifacts/api-server/src/routes/memories.ts:1072` |
| GET | `/api/og/:type/:id` | `artifacts/api-server/src/routes/og.ts:373` |
| GET | `/api/og/:type/:id/image.png` | `artifacts/api-server/src/routes/og.ts:462` |
| GET | `/api/passport/:userId/journeys` | `artifacts/api-server/src/routes/passport.ts:1556` |
| GET | `/api/passport/:userId/yearbook` | `artifacts/api-server/src/routes/passport.ts:1640` |
| POST | `/api/place-recaps` | `artifacts/api-server/src/routes/placeRecaps.ts:74` |
| GET | `/api/place-recaps/:id` | `artifacts/api-server/src/routes/placeRecaps.ts:159` |
| POST | `/api/place-recaps/:id/archive` | `artifacts/api-server/src/routes/placeRecaps.ts:148` |
| POST | `/api/place-recaps/:id/publish` | `artifacts/api-server/src/routes/placeRecaps.ts:116` |
| POST | `/api/place-recaps/:id/regenerate` | `artifacts/api-server/src/routes/placeRecaps.ts:123` |
| POST | `/api/place-recaps/:id/remove` | `artifacts/api-server/src/routes/placeRecaps.ts:150` |
| POST | `/api/place-recaps/:id/restore` | `artifacts/api-server/src/routes/placeRecaps.ts:149` |
| POST | `/api/place-recaps/:id/review` | `artifacts/api-server/src/routes/placeRecaps.ts:109` |
| GET | `/api/places/:id/dedup-groups` | `artifacts/api-server/src/routes/places.ts:1577` |
| GET | `/api/places/:id/thin-buckets` | `artifacts/api-server/src/routes/placesCanonical.ts:147` |
| GET | `/api/places/:placeId/recaps` | `artifacts/api-server/src/routes/placeRecaps.ts:152` |
| GET | `/api/places/photo/media` | `artifacts/api-server/src/routes/places.ts:741` |
| PUT | `/api/postcards/:id/event-link` | `artifacts/api-server/src/routes/postcards.ts:1227` |
| POST | `/api/postcards/sweep-orphans` | `artifacts/api-server/src/routes/postcards.ts:1339` |
| POST | `/api/posts/:postId/location-event` | `artifacts/api-server/src/routes/posts.ts:2084` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/change-request` | `artifacts/api-server/src/routes/rentABuddy.ts:7419` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/pay-deposit` | `artifacts/api-server/src/routes/rentABuddy.ts:2174` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/pay-full` | `artifacts/api-server/src/routes/rentABuddy.ts:2184` |
| GET | `/api/rent-a-buddy/bookings/:bookingId/refund-eligibility` | `artifacts/api-server/src/routes/rentABuddy.ts:3816` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/report-no-show` | `artifacts/api-server/src/routes/rentABuddySpec.ts:803` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/reschedule` | `artifacts/api-server/src/routes/rentABuddy.ts:3675` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/respond-change-request` | `artifacts/api-server/src/routes/rentABuddy.ts:7539` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/route-change/:changeId/approve` | `artifacts/api-server/src/routes/rentABuddy.ts:3330` |
| POST | `/api/rent-a-buddy/bookings/:bookingId/route-change/:changeId/decline` | `artifacts/api-server/src/routes/rentABuddy.ts:3378` |
| GET | `/api/rent-a-buddy/bookings/:bookingId/safety-checkins` | `artifacts/api-server/src/routes/rentABuddySpec.ts:729` |
| GET | `/api/rent-a-buddy/bookings/:bookingId/safety-events` | `artifacts/api-server/src/routes/rentABuddySpec.ts:766` |
| POST | `/api/rent-a-buddy/buddies/:buddyId/favorite` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1197` |
| POST | `/api/rent-a-buddy/buddies/:buddyId/request` | `artifacts/api-server/src/routes/rentABuddySpec.ts:398` |
| GET | `/api/rent-a-buddy/buddies/:buddyId/services` | `artifacts/api-server/src/routes/rentABuddySpec.ts:39` |
| DELETE, POST | `/api/rent-a-buddy/buddies/:buddyId/unfavorite` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1216` |
| PATCH | `/api/rent-a-buddy/me/availability` | `artifacts/api-server/src/routes/rentABuddy.ts:4399` |
| POST | `/api/rent-a-buddy/me/profile/pause` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1562` |
| POST | `/api/rent-a-buddy/me/profile/resume` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1594` |
| POST | `/api/rent-buddy/waitlist` | `artifacts/api-server/src/routes/rentABuddyRollout.ts:1439` |
| GET | `/api/reports/:id` | `artifacts/api-server/src/routes/reports.ts:211` |
| GET | `/api/shared-moments/suggestions/mine` | `artifacts/api-server/src/routes/sharedMoments.ts:91` |
| POST | `/api/tags` | `artifacts/api-server/src/routes/tags.ts:47` |
| GET | `/api/telegraph/commands/:commandId` | `artifacts/api-server/src/routes/telegraphCommands.ts:382` |
| GET | `/api/telegraph/threads/:threadId/header/:userId` | `artifacts/api-server/src/routes/telegraph.ts:376` |
| PATCH | `/api/threads/:threadId/messages/:messageId` | `artifacts/api-server/src/routes/messaging.ts:2462` |
| GET | `/api/trips/:tripId/activity` | `artifacts/api-server/src/routes/trips-expansion.ts:2770` |
| POST | `/api/trips/:tripId/archive` | `artifacts/api-server/src/routes/trips-expansion.ts:615` |
| POST | `/api/trips/:tripId/cancel` | `artifacts/api-server/src/routes/trips-expansion.ts:491` |
| GET, POST | `/api/trips/:tripId/checklists` | `artifacts/api-server/src/routes/trips-expansion.ts:2430` |
| DELETE, PATCH | `/api/trips/:tripId/checklists/:checklistId` | `artifacts/api-server/src/routes/trips-expansion.ts:2508` |
| POST | `/api/trips/:tripId/checklists/:checklistId/items` | `artifacts/api-server/src/routes/trips-expansion.ts:2565` |
| DELETE, PATCH | `/api/trips/:tripId/checklists/:checklistId/items/:itemId` | `artifacts/api-server/src/routes/trips-expansion.ts:2604` |
| POST | `/api/trips/:tripId/complete` | `artifacts/api-server/src/routes/trips-expansion.ts:566` |
| GET, POST | `/api/trips/:tripId/documents` | `artifacts/api-server/src/routes/trips-expansion.ts:2020` |
| DELETE, PATCH | `/api/trips/:tripId/documents/:docId` | `artifacts/api-server/src/routes/trips-expansion.ts:2088` |
| POST | `/api/trips/:tripId/items/reorder` | `artifacts/api-server/src/routes/trips-expansion.ts:1808` |
| POST | `/api/trips/:tripId/join-requests/:requestId/approve` | `artifacts/api-server/src/routes/trips-expansion.ts:843` |
| POST | `/api/trips/:tripId/join-requests/:requestId/cancel` | `artifacts/api-server/src/routes/trips-expansion.ts:1043` |
| POST | `/api/trips/:tripId/join-requests/:requestId/decline` | `artifacts/api-server/src/routes/trips-expansion.ts:965` |
| GET | `/api/trips/:tripId/members/:userId/passport` | `artifacts/api-server/src/routes/trips.ts:524` |
| GET | `/api/trips/:tripId/nearby-places` | `artifacts/api-server/src/routes/trips-expansion.ts:1612` |
| GET, POST | `/api/trips/:tripId/notes` | `artifacts/api-server/src/routes/trips-expansion.ts:2166` |
| DELETE, PATCH | `/api/trips/:tripId/notes/:noteId` | `artifacts/api-server/src/routes/trips-expansion.ts:2238` |
| GET, POST | `/api/trips/:tripId/reminders` | `artifacts/api-server/src/routes/trips-expansion.ts:2682` |
| DELETE | `/api/trips/:tripId/reminders/:reminderId` | `artifacts/api-server/src/routes/trips-expansion.ts:2741` |
| GET, POST | `/api/trips/:tripId/saved-places` | `artifacts/api-server/src/routes/trips-expansion.ts:2313` |
| DELETE | `/api/trips/:tripId/saved-places/:placeEntryId` | `artifacts/api-server/src/routes/trips-expansion.ts:2397` |
| PATCH | `/api/trips/:tripId/settings` | `artifacts/api-server/src/routes/trips-expansion.ts:372` |
| GET | `/api/trips/:tripId/telegraph/commands/history` | `artifacts/api-server/src/routes/telegraphCommands.ts:474` |
| GET | `/api/users/:userId/devices` | `artifacts/api-server/src/routes/devices.ts:216` |
| GET | `/api/users/:userId/restrict-status` | `artifacts/api-server/src/routes/restrict.ts:170` |
| GET | `/api/users/:username/circles` | `artifacts/api-server/src/routes/profileTabs.ts:461` |
| GET | `/api/users/:username/og-image.png` | `artifacts/api-server/src/routes/passport.ts:1274` |
| GET | `/api/users/:username/passport/memories` | `artifacts/api-server/src/routes/passportStamps.ts:662` |
| GET | `/api/users/:username/passport/stamps` | `artifacts/api-server/src/routes/passportStamps.ts:736` |
| GET | `/api/users/:username/posts` | `artifacts/api-server/src/routes/profileTabs.ts:130` |
| GET | `/api/users/:username/stamps` | `artifacts/api-server/src/routes/profileTabs.ts:197` |
| GET | `/api/users/:username/stamps/:stampId/preview` | `artifacts/api-server/src/routes/passport.ts:1227` |
| GET | `/api/users/:username/trips` | `artifacts/api-server/src/routes/profileTabs.ts:261` |
| GET | `/api/v1/experiences/:id/live-state` | `artifacts/api-server/src/routes/intelReadModels.ts:126` |
| GET | `/api/v1/experiences/:id/typical-patterns` | `artifacts/api-server/src/routes/intelReadModels.ts:185` |
| POST | `/api/v1/intel/observations/:id/claims/approve` | `artifacts/api-server/src/routes/intel.ts:300` |
| POST | `/api/v1/intel/observations/:id/claims/propose` | `artifacts/api-server/src/routes/intel.ts:299` |
| POST | `/api/v1/intel/outcomes` | `artifacts/api-server/src/routes/intelOutcomes.ts:80` |
| GET, POST | `/api/v1/internal/intel/coverage` | `artifacts/api-server/src/routes/intelCoverage.ts:60` |
| GET, POST | `/api/v1/internal/intel/missions` | `artifacts/api-server/src/routes/intelCoverage.ts:100` |
| POST | `/api/v1/internal/intel/missions/:id/accept` | `artifacts/api-server/src/routes/intelCoverage.ts:136` |
| POST | `/api/v1/internal/intel/missions/:id/complete` | `artifacts/api-server/src/routes/intelCoverage.ts:157` |
| POST | `/api/v1/internal/intel/missions/:id/decline` | `artifacts/api-server/src/routes/intelCoverage.ts:175` |
| POST | `/api/v1/internal/intel/missions/:id/dispatch` | `artifacts/api-server/src/routes/intelCoverage.ts:122` |
| GET | `/api/v1/internal/intel/redistributable/:subjectId` | `artifacts/api-server/src/routes/intelApi.ts:27` |
| GET | `/api/v1/internal/intel/trail/movement` | `artifacts/api-server/src/routes/intel.ts:358` |
| GET | `/api/v1/neighborhoods/:id/pulse` | `artifacts/api-server/src/routes/intelReadModels.ts:262` |
| GET | `/api/v1/trails/:id/live-intel` | `artifacts/api-server/src/routes/trails.ts:37` |

### BACKEND WITH NO MOBILE CONSUMER

| Method(s) | Route | Handler |
| --- | --- | --- |
| GET, POST | `/api/admin/airport/caution-zones` | `artifacts/api-server/src/routes/airport.ts:1893` |
| DELETE | `/api/admin/airport/caution-zones/:id` | `artifacts/api-server/src/routes/airport.ts:1960` |
| GET, POST | `/api/admin/airport/profiles` | `artifacts/api-server/src/routes/airport.ts:1760` |
| DELETE, PATCH | `/api/admin/airport/profiles/:id` | `artifacts/api-server/src/routes/airport.ts:1805` |
| GET | `/api/admin/airport/reports` | `artifacts/api-server/src/routes/airport.ts:2045` |
| POST | `/api/admin/airport/reports/:id/resolve` | `artifacts/api-server/src/routes/airport.ts:2070` |
| GET | `/api/admin/airport/sessions` | `artifacts/api-server/src/routes/airport.ts:1868` |
| GET | `/api/admin/airport/verified-places` | `artifacts/api-server/src/routes/airport.ts:1978` |
| PATCH | `/api/admin/airport/verified-places/:id` | `artifacts/api-server/src/routes/airport.ts:2010` |
| POST | `/api/admin/circle/disable-context` | `artifacts/api-server/src/routes/circle.ts:1913` |
| POST | `/api/admin/circle/kill-switch` | `artifacts/api-server/src/routes/circle.ts:1963` |
| GET | `/api/admin/circle/reports` | `artifacts/api-server/src/routes/circle.ts:1887` |
| POST | `/api/admin/cleanup/weather-cache` | `artifacts/api-server/src/routes/health.ts:75` |
| GET | `/api/admin/compass/abuse-flags` | `artifacts/api-server/src/routes/adminCompass.ts:918` |
| GET | `/api/admin/compass/active-rewards` | `artifacts/api-server/src/routes/adminCompass.ts:983` |
| GET | `/api/admin/compass/dashboard` | `artifacts/api-server/src/routes/adminCompass.ts:107` |
| PATCH | `/api/admin/compass/frontload-rules` | `artifacts/api-server/src/routes/adminCompass.ts:824` |
| POST | `/api/admin/compass/rebuild-cache` | `artifacts/api-server/src/routes/adminCompass.ts:796` |
| POST | `/api/admin/compass/rollback` | `artifacts/api-server/src/routes/adminCompass.ts:676` |
| GET | `/api/admin/compass/safety-filters` | `artifacts/api-server/src/routes/adminCompass.ts:948` |
| GET | `/api/admin/compass/testing-sandbox` | `artifacts/api-server/src/routes/adminCompass.ts:1007` |
| POST | `/api/admin/compass/testing-sandbox/preview` | `artifacts/api-server/src/routes/adminCompass.ts:1038` |
| POST | `/api/admin/compass/users/:userId/remove-boost-eligibility` | `artifacts/api-server/src/routes/adminCompass.ts:864` |
| POST | `/api/admin/compass/users/:userId/restore-boost-eligibility` | `artifacts/api-server/src/routes/adminCompass.ts:891` |
| POST | `/api/admin/compass/version` | `artifacts/api-server/src/routes/adminCompass.ts:592` |
| POST | `/api/admin/compass/weights` | `artifacts/api-server/src/routes/adminCompass.ts:509` |
| PATCH | `/api/admin/compass/weights/:id` | `artifacts/api-server/src/routes/adminCompass.ts:546` |
| GET | `/api/admin/deletion-requests` | `artifacts/api-server/src/routes/admin.ts:2447` |
| POST | `/api/admin/deletion-requests/:id/execute` | `artifacts/api-server/src/routes/admin.ts:2470` |
| GET | `/api/admin/dev/interaction-test` | `artifacts/api-server/src/routes/admin.ts:2527` |
| GET, POST | `/api/admin/entry-requirements` | `artifacts/api-server/src/routes/entryRequirements.ts:322` |
| DELETE | `/api/admin/entry-requirements/:id` | `artifacts/api-server/src/routes/entryRequirements.ts:377` |
| GET | `/api/admin/events` | `artifacts/api-server/src/routes/admin.ts:2800` |
| PATCH | `/api/admin/events/:eventId/moderate` | `artifacts/api-server/src/routes/admin.ts:2868` |
| PATCH | `/api/admin/feature-flags/:flag/metadata` | `artifacts/api-server/src/routes/admin.ts:873` |
| POST | `/api/admin/featured/accept-permission/:postId` | `artifacts/api-server/src/routes/adminFeatured.ts:505` |
| POST | `/api/admin/featured/approve/:postId` | `artifacts/api-server/src/routes/adminFeatured.ts:360` |
| POST | `/api/admin/featured/decline-permission/:postId` | `artifacts/api-server/src/routes/adminFeatured.ts:574` |
| POST | `/api/admin/featured/revoke/:postId` | `artifacts/api-server/src/routes/adminFeatured.ts:627` |
| POST | `/api/admin/featured/shortlist` | `artifacts/api-server/src/routes/adminFeatured.ts:201` |
| GET, POST | `/api/admin/geo-zones` | `artifacts/api-server/src/routes/admin.ts:94` |
| DELETE, GET, PATCH | `/api/admin/geo-zones/:id` | `artifacts/api-server/src/routes/admin.ts:236` |
| POST | `/api/admin/geo-zones/import` | `artifacts/api-server/src/routes/admin.ts:176` |
| GET, PATCH | `/api/admin/geofence-settings` | `artifacts/api-server/src/routes/admin.ts:532` |
| POST | `/api/admin/geofence/:tripId/override-reveal` | `artifacts/api-server/src/routes/admin.ts:585` |
| GET | `/api/admin/geofence/:tripId/suspicious-checkins` | `artifacts/api-server/src/routes/admin.ts:608` |
| POST | `/api/admin/hidden-gems/:id/merge` | `artifacts/api-server/src/routes/hiddenGems.ts:1578` |
| POST | `/api/admin/hidden-gems/:id/resolve-report` | `artifacts/api-server/src/routes/hiddenGems.ts:1639` |
| POST | `/api/admin/hidden-gems/:id/sensitive` | `artifacts/api-server/src/routes/hiddenGems.ts:1581` |
| POST | `/api/admin/hidden-gems/:id/verify` | `artifacts/api-server/src/routes/hiddenGems.ts:1514` |
| GET | `/api/admin/hidden-gems/duplicate-candidates` | `artifacts/api-server/src/routes/hiddenGems.ts:1501` |
| GET | `/api/admin/hidden-gems/guide-applications` | `artifacts/api-server/src/routes/hiddenGems.ts:1435` |
| GET | `/api/admin/hidden-gems/pending` | `artifacts/api-server/src/routes/hiddenGems.ts:1419` |
| GET | `/api/admin/hidden-gems/reported` | `artifacts/api-server/src/routes/hiddenGems.ts:1440` |
| GET | `/api/admin/hidden-gems/sensitive-gems` | `artifacts/api-server/src/routes/hiddenGems.ts:1487` |
| GET | `/api/admin/intel/live-scopes` | `artifacts/api-server/src/routes/admin.ts:3360` |
| GET | `/api/admin/intel/live-scopes/:scopeKey` | `artifacts/api-server/src/routes/admin.ts:3384` |
| POST | `/api/admin/intel/live-scopes/promote` | `artifacts/api-server/src/routes/admin.ts:3414` |
| POST | `/api/admin/intel/live-scopes/withdraw` | `artifacts/api-server/src/routes/admin.ts:3459` |
| POST | `/api/admin/local-guides/:userId/status` | `artifacts/api-server/src/routes/hiddenGems.ts:1667` |
| POST | `/api/admin/media/backfill-dimensions` | `artifacts/api-server/src/routes/adminMedia.ts:405` |
| GET | `/api/admin/moderation/reports` | `artifacts/api-server/src/routes/admin.ts:2039` |
| PUT | `/api/admin/notification-defaults` | `artifacts/api-server/src/routes/notifications.ts:661` |
| GET | `/api/admin/notification-delivery-attempts` | `artifacts/api-server/src/routes/notifications.ts:609` |
| GET | `/api/admin/notification-templates` | `artifacts/api-server/src/routes/notifications.ts:512` |
| POST | `/api/admin/notifications/account-notice` | `artifacts/api-server/src/routes/notifications.ts:526` |
| GET | `/api/admin/passport/stamps/preview` | `artifacts/api-server/src/routes/passportStamps.ts:819` |
| POST | `/api/admin/places/:id/merge` | `artifacts/api-server/src/routes/placesCanonical.ts:94` |
| POST | `/api/admin/places/:id/unmerge` | `artifacts/api-server/src/routes/placesCanonical.ts:125` |
| POST | `/api/admin/places/ingest` | `artifacts/api-server/src/routes/placesCanonical.ts:63` |
| GET, POST | `/api/admin/price-baselines` | `artifacts/api-server/src/routes/tripBudgetIntel.ts:207` |
| DELETE | `/api/admin/price-baselines/:id` | `artifacts/api-server/src/routes/tripBudgetIntel.ts:318` |
| GET | `/api/admin/push-retry-health` | `artifacts/api-server/src/routes/notifications.ts:576` |
| GET, PUT | `/api/admin/ranking/config` | `artifacts/api-server/src/routes/adminRankingConfig.ts:113` |
| GET | `/api/admin/ranking/debug-samples` | `artifacts/api-server/src/routes/adminRankingConfig.ts:555` |
| GET | `/api/admin/ranking/fatigue-summary` | `artifacts/api-server/src/routes/adminRankingConfig.ts:408` |
| GET | `/api/admin/ranking/flags` | `artifacts/api-server/src/routes/adminRankingConfig.ts:237` |
| PUT | `/api/admin/ranking/flags/:key` | `artifacts/api-server/src/routes/adminRankingConfig.ts:258` |
| GET | `/api/admin/ranking/metrics` | `artifacts/api-server/src/routes/adminRankingMetrics.ts:159` |
| GET | `/api/admin/ranking/suspicious` | `artifacts/api-server/src/routes/adminRankingConfig.ts:333` |
| POST | `/api/admin/rent-a-buddy/services/:serviceId/approve` | `artifacts/api-server/src/routes/rentABuddySpec.ts:218` |
| POST | `/api/admin/rent-a-buddy/services/:serviceId/disable` | `artifacts/api-server/src/routes/rentABuddySpec.ts:235` |
| PATCH | `/api/admin/rent-buddy/beta-access/:id` | `artifacts/api-server/src/routes/rentABuddyRollout.ts:1008` |
| PATCH | `/api/admin/rent-buddy/qa/checklists/:id` | `artifacts/api-server/src/routes/rentABuddyRollout.ts:1094` |
| GET, PATCH | `/api/admin/rent-buddy/rollout/cities/:id` | `artifacts/api-server/src/routes/rentABuddyRollout.ts:629` |
| PUT | `/api/admin/repair_catalog` | `artifacts/api-server/src/routes/adminGeocode.ts:230` |
| POST | `/api/admin/reports/:id/hide-content` | `artifacts/api-server/src/routes/admin.ts:2291` |
| GET, PATCH | `/api/admin/safe-return/config` | `artifacts/api-server/src/routes/admin.ts:1047` |
| GET | `/api/admin/safe-return/logs` | `artifacts/api-server/src/routes/admin.ts:1020` |
| POST | `/api/admin/stamps/:userStampId/restore` | `artifacts/api-server/src/routes/adminStamps.ts:271` |
| POST | `/api/admin/stamps/:userStampId/revoke` | `artifacts/api-server/src/routes/adminStamps.ts:247` |
| POST | `/api/admin/stamps/artwork/approve-candidates` | `artifacts/api-server/src/routes/adminStamps.ts:475` |
| GET | `/api/admin/stamps/audit` | `artifacts/api-server/src/routes/adminStamps.ts:295` |
| POST | `/api/admin/stamps/award` | `artifacts/api-server/src/routes/adminStamps.ts:195` |
| GET, POST | `/api/admin/stamps/campaigns` | `artifacts/api-server/src/routes/adminStamps.ts:351` |
| PATCH | `/api/admin/stamps/campaigns/:campaignId` | `artifacts/api-server/src/routes/adminStamps.ts:412` |
| POST | `/api/admin/stamps/catalog/:id/recompose` | `artifacts/api-server/src/routes/stampCatalog.ts:1101` |
| POST | `/api/admin/stamps/criteria/backfill-globe-trotters` | `artifacts/api-server/src/routes/stampCatalog.ts:1490` |
| POST | `/api/admin/stamps/criteria/evaluate` | `artifacts/api-server/src/routes/stampCatalog.ts:1428` |
| GET | `/api/admin/stamps/criteria/metrics` | `artifacts/api-server/src/routes/stampCatalog.ts:1413` |
| GET, POST | `/api/admin/stamps/definitions` | `artifacts/api-server/src/routes/adminStamps.ts:39` |
| PATCH | `/api/admin/stamps/definitions/:id` | `artifacts/api-server/src/routes/adminStamps.ts:130` |
| GET | `/api/admin/suspicious-gps` | `artifacts/api-server/src/routes/admin.ts:316` |
| POST | `/api/admin/suspicious-gps/:id/resolve` | `artifacts/api-server/src/routes/admin.ts:337` |
| DELETE | `/api/admin/tags/:id` | `artifacts/api-server/src/routes/tags.ts:541` |
| GET | `/api/admin/trips` | `artifacts/api-server/src/routes/admin.ts:2567` |
| POST | `/api/admin/trips/:tripId/hide` | `artifacts/api-server/src/routes/admin.ts:2623` |
| POST | `/api/admin/trips/:tripId/report-resolve` | `artifacts/api-server/src/routes/admin.ts:2680` |
| POST | `/api/admin/trips/:tripId/reset-reminder` | `artifacts/api-server/src/routes/admin.ts:2724` |
| POST | `/api/admin/trips/reconcile-invite-slots` | `artifacts/api-server/src/routes/admin.ts:2998` |
| GET | `/api/admin/trust/events/pending` | `artifacts/api-server/src/routes/trust-admin.ts:138` |
| POST | `/api/admin/venues/:id/moderate` | `artifacts/api-server/src/routes/admin.ts:396` |
| PATCH | `/api/admin/venues/:id/status` | `artifacts/api-server/src/routes/admin.ts:488` |
| GET | `/api/admin/venues/pending` | `artifacts/api-server/src/routes/admin.ts:376` |
| GET | `/api/admin/venues/reported` | `artifacts/api-server/src/routes/admin.ts:438` |
| PATCH | `/api/admin/visuals/feature-flags/:flag` | `artifacts/api-server/src/routes/adminVisuals.ts:525` |
| POST | `/api/internal/activity-events` | `artifacts/api-server/src/routes/notifications.ts:459` |
| POST | `/api/internal/buddy-requests/expire` | `artifacts/api-server/src/routes/rentABuddy.ts:7264` |
| POST | `/api/internal/deletion-requests/execute-due` | `artifacts/api-server/src/routes/profile.ts:1627` |
| POST | `/api/internal/notifications` | `artifacts/api-server/src/routes/notifications.ts:386` |
| POST | `/api/internal/notifications/digest` | `artifacts/api-server/src/routes/notifications.ts:440` |
| POST | `/api/internal/notifications/expire` | `artifacts/api-server/src/routes/notifications.ts:496` |
| POST | `/api/internal/notifications/send` | `artifacts/api-server/src/routes/notifications.ts:410` |
| POST | `/api/rent-a-buddy/admin/bookings/:bookingId/resolve-dispute` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1804` |
| GET | `/api/rent-a-buddy/admin/bookings/:bookingId/sensitive` | `artifacts/api-server/src/routes/rentABuddy.ts:6849` |
| GET | `/api/rent-a-buddy/admin/buddies/pending` | `artifacts/api-server/src/routes/rentABuddySpec.ts:992` |
| GET | `/api/rent-a-buddy/admin/buddy-reports` | `artifacts/api-server/src/routes/rentABuddySpec.ts:2120` |
| GET, POST | `/api/rent-a-buddy/admin/category-status` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1743` |
| PATCH, POST | `/api/rent-a-buddy/admin/category-status/:category` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1764` |
| GET, POST | `/api/rent-a-buddy/admin/city-status` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1680` |
| PATCH, POST | `/api/rent-a-buddy/admin/city-status/:city` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1699` |
| POST | `/api/rent-a-buddy/admin/kill-switch` | `artifacts/api-server/src/routes/rentABuddySpec.ts:1632` |
| GET | `/api/rent-a-buddy/admin/marketplace/cities` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2452` |
| POST | `/api/rent-a-buddy/admin/payouts/:payoutId/hold` | `artifacts/api-server/src/routes/rentABuddySpec.ts:2364` |
| POST | `/api/rent-a-buddy/admin/payouts/:payoutId/release` | `artifacts/api-server/src/routes/rentABuddySpec.ts:2413` |
| GET | `/api/rent-a-buddy/admin/pricing/outliers` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2607` |
| POST | `/api/rent-a-buddy/admin/profiles/:id/city-ambassador` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2515` |
| DELETE, POST | `/api/rent-a-buddy/admin/profiles/:id/feature` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2473` |
| POST | `/api/rent-a-buddy/admin/restrictions/city-category` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2698` |
| GET | `/api/rent-a-buddy/admin/reviews` | `artifacts/api-server/src/routes/rentABuddy.ts:5365` |
| POST | `/api/rent-a-buddy/admin/reviews/:reviewId/approve` | `artifacts/api-server/src/routes/rentABuddy.ts:5247` |
| POST | `/api/rent-a-buddy/admin/reviews/:reviewId/reject` | `artifacts/api-server/src/routes/rentABuddy.ts:5307` |
| POST | `/api/rent-a-buddy/admin/run-risk-scan` | `artifacts/api-server/src/routes/rentABuddy.ts:6630` |
| GET | `/api/rent-a-buddy/admin/safety/events` | `artifacts/api-server/src/routes/rentABuddy.ts:5669` |
| POST | `/api/rent-a-buddy/admin/users/:userId/force-full-in-app` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2675` |
| POST | `/api/rent-a-buddy/admin/users/:userId/force-public-meetup` | `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2653` |
| PATCH, POST | `/api/rent-a-buddy/admin/users/:userId/limits` | `artifacts/api-server/src/routes/rentABuddy.ts:5692` |
