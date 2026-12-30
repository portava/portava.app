# Rumazi local integration results · December 30, 2026

The baseline was `ed3b7b8a6c`. The checkout includes the published local booking
rehearsal `d90422c807` and Buddy guard `ca0e6161e5`. The separate census follow-up
and the staging and browser branches remain outside this integration. No hosted target,
phone, issue status, release approval or requirement verdict changed.

## Results

| Area | Local commit | Evidence |
| --- | --- | --- |
| [Unread counts](../../travel-buddy-standalone/src/hooks/__tests__/useUnreadCounts.shared.component.test.ts) | `95141263de` | 458 tests in 20 mobile suites passed. The two badge suites also passed all 25 tests with open-handle detection and a normal Jest exit. |
| [API shutdown](trip-invitations/README.md#shutdown-regression-on-the-december-30-integration) | `287928c087` | 783 focused API tests passed, including seven lifecycle tests. Both invitation paths preserved the reply before timeout and produced just one decision after retries. |
| [Migration compatibility](migration-crosswalk-dec18/dec29-local-4501.md) | `2e04f2b867` | All 121 crosswalk tests passed. The original 4485 fixture refused unsafe edits with 503 before writing. The legacy and separate companion fixtures saved the change. |
| [Offline permissions](../../artifacts/api-server/scripts/local-db/README.md#client-authorization-on-postgresql-16-and-17) | `4557b580a4` | Seven tests passed on each of PostgreSQL 16.15 and 17.11. Each catalog covered 91 relations and 277 policies. |
| [Holiday hours](../../artifacts/api-server/src/test/venueSchedules.test.ts) | `58a40bf0e3` | 30 tests passed. All 90,720 minute comparisons matched, including the early close, full closure and return to normal hours. Withdrawal removed the executable recommendation. |
| [Browser and Safe Return](browser-links/README.md) | `048f2ae7c6` | 65 Node and 163 component checks passed, including controls for known failures. A proposed browser patch passed 106 component checks in a second temporary pass. Twelve service cases compared local and staging writes on PostgreSQL. |

Counts overlap and should be read separately. A focused 41-test database run covered
permissions, the three Buddy fixtures, Safe Return recovery and invitation rehearsal consistency.
API production typechecking, API and standalone test typechecking, test registration, scheduler
coverage, scheduler relative windows, document citations, census integrity and schema references
passed. The static schema check reported zero known dead references. The full joined suite was
outside this run.

## Unread badge measurement

The original synthetic fixture and the new hook tests count requests to the unread-counts
URL under a simulated clock. Refreshes during a pending read queue one follow-up. Losing
visibility or the last reader retires the poll. An older response cannot overwrite a local
read. A degraded category retains its own last value.

| Readers | Mount | Next minute | One refresh | After final unmount |
| --- | ---: | ---: | ---: | ---: |
| One, before and after | 1 | 4 | 1 | 0 |
| Two, before | 2 | 8 | 2 | 0 |
| Two, after | 1 | 4 | 1 | 0 |

This measures concurrent readers for one login. Battery and live traffic effects remain unmeasured.

## Decisions and remaining checks

- The API stops admission and scheduled claims on SIGTERM or SIGINT. The default grace period is
  25 seconds. The live probe stays available while work drains. Counts include admitted HTTP requests,
  scheduled jobs and explicitly tracked effects. The older control and the forced timeout both
  demonstrated that SQL can finish after process exit. Check database activity independently before
  migrations. Deployed builds, router configuration and second-screen evidence remain outstanding.
- The owner pin still covers 151 files only. The 160-file list remains a proposal. The Buddy notice
  SQL and booking recovery pair remain outside both. Both lists contain 4491.
- The local catalog tests use the existing authorization evaluator plus relation, row security,
  predicate and record checks. The [local harness exceptions](../../artifacts/api-server/scripts/local-db/KNOWN_UNREPLAYABLE.json)
  cover pgvector at 3982 on both versions and MAINTAIN at 2490 on version 16.
  The [live authorization check](../../.github/workflows/live-db.yml) stays mandatory and was not run.
  Authorized venue publication and withdrawal also need separate evidence.
- Keep the local Safe Return update. Staging started a timer that expired between its read and write.
  The public tour opened the app root, and the browser treated `www.rumazi.com` as a web destination.
  Direct invites survived sign-in. The [browser patch](browser-links/pending-browser.patch)
  addresses a dropped destination after an account change and stays in the rehearsal only.
- **Census freshness failed.** Twelve files were stale at the baseline. Thirteen are stale here.
  The newly affected map census cites [the projection worker](../../artifacts/api-server/src/lib/mapTripProjectionWorker.ts),
  which now checks for shutdown after reading the feature flag. The independent census review
  needs to assess the changed sources. Its acknowledgements remain untouched.

Selected local logs are under `.local/dec30/` in this checkout, outside Git. The pinned
staging source for the [timer comparison](browser-links/README.md#safe-return-comparison) is
`.local/dec30/stage-safe-return.ts`. Temporary database clusters were stopped and removed.
