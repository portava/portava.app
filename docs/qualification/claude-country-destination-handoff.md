# Claude handoff · Country guides from Search

Take one end-to-end repair in a clean, isolated local branch at combined commit `c78272d118c1963b5640c7a3144c5abb80333b24` in `/Users/areyouok/build/rumazi-pr832`. Check newer work first. If another branch has the same fix, return its commit and evidence. Preserve current work, prior results and local labs.

## Confirmed gap

The [real local country search route](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/media-compass-dec18/country-registry.log) returned Iceland, Singapore and the Philippines with codes IS, SG and PH against synthetic data. I fed [those exact rows](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/media-compass-dec18/country-registry.test.mts.json) through the app's resolver and mounted Destination screen. The [four failing checks and Lisbon control](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/media-compass-dec18/country-navigation.log) show that each country went to Gems, Events and Pulse as a city. A synthetic Singapore city and the registry country produced the identical URL. [Mounted cases](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/media-compass-dec18/country-cases.tsx) use the existing refresh test's mocks. Extend them with positive assertions for the actual results.

The [search resolver](../../travel-buddy-standalone/src/components/search/searchRoute.ts) loses country kind. The [guide](../../travel-buddy-standalone/app/destination/[slug].tsx) derives a city from every slug. The API's HiddenGemDiscoveryService and Events listing filter the city column. The default [Pulse route](../../artifacts/api-server/src/routes/pulse.ts) reads its city for supplementary place cards. Its public post query does not scope posts to that destination. Check that behavior with mixed-location fixtures before editing.

## Acceptance

1. Keep the existing destination screen and route family. Preserve the entity kind and authoritative geography through both discovery search and input assistance. Follow `artifacts/api-server/src/lib/inputAssistance/searchCandidates.ts`, `travel-buddy-standalone/src/platform/input-assistance/search/globalSearch.ts` and the current country registry. Distinguish a country from a city with an optional parent country. Preserve existing city links. Never guess from a matching label. Handle legacy, encoded, malformed, unknown and profile-only locations without silently widening them.
2. Use the existing Gems, Events and Pulse services and their owning routes. Add explicit opt-in destination scope where necessary. Return eligible results from multiple cities in the selected country. Keep same-named cities in different countries separate. Include a city guide regression proving requested geography applies to actual posts. Keep general feed, crew, trip, airport and ranking behavior unchanged. Avoid one request per city or item. Apply scope before pagination and ranking limits, with bounded reads.
3. Match only location facts the viewer can see at the relevant precision. Check the authoritative geo tag, corrected or conflicting labels, hidden locations, blocks, private hides, event eligibility and withdrawals. Keep caches and impressions scoped to the viewer and requested guide. Retire late results on navigation, refresh and account changes. Preserve per-section error and retry states. Keep city confidence and Foursquare city lookups off a country page. Avoid claims of “no activity” when the source failed.
4. Test a matching item behind a page of newer unrelated results, a same-name city and country, at least two cities per country, no matches, aliases and Unicode, stale results, and an unchanged city path. Prove request serialization and server predicates on all three owners with local synthetic fixtures. Check the actual items and request counts as well as titles.

Run focused new tests and affected regressions. From `travel-buddy-standalone` run

```sh
node --import tsx --test src/components/search/__tests__/searchRoute.test.ts src/platform/input-assistance/search/__tests__/globalSearch.test.ts
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath app/destination/__tests__/destination.pullToRefresh.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
```

From `artifacts/api-server` include

```sh
node --import tsx/esm --test src/test/discoveryCountryRegistry.test.ts src/test/livePulseGemDisclosure.test.ts
```

Return branch, base, commit IDs, changed paths, commands, before and after results, raw logs and limitations. No live calls, push, merge or deployment. Coordinate separately if a migration is genuinely needed. Keep changes out of Memories, Media → Compass, Telegraph, account deletion, shared qualification documents, RAB and Payments. Keep ranking in shadow mode, live rescue off and RAB gates open.
