# December 21 release candidate

[Draft PR 832](https://github.com/portava/portava.app/pull/832) includes the December 19 fixes and the latest local handoffs through `2066c30a4`. The roadmap has 233 checked and 58 open entries. These counts measure completion of checklist entries. They do not measure release readiness.

## What changed

The first batch at `3b2fd1431` includes the migration planner, shared fare cancellation, delayed Buddy notices, administrator exclusions, account deletion recovery and safety push retries. A lost or unconfirmed retry claim stops the immediate send. The [first hosted migration comparison](https://github.com/portava/portava.app/actions/runs/50735222987) predates Finance migrations 4392 to 4394.

The second batch combines [Finance](rab-finance-reconciliation/README.md) through `515993801` with [Buddy cancellation](rc-buddy-payment-outcome/README.md) through `ab0c74561`. The earlier payout command exits without changing a payout. [Reconcile payout](../../artifacts/api-server/src/scripts/reconcile-payout.md) checks the provider's records. A Buddy cancellation can return captured money automatically. Missing times, failed refunds and disputes require review. The rollback for 4386 refuses to run while 4394 or 4393 remains installed.

The [city search and Live Pulse changes](https://github.com/portava/portava.app/commit/bd7f67f1a) include open-ended events for the same six hours used for check-in. The Android cancellation test retains the partial-transfer and disconnect assertions. It also checks a successful local Storage listing against another object from the same run.

## Local evidence

| Scope | Result |
| --- | --- |
| First batch, safety and deletion selection | 1,563 passed |
| First batch, notification selection | 411 passed |
| First batch, seven mobile suites | 186 passed |
| Combined Finance, Buddy, Pulse, registration, schema and deletion checks | 1,444 passed, zero skipped |
| Booking, late rescue and refund screens | 88 passed |
| Mobile upload transport and lifetime | 92 passed |
| Mobile booking refusal, city search and deletion receipts | 13, 2 and 6 passed respectively |

Selections overlap. The API build, production type check and test baseline check passed. The test baseline still has 852 diagnostics across 111 files. Mobile type and import checks passed after correcting the receipt component imports. Documentation, schema reads and deletion coverage passed. The four Finance identifier dispositions are proposals for owner review. No deletion policy was activated by listing them.

## Release holds

* Verify the complete release on both PostgreSQL versions, including the Finance rollbacks and mixed migration orders. Compare refreshed evidence with the previous record and rerun the verifier.
* Reconcile the intended target ledger, access grants, deployment order and previous payment attempts before enabling any workers. Keep payouts off pending reconciliation.
* Require hosted Android evidence and the outstanding physical device, accessibility and independent journey results. Local component checks cannot establish those results.
