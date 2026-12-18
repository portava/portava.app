# Claude handoff · Hashtag feed controls

Take **five open locations in the hashtag feed** under roadmap item 40. Start a separate local branch in an isolated checkout of the combined candidate `a616a724a43dc8c5d3311783c31a9b228f5fac4b` from the Git repository at `/Users/areyouok/build/rumazi-pr832`. Leave the active Codex checkouts untouched.

The [independent inventory](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/pulse-creation-controls-dec17/combined-final/accessibility.csv) and combined file still match at the five markers below. I traced the Discovery trending chip and RichText hashtag links into this route. The source blob is `d933083fb3755e41bde313b4b2fcdfcc13d2b964`. I compared the separate December tagging work at `d933115fe` with this file. It concerns feed refresh after tag changes. Leave that work and the shared tagging behavior intact. Check later shared and pending work first. Skip any equivalent repair backed by current evidence.

## Scope

Edit only `travel-buddy-standalone/app/hashtag/[slug].tsx` and a focused mounted suite at `travel-buddy-standalone/app/hashtag/__tests__/HashtagFeed.controls.component.test.tsx`. I found no dedicated mounted suite for this screen in the combined checkout. Reuse any newer one if present. Confirm the behavior before each repair.

| Marker | What to demonstrate |
|---|---|
| 68 | The post row wraps an author press target and interactive RichText. Make Open post and View author independently discoverable. A tap must open only the selected destination, once. Check a post with no author, a photo-only post and a post with text. Expose only the already visible author data. Preserve the existing inline mention and hashtag press and long-press behavior. Keep blocked or deleted mentions and private metadata out of new accessibility labels. |
| 327 | While the metadata read is pending, expose one named Back button. Use the existing back action. |
| 342 | When the hashtag is unavailable, expose one named Back button. Do not expose a report, post or profile control for absent data. |
| 363 | In the loaded state expose one named Back button independent of Follow, Save and Report. |
| 385 | Give the flag a distinct Report hashtag action and expose the current busy and disabled state. Verify Cancel sends nothing, a selected reason reaches the current slug once, another activation during a pending request cannot duplicate it, and failure permits retry. Show success only after acknowledgement. |

Use the existing `getHashtag`, `getHashtagFeed` and `reportHashtag` interfaces with synthetic fixtures. Reuse `src/__fixtures__/accessibilityGroup.ts`, the existing Expo Router test double and the real RichText rendering where it affects focus or navigation. Assert accessible role and name, `expectSeparateAction`, and navigation or service calls. Include a test where tapping an inline link does not also push a post. Ensure post controls remain distinguishable across several rows. Preserve the feed layout and pagination.

Keep out of scope the separate navigation leads `saved-hashtag` and `hashtag-rows`, new routes, changes to Back destinations, metadata and paging ownership, shared components, service implementations, classifier, roadmap and release settings. Codex retains the navigation review and tag refresh integration. Avoid edits to Events, Gems, Highlights, account recovery, RAB or Payments.

## Local checks

```sh
cd travel-buddy-standalone
node node_modules/jest/bin/jest.js --watchman=false --runInBand --runTestsByPath app/hashtag/__tests__/HashtagFeed.controls.component.test.tsx
npm run -s typecheck
npm run -s typecheck:tests
npm run -s lint:mocks
git diff --check
```

Return the base, branch, result commit or patch, a disposition and test name per marker, commands and sanitized logs. Flag citation shifts for Codex. Leave physical VoiceOver, TalkBack and native dialog testing open. Keep ranking in shadow mode, live rescue off and release gates open. Do not merge or deploy.
