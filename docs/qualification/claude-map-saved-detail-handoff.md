# Claude handoff · Saved places without coordinates in Map Search

Fix **Map → Search → Saved → Open details** for provider place IDs containing a slash. Start an isolated branch from combined `ccfb5c018c97e9430ca54c8499ec8a4280604be8` or the latest descendant containing the same problem. Check for a newer fix before coding. If equivalent coverage already passes, return that commit and evidence.

## Why this is separate

Saved Places and reminders already use [savedPlacePath](../../travel-buddy-standalone/src/lib/savedPlaceDestination.ts). Their verified work stays intact. The earlier country search task uses global search. Map Search has a different adapter. No changes are needed to the country guides, memory-place, Circle, notification, account deletion, RAB or payment branches.

I ran [the existing saved search dispatch](../../artifacts/api-server/src/test/mapSearchSavedItems.test.ts) with three synthetic wishlist snapshots and [the real Map projection](../../artifacts/api-server/src/lib/inputAssistance/searchPage.ts). I passed [that exact result](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/map-saved-place-dec18/saved.json) into the mounted sheet. [Raw results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/map-saved-place-dec18/map-saved.log) show 16 server checks passed and two mobile failures among 42 cases. The remaining 40 passed.

| Tap | Observed route or frame | Expected |
| --- | --- | --- |
| node/99887766 without coordinates | `/place/node/99887766` | `/place/node%2F99887766?savedPlaceId=node%2F99887766` |
| way/123456 without coordinates | `/place/way/123456` | `/place/way%2F123456?savedPlaceId=way%2F123456` |
| node/987654 with coordinates | Map centered at 11.94, 108.44 | Preserve this behavior |

The [Map screen](../../travel-buddy-standalone/app/map/index.tsx) follows `detailRoute` for a frame of kind `none`. The [adapter](../../travel-buddy-standalone/src/features/map/search/searchAdapter.ts) copies the wire route verbatim. [Place detail](../../travel-buddy-standalone/app/place/[id].tsx) expects one path segment and uses the saved identifier to re-read the current viewer’s library. The map projection intentionally omits `fromSnapshot`. Keep that allowlist.

## Scope and acceptance

1. Add the two failures and geographic control to [MapSearchSheet.inputTransport](../../travel-buddy-standalone/src/components/map/__tests__/MapSearchSheet.inputTransport.component.test.tsx). Use the [client cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/map-saved-place-dec18/client.tsx) with the [server fixture](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/map-saved-place-dec18/server.ts) or a minimal version of the recorded payload. Check the raw ID, frame and exact destination.
2. Reuse the existing saved-place helper at the narrowest Map-specific boundary. Preserve canonical ID routes and other saved kinds. For a recognized provider place without geometry, preserve the raw identifier, encode it exactly once and use the scoped preview. Reject malformed or conflicting identities without falling back to a misleading detail page. Keep titles, coordinates and personal notes out of links.
3. Verify an account switch or removed save cannot display the previous viewer’s preview. Reuse existing tests where sufficient. Confirm the sheet keeps saved-lane refusals, valid coordinates and unrelated person/trip routes unchanged. Avoid new reads for each rendered row.
4. Run the affected checks from `travel-buddy-standalone`. Return the branch, commit, files, commands, raw results and residual limitations. Leave integration to Codex.

```sh
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath \
  src/components/map/__tests__/MapSearchSheet.inputTransport.component.test.tsx \
  src/components/map/__tests__/MapSearchSheet.accountPrivacy.component.test.tsx \
  src/components/map/__tests__/MapSearchSheet.refusal.component.test.tsx \
  app/__tests__/savedPlaces.component.test.tsx \
  app/place/__tests__/PlaceDetailScreen.fallback.component.test.tsx
node --import tsx/esm --test src/features/map/search/__tests__/searchAdapter.test.ts
git diff --check
```

Keep this local. No changes to the search API, shared ranking policy, feature flags, deployment or release settings. Ranking stays in shadow mode, live rescue off and RAB gates open.
