# Current mixed database qualification

Run `gh workflow run migration-crosswalk-suites.yml --ref rumazi/master-v2-upgrade -f candidate=true` on the release branch. Confirm the selected commit and the run title **Approved migration histories**. The workflow has read-only repository permissions and creates disposable PostgreSQL databases. It has no shared database credentials.

The release suites and the suites unique to PR 827 each run against their own control, the shared CI simulation and the PR 827 first simulation. PR 827 had eleven of its own. Five are in the release tree now, and six are left. A missing test, changed name, unexpected result, timeout, skip or failure blocks qualification. The comparison uses no expected failure list. Check the original and mixed test counts separately.

## Why four fixtures differ

The PR 827 control uses the pinned checkout unchanged. In the two mixed runs, GitHub checks that checkout against the pinned commit and applies [the fixture patch](mixed-fixtures.patch) in its temporary workspace. The release migrations and the API code stay unchanged.

- Two payment fixtures need independent booking dates under 4200 and 4202. Keep the booking and payment assertions. The [original date comparison](compare-booking-dates.mjs) exercises the conflicting dates separately.
- The two graph cases use synthetic relation identifiers to exercise the authenticated consent predicate after 4399 closes direct reads. The owner and neighbor checks, approval repair, withdrawal and independent edges remain in the assertions.
- The notification fixture reads an inbox as the server with an explicit recipient filter and checks delivery and dismissal. It requires closed direct reads of tags and notifications. The control still exercises the old client policies. This fixture does not establish device delivery.

## Historical controls

Without the input, the original nine configurations still run against unchanged fixtures, including forced 4383 and the C–F proposals. The [historical results](https://github.com/portava/portava.app/actions/runs/50948325391) include failures on these configurations. They remain reproducible. The approved plan withholds 4383 under D1, incorporates C through 4387, and uses the 4394 payout fence. The experimental payout triggers conflict with that fence. [The mixed-state check](candidate-state.sql) rejects the extra grants, draft payout triggers, enabled payouts or a missing 4394 fence.

The approved run cannot certify these alternative configurations, prove shared backup recovery, or authorize deployment.
