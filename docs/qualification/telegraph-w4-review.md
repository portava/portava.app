# Telegraph W4 · Cancellation deadline review, December 17

Claude’s [source report](/Users/areyouok/build/rumazi-telegraph-w4-lab/REPORT.md) and [patch](/Users/areyouok/build/rumazi-telegraph-w4-lab/patches/w4.patch) start at `0b03619f3`. The [review package](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/telegraph-w4-review-dec17/README.md) records the application to `06b560563`, the independent findings, and the separate local integration. The [original assignment](claude-telegraph-w4-timeout.md) is complete for its local scope.

### Reused work

All 79 manifest entries matched. Claude’s original deadline suites show ten service failures and one mounted failure before the repair. The repaired version passed 17 new cases, included in the 485 affected Jest checks. The 84 Node checks also passed. These are Claude’s results. The four pre-existing MapEntityActionRow warnings were unchanged. Five of six deliberate mutations failed the checks. Removing the extra synchronous session check survived, so that specific mutation does not establish a separate defense.

The patch passed a strict applicability check against both local candidates. Before any integration adjustments, the three files in the PR checkout matched the delivered files byte for byte. The existing button and status hook already read the server after an uncertain write and offered Retry. They did not need replacement.

### Independent findings

The [five additional checks](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/telegraph-w4-review-dec17/independent-before.log) passed both missing-session cases. The other three exposed two distinct issues. A stalled successful response body published both success and failure for either operation. A 1,500 ms session delay inflated a 150 ms network sample to 1,650 ms. The correction in `a678b8132` publishes the outcome once after decoding. The existing [request helper](../../travel-buddy-standalone/src/services/ownedApiRequest.ts) reports the optional interval from dispatch to headers. This small shared change preserves the ten-second overall limit, avoids counting sign-in work as network latency and keeps callers without timing metadata compatible.

A stalled cancel can consume ten seconds and its status read another ten. An uncertain result never confirms cancellation or posts another cancellation automatically. A late server commit may require another refresh. The operation still uses the existing server classification for a timeout. The mounted tests used a fake clock, modelled network responses and synthetic sessions. No claim is made about a real phone, remote receipt, provider or deployment. Accept, decline, realtime behavior and other Telegraph work remain separate.
