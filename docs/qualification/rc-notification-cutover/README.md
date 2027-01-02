# Notification cutover and rollback

This is the release procedure for [4362](../../../artifacts/api-server/src/migrations/4362_notification_atomic_delivery.sql)
and [4387](../../../artifacts/api-server/src/migrations/4387_notification_cutover.sql).
The original qualification work came from [PR 838](https://github.com/portava/portava.app/pull/838).
The receipt checks, writer and retry gates, and consent patch below supersede
the [original overlap results](https://github.com/portava/portava.app/blob/14e2bbb4d6b5b3d73ec2c6610f32d5231d7bb9e3/docs/qualification/rc-notification-cutover/README.md).

## Owner decisions

| # | Decision | Evidence |
| --- | --- | --- |
| 1 | Support offset clients with a five-minute grace period. Prefer cursors and keep cursor support on all API processes. | P1–P7 |
| 2 | Notification on-call reviews stranded starts within 24 hours and before rollback. The database owner records each disposition by exact claim. No automatic replay. | D4–D6b, R1 |
| 3 | Keep accepted provider ticket IDs on the push attempt, including retries. A crash before saving the response still requires independent evidence. | D4, D5, D7 |
| 4 | Require the guarded writer. Migration 4387 refuses direct PostgREST inserts even during rollback. Appeals, memory tags and event prompts use the storage-only overload. | W1–W4, R4 |
| 5 | Drain and reconcile before dropping either writer. Refuse rollback while sends or visible writers remain. | R1–R3 |
| 6 | Retry lost provider replies. Accept possible duplicate alerts rather than silently dropping an alert when acceptance is unknown. | S2 |
| 7 | Attempt to unregister the outgoing installation before logout. Retry once after 200 ms within the same four-second budget. Never delay logout indefinitely or persist outgoing credentials. A fully offline phone can still receive a push until its registration is removed, transferred or invalidated. | S1, mobile sign-out tests |
| 8 | Keep other installations on the same platform. Ownership transfer still detaches the same token from other accounts. | S1, push delivery tests |
| 9 | Use the existing [4362 rollback](../../../db/rollback/2026-12-17-4362-notification-atomic-delivery-rollback.sql) for both migrations. No independent rollback of the consent patch or removal of the safety gates. | R4, R5 |
| 10 | Delete both receipts in the rollback transaction. Pause unattended apply jobs until restoration is intended. | R4, R5 |
| 11 | Recover retry claims older than two minutes. A fresh claim nonce prevents a late worker from overwriting its successor. A provider acceptance before a crash can repeat. If enqueue is unconfirmed, log the error and keep the started dispatch for review. | S4, S5, D6, D6b |
| 12 | Adopt crosswalk proposal C in 4387. A consent trigger returning no row produces a final duplicate refusal with reason `consent_withheld`, no dispatch and no retry. | W3b |
| 13 | Preserve each unkeyed P0 safety alert, including producer retries after a lost store response. The same source can represent two real emergencies. | W5 |
| 14 | Refresh the reviewed file hashes and record the effects on the Telegraph, Trips, Trust and Layover censuses. | `check:census-freshness` |
| 15 | Respect provider waits, reject permanent refusals and retain old records as unverified where ticket evidence is absent. | D5b, D7, D8 |
| 16 | Require matching receipts for both migrations before the service calls the writer. A failed readiness check returns a retryable refusal to the send endpoint. | V1, R5, capability registry tests |
| 17 | Stop old retry workers before cutover. The database also refuses a queued-to-processing change without a new claim nonce. It cannot recall an already claimed request. | S3, S4 |

## Open after review of `5f6e8fa85`

Two reviews of the release candidate found the problems below. Most are
repaired in code or in the steps below. The lettered decisions need the owner.

| Finding | State |
| --- | --- |
| After the coupled rollback neither server can store a notice, safety alerts included (R6 reproduces it) | **Owner decision A**, below |
| The drain steps assumed a dispatcher or retry worker that can run apart from the API. The shipped server has no such mode | Steps rewritten below. A worker-only mode is **owner decision B** |
| A provider reply slower than two minutes was discarded by the claim nonce, never counted, and the push re-sent on every recovery | Repaired: each provider request is abandoned after 20 seconds, which the claim outlives, so the attempt is counted. A worker that dies on every attempt can still repeat: **owner decision C** |
| `Retry-After` had no upper limit, and a retry was sent for a notice already dismissed, expired or deleted | Repaired: the wait is capped at five minutes (**owner decision D** is the number), and a retry reads its notice first |
| A late retry checked nothing again: after push had been switched off for two days, an incoming-call push went to someone who had since blocked the caller | Repaired in two steps. A retry asks the same account, block and trip-membership readers as the first dispatch, and every retry has a useful time (**owner decision E**). That alone did not cover the call: a call notice stored no caller, so the block reader had nobody to look up. `deliverIncomingCallPush` now stores the caller as the notice's actor |
| The retry was stricter than the first dispatch. Safe Return, calls and about 40 other producers hand a notice straight to the router, which asks no audience check, so their retry could refuse somebody the first dispatch reached | Repaired for safety pushes, and narrowed after the review of `ca083d7d5`: a retry leaves out only the account-state part of the check, and only when the first dispatch did not ask it (the internal send path marks the queued row). Blocks in both directions against the stored actor, and trip membership, are read on every retry. Every other retry asks the whole check. S9 runs the real `notifyTrustedCircle` |
| A safety retry skipped the block check when the first dispatch went straight to the router: a conversation's help request (`telegraph.sos`) or a circle's need-help alert was retried to somebody who had since blocked the sender, or been blocked | Repaired (previous row). The need-help alert stored no sender, so `sendCircleNotifications` now stores the person asking as the notice's actor. S10 |
| A Safe Return retry sent the text written at the first dispatch, place included, to a contact the traveller had blocked since | Repaired: the retry reads the traveller from `safe_return_sessions` and, for a block in either direction or an unreadable session or block list, sends the alert with "an unknown area", as `placeReader` does on a first dispatch. The alert itself still goes out. S11 |
| A help request was retried to somebody who had left the conversation, or who had archived it (the producer never routes a help request to a member who archived) | Repaired: the retry makes the producer's own read (`user_id, archived_at` of the member rows with `left_at` null) for its recipient. An archive ends a help request's retry and not an ALL CLEAR's, as at the first dispatch. An unreadable roster sends nothing and uses no attempt. S10 |
| For a safety push, an error thrown after the provider had been asked was counted as an ordinary attempt | Repaired: it is a lost reply (the push may have been accepted), counted with them and held to their limit |
| A safety alert was lost after three attempts, about 20 seconds, when the provider refused | Repaired for definite refusals (429, 503, a connection that was never made): a safety push is asked again with growing waits (5, 15, 30, 60, 120 seconds, then every 300) until its useful time ends. Lost replies are counted apart from refusals (next row). 500, 502 and 504 and lost replies: **owner decision G** |
| Refusals raised the attempt count and every other failure was compared with the limit of three: 503, 503, one lost reply and then a healthy provider ended a safety alert at 20 seconds, unsent and with no alarm | Repaired: the queued row counts lost replies on their own (`lostReplies` in its payload). Only they are held to three for a safety push. An unreadable device registry or profile address puts the row back without counting. S12 runs 503, a refused connection, an unreadable registry and a lost reply in one outage |
| `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN` and a connect timeout were treated as "the provider may have accepted" | Repaired: no request left the server, so they are definite refusals |
| A safety push could end undelivered with no alarm (lost replies, a 4xx, no address left) | Repaired for the cases listed under "Where the alarm is logged" below, which also lists the cases that still log none. It is a log line containing `ALARM`; nothing pages anybody yet |
| A safety retry kept the addresses of its first attempt: a phone that registered a new address in the meantime was not reached, and an address already accepted could be sent again | Repaired: a safety retry reads the recipient's current addresses and leaves out those the provider accepted earlier (`accepted` in the queued payload) |
| One failed read on the first dispatch lost a safety push: an unreadable push switch was recorded as "suppressed, push_notifications_enabled=false", an unreadable device table ended as failed with nothing queued, and a queue insert that failed after a 503 left the attempt pending without a word | Repaired. With the switch or the device table unreadable, a safety push is queued for the retry worker, which reads both again before it sends. The reason recorded for an unreadable switch is "push switch unreadable", for every push. A failed queue insert logs `ALARM` for a safety push. Two statuses are pinned by older tests and kept: `suppressed` for the unreadable switch (`notificationRouterPushKillSwitch.test.ts`) and `failed` / `push_tokens_unreadable` for the device table (`notificationPushTokenRegistryUnreadable.test.ts`); the retry worker writes the final status over them |
| A circle need-help request was lost when storing the host's notice failed once: no notice, no push, no retry, no log, and the asker was told the host was being alerted | Repaired: the route stores the notice itself, up to three times, before it answers. The push is still detached. When nobody could be alerted (store failed, host unreadable, no host on record) the answer is still 200, with `acknowledged: false` (owner decision L, below), `hostAlerted: false` and a message that does not claim an alert. Every try writes the same notice id and reads it back after a try with no usable answer, so a write that was stored with its reply lost leaves one notice, not up to three. A "duplicate" answer counts as stored only when the notice is found. When no try gave a row and a read-back failed, the notice is read once more after a second: found, it is pushed; still unreadable, the log says the alert "could not be confirmed" and not that it reached nobody, because the host may hold a notice that was never pushed. The store step is limited to 5 seconds (`NEED_HELP_STORE_LIMIT_MS`); a notice stored later is still pushed, after the asker was told the host could not be alerted. That limit covers the store step only: the host lookup before it has no limit of its own, so a slow lookup makes the asker wait longer. When the limit is reached first, the log says the alert "was not confirmed within its time limit" and that the store step is still trying, not that it reached nobody; the late result (stored and pushed, failed, or not confirmable) is logged when it arrives. The wording of that message is provisional (**owner decision K**) |
| A Safe Return retry did not read trip membership again: after the traveller or a crew member left the trip, the place was still sent | Repaired: the retry applies the first dispatch's rule. A trusted-circle contact (the circle is on for the session and the session lists the recipient as an in-app contact) is held to the block rule; a host or crew member keeps the place only while the traveller and they are both on the trip. For a session attached to a subgroup the recipient must also be a current member of that subgroup, or the trip's host, whom the first dispatch alerts whatever the subgroup. Any read that fails hides the place. The notice already in the inbox is not rewritten: it keeps the text of the first dispatch, place included |
| Addresses the provider took on the first dispatch were not stored, so a safety retry that reads the current addresses could send to them again (more than 100 addresses, or with `RETRY_RATE_LIMITED_SAFETY_PUSH` on) | Repaired: the router stores them with the queued retry (`accepted`) |
| A safety retry with no usable address ended at once | Repaired: it is put back every 30 seconds without using an attempt until its useful time ends, then ends with the alarm |
| A final write that was stored while its reply was lost raised no alarm and left the attempt pending | Repaired: the worker reads the row back, twice if the first read fails. Stored: the attempt is updated and the alarm raised. Still its own and unfinished: the write is made once more. Still unfinished after that: no alarm, because stale recovery takes the row again after two minutes and that pass ends it. Recovery runs on every pass that is not switched off, also while the push switch is unreadable. Known and not repaired: the write to `notification_delivery_attempts` after a confirmed final state is made once and not repeated, so under heavy write failures about one attempt in ten stays `pending` (the reviewer's measurement; the same as before this branch). Neither confirmed nor readable: one alarm that says the end could not be confirmed |
| The retry worker treated an unreadable push switch as "off": it stopped before looking at any row and logged `push_notifications_enabled=false` at info level | Repaired: off still touches nothing. Unreadable sends nothing and leaves queued rows as they are, with their time, so one failed read delays no retry (the first repair claimed every due row and put it back for 15 seconds, which delayed safety pushes and could outlast a call). Stale recovery still runs first, so a safety row stranded in `processing` is seen on that pass. Only a safety push whose useful time is already over is claimed, to end it; the due rows are asked for by safety category, oldest first, so an answer cut off at the API's row limit cannot hide it behind ordinary rows. It ends as a decision without alarm when its notice is dismissed or its recipient may no longer get it, otherwise with the alarm and the reason "too old; the push switch could not be read at the end" |
| A send with no address the provider client accepts (zero accepted, nothing refused) was recorded as `sent` | Repaired: the router records `suppressed`, "no push tokens"; the retry worker treats it as no current destination |
| "Safety" included every urgent push (booking disputes, admin notices, layover warnings) | Repaired: only the categories `safety` and `safe_return`. Layover leave-now and get-help get a useful time of their own (**owner decision E**) |
| A failed read of the notice or its audience used up one of the three attempts | Repaired: the row goes back without counting. Its useful time ends a row that can never be read; that check now runs first, raises the alarm for a safety push and writes the final state (before, such a row was put back for ever) |
| Router and worker queued every address again when only some were refused | Repaired: both queue only the refused addresses when the push client names them |
| One provider exchange could take 40 seconds (20 for the headers, 20 for the body) and leave the connection open | Repaired: one 20-second limit and one abort for the whole exchange |
| `sendPushWithRetry` and the router returned before clearing dead addresses when another request had to be retried | Repaired in both |
| A worker stalled for more than two minutes while checking sent a second push after another worker took the row | Repaired: directly before the provider request the worker renews its claim with a guarded write (`id`, `status`, `claim_nonce`; sets `updated_at`) and sends nothing when no row comes back. The renewal also keeps stale recovery from taking the row during the request |
| A 200 reply that refuses a safety push with `MessageRateExceeded` ends it with no retry | Built, switched off: **owner decision H** |
| More than 100 addresses went to the provider in one request, which it refuses whole; nothing was queued or recorded | Repaired: requests of at most 100; only a refused request's addresses are queued for retry |
| A 2xx reply with no ticket was recorded like an accepted send | Partly repaired: it is now reported as unconfirmed and claims no acceptance. The delivery row still says `sent` (**owner decision F**) |

### Decided by the owner on 2026-12-18 (A to K)

The entries A to K below describe each question as it stood. The owner has
since decided all of them. "Done" means in this branch and tested; the rest is
decided and not built yet.

**Push stays switched off until this branch (`claude/rc-notification-decisions`)
is reviewed and merged.** It changes what the retry worker does with every
push: G, H and I change settings, C changes how attempts are counted, D what a
long provider wait does, F adds a final state with a migration, E adds two
reads before every retry. None of it has run against a real provider.

| | Decision | State in this branch |
|---|---|---|
| A | Keep decision 9, option 1: rolling back past 4387 needs a database restore; the unguarded writer does not come back | The return script stays in the tree as a tested option that is NOT to be used; removing it and enforcing the migration boundary at deployment are not done here |
| B | Build a worker-only mode (dispatcher and retry worker, no intake or schedulers) | Done on branch `claude/rc-notification-worker-only`: `lib/notificationWorkerOnly.ts` and the entry `scripts/runNotificationWorker.ts` (`pnpm run notification:worker`, bundled as `dist/runNotificationWorker.mjs`). It runs the dispatcher's recovery pass and the push retry pass, the same code the full server runs on its timer, and nothing else: no port, no scheduler. Every five seconds it starts a retry pass whether the one before has ended or not, as the full server's timer does, and at most one recovery pass at a time; a pass that hangs holds nothing else up and is counted in the report. A stop (SIGTERM, SIGINT, SIGHUP) starts no further pass, claim or send and waits for the sends in flight; how it ended, what is left and the exit code are in "Draining today" below. With `NOTIFICATION_WORKER_EXIT_WHEN_EMPTY=true` it ends by itself once no handoff row is unstarted, no retry row is queued or in processing and no pass of its own is running, read twice; a retry that is not due yet counts as waiting, and a backlog that cannot be read is not taken as empty. **"Emptied" is not "safe to roll back" by itself:** a started, unconfirmed first dispatch is never sent again by any worker; the loop counts them (`startedUnconfirmed`) and exits 2. It refuses to start without the receipts of 4362 and 4387. Database cases B1 to B4 and the unit file run it, also as a real process. Not built: a way to run the full server WITHOUT these two workers (an intake-only mode), a way to stop intake on the full server, a drain on the full server's own shutdown, and any deployment configuration: **nothing starts this entry yet** |
| C | An ordinary push gets three send attempts in total, counted durably before sending, also when a worker dies; calls stay single-attempt | Done. The attempt is counted in the row by the write made just before the provider is asked (the claim renewal, which also sets `asked`), so no column was needed. A worker that dies after that write has used the attempt up: the next claim finds `asked` and, for an ordinary push, ends the row as "outcome unknown" without sending (decision G); a safety push is sent again. A worker that dies between the claim and the count leaves the count unchanged and the row is sent on the next claim. A row whose count has reached `max_attempts` is ended at the claim. This replaces the rule pinned by `a900e8562` (stale recovery did not count; 29 repeats in an hour): that test now carries the row across deaths and gives one send. Safety pushes keep their own rules. A call is ended by its 45 seconds before any second send, and a call row that comes back marked `asked` is ended as unknown. Not covered: the FIRST dispatch is attempt 1 and is counted when the retry row is stored, not before the provider is asked; a death there is the started-delivery case of D4, which is never replayed. A retry worker from before this branch does not count before sending |
| D | Up to 15 minutes per provider-requested wait; a longer wait, or one past the remaining useful time, expires the push instead of retrying early | Done: `MAX_PROVIDER_WAIT_MS` is 15 minutes. A wait inside it and inside the remaining useful time is kept as given. A longer one ends the row as failed with "expired: the provider asked to wait longer than the limit or than this push stays useful", with the alarm for a safety push. When the first dispatch gets such a wait, it ends the push itself: the attempt is written as failed with that reason and no retry row is stored (a worker of an older server does not know the mark and sent such a row after five seconds). A wait the server cannot read (a fraction, a list, another date format, a number too large to add) counts as too long. Unit cases and database case S7 |
| E | Adopt the owner's lifetimes; read preferences, quiet hours and event validity again before every retry; keep the safety exemptions | Partly done. Built: before every retry the worker reads the recipient's push preferences, category mute and quiet hours again, through the first dispatch's own filter (`filterChannels`), so the exemption is the same one: an urgent notice or the admin category goes out whatever they say, unless the recipient switched the exemption off. Push off, category muted or quiet time ends the retry as failed with "the recipient has turned this push off, or it is their quiet time, at the time of the retry" and no alarm; unreadable preferences make an ordinary retry wait without using an attempt, and an exempt one is sent. Event validity was already read again (notice dismissed, expired or gone; account, block, trip membership, conversation; with I, a safety alert that is no longer true). Only rows the first dispatch put through that filter are checked (the router stores the notice's priority in the payload; calls and withdrawals do not). **Reading taken, for the owner to confirm:** a retry that falls in quiet hours is ended, as the first dispatch suppresses a push in quiet hours; it is not held until they end. The Compass attention gate (`evaluateNotification`) is NOT run again: it writes a decision record on every call. The lifetimes are on branch `claude/rc-notification-lifetimes` (no PR; reviewed apart from the decisions branch; push stays off until it is merged). The owner confirmed the table on 2026-12-18. As built: call 45 s and one attempt (never queued for a retry; a call found queued is ended unsent); every layover return warning (`layover.return.*`) 10 min; Need Help 15; Safe Return missed check-in 30; any other safety alert 30; ALL CLEAR 15; ordinary 15; a push with no notice behind it 5, unless its data names an event or a trip (event cancelled, event postponed, a trip invitation), which has something behind it and gets 15 (`PUSH_USEFUL_FOR_MS`, `pushLifetimeMs`, `pushIsBacked`). The kind is the notice's OWN event type, stored with the retry as `eventKind`: the `data.eventType` sent to the phone can be a producer's (a leave-now warning travels as `flight_delay`). Only the lifetime read the event type from the data; the safety class and the preference re-check read `data.category` and `data.priority`, which a producer's metadata could overwrite in the same way, and no producer found does. The lifetime counts from the original event and a retry never extends it. The event time is the notice's `created_at`: stored in the retry payload as `eventAt` by the first dispatch; for rows queued before that, read from the notice; for a push with no notice, the retry row's own `created_at`, which the database always sets, so a time is never missing. The start is never later than the queueing: an event time in the future does not lengthen the life. With decision D this means a provider wait usually expires an ordinary push: 15 minutes of life, a wait of up to 15, and a wait that ends after the lifetime ends the push. A safety alert that expires with no address having accepted it leaves an operational failure record: `operationalFailure: true` on its delivery attempt, beside the alarm line. Readings taken: `safe_return.cleared` counts as ALL CLEAR with `telegraph.safety_all_clear`; "Need Help" is `circle.need_help_host_alert` and `needs_help_triggered`. The first dispatch and its recovery pass apply the same lifetimes (`noticePushExpired` in `NotificationRouter.sendPush`): before the review of 352c344f1 they had no age rule at all, and a notice left pending for two days was pushed. A safety alert that is past its lifetime there, refused for good, or has no address to go to, carries the same record and raises the alarm. Not built: "or until the relevant event" for layover warnings (the retry has no reader for that event); no separate table for operational failures |
| F | Record `accepted_unconfirmed` for a success reply with no ticket; no automatic resend; record and monitor | Done, with migration `4400_push_accepted_unconfirmed.sql` (PROVISIONAL number; Codex assigns the final one) and its rollback. The first dispatch writes the attempt as `accepted_unconfirmed` and queues nothing; the retry worker ends the queue row and the attempt as `accepted_unconfirmed`, for both classes, with no alarm and no further send. Each occurrence logs one warn line starting "MONITOR", and `SELECT count(*) FROM notification_delivery_attempts WHERE status='accepted_unconfirmed'` counts them; the admin attempts route filters by that status. Nothing reports it as sent: `pushTicketAccepted` is absent and `ticketsMissing` is recorded. The migration widens `push_retry_queue_status_check` by that one value and refuses any other definition; the attempts table has no value list. Either order is safe: a server ahead of the migration is refused by the old check (23514) and ends the row as `failed` with a reason naming the cause, the attempt still says `accepted_unconfirmed`; an older worker never reads or writes the value. The rollback turns stored rows into `failed`, keeping the word in `last_error`. Database case F1 runs all of this under running workers. Not added: an entry in `v2MigrationContracts.ts` (the server does not require 4400) and a count on `/admin/push-retry-health` |
| G | Send again when acceptance is unknown: yes for safety, no for ordinary pushes | Done: `RESEND_WHEN_ACCEPTANCE_UNKNOWN` is `{ safety: true, other: false }` |
| H | Retry a rate-limited safety push | Done: `RETRY_RATE_LIMITED_SAFETY_PUSH` is `true`; the two pinned cases in `notificationRouterCredentials.test.ts` now expect one queued retry for the rate-limited address |
| I | End a safety retry when the alert is no longer true | Done: `END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE` is `true`. An alert whose state cannot be read is still sent |
| J | Page on systemic failures (provider credentials or configuration, as distinct from one bad address), use an eligible fallback channel, deduplicate alarms | The rule is on branch `claude/rc-notification-lifetimes`; the owner confirmed it on 2026-12-18. No pager and no fallback channel is chosen. `lib/pushProviderAlarm.ts`, called from the one place every push leaves (`lib/push.ts`): the provider answering 401 or 403 pages at once (credentials refused); 404 for the whole request pages (endpoint or configuration broken); `InvalidCredentials` or `MismatchSenderId` for an address pages (the project's own push credentials are wrong; a reading, not in the owner's text); `DeviceNotRegistered` concerns that one address and pages nobody. Any other 4xx for whole requests three times in a row pages; so does a 2xx with request-level errors and no tickets. An address is now deleted only on `DeviceNotRegistered` (`KEEP_ADDRESS_ON_INVALID_CREDENTIALS = true` in `lib/push.ts`): `InvalidCredentials` used to delete it, which left everybody pushed to during a credentials fault unreachable afterwards. The tests written for the older behaviour run with the setting off and say so at their top. A page the pager did not take is tried again after a minute. Not covered: the provider's push receipts, which nothing in this server reads. The same cause is paged once per 15 minutes, and the next page says how many were held back. A pager is plugged in with `setPushProviderPager`; until one is, a page is an ERROR log line that starts with `PAGE`, which reaches nobody by itself. The memory of what was paged is per process: two API processes page once each. Fallback: none exists and none is introduced; a safety alert that ends undelivered records `fallbackChannel: "none: no fallback channel is configured"` beside `operationalFailure` on its delivery attempt. Not built: telling the person who raised the alert that it was lost after the request was answered; marking an unregistered address as invalid is unchanged from before. Open with the owner: which pager, and whether an authorised text-message channel exists |
| K | Reason-specific messages; recommend trying again only where it can help | On branch `claude/rc-notification-lifetimes`; the owner confirmed the wording on 2026-12-18. The need-help route answers with a `reason` beside `acknowledged` (`NEED_HELP_REASON` in `routes/circle.ts`): `no_host`, `requester_is_host`, `not_sent`, `delivery_uncertain` (the store could not be confirmed, or was still running at its time limit: the host may hold the alert), `host_unreachable` (no push can reach the host: push switched off for everyone, the host's account not active, the host's own choices switching this push off, or no usable push address; one answer for all of them, so the asker learns nothing private; `lib/needHelpReach.ts`). The in-app notice is stored in every one of these cases. A host who blocked the asker is alerted as before and the asker is told nothing about it. When the push switch, the account or the addresses cannot be read, the answer is `delivery_uncertain`. `acknowledged: true` now means a push can be sent, not that one arrived: the Compass gate and the provider's answer come after the response. The whole host step has one limit of 8 s on the server, and the app stops waiting after 10 s. The app words each one (`travel-buddy-standalone/src/components/circle/needHelpCopy.ts`): "Try Again" only where the alert is known not to have been sent: `not_sent`, an error our own server wrote, or an app with no server configured. No answer, a 502 or 504, and an answer that cannot be read show "Alert status unknown" with no "Try Again", because the alert may have been stored. The app has no knowledge of being offline before it sends, so that case of the owner's table is not told apart. While the alert is being sent the button tells screen readers it is busy and an "Open Safe Return" control stays usable; "Open Safe Return" on every failure screen; the emergency sentence on every one; `delivery_uncertain` reads "Alert status unknown" and never "not sent". Kept from before, with the emergency sentence added: the wording for too many alerts (429) and for somebody who is not a member (403), which the owner's table does not cover. An installed app from before this change reads `acknowledged` only and shows its old "Alert not sent" text for every reason, with no button. With an older server that sends no `reason`, an unacknowledged answer reads "Alert status unknown". The success text ("The trip host has been alerted…") is unchanged and is with the owner. A person who hosts the trip is not offered the button, so `requester_is_host` is reached only by an old screen |

#### Draining today (decision B is built, decision A's enforcement is not)

Nothing in a deployment starts the worker-only entry, the full server cannot
stop taking requests while it keeps running, and it has no clean shutdown: a
full server that is stopped is cut off in whatever pass it is in. Until those
exist, an operator who must drain before a rollback or a cutover does this by
hand. This is the one procedure; "Rollback and restoration" below starts from
its result.

For an ordinary deployment that keeps the database as it is and does not
change the claim rules, no drain is needed: a new server takes up what the
old one left. The deployment that FIRST brings the claim rules of this
branch is not ordinary: a server with an older rule can still delete the
claim that a new one gave way to (N15). Stop every older API server and
worker before a server with the new rules dispatches.

1. Stop every full server. **From here the app is down**, and a Safe Return
   timer that runs out is not noticed until a server is back: keep this short.
   A pass that was cut off leaves retry rows in `processing` (taken again
   after two minutes by any worker) and possibly a first dispatch that was
   started and not confirmed.
2. In `artifacts/api-server`, with the server's environment and a current
   build (`pnpm run build` writes `dist/runNotificationWorker.mjs`), start ONE
   worker-only process against the same database:
   `NOTIFICATION_WORKER_EXIT_WHEN_EMPTY=true pnpm run notification:worker`.
   No request can arrive, because nothing is listening. It prints
   `{"state":"started",…}` with the stop limit in use. It refuses to start,
   with exit code 1 and a reason, when the database has no matching receipt
   for migration 4362 or 4387 or the receipts cannot be read.
3. Wait for it to end. A retry that is not due yet keeps it running, for up to
   the push's useful time (decision E: 30 minutes at most; a wait the provider
   asks for cannot extend it, decision D). After the first five seconds and then once a minute it logs
   "this is what is left", with the counts, the push switch and how many
   passes are running.
   **With push switched off (`push_notifications_enabled`) the drain does not
   end:** queued retries are kept, not sent. The line then says
   `drainCannotEnd`. Turn push on, or decide what happens to those rows,
   before going on.
4. Read the last line it prints, `{"state":"ended",…}`, and the exit code:

   | Exit | Meaning |
   | --- | --- |
   | 0 with `"emptied":true` | Nothing is waiting and nothing was started without a confirmation. Read twice, a moment apart. This is the only answer a rollback may rely on |
   | 2 | Nothing is waiting, but `startedUnconfirmed` first dispatches need a decision each, with [reconcile-started-deliveries.sql](reconcile-started-deliveries.sql) and `resolve_notification_dispatch` ("Reconcile a stranded send") |
   | 3 | It was stopped by a signal while something was waiting, or what is waiting could not be read. `left` says what. Not drained: start it again |
   | 1 | A pass outlasted the stop limit, or it could not start. Do not go on; read `left` and run it again |
   | 0 without `"emptied":true` | It was stopped by a signal and one read found nothing waiting. Not a finished drain: run it again with the switch |

   `left.retriesAsked` counts retry rows in `processing` whose send was started
   and has no result. When no other worker is running they were cut off. The
   next worker takes them after two minutes: an ordinary push among them is
   ended as "outcome unknown" and **is not sent again** (decision G); a safety
   push is sent again.
5. Check [live push claims](reconcile-live-push-claims.sql) as well as
   [started deliveries](reconcile-started-deliveries.sql). An early claim can
   precede its notice. A queue ID cannot be used to resolve a dispatch.
   Leave every live queue row to the current worker and repeat step 4 until
   both reports are empty. Never clear a claim to replay it.
6. With intake, workers and migration jobs stopped, reverse 4400 if installed
   before reversing 4362. The latter refuses any queued or processing retry,
   waiting handoff or unresolved started send. If it refuses, restore the
   missing protections before resuming the drain. For a forward recovery,
   restore 4362, 4387 and then 4400 with their receipts before restarting.
   Decision A stands: rolling back past 4387 needs a database restore, the
   unguarded writer does not come back, and no server and no worker is started
   against the rolled-back database (the worker refuses by itself; see step 2).

Stopping the worker: SIGTERM, SIGINT or SIGHUP. It starts no further pass, a
pass in flight makes no further claim and starts no further send, and a row
it already holds and has not sent goes back as it was, with no attempt
counted. It then waits for the sends already with the provider, up to
`NOTIFICATION_WORKER_STOP_LIMIT_MS` (default 25000, never more than 300000).
A second signal changes nothing; one Ctrl-C through `pnpm run` arrives twice.

### Changed after the review of `fce629af8`

Order of installation, which the review found could go wrong:

1. **Install migration 4400 before the server.** On a database without it the
   server still never reports a no-ticket success as sent (the row ends as
   failed with the reason), but the stricter `resolve_notification_dispatch`
   comes with 4400.
2. **Stop every worker of an older server before push is switched on.** An
   older worker does not know the marks in a stored row (`retryClass`,
   `alarmOwed`, `outcomeUnknown`) and applies none of these rules.
3. **Empty the retry queue before going back to an older server.** Rolling
   4400 back leaves `resolve_notification_dispatch` with the stricter rule; an
   older server neither writes nor reads `accepted_unconfirmed`.

What changed:

- **Calls.** `call.incoming` is never queued. The first dispatch writes its
  attempt as failed with "an incoming call is a single attempt: it is not sent
  again"; a call row stored by an older server is ended the same way.
- **Rule I, both directions, by message times.** A help request ends only for
  an ALL CLEAR posted after its own message in the same conversation. A waiting
  ALL CLEAR ends when a newer help request has been posted. The notice names its
  message (`metadata.causal_event_id`); the time the notice was stored is not
  used. Unreadable: a help request is sent, an ALL CLEAR waits. Safe Return
  ends on `safe` or `cancelled` only.
- **Decision E, read again before every retry:** the first dispatch's gate
  (quiet hours, muted topics, a category blocked for everyone, a blocked
  sender) in a read-only run that writes no decision record; the conversation
  (left, muted, mentions only; a safety-mode message ignores the mute); for a
  push sent without a notice, the event (`event_cancelled` needs a cancelled
  event; `event_updated`, `review_prompt`, `event_waitlist_offer` need one that
  is not). The checks go by the notice's own category, priority and event
  type, read from the notice or stored with the row, not by the copies a
  producer's metadata can overwrite. What the phone receives is unchanged.
- **Not covered by E, said openly.** A push sent directly without a notice
  (eight callers of `sendPushWithRetry`) is checked on retry for the person's
  push switch and quiet hours as a normal-priority push; it has no category
  mute to read, and no caller was changed to pass one. A retry stopped by quiet
  hours is ended, not held until morning. An alert that is over but whose
  record this code does not read is still sent: the Circle host alert, an
  extended Safe Return timer's earlier warning, and the ALL CLEAR sender's own
  confirmation.
- **A lost safety push owes an alarm, durably.** The final write of the row
  carries `payload.alarmOwed`; the alarm is raised after that write is
  confirmed and the mark is taken off. A worker that dies in between leaves the
  mark, and the next pass of any worker (60 seconds later at the earliest, with
  push switched on or off) raises the alarm once and closes the pending
  attempt. An alarm is not raised before the final write: a row whose final
  write fails may still be delivered.
- **Smaller ones.** A put-back write that fails is made once more (when both
  fail, stale recovery takes the row after two minutes and the provider's
  longer wait is lost). The second final write is also understood when it is
  the one refused for the missing status. An unreadable device registry uses no
  attempt for any class; the push's useful time ends the wait.
- **`accepted_unconfirmed`** is listed by `unverified-push-attempts.sql`,
  counted by `/admin/push-retry-health` (`accepted_unconfirmed_24h`), read as
  "uncertain" by `reconcile-started-deliveries.sql`, and refused as a
  conclusive record by `resolve_notification_dispatch` (database case D5c).

- **A server that dies during the first dispatch of a safety push.** Before
  the provider is asked, the router stores a row of the retry queue that is
  already claimed (`processing`, with a nonce, `payload.firstDispatch`). Once
  the outcome is recorded the row is removed; after a retryable failure it
  becomes the retry in one write. A server that dies in between leaves the row,
  and after the two-minute stale-claim time a worker takes it like a dead
  worker's claim, with every check of a retry: nothing recorded, it sends the
  alert and writes the attempt (`firstDispatchDied`); a pending attempt, it
  sends and completes that attempt; an outcome already recorded, it ends the
  row without sending. Database case K1 kills real processes at four points.
  **Corrected after the review of 2026-12-19:** as first built, the claim was
  stored only just before the provider was asked, so a server killed between
  storing the notice and that moment left nothing. The claim now comes first
  (see "Changed after the review of 2026-12-19", repair 1).
  Cost: one insert and one delete per safety push. If the row cannot be stored
  the alert is sent as before, without this cover. Ordinary pushes store none.

Limits that remain: a worker that dies after every send still repeats a safety
push once per two-minute recovery until its useful time ends (ordinary pushes:
one send). A server killed between the provider's acceptance and the record
sends a safety alert a second time (K1, step 3; decision G accepts it). The
started claim waits out the stale-claim time, so such an alert is late by two
minutes plus the worker's interval. There is no upper limit on how long an
unreadable check can hold a safety row other than its useful time. A direct
sender's safety push that never reaches the router has no started claim.

**A. Is there an application rollback past 4387?** Decision 9 keeps the two
gates through a rollback. With them in place the upgraded server is refused by
its own readiness check and the previous server by the insert gate, so nothing
stores a notice until both migrations are restored. A Safe Return timer that
expires in that state is marked missed and its alert is refused; from reading
the code, no later pass sends it. Choose one:

1. Keep decision 9 as written. Then the only rollback past 4387 is a database
   restore, and a previous server must never be started against a rolled-back
   database. Say so wherever the rollback is described.
2. Allow [the return script](../../../db/rollback/2026-12-18-4387-return-to-previous-server.sql)
   as an optional second step. It drops the two gate triggers once the handoff
   table and the retry queue are empty, and the planner puts them back (R6).
   It gives the previous server back its unguarded writer and its retry worker
   that does not check device registration. That reverses decision 9.

Decision 9 stands unless the owner changes it. The script is an option that
has been tested, not a recommended step.

**B. A worker-only mode.** `index.ts` starts the dispatcher recovery, the push
retry worker, Safe Return and every other scheduler in each API process. The
steps below therefore stop whole processes. A mode that runs the dispatcher
and retry worker without intake or schedulers would let a drain run with
producers off. Not built. (Built since: decision B in the table above.)

**C. A worker that dies after every send.** Stale-claim recovery does not
count an attempt, on purpose (`a900e8562`), and that is unchanged. The useful
time in E now ends the repetition instead: an incoming call is not sent again
at all, and any other push is sent again at most 29 times in its hour (one per
two-minute recovery). Whether 29 is acceptable is the question; a shorter
useful time lowers it. A safety push that the provider keeps refusing is asked
about 17 times in its hour by design.

Safety means the categories `safety` and `safe_return`, or an event of the
ladder's band `P0_SAFETY` whatever category it is filed under (`retryClassFor`
in `push.ts`, the one place that decides it). The first dispatch stores the
answer in the retry row. Urgent priority alone does not count.

**D. The cap.** Five minutes is a placeholder chosen to sit above the waits D7
exercises (120 and 180 seconds). The cap bounds one wait; the useful time in E
bounds the whole retry. An incoming call has a notice and the shortest useful
time, so a capped wait ends it instead of delaying it. A push sent through
`sendPushWithRetry` with no notice behind it has the one-hour default and no
other check, and can go out up to about ten minutes late (two capped waits).

**E. How long a push stays useful.** `PUSH_USEFUL_FOR_MS` in
`pushRetryQueue.ts` holds defaults that nobody has decided: 45 seconds for an
incoming call, which is how long it rings, counted from when its notice was
made; ten minutes for the layover warnings `layover.return.leave_now` and
`layover.return.get_help`, a provisional number nobody has decided; one hour
for everything else, counted from when the retry was queued.
Past that a retry ends as failed. Both checks run on every claim, so a
row that waited while push was switched off is checked again when push comes
back. The audience check is the same function as the first dispatch
(`noticeAudience.ts`), but a retry has only what the notice row records
(recipient, actor, a trip source); the producer's sender and trip context is
not stored with it. A push with no notice behind it has the time limit and
nothing else. Notification preferences and quiet hours are not read again on a
retry: somebody who switched a category off after the first attempt can still
get its retry. A safety push whose first dispatch asked no audience check
leaves out the account state on retry and reads blocks and trip membership
(finding above).

**F. A reply with no ticket.** The provider may or may not have taken the
message. It is not retried, because that could deliver twice. Whether the
delivery row should say `sent`, `failed` or something new is undecided; today
it says `sent` without acceptance evidence, as an unreadable reply already did.

**G. Send again when the provider may already have accepted?** A failed
provider request is one of three kinds:

| Kind | What it is | May it have been accepted? |
| --- | --- | --- |
| Refusal | 429, 503, or a connection that was never made | No |
| Gateway error | 500, 502, 504 | Possibly: the provider's front end answered, its back end may have taken the message |
| Lost reply | The request left and no reply came (a broken connection, the 20-second limit) | Possibly |

A refusal is always retried. For the other two, sending again can deliver
twice and not sending can lose the push. Decision 6 chose to retry and that is
unchanged. The choice is one named setting per class,
`RESEND_WHEN_ACCEPTANCE_UNKNOWN` in `pushRetryQueue.ts` (`safety` and `other`,
both `true`, which is what the server did before). It covers gateway errors
and lost replies alike:

- With `true`, a gateway error is retried like a refusal: for a safety push
  until its useful time ends, not three times. A lost reply is retried too,
  but a safety push is held to three lost replies, counted apart from
  refusals, because each one may be a further duplicate.
- With `false`, neither is sent again: the retry ends at once, also when the
  first dispatch was the one that got the gateway error or lost the reply.

Either way a retry that ends this way is recorded with `last_error` "outcome
unknown: the provider may have accepted this push" and
`metadata.pushOutcome: "unknown"` on the attempt, and raises the alarm for a
safety push. Its status column still says `failed`, because the queue and the
attempt table allow no other value; a status of its own needs a migration,
which this branch does not claim.

**H. A rate-limited safety push.** The provider can answer 200 and refuse
single messages with `MessageRateExceeded`. Nothing was accepted, so a retry
cannot duplicate. Today no push is retried in that case, and
`notificationRouterCredentials.test.ts` pins that with an urgent safety
notice ("does NOT delete tokens or enqueue"). The retry of only the refused
addresses is built and tested behind `RETRY_RATE_LIMITED_SAFETY_PUSH` in
`push.ts`, which is `false`. Turning it on changes that pinned expectation,
so it is the owner's and the reviewer's call.

**I. A safety alert that is no longer true.** While a retry waits, the
traveller can check in, or ALL CLEAR can be posted in the conversation. Today
the retry still goes out, after the ALL CLEAR too. One place decides it:
`END_SAFETY_RETRY_WHEN_NO_LONGER_TRUE` in `pushRetrySafety.ts`, which is
`false`. With `true` such a retry ends without sending and without an alarm;
an alert whose state cannot be read is still sent. Built and unit-tested both
ways, switched off.

**J. A safety push the provider refuses with 401, 403 or 404.** These are not
retried for any push: the same request would be refused again until somebody
repairs the credentials or the address. For a safety push the alarm above is
logged and nothing else happens. Whether somebody should be paged, or the
alert sent another way, is undecided.

**K. What the asker reads when nobody could be alerted.** Today:
"Your request for help is saved, but we could not alert your host. Please
contact them directly." (`NEED_HELP_NOBODY_ALERTED` in
`routes/circle.ts`). At that time the mobile app showed its own "Alert sent to the host"
text and did not read `hostAlerted`. On the lifetimes branch it reads the answer, and its
success text is the owner's of 2026-12-19 (table below).

**L. What `acknowledged` says when nobody could be alerted. DECIDED by the
owner on 2026-12-18 (relayed through the integration review session).** The
answer stays 200 and the presence row stays; `acknowledged` is true only when
the host's notice is stored (`hostAlert === "stored"`). It is false when the
notice could not be stored, the host could not be read, no host is on record,
and when the caller is the host. Five assertions pinned the old answer, three
of them on purpose (`circleNeedHelpAlertSilence.test.ts`, `circle.test.ts`);
they now assert false and say why.

What the installed app shows, read from its code
(`travel-buddy-standalone/src/services/circle.ts`, `CheckInActions.tsx`), the
same for a trip and for an event:

| Answer | Title | Text |
|---|---|---|
| 200, `acknowledged: true` | Alerting your host | "We're alerting your host. If you don't hear from them soon, contact them directly or open Safe Return.", and below it, as on a failure, "If you're in immediate danger, contact local emergency services." (owner, 2026-12-19, both word for word; the title is not the owner's text and awaits confirmation) |
| 200, `acknowledged: false` | Alert not sent | "The host could not be alerted. Check your connection and try again, or open Safe Return." |
| 429 | Alert not sent | "You have sent several alerts in a short time…" |
| 403 | Alert not sent | "You are not a member of this circle…" |

Still open after L, not changed here:

- The app's text for `acknowledged: false` blames the connection and asks to
  try again. For "no host on record" and for a host pressing the button
  himself, trying again cannot help. The app does not show the server's
  message, which says that the request is saved.
- The presence row (`needs_help = true`) is written before the alert, but the
  other members never read the call there: only the host is told.
- When the caller is the host, the server message still says "We're alerting
  your host". The app does not show it; the wording is wrong all the same.

**Open, not changed here (each needs one rule):**

- A host who had already blocked the member before the need-help request is
  alerted by the first dispatch, which reads no blocks, and refused by the
  retry, which does.
- A help message the sender deleted before the retry is still pushed.
- When the trip gets a new host while a retry waits, the former host gets the
  push and the new one does not.

### Changed after the hosted run and the review of `d61fe61b8`

- **A safety push whose send path throws now raises its alarm.** The line named a helper that was not imported: at run time it ended in an error, raised no alarm and wrote no failed attempt. The hosted type check found it; no test had reached that line. Repaired, with a test that fails on the old line. The local `tsc` in a sparse checkout stops at two missing workspace packages and reports nothing else, so it is not a type check. What is run locally now is a narrow check of the touched files with the test configuration; the hosted run is the real one.
- **Withheld handoff rows no longer hold back the notices behind them.** The recovery pass read the 20 oldest waiting rows. A row whose recipient no longer matches its notice is withheld and never started, so 20 of them blocked every waiting notice behind them, safety notices included, with no end. The pass now reads on past withheld rows by key (`queued_at`, `notification_id`; never by offset), hands over at most 20 notices as before, and reads at most 500 rows. Case P1 shows it on the real database with 25 withheld rows queued at one instant and 22 notices behind them; with the read limited to the first page it delivers nothing. More than 500 withheld rows would still block: the pass then logs an error that says so. That error line has no test.
- Four type errors in tests are corrected (none changed what a test asserts).
### Changed on the lifetimes branch after the review of `923fe290f`

- **Merged with the decisions branch (`d61fe61b8`).** One retry worker now holds both sets of rules: the owner's lifetimes decide how long a push is useful, and the decisions branch's checks (class in one place, checks before every retry, started claim, owed alarm) decide whether it is still wanted. The started claim of a safety push stores the notice's own time, so a claim that a dead process left ends by the same lifetime as a retry.
- **The switch `KEEP_ADDRESS_ON_INVALID_CREDENTIALS` is gone.** Decision J is the only behaviour: `InvalidCredentials` keeps the address, `DeviceNotRegistered` deletes it. The older tests that used `InvalidCredentials` to drive the cleanup were rewritten, none removed: those about wrong credentials now assert the address is kept in all three tables; mixed batches assert that only the `DeviceNotRegistered` addresses are cleared; tests about the cleanup itself (counters, log levels, partial delivery) use `DeviceNotRegistered`. Two tests were added so "several dead addresses in one call" stays covered. The reason written with a failed retry row still names both codes.
- **A server error after the host step began reads "Alert status unknown".** The need-help route writes a 5xx of its own only before it looks for the host (`server_not_configured`, `db_error`); after that it always answers 200 with a reason. The app therefore words any other 5xx as unknown, with no "Try Again". A server test pins that the app's list and the route's list are the same, so a refusal added later cannot change the wording unnoticed.
- **An alarm that a dead worker left** is written to the attempt with the same lost-alert record a living worker writes.
- **Found by the hosted type check of `d61fe61b8`:** the alarm for a safety push whose send path throws named a helper that was not imported. At run time it would have ended in an error and raised no alarm. Repaired, with a test that reaches it. The local `tsc` in a sparse checkout stops at two missing workspace packages and reports nothing else, so it is not a type check; a narrow check of the changed files with the test configuration is what was run locally, and the hosted run is the real one.

### Changed on the worker-only branch after the review of `8d950dfe9`

| Finding | What changed |
| --- | --- |
| A second signal of the same kind ended the worker in the middle of a send; one Ctrl-C through `pnpm run` delivers two | The handlers stay for the life of the process, also for SIGHUP. A second signal is written to stderr as ignored. A real process is sent the same signal twice (unit file, database case B3) |
| Exit code 0 after a signal though work was left | A signal with something still waiting, or with a backlog that cannot be read, ends with exit code 3. The last line always carries `left`. 0 is "drained" only together with `"emptied":true` |
| One push that hung, or one database answer that never came, stopped every retry | Every tick starts a retry pass, as the full server's timer does. The running passes are kept for the stop and for the "is it empty" answer. More than three running at once is logged as an error. What is left is logged from a timer of its own, also without the switch |
| It did not load the deployment environment guard, and it ran against a database behind the boundary of decision A | The guard is the entry's first import, as in `index.ts`. The entry asks once at its start and refuses, with exit code 1 and a reason, when the receipt of 4362 or 4387 is missing or cannot be read |
| A pass in flight went on claiming and sending after the stop | Both passes ask just before each claim; the retry pass asks once more just before the send and puts the row back as it was, with no attempt counted (`PushRetryQueue` and `recoverNotificationDispatches` take the question as an optional argument; the full server does not pass one) |
| Started through a symbolic link, the entry did nothing and ended with exit code 0 | Real paths are compared |
| Smaller points | The stop limit is capped at five minutes and printed at the start. "Empty" needs two reads that agree. An unreadable backlog is logged as an error. The entry installs the handler for rejected promises that `index.ts` has |
| Hosted checks | The `notification:worker` script sits at the end of the scripts block, so line 254 of `package.json` is `check:migration-ledger` again. The unit file has a written exemption from the hosted-project guard, of the kind the media tests have (it sets a loopback address for the processes it starts; the guard itself refuses to load under the unit command). The two files that read `notification_dispatch_pending` are in the unapplied-schema ledger with their gate: the service client's receipt check, and the start check |

Choices made here that nobody decided: the exit code 3; the cap of five
minutes; that receipts which cannot be read also refuse the start (the worker
then ends and whatever started it must start it again); that a retry pass is
started on every tick with no upper limit on how many run at once.

Not changed: the full server's own timer (`lib/pushRetryWorker.ts`) and its
shutdown. A full server still has no clean stop.

### Changed after the review of 2026-12-19 (repairs 1 to 8)

Base: release `d046142d6`. Branch `claude/rc-notification-repairs-r2`. No
migration is added and no existing migration is edited.

| Repair | What the review found | What is in the code now | Tests |
| --- | --- | --- | --- |
| 1. Claim first | A server killed after the notice was stored and before the started claim left no row, no claim and no alarm | Integrated by Codex in `a940f2651`: an *early* claim is stored before the notice (producers that pass `claimPush: true`: Safe Return, a conversation's help request and ALL CLEAR, the two circle routes that store a safety notice, and the internal send endpoint) and turned into the started claim just before the provider is asked. Checked here, not rewritten | Database case K2: a server killed before the provider is asked; a drain meanwhile does not report "emptied"; a second worker killed at three points while it carries the dispatch out, each finished by a third worker; a server killed between the claim and the notice |
| 2. Expiry sent to the provider | No push carried `ttl`, so a phone that came back online an hour later still rang for a call that had ended | Every push carries `ttl`: the whole seconds left of its lifetime, counted from the event, at the first dispatch and again at every retry. It is never extended. The stored retry payload does not hold it | Unit (`notificationReviewRepairs.test.ts`, `routerRegression.test.ts`, `p0SafetyCompassRouting.test.ts`); database case T1 |
| 3. Time zone | "Expected back by" was printed in the server's zone with no zone named | The traveller's stored zone (`notification_preferences.timezone`) with its short name, for example `10:30 PM GMT+7`; with no usable zone, UTC and named so (`services/safeReturn/expectedBackTime.ts`) | Unit, with the process in another zone |
| 4. ALL CLEAR and an unreadable switch | One failed read of the category's safety switch dropped an ALL CLEAR or "they are safe" for good | The Compass decision says when the switch was not read (`stateUnknown`). For a safety push the router then queues the retry (`category safety switch unreadable`) and the retry's gate puts the row back; it ends at its lifetime with the alarm. A switch that is read as on still ends it. An ordinary push is suppressed as before | Unit |
| 5. Push switch and quiet hours outside the router | About twenty call sites send through `sendPushWithRetry`, and one (stamps) straight to the client; none asked the person's push switch or quiet hours at the first send | `sendPushWithRetry` asks, for each recipient, the question its retry already asked. Declined: no send and no retry. Preferences unreadable: no send (not consent), logged. Urgent and admin pushes are exempt exactly as in the router. The stamps push asks the same question | Unit; `eventsWaitlistSeatLockRace.test.ts` (its database double gained the two preference tables) |
| 6. Bounded claim | One pass claimed every due row and handled them one after another: a backlog starved safety rows and risked the two-minute stale claim | A pass claims at most 50 rows, safety rows first and then the oldest, never more than it has room for, and handles 10 at a time. A row whose turn comes too close to the stale-claim time is given back unsent with no attempt counted | Database case Q1 (63 rows, two workers) |
| 7. Delayed receipts | The provider's receipts were never read, so a push it accepted and no device got stayed "sent" | `lib/pushReceipts.ts`, run by the retry worker at most once a minute for each process: attempts 15 minutes to 24 hours old with stored ticket ids are asked about in one request. All ok: marked read. No device reached: the attempt becomes `failed`; for a safety notice with the lost-alert record and one alarm, however many workers read at once. A receipt that never comes is given up after an hour and never counted as a failure. Wrong project credentials page | Unit; database case RC1 |
| 8. Smaller faults | See below | See below | Unit; database cases L1 and B2 |

Repair 8 in detail:

- **A notice written late.** The re-drive of a help request or ALL CLEAR
  stores the notice minutes after the message. Its lifetime now counts from the
  message (`metadata.originalEventAt`), so a help request is not sent 44 minutes
  after it was made. This applies decision E as written, to SOS and ALL CLEAR
  alike; whether a late SOS should instead get 45 minutes is the owner's.
- **Buddy safety alert.** Its retry is ended when the safety event was read and
  is no longer `open`. Unreadable or not found: it is sent.
- **Owed alarms and a drain.** A failed row that still owes its alarm counts as
  waiting: the drain does not report "emptied", and a signal meanwhile ends
  with exit code 3. The report's `left` gained `alarmsOwed`.
- **Attempts left pending.** A push attempt left `pending` beside a queue row
  that ended is given that row's status by a later pass, marked
  `finishedLater` (the ticket evidence died with the worker and is not made up).
- **`NOTIFICATION_WORKER_EXIT_WHEN_EMPTY`.** `true` and `false` in any case;
  any other value refuses the start with exit code 1
  (`worker_drain_setting_unreadable`). Before, `TRUE` or `1` silently meant "run
  for ever".
- **"Passes are not ending".** The limit is six running passes, not three: a
  provider request may take 20 seconds and a pass starts every 5.
- **Address filter.** A number followed by an ordinary word and a road word no
  longer removes text such as "3 days on the coast"; it needs a street word at
  the end of at most six name words.
- **Clocks.** A stored notice whose database time differs from the server's by
  more than five seconds is logged as a warning, at most once a minute. Lifetimes
  compare the two clocks; 46 seconds apart refused every incoming call.
- **Migration order.** 4400 must be run again after 4387 whenever 4387 is
  replayed: 4387 recreates the queue's status check without
  `accepted_unconfirmed`.

Limits that remain after these repairs:

- A push that has no notice behind it stores no ticket id, so its receipts are
  not read.
- A receipt that reports `DeviceNotRegistered` cannot clear the address: ticket
  ids are stored without the address they were for. Nothing is sent again on a
  receipt.
- The receipt and owed-alarm reads have no index of their own. None was added
  because that needs a migration number.
- A server killed between the early claim and the notice leaves nothing: the
  claim is removed once the alert's lifetime is over (see N4 below), and only
  the producer's caller, which got no answer, can know (K2, step 3).
- A second worker killed between the provider's acceptance and the record sends
  a safety alert a second time (K2, step 2c; decision G accepts it).
- `ttl` is advice to the provider. Whether a phone drops an expired push is a
  device check.

Still the owner's, not chosen here: high provider priority for safety pushes;
whether ALL CLEAR and "they are safe" pass quiet hours; where a page goes; an
SMS fallback; whether a payment message passes a switched-off push; 30 or 45
minutes for a late SOS; how long finished queue rows are kept; whether a retry
that meets quiet hours is ended or held.

Existing tests changed in this round, and why: `routerRegression.test.ts` and
`p0SafetyCompassRouting.test.ts` leave `ttl` out of their comparison with the
older routing and check it on its own; `pushRetryQueue.test.ts` expects `ttl`
among the keys sent, and its double's "failed queue reads" no longer fail the
pass's own read of due rows; `notificationWorkerOnly.test.ts` and database
case B2 expect `alarmsOwed` in `left`; the suite's sink answers the
receipts endpoint, and a test process without a stand-in never asks the
provider for receipts.

### Changed after the review of 2026-12-22 (N1 to N7, claim first)

Base: release `907bc8da0`. Branch `claude/rc-notification-repairs-r3`. No
migration. All of it is in how a worker treats an early claim it finds
(`PushRetryQueue.resumeEarlyClaim`) and in the write that renews the claim.

| # | What the review found | What changed | Tests |
| --- | --- | --- | --- |
| N1 (high) | Two early claims for one notice each gave way to the other. Both were removed, nothing was sent and no alarm was raised. One stopped server is enough: a lost reply to the first claim, `/send` together with the recovery pass, or the Need Help route's read-back each leave two | A claim gives way only to a row that is not an early claim (a retry or a started claim), or to the one early claim with the lowest id. Exactly one of two carries the alert out | Database case K3, steps 1 to 3. Step 1 loses the alert on the unrepaired code |
| N2 (medium) | The record written when a push is postponed (a failed read) was taken for an outcome. If the retry was then not stored, the last claim was thrown away | Only a final record ends the claim. `pending`, "…; queued for retry" and `push_tokens_unreadable` are interim (`pushAttemptIsInterim`). The delivery then has a record of its own beside the interim one | K3, step 4 (retry refused; server killed); unit |
| N3 (medium) | One lost reply to the renewal left a healthy server waiting two minutes for the worker | The renewal is made up to three times. It changes the row only while this dispatch holds it, so repeating it is safe | K3, step 5; `notificationRouterCredentials.test.ts` now expects three writes when none is answered |
| N4 (low) | A notice stored more than two minutes after its claim was never pushed: the worker had deleted the claim, and the server took "claim gone" for "a worker has it" | A claim whose notice is not there waits in the queue, with no attempt counted, and is looked at every two minutes until the alert's lifetime is over; then it is removed. The server's "a worker has it" is now true | K3, step 7; K2, step 3 |
| N5 (low) | The lifetime was checked before the outcome, so a delivered alert whose spare claim was found late was recorded as lost | The outcome is asked first | K3, step 6 |
| N6 (low) | The reconciliation report (4387, 4400) cannot see early claims | A separate, read-only queue report covers claims before their notification exists and after the notice is stored | Database case K2 |
| N7 (low) | No test covered two claims | K3 | |

What this costs, and what stays open:

- A claim whose notice was never stored now holds a drain open until the
  alert's lifetime ends (15 or 30 minutes), not two minutes.
- After N2 a postponed alert can have two attempt rows: the interim one as it
  was written, and the delivery.
- The Need Help read-back still stores a second claim instead of carrying the
  first; with N1 repaired the spare one is removed without a send.
- Steps 2 to 7 of K3 follow the reviewer's reproductions; only step 1 was run
  against the unrepaired code here.

### Changed after the review of that repair (R1 to R6)

Base: release `1807b8000`. Branch `claude/rc-notification-repairs-r4`. No
migration.

| # | What the review found | What changed | Tests |
| --- | --- | --- | --- |
| R1 (high) | A postponed alert whose retry was not stored: once a worker had turned the claim into the started claim and died, the next worker took the interim record for a result. No push, no loss recorded | The started-claim check uses the same rule as the early claim: an interim record is not an outcome | Database case K4, step 1 (two ways). It loses the alert on the unrepaired code |
| R2 (medium) | After an outage an old claim and a live recovery dispatch both sent | A claim also gives way to an early claim at or below the stale-claim age, which is still its own dispatch's | K4, step 2. The round with the lower id proves it; the round with the higher id also sends once on the unrepaired code and shows only that the old claim is kept |
| R3 (medium) | A claim deleted for a live one whose dispatch then stopped without a push: nothing sent, no alarm | Giving way to another early claim no longer removes the claim. It waits and is looked at again every two minutes, and is removed once an outcome is recorded | K4, step 3 |
| R4 (low) | With the push switch unreadable, a delivered alert's spare claim was recorded as lost, with an alarm | That pass asks for a recorded outcome first and removes the spare claim | K4, step 4 |
| R5 (low) | A spare claim could repeat an alert a retry had delivered, when the retry's worker died before updating the attempt | Another queue row of the notice that the provider accepted counts as an outcome: `sent`, `accepted_unconfirmed`, or `failed` with a text that starts "accepted_unconfirmed:". A plain `failed` row does not: it proves neither a delivery nor an alarm | K4, steps 5 and 6 |
| R6 (test) | K3 step 3 stopped the server before reading its answer | The server is held, the answer read, then the process stopped | K3 |

Two early claims that are both older than the stale-claim time still settle by
the lowest id, so two workers cannot keep giving way to each other (K3, step 1).
Only step 1 of K4 was run against the unrepaired code.

### Changed after the review of the follow-up (A1, B1 to B3)

| # | What the review found | What changed | Tests |
| --- | --- | --- | --- |
| A1 | Repeated recovery faults kept adding claims, so an expired alert could wait forever for a lower random ID. | After expiry plus the grace period, the oldest early claim reports the loss. Its ID breaks ties. A started dispatch or retry keeps priority. | K4 and K5 |
| B1 (low) | With the push switch unreadable, a spare claim was removed quietly for any recorded outcome, also one that proved nothing | Quietly only when the record shows the push was accepted, a loss already reported, or a decision not to send. Otherwise the alarm, as before the repair | K4, step 8 |
| B2 (low, older) | The router recorded a lost alert first and raised the alarm afterwards, in four places. A process that died in between left a loss record that ended every claim, and no alarm | The alarm comes first; the claim is removed last. A recorded loss now proves that its alarm was raised | By reading; no test stops a process between the two statements |
| B3 (low) | An accepted push stored as `failed` (no migration 4400, or rolled back past it) was not recognised | See R5 above; the pass that finishes left attempts uses the same test | K4, step 6 |

### Follow-up on failed notification reads

The rehearsal combines the changes from `03df4b3de` with the release's paginated history checks.

| Finding | Recovery behavior | Coverage |
| --- | --- | --- |
| B4 | If no device received a push and its class is unreadable, leave it for the next receipt pass. | K5 |
| B10 | Retry a safety push after unreadable preferences. Check preferences again before sending. | K5 |
| A3 | Record a refusal at dispatch so a leftover claim cannot send behind it. | K5 |
| A4 and C1 | Filter claims by recipient and notice before limiting results. Keep reading past failed attempts to find earlier acceptance. | K4 |
| A6 | When the push switch cannot be read, a delivered alert settles a spare started claim. | K4 |
| B8 | Read the alarm mark after a lost write reply, including a thrown connection error. If the result stays uncertain, an alarm may repeat. | Push retry queue tests |

Two risks remain. Recovery can begin after the worker checked other claims and send a second alert (A2). Persistent failures before dispatch can leave many claims for one notice (A5).

During integration of `f141dcdfa` onto `8e6833bcd`, K4 step 2 gained 101
older claims with higher IDs. The database filters out those claims before
limiting results. The live dispatch retains priority at exactly two minutes
because recovery only takes claims older than two minutes.

K4 also checks legacy acceptance after 201 failed queue entries.

### After the independent tests of 2026-12-22 (N1, N2)

| # | What the tests found | What changed | Tests |
| --- | --- | --- | --- |
| N1 | The later pass that reports an owed alarm took the mark off first. A process that stopped before the alarm left no mark and no alarm | The pass takes the row for itself for two minutes (`alarmTakenAt`; the mark stays), raises the alarm, then takes the mark off. A pass that dies in between leaves the mark, and another pass reports it after two minutes | Database case K6, step 1 |
| N2 | The receipt reader stored the loss of a safety push and then stopped, or lost the reply: the dead device was never reported | The loss is stored with an owed mark in the same write. The pass raises the alarm and takes the mark off; every receipt pass first reports marks older than two minutes, in the same take, alarm, clear order | K6, step 2 (process killed; reply lost) |

Two gaps of the receipt mark, found when the cases were repeated:

- R6-A: with the push switch off or unreadable the queue's pass never reached
  the receipt reader, so an owed receipt alarm was not raised. The pass now
  reports owed receipt alarms beside the queue's own, before it looks at the
  switch, at most once a minute for each process. It asks the provider
  nothing. New receipts are still read only with the switch on.
- R6-B: a drain counted owed alarms only in the queue. `alarmsOwed` now also
  counts failed push attempts that carry the mark, so a drain is not "emptied"
  while one waits (K6, third round; unit).
- The pass that finishes attempts a dead worker left pending skips a row that
  still owes its alarm: the pass that reports it writes the attempt, with the
  loss record.

Two passes at once still raise one alarm. If the mark cannot be taken off
after the alarm, the alarm is raised again after two minutes, and so on until
it can: repeated, never lost.

#### Claims that pile up, and two pushes in one order (N3, N4)

- N3: while no dispatch could start (the start call refused, or the audience
  or text check unreadable), every recovery pass left one more claim for each
  waiting alert: 1,210 after ten minutes with ten waiting, and they were read
  before newer alerts. Two changes. A dispatch that could not start, for
  certain, removes the claim it made when the notice already has another. A
  start call with no answer at all is not "for certain" and keeps its claim.
  And a worker that finds a claim giving way to another early claim removes
  it when a lower one has already been put back by a worker (payload mark
  `waited`); otherwise it puts it back with that mark. So one claim waits for
  each alert, and it still ends the alert with its alarm if it grows too old.
- N4: a worker read the other claims, found none, and then a recovery
  dispatch started the handoff. The worker took the started handoff for a
  dead dispatch's and sent as well. A handoff started less than two minutes
  ago is now left alone: the claim is put back and looked at again.
- An owed alarm also corrects a delivery record the first dispatch stored as
  failed or suppressed with an interim text ("…; queued for retry"), not only
  a pending one. A failed write is logged; a record that changed meanwhile is
  left as it is and not logged.
- Review of 40bc4882e, N7: "the start was refused" counts as "not started"
  only when no call of that dispatch went unanswered, and not for errors of
  the connection or a server going down (class 08, 40003, 57P01 to 57P03,
  PGRST000 to PGRST009). A first call with no reply followed by a refusal is
  unconfirmed, and the claim stays.
- N8, N10, N11 (review of 010a4601c), one rule: a dispatch that sent nothing
  ends its claim only if the notice has a recorded push outcome or another
  live row in the queue. Otherwise the claim stays and a worker looks at it.
  This covers a worker refused at the start because the stalled dispatch woke
  up, a worker told to stop before its start call, and a dispatch refused by
  a recovery pass that held no claim and then died. If the check cannot be
  read, the claim stays.
- A dispatch that finds its claim "lost" leaves the push to a worker only
  while the claim's row still exists, or somebody else answers for the push.
  With the row gone and nobody else, it sends under a new claim.
- Review of 7d0ab60e4, N15 and N9: among early claims only one with a lower
  id counts as "another claim". Two holders that were both refused used to
  count each other, and both removed their claim. The lowest never gives way
  to another early claim, so one always stays; a row that is not an early
  claim, or an outcome, counts as before.
- N17: a dispatch whose claim is "lost" leaves the push alone whenever the
  claim's row still exists, also when a worker has ended it (a check-in, a
  dismissal, its age) and the attempt is not stored yet.
- N16, N21, N23, N24 (review of 945d9a31f): a dispatch that knows the push
  must not go out (the recipient may no longer get it, or the privacy guard
  blocked it) RECORDS that first, as a suppressed push attempt, and calls the
  start (which removes the handoff) only once the record is known to be
  stored. The record is what stops every other claim of the notice; the
  handoff carries the context the refusal was made with, so it must outlive
  an unstored record. Not stored: nothing is started and the next pass
  refuses again. A refusal that is already recorded is not written twice.
  The claim is removed by the usual rule, which finds the record. The same
  holds when a worker refuses while it carries out a started handoff: claim
  and handoff end only if the refusal is stored.
- N17, rest, and N18: a dispatch about to send under a NEW claim, because its
  own row vanished and nobody else answers, first reads whether the notice
  is gone, dismissed or expired and whether its alert still stands (a
  check-in, an all clear). If not, it sends nothing.
- Hosted evidence, 2026-12-22. Run 51141244810 (c6862eb3f): database cases
  K5, K7 and K8.1 to K8.9 pass. Run 51152858063 (check-only branch
  `claude/rc-notification-k8-old-source-check`, the source of 77ef62280 with
  these test files; never merged): K8.1 to K8.6 and K8.9 fail there for the
  faults they name. K8.7 and the three K8.8 cases have NO failing run on
  that source: they guard the send under a new claim after a lost claim,
  which exists only from 7d0ab60e4 on. There K8.7 passes and K8.8 ends with
  "never reached notice-state".
- N29: when that send is stopped because the alert no longer stands, the
  reason is recorded as a suppressed push attempt. For an erased notice the
  record cannot be stored and only the log line remains.
- Follow-ups to the review of ec99d466e (branch
  `claude/rc-notification-followups-r7`, not part of the approved c6862eb3f):
  - N17 rest: the dispatch that is about to send under a new claim asks the
    worker's stop rule (audience, left or muted conversation, the alert
    itself), through one shared function. N38: as at the worker, the
    recipient's account state is part of it only where the first dispatch
    asked it; a Safe Return alert to a restricted contact is still sent.
  - N28: when that dispatch cannot read what became of its lost claim or of
    the notice, it stores a fresh early claim before it gives up, so that a
    worker looks again.
  - N30: a worker that carries out a started handoff asks the audience
    again with the handoff's context. LIMIT, left as it is: a worker's own
    check has no context, so a restricted account or a block of a sender who
    is not the actor is asked only by a dispatch, not by a worker that takes
    over a push whose handoff is already removed.
  - N31: the privacy guard marks a block that comes from a failed read of
    the trip membership as `unreadable`, as for the Ghost Mode setting.
  - N32: a refusal whose insert got no answer is read once more before it
    counts as not stored.
  - N33: a decision not to push (switch off, attention, preferences) made
    under a claim must leave its record; if it cannot, the claim is kept for
    a worker. N39, N40: an insert with no answer is read back, and one that
    is not there is made once more. LIMIT: if the record still cannot be
    stored while the push switch is off, no worker looks at the kept claim
    (the queue is not processed with the switch off): a drain does not end,
    and after the alert's lifetime a loss alarm follows for a push that was
    decided against. NOT covered: "no push tokens" and "too old", which carry the
    loss record's metadata.
  - N28, a second push: the fresh claim is an early claim. A worker that
    takes it reads the notice's other claims and its recorded outcome
    first (pushRetryQueue.ts, the early-claim branch of the worker): a
    started claim or a recorded outcome removes it (`OTHER_DISPATCH_HAS_IT`),
    another early claim makes it wait or removes it as spare (the K7 rule,
    `SPARE_CLAIM`); it sends only when nothing else holds the push. Read,
    not run on a database. LIMIT, accepted: there is no second push only
    if the first one left a record. If a worker's push was accepted, the
    insert of its attempt failed and its row is deleted, the fresh claim
    sends again.
  - RH7, attempt text: the final write of a delivery attempt is repeated
    once when it fails. LIMIT: when it fails twice, or when the final write
    of the queue row is not confirmed, the attempt keeps its interim text
    ("...; queued for retry") although the row is final; only the pass for
    owed alarms corrects it. The outcome readers go by the queue row, so
    this affects the history shown, not a later send. The insert for a
    first dispatch that died and wrote no attempt is NOT repeated.
  - RH7, drain count, STILL OPEN and not mine to close: `notificationBacklog`
    counts failed rows of `push_retry_queue` by `payload->>alarmOwed` and
    failed push rows of `notification_delivery_attempts` by
    `metadata->>alarmOwed`. No index covers either (the queue's partial
    indexes cover queued and processing only), so both read every failed
    row. A count that times out makes the backlog unreadable, and the loop
    then never reports empty: a drain cannot end. It needs two partial
    indexes, which is a migration and so Codex's to number.
  - A hosted run of K2 to K8.9 on this branch can show no regression. It
    does NOT prove N28 to N33 or RH7: no database case reaches them; their
    evidence is the unit tests named here.
  - Tests through `route()` with one stand-in
    (`notificationDispatchRefusal.test.ts`): N17 rest (left conversation,
    audience), N28, N29, N33 at its four sites. "Muted" applies to ordinary
    conversation notices only and is not reached by a safety push.
- D33-10 (47-item check): the offer push reads the holder's waitlist row
  just before it is sent. No push when the offer is gone, has run out, is
  not the one the caller made (another expiry time), or cannot be read; the
  in-app notice and the event screen still tell them. A change after that
  read and before the provider answers is not seen.
- D33-11 (47-item check): both sweeper paths write the in-app notice of
  every person they promoted before the first offer push. A push can hang
  for many seconds; a restart during the pushes now loses pushes only. The
  routes promote one person at a time and are unchanged.
- RELEASE CONDITION (N15): a server with an older claim rule can still delete
  the claim that a server with this rule gave way to. Older API servers and
  workers must be stopped before a server with this rule dispatches (see
  the drain procedure above).
- N20: the privacy guard still blocks when the sender's Ghost Mode setting
  cannot be read, and now says so (`unreadable`). The stored-notice dispatch
  and the worker's carried-out dispatch treat that as "not started", not as
  a refusal: nothing is written on the claim, the handoff stays, and a later
  pass tries again. Nothing is sent while the setting is unknown. The first
  send in NotificationService still suppresses, as before.
- N34, found while writing the database case for a worker's refusal:
  the privacy guard looked for `location_preferences.location_mode =
  'ghost'`, a value the column's check constraint does not allow. DECIDED by
  the owner on 2026-12-22 and repaired, see "Owner decisions of 2026-12-22".
- The start call cannot keep answering "no" for a handoff that stays: when it
  refuses because of an attempt, a dismissal or an expiry it deletes the
  handoff in the same call (migration 4362), so the next look finds none.
- N4, rest: with no handoff row left, the worker looks once more, just before
  it sends, for an outcome or a live row that is not an early claim (a
  dispatch that ended in a queued retry).
- N14: an early claim that is too old is first checked for a deliberate end
  (dismissed, no longer true); only otherwise does it end with its alarm.
- Limit (N13): if the record of an accepted push could not be stored, a
  later look can send a second push. Twice is the accepted side for safety.

Limits: claims left by starts whose answer never came still add up, one for
each such pass, until a worker looks at them (then all but one or two go).
With N4 a dead dispatch's started handoff is resumed up to two minutes later
than before.

#### Waitlist offer pushes (47-item check, D33-2 to D33-8)

- D33-2: the offer push ("A spot opened up!") and the withdrawal push used
  only the profile's copy of the push address: the last phone to register,
  and nothing once that phone was removed. Both now go to every device row of
  the holder plus that copy. `pushOfferWithdrawals` returns the number of
  messages, so two for a holder with two phones.
- D33-4: the sweeper made offers with an in-app notice and no push. The push
  is now one function (`lib/eventOfferPush.ts`), called by the routes and by
  both sweeper paths after the claim.
- D33-5: the offer push now carries its category, so the holder's "plans"
  mute, push switch and quiet hours are honoured, as for the withdrawal push.
- D33-6: an address is pushed only while it is registered to the holder and
  to nobody else. If that cannot be read, no offer push is sent (logged); the
  in-app notice stands.
- Unreadable device registry: the offer push sends nothing (its owner check
  reads the same table); the withdrawal push sends nothing either, and its
  claim is spent (D33-7, unchanged). With profiles unreadable the offer push
  is normally not sent either: its owner check reads profiles and the device
  registry together.
- D33-9: the offer push is not sent, and its retry ends, unless the event is
  open, full or on waitlist and has not started. The route and sweeper check
  this before promoting anyone, so a closed event gets no new offer or in-app
  notice. Acceptance also checks the start time. These checks use the application
  clock. The start check under the database lock is a proposal in
  `eventWaitlistStartProposal.sql`. The D33-9 case in `eventWaitlistSeatLock.db.test.ts`
  rolls it back at the end of the transaction. The deployed guard still permits
  the start time to pass between the application read and the write.
- D33-3, D33-8: a retry of the offer push ends unless the event is open, full
  or on waitlist and the recipient's offer still runs. An unreadable row
  keeps the retry queued. Limit: an offer that was withdrawn and made again
  lets the first offer's retry through (same text, a true offer).

### Owner decisions of 2026-12-22 (N34, D38-1, two notices, check-only branch)

The owner's words:

- N34: "Use the existing supported privacy and blocking rules to hide a
  sender. Do not introduce or rely on `ghost`."
- D38-1: "The server must stop sending notifications to ended sessions. Also
  implement client-side push deregistration on sign-out as a secondary
  safeguard."
- Timeout and co-host notices: "Yes, add both to your assignment, including
  regression tests."
- Check-only branch: "Keep it for verification and review. Remove it once
  validation is complete and its findings are recorded."

Branch `claude/rc-notification-owner-decisions-r8`, on top of `3f7146819`.
No database has run any of it.

**N34.** The guard's sender rule now uses the supported rule,
`lib/invisibleMode.ts`: a sender is hidden when location is off, sharing is
paused, or discovery is set to nobody. An unreadable read still blocks and
says so (`unreadable`), as before. No row is the product default, which
shares. Blocks between the people were already enforced by the audience
check (`noticeAudience.ts`) on the first send, on a stored dispatch and on a
retry; nothing was added there.

- It applies to notices of category `location` that name a sender.
- OPEN, not decided: Safe Return notices (`safe_return`) are left as they
  were. Only an unreadable read holds them. Applying the rule to them would
  hold back a missed check-in alert about a person who has location off,
  which removes a safety exemption (decision E keeps those). Whether a hidden
  sender's Safe Return alert should be held is the owner's.
- The block reason stays `ghost_mode` and the level `ghost_hidden`: both are
  stored and compared elsewhere; only the rule behind them changed.
- Tests: `notificationDispatchRefusal.test.ts` (N34, and the N23 and N32
  cases now use the stored value `off` on a location notice),
  `notifications.test.ts`.
- No condition in the server source compares with or answers a `ghost`
  value any more (the only remaining uses of the word are the stored reason
  names above, a log line a test pins, and the trip crew's own Ghost Mode
  column `ghost_mode_enabled`, which is a different, stored setting).
  Blocks are tested in both directions through the audience check.

**D38-1, server.** `lib/pushSessionGate.ts`. A registration writes the Auth
session that makes it, in the same upsert as the address. Before addresses
are used, the database is asked which of those sessions have ended; their
addresses are left out for that account. Nothing is removed: the next
registration from that phone renews the row (reviewer's condition 2).

- Where it is asked: the shared send function `sendPushWithRetry` (every
  sender that reads only the profile's copy of an address passes it), the
  router's first send, a queued retry directly before it sends
  (`registeredDestinations`, so a retry queued before sign-out is covered and
  a safety retry too), the stamp milestone push that calls the provider
  itself (`StampAwardEngine.ts`), and the Need Help reach estimate. The match
  is account AND address.
- A session listed in the account's `revoked_device_sessions` counts as
  ended; the function in the draft reads that.
- The server needs two columns on
  `notification_devices` and one function that reads `auth.sessions`. Draft
  reconciled as [provisional 4414](../../../artifacts/api-server/src/migrations/4414_push_ended_sessions.sql)
  in rehearsal only. The database suite uses synthetic Auth rows. Verify actual
  session removal, expiry, inactivity timeout and single-session behaviour in
  an isolated project before rollout. The server keeps the existing delivery
  policy without the migration or for registrations without session evidence.
- Mixed versions: a server from before this change renews `last_used_at` and
  leaves the session columns. The session id is therefore only believed while
  `auth_session_at` equals `last_used_at`. Rows without a session are kept.
  So during a cutover or after a rollback no live phone is dropped, and a
  phone registered only by old servers is not protected.
- Unknown is not ended (reviewer's condition 3): no session, no column, no
  function or a failed read all send as today, and a failed read is logged.
- When every address of a safety alert is left out, the existing paths for
  "no destination" apply (the router's no-address record, the retry's end
  without a destination). No new alarm was added.
- Rollback: drop the function, then the columns; the code keeps working.
  Account deletion already removes the rows by user. The data-export register
  needs a line for the two columns (not written here).
- Cost: one more read per address lookup, and one function call when a
  registration names a session.
- Tests: `pushSessionGate.test.ts` (14), three through `route()` in
  `notificationDispatchRefusal.test.ts`. The database case S1 is not written:
  it needs the migration in the chain and `auth.sessions` in the stub.

**D38-1, app.** `travel-buddy-standalone/src/services/pushTokenService.ts`,
`src/hooks/usePushToken.ts`. The registration (device id and removal key) is
kept in the phone's secure store. Sign-out falls back to it when nothing is
in memory (the fault's case 2). A removal that failed or timed out at
sign-out is marked pending and finished while nobody is signed in, at start
and when the app returns to the front, through `POST
/api/devices/:id/unregister` with the removal key and no session (case 1).
Nothing is sent with the outgoing account's credentials after sign-out.

- The key is not stored on the server: an HMAC over the row's id, owner and
  `last_used_at`, under a secret derived from the service role key
  (`lib/pushDeviceRemoval.ts`). A registration renewed by a later sign-in has
  a new key, so a leftover removal cannot remove it. It can remove that one
  registration and nothing else.
- The route is public and has no session. It is behind the public rate limit
  of `app.ts` like every route.
- A server that gives no key (older) leaves the app as before: one try at
  sign-out, nothing later.
- Reviewer's point: once the server leaves out a phone whose session ended,
  a phone that signs in again and whose new registration does not get through
  would stay silent, help alerts included. The hook therefore tries the
  registration again (15 s, 1 min, then every 5 min, and on return to the
  front) until the server confirms it. A build from before this change tries
  once per sign-in or start, as before; with the server check installed that
  build can stay silent until its next start. LIMIT, for the rollout: install
  the migration only when the app version with the retry is the minimum.
- Tests: `pushDeviceRemoval.test.ts` (10),
  `pushTokenService.signOutUnregister.test.ts` (9 new). The hook's own effect
  is not tested; no phone has run it.

### Review of the owner-decision branch (N44 to N60, 2026-12-23)

The independent review of the first four commits found ten points to close.
What was done, by point:

| Point | State | What changed |
|---|---|---|
| N44 | closed | The app kept its registration under a name with a colon, which the phone's secure store refuses, so nothing was kept. The name is now `portava.push_registration_v1`; a failed write is logged once, without the value |
| N45 | OWNER | Ordinary sign-out ends every session of the account (`services/auth.ts`). With the server check, signing out on one phone silences the person's other phones. Not changed here: it changes behaviour and is with the owner |
| N46 | closed | The app registers again when the session is replaced while the person stays signed in. The server no longer deletes anything. A mounted-hook test covers the failed registration and the retry |
| N47 | closed | A safety push whose only addresses belong to ended sessions is queued with the reason `push_address_session_ended` and waits for an address, instead of being recorded as lost |
| N48 | closed | The server check no longer clears or deletes anything, so there is no partial removal |
| N49 | closed | The check is in the shared send function and before the stamp push |
| N50 | closed | The N34 rule applies to presence notices only (`location.nearby_traveler`). A Safe Return live share reaches the chosen contact whatever the sharer's settings. An unreadable setting still holds every location notice that names a sender, as before |
| N51 | decided | A location sent in a chat by a hidden sender, and a live share to chosen people, are sent. Owner, 2026-12-22: "Yes to both" (relayed by the reviewer). Only `location.nearby_traveler` is held; the presence list is final |
| N52 | closed | The app keeps who a registration belongs to, and a list of removals still to finish. One account's session never asks for another account's registration; a pending removal is finished with its own key, also while somebody else is signed in |
| N53 | closed | A registration answer that arrives during or after sign-out is removed with its key and is not kept as the current one |
| N54 | closed, untested on the screens | The two other sign-outs (account access, password recovery) make the same removal step. Tested at the service; the two screens have no test of their own for it |
| N55 | closed | A registration renewed while a keyed removal runs keeps its row and gets its copies back; the answer is "refused" |
| N56 | no longer applies | The server check removes nothing, so two notices at once judge the same rows |
| N57 | closed by the draft | The draft function counts a revoked device session as ended, so an unlinked phone revoked from another device is left out once the migration is installed |
| N58 | closed | The test stand-in returns only the selected columns; a select without `sharing_paused` turns two tests red. The older stand-in in `notifications.test.ts` was left as it is (shared) |
| N59 | closed | The keyed removal route has its own limit of 20 a minute per caller address, counted in each server process. The app keeps the removal pending on "too many requests" |
| N60 | open | Whether sessions ended by an inactivity limit, a maximum length or "one session per user" are visible to the draft function is not known. Record the project's three Auth settings before the draft is numbered |

A second reading added four points, all closed:

| Point | What changed |
|---|---|
| N61 | A sign-out on the account-access or password-recovery path removes the registration first. If the sign-out itself then fails, the person stays signed in: the screen now asks for the registration again and the mounted hook makes it. Tested on the screen and in the hook, with the removal succeeding and failing |
| N62 | The record of a help alert deferred for ended sign-ins now carries "; queued for retry", so a dispatch that dies before its queue row does not leave a record that counts as final. A joined test (since `0f7465084`) kills the dispatch between its record and its queue row and carries the same claim out after a new registration: sent once. The worker's own loop is not run in it; its rule is tested apart |
| N63 | A sign-out that does not say who is leaving reads the account from the session's token (bounded to half a second) |
| N64 | The sign-out counter is read before the token is fetched |
| N66 | The password-recovery sign-out asks for the registration again whenever no sign-out follows its removal step: also when the sign-out throws, and when another account took the session during the removal |
| N68 | Tests only. `sendPushNotification` throws in a test run that set no provider stand-in, instead of falling back to the real network |

**Incident, 2026-12-23, excluded from evidence.** While the joined N62 test was being written, one probe run outside the sandbox made one real request to the push provider: a message to the made-up address `ExponentPushToken[signed-out-phone]`, with no user data and no credential. Cause: the helper `routed()` in `notificationDispatchRefusal.test.ts` takes the stand-in away when it returns, and the probe sent again without setting one. N68 closes that way out.

Two more things changed with these:

- The removal key is now derived from the server's session secret
  (`SESSION_SECRET`, required at start), not from the database service key,
  so the file names no database credential. Changing that secret makes
  outstanding keys useless; the app gives such a removal up and the server
  check still applies.
- Because the check now sits in the shared send function, the three missing
  database names are also reported by the flag prerequisite check
  (`check:flag-schema-prerequisites`), under `push_notifications_enabled`.
  That makes three checks red on this branch until the draft has a number:
  the schema reference check, the production column scan and the flag
  prerequisite check. All three name only `auth_sessions_ended`,
  `notification_devices.auth_session_id` and `auth_session_at`.

Rollout order asked for by the review: the app build with N44 to N46 as the
minimum version, then the server, then the migration.

Found on the way, outside this assignment: every name in `SECURE_KEYS`
(`travel-buddy-standalone/src/lib/secureStore.ts`) still has a colon, the
form the secure store refuses. `nativeSessionStore.ts` already treats such
names as the old form. Whether anything still writes under them was not
checked here.

### The two Roam notices (unnumbered draft, branch `claude/rc-roam-notices-draft`)

Owner, 2026-12-22: "Timeout and co-host notices: Yes, add both to your
assignment, including regression tests." Owner, 2026-12-23: the person who sent
the request is told why it stopped and the other members are told that it
stopped; there is no older app to allow for; no text may promise that a person
will follow up; the line about a "released" place was wrong.

What they are. Roam activity notices are rows in `roam_activity_deliveries`,
shown in the app's Roam activity list. They are not pushes: no push is sent for
any Roam activity topic today, and none is added here.

| Topic | Who | Label | Line under it |
|---|---|---|---|
| `hosts_changed` | every member of an admitted group that must confirm again | Hosts changed: confirm again | The hosts of this outing changed. Everyone in your group must confirm again. The outing allows a limited time for this; after it your group is no longer on the outing. |
| `request_expired` | the sender | Request not sent | Your request to join was not sent in time, so nothing was requested or charged. Send it again from your trip. |
| `request_revoked` | the sender, only where the reason is stored | Request stopped | The hosts or your trip's coordinator changed before your request was sent, so nothing was requested or charged. Everyone in your group needs to approve again. |
| `request_review` | the sender | Request needs a check | Your request to join stopped part-way and we could not confirm how it ended. Do not send it again yet. Check the outing and your payment in your trip; if something is wrong, contact support. |
| `request_unfinished` | the sender, where no reason is stored | Request not completed | Your request to join was not completed. Open the outing to see where it stands before you send it again. |
| `group_request_stopped` | the other members, for every reason | Group request stopped | Your group's request to join this outing was stopped. Open the outing to see whether you need to approve again. |

Files: `roam-notices-draft.sql` (this folder; installs on top of Codex's
rehearsal fixtures and edits no migration and no fixture),
`src/test/db/roamStopAndHostNotices.db.test.ts` (nine cases),
`travel-buddy-standalone/app/roam/activity.tsx` and
`src/features/roam/__tests__/roamActivityNotices.component.test.tsx`.

When a notice ends (review N69, N72, N73): a stop notice is shown while the
outing is on, the link is not retired, the request has no party and no other
request of the link waits or was sent; the hosts notice is shown while the
group still has to confirm that change. Nothing else keeps either alive.

What a missed time to confirm does (read in 4233 and 4391, not run): the group's
state counts as expired, it stops counting towards the outing's places, and
nothing has to run for that. Hence "no longer on the outing".

Open, and said plainly:

- GitHub run 51223212671 passed the first nine cases. Run 51241690636
  passed those and two withdrawal hold cases. The paired case failed in setup.
- The N79 rehearsal now installs Buddy, Roam and paired expiry before notices
  on one disposable clone. It rejects a missing stopped_for column, verifies
  all three enabled triggers and exercises the paired path without reinstalling
  the draft. The revised cases still need a GitHub run. Keep that order when
  numbering the migrations.
- N71 now records the standalone stop reason in the same update that ends
  the job. A coordinator removal before claim requires fresh approvals even
  after the deadline. A worker refusal without an established reason stays
  neutral. Paired revocations tell the sender to renew approvals only when
  the stop also resets Roam consent. A Buddy contract change or renewal after
  lapse alone uses the neutral wording. These cases and rollback still need
  GitHub database evidence.
- A job that ends as `fenced` tells nobody (review N76).
- `roam-unsent-notices-proposal.sql` is the part of the draft that needs only
  4434: the booker is told why a queued handover ended unsent and the other
  members that it stopped. It has its own rollback and
  `src/test/db/roamUnsentNotices.db.test.ts` (six cases). Not numbered. Remove
  it before the draft goes on, and before the rollback of 4434.
- The [N77 inverse](roam-notices-rollback-fixture.sql) is restricted to the isolated test clone. It removes the six draft topics and restores only the two edits to the reader. Restoring the old 4257 definition directly would undo the 4343 membership check. Hosted replay and a deployment rollback remain pending.
- A member's own withdrawal that puts the group on hold is not driven by a
  test; the rule that keeps the hosts notice away then is the one tested with a
  moved meeting (review N72).
- The line for changed hosts cannot name the time: the activity route returns
  no deadline for a notice. Naming it needs a change to the shared route.
- "Nothing was requested or charged" rests on Codex's own rule for these two
  reasons (the request was untouched). "Contact support" assumes the app has a
  way to do that from the trip.

### Where the alarm is logged

One log line containing `ALARM`, for a push in the categories `safety` or
`safe_return`:

- from the retry worker, when a retry ends undelivered or with its outcome
  unknown and its final write is confirmed, read back if the reply was lost.
  The ends are: refused with a 4xx, lost replies at their limit, no address
  for the whole useful time, a check unreadable for the whole useful time, a
  row whose useful time ran out, and a row whose useful time was over while
  the push switch could not be read. Any of these ends is recorded as outcome
  unknown, not undelivered, when the row still carries the mark of an earlier
  attempt that may have asked the provider and never wrote its result;
- from the retry worker, with the words "that end could not be confirmed in
  the queue", when the final write had no usable reply and two read-backs
  failed as well. The row may be final with its attempt still `pending`, or
  still claimed, in which case stale recovery takes it again after two
  minutes and a second alarm can follow. A row that was read back still
  claimed and unfinished raises no alarm on that pass;
- from the router, when the first dispatch is refused with no retry (a 4xx,
  or every address rejected), fails with an error, or its queue write is not
  confirmed. That last line says "may not be queued": a write that was stored
  with its reply lost is still sent by the retry worker.

An alarm line can describe a push that was delivered. A row whose provider
request was made and whose result was never written (the "sent" write kept
failing, or the worker died) ends at its useful time with the reason "queued
too long ago; an earlier attempt asked the provider and its result was not
recorded, so delivery is not confirmed", and outcome `unknown`.

No alarm is logged, and these are known:

- a deliberate end: dismissed, expired, blocked, left or archived the
  conversation, a withdrawn notice. With no address to send to, these are
  read first, so such a row ends at once and not after an hour with an alarm;
- an ordinary push with no device at first dispatch, or a push explicitly disabled by a switch. A safety push with no device raises an alarm.
- an ordinary push refused when preferences or the category flag cannot be read. A safety push, including ALL CLEAR, waits for retry in these cases.
- a notice that could not be stored at all. The need-help route logs that as
  an error of its own ("need-help host alert FAILED"); other producers log in
  their own words;
- a delivered push whose "sent" write cannot be confirmed.

Not done: started handoffs that nobody will repeat appear in no health
endpoint and no log, although decision 2 promises a review within 24 hours.

## Rollout

Every API process is at once a producer, a dispatcher and a retry worker.
"Stop producers" and "stop old retry workers" both mean stopping the process.

1. Stop every previous API process. Notifications, and everything else those
   processes serve, are unavailable from here until step 3. Pause expiry.
   Check `push_retry_queue` for `processing` rows left behind.
2. Use the migration planner to install 4362 and 4387 in order. Check both
   checksums against [the service contracts](../../../artifacts/api-server/src/lib/capability/v2MigrationContracts.ts).
   Piping SQL without recording receipts leaves the service unavailable.
3. Start upgraded API processes only after both receipts exist. A process
   started earlier caches "not ready" for up to 30 seconds. Confirm a guarded
   send, its claim retirement and the retry worker's ability to claim rows.
   Check the reports below and resume expiry.
   Need-help alerts queued for retry by the previous server in the hour
   before this step carry no actor, so their retry reads no block against the
   asker. They end within the hour.
4. For any historical overlap, run [the candidate report](overlap-duplicate-candidates.sql)
   with the overlap bounds. Begin 30 minutes early to catch a pair crossing
   the boundary. Review candidates individually. Never bulk-delete P0 events.

`NOTIFICATION_LEGACY_OFFSET_GRACE_SECONDS` defaults to 300 when unset or
blank. Zero, negative and invalid values disable it. The maximum is 3600.
Only later offset pages count recently retired positions in `total`. They omit
the retired notices, so a page can be short or empty. A prior dismissal or a
new arrival can cause a repeat. A position aging out mid-walk or an expiry
sweep can still cause a skip. P6b simulates aging by moving the timestamp.
P6c sends the first page to a default API process and subsequent pages to
the same build with grace explicitly disabled. It checks that a concurrent
dismissal costs the offset client row 21 while the cursor client retains
all 45 rows. Keep grace consistent across processes during rollout.
First pages and cursor requests keep their existing counts.

## Reconcile a stranded send

Run [the read-only claim report](reconcile-started-deliveries.sql) after the
affected workers have stopped or finished. Check the notification ID, claim,
timestamps, attempt statuses, ticket batches and live retry count. Leave
`waiting` rows for a current dispatcher. For each started row, use the
following outcomes.

| Report | Operator action |
| --- | --- |
| `retrying` | Confirm the live queue row and record `retry_owned`. The retry queue remains responsible. |
| `recorded` | Check the completed attempt, then record `recorded`. Suppression and failure are also completed outcomes. |
| `uncertain` | Match provider evidence to the notice and destination. Use `accepted` or `refused` only with affirmative evidence. If unresolved after review, use `unknown_no_replay` and retain the incident reference. |

Run as the database owner in psql using the two UUIDs from the report.
Set `evidence_ref` to an opaque incident or provider reference, without a
payload, device address, credentials or personal details.

```sql
SELECT public.resolve_notification_dispatch(
  :'notification_id'::uuid, :'claim_id'::uuid, :'outcome', :'evidence_ref'
);
```

The function locks the started claim, checks retry ownership, writes the
outcome, evidence reference, database login and timestamp to
`notification_dispatch_resolutions`, and retires that exact claim atomically.
A first resolution returns true. An identical repeat returns false. A
conflicting resolution, stale claim, waiting row or invalid reference fails.
Never reset a claim or manually delete it to bypass review. A worker dying
immediately before the provider request and one dying immediately after
acceptance can leave identical records. Missing evidence cannot settle D4.

## Rollback and restoration

1. Hold migration apply jobs and expiry. Cut external traffic at the edge.
   Drain as in "Draining today" above, steps 1 to 4, until the worker-only
   process ends with exit code 0 and `"emptied":true`, or with 2. From its
   step 1 nothing serves the app, and a Safe Return timer that expires is not
   noticed until a server is back.
2. Reconcile every started handoff as above. Run the report again and
   require zero rows. The retry queue is already empty: the drain does not
   end before it is.
3. Run the [coupled rollback](../../../db/rollback/2026-12-17-4362-notification-atomic-delivery-rollback.sql)
   with visibility into other sessions. Investigate any refusal before retrying.
   The script cannot detect a request still in transit to the database.
4. Recheck the empty report, absent writer overloads and absent receipts.
   Notices, dismissals, attempts, the claim operation, audit history and
   safety gates remain. Keep writers and retry workers paused. While rolled
   back, guarded sending and new retry claims are unavailable, and so are
   plain inserts by a previous server. Do not start any server against the
   database in this state: see decision A.
5. Restore through the planner. It offers both files. 4362 alone restores
   the original writer without the consent fix. Apply 4387 too, verify both
   receipts, then follow rollout step 3. If the report unexpectedly shows a
   waiting send, restore both receipts before attempting to drain it.

## Provider timing and historical evidence


Retry scheduling now uses the longer of the existing delay (5 or 15 seconds)
and a valid provider `Retry-After` on HTTP 429 or 5xx, up to five minutes.
One exchange with the provider, body included, is abandoned after 20 seconds
and the request aborted. With no reply it is retried as a network failure; its
outcome is unknown, so the device can get the push twice (decision G). If the
request was accepted and only the body is missing it is not retried.
Before each retry the worker reads the notice and ends the retry as failed if
it has been dismissed, has expired or is gone. Both the notification
router and the direct push helper persist the wait on the existing queue.
A retry reads the new response independently. Integer seconds and standard
GMT HTTP dates are supported. Missing, malformed and expired values keep
the local schedule. The three-attempt limit and registration checks remain,
except that a safety push the provider definitely refused is asked again until
its useful time ends.
D7 advances the worker clock across two consecutive refusals with 120 and
180 second waits. Neither worker sends early and the sink accepts one push.

Run [unverified-push-attempts.sql](unverified-push-attempts.sql) as a read-only
audit of retained attempts, including those whose handoffs have been retired.
A new `metadata.pushTicketAccepted` value of true means at least one Expo
ticket reported success. It says nothing about delivery to a device. A
legacy `sent` attempt, or one with an unreadable response, lacks that evidence.
The [claim report](reconcile-started-deliveries.sql) classifies such a started
send as `uncertain` for individual review. D5b checks both reports. Keep the
original history and do not resend or mark failed based on missing evidence.

Accepted provider IDs are in `metadata.pushTicketIds` when supplied. A partial
batch can have only some addresses accepted. The ticket is evidence of that
provider response only.

## Local verification

On December 18, PostgreSQL 16.15 and PostgREST 16.6 passed 36 cutover and
eight dispatch tests with a local provider sink. The suite covers interrupted
requests, mixed workers, consent refusal, failed enqueue, stale claims,
conflicting resolutions and planner rollback and restoration. The related
API tests passed 1,243 cases and the mobile push service passed 17 cases.

After the repairs above the suite has 40 cases (new: S6, S7, S8, R6).

While adding them the suite became intermittent: about one run in five failed
in R2, R4 and R5 with "worker never reached guarded-store", sometimes followed
by a five-minute headers timeout in R6. The cause was in the harness, not the
product. V1 and the rollback cases leave the ledger wrong or the migrations
rolled back for a moment; if a long-running worker's 30-second readiness
answer runs out inside that moment, it keeps "not ready" for 30 seconds more
and the next case that expects it to store times out. A case that fails that
way leaves a hold point armed, which is what stalls the case after it. It
needs those cases to start about 30 seconds into the run, which the unmodified
36-case suite did not do here (12 of 12 passes) and a slower machine could.

V1 and the rollback cases now call `ready()`, which waits until both workers
can store again. No expectation and no time limit was changed. Checked by
forcing it: with a 31-second pause at the start of V1 the suite fails in
exactly R2, R4 and R5 without the wait and passes with it, and with the pause
at the start of R4 it passes. After that, 6 of 6 ordinary runs passed all 40
cases.

This round adds S9 (41 cases): the real Safe Return producer sends a
trusted-circle alert, the provider answers 503 to the first dispatch and the
next five attempts, and the contact is told once at attempt 7; the same alert
with a provider that never returns is asked more than ten times and ended
at the hour; a
safety notice that did pass the audience check the first time is refused on
retry once its recipient may no longer receive it. With either safety rule
switched off S9 fails. 8 of 8 runs passed all 41 cases.

The review of `ca083d7d5` adds S10, S11 and S12 (44 cases). The provider sink
can now answer a scripted sequence, cut a connection after the request arrived
(a lost reply) and close its port (a refused connection).

- S10: a help request stored as `safetyNotifications.ts` stores it and handed
  straight to the router. After a 503 the retry reaches a member who is still
  there, and one whose account was deactivated since (the first dispatch never
  asked the account state); it does not reach a member who blocked the sender,
  one the sender blocked, or one who left the conversation.
- S11: the real `notifyTrustedCircle` with a stored session and a known city.
  After a 503 the retry still tells each contact once. The text names the city
  for a contact with no block and says "an unknown area" for a block in either
  direction made after the first dispatch.
- S12: one trusted-circle alert through a 503 at first dispatch, a 503, a
  refused connection, an unreadable device registry (the read privilege is
  taken away for one pass), a lost reply and another 503, then delivered once
  at attempt 6 with one lost reply counted. A second alert with three lost
  replies and refusals between them ends as "outcome unknown", and its
  delivery attempt says so.

On the source of `ca083d7d5` all three fail, and so do 23 of the unit cases
(the new ones, and earlier ones whose expectation this round corrects). 5 of 5
runs passed all 44 cases. The alarm is asserted in the unit cases only: the
database suite does not read the workers' logs.

The review of `77eb62e79` adds no case and changes two (44 cases). S10 now
runs the real producers: `notifySafetySignal` for a help request to six
members (one stays, one blocks the sender, one is blocked, one leaves, one
archives, one is deactivated), and `POST /circle/contexts/trip/:id/need-help`
for the host alert, which also asserts the stored actor. S11 stores the
session's contact, as a real session has. On the source of `77eb62e79` S10
fails and so do 18 unit cases. 3 of 3 runs passed all 44 cases. The failed
first-dispatch reads, the need-help store failure, the trip rule for the place
and the lost final reply are asserted in unit cases only.

The review of `e52e6e9b9` adds no case (44 cases). S10 gains a need-help
request whose notice is stored while the reply is lost: one notice, one push.
On the source of `e52e6e9b9` that S10 fails, and so do 21 unit cases (the new
ones, and earlier ones whose fixture follows the renewal write, which now
carries a mark). 5 of 6 runs passed all 44 cases. In the other one R5 (the
clean rollback) failed: its first request to a worker got no answer for 300
seconds, with the machine at a load average above 30 from other work; R5 took
about 3 seconds in every other run. The review of `7ef9e4962` found the
cause, a fault in the test: S10 armed "lose the reply" on a worker and never
read the signal that point sent. The spare signal made a later wait return at
once, a release came before its hold, and R4 or R5 waited for ever. S10 now
reads the signal, a send that gets no answer fails after 30 seconds naming the
worker, and R5 waits until both workers store again after the re-apply (a
worker that read the ledger during the rollback keeps "schema missing" for up
to 30 seconds). The unconfirmed final write, the unreadable switch
in the retry worker, the subgroup and contact-method rules and the store
limit are asserted in unit cases only.

The review of `7ef9e4962` adds no case (44 cases) and changes the three test
faults above. 4 of 4 runs passed all 44 cases. Seven unit cases fail on the
source of `7ef9e4962`: queued rows left untouched while the switch is
unreadable, no alarm for a row read back still unfinished, outcome unknown for
any failed end of a row that carries the mark, and the need-help store that
nobody could confirm or that was answered "duplicate" with no notice.

The same commit was tested merged locally with `claude/rc-ci-green`
(`472f35d0e`; the merge was not pushed): 1,449 unit cases in 54 files and the
44 database cases passed, and so did `check:flag-schema-prerequisites`, flag
polarity, the telegraph inventory, guard coverage and test registration. That
merge showed one fault of round 5 first: the retry worker read the push switch
only through `readFlagState`, which the schema check does not follow, so the
check called the green branch's entry for `push_retry_queue.claim_nonce`
stale. The worker now reads the switch through `isFlagEnabled` first and asks
`readFlagState` only when the answer is not "on". On this branch alone, which
does not have the green branch's entry, that check fails naming
`push_notifications_enabled`. One file conflicts in the merge,
`routerRegression.test.ts`: both branches repaired the same comparison.

The release tip `24952fc8b` is merged into this branch; `claude/rc-ci-green`
is superseded by it. Two test files conflicted, `routerRegression.test.ts` and
`eventAdmissionAuthority.test.ts`, where both sides had repaired the same
thing; the release's version of each is kept whole. On the merged tree: 1,665
unit cases in 55 files passed (now with `eventFailedReads.test.ts`), 2 of 2
database runs passed all 44 cases, and `check:flag-schema-prerequisites`
passes against the release's own `push_notifications_enabled` entry, as do
flag polarity, the telegraph inventory, guard coverage and test registration.

The review of `42928f715` adds no database case. Its four points are asserted
in unit cases: a safety row stranded in `processing` while the switch is
unreadable, the safety filter and order of that read, two workers on one
overdue safety row (one alarm), and for need-help the separate log text at the
time limit, the late read made only after a failed read-back, and a notice
under the id that is not the host's. Each of the three worker cases fails with
its repair removed.

An ordinary (not safety) push still uses one of its three attempts when the
device registry cannot be read. `notificationRedeliveryAfterAccessChange.test.ts`
pins that ("re-queued for the next attempt") and it is left as it is.

**Open, cause unknown:** in R6 a freshly started worker has answered a
retryable 503 to its first send, about one run in 12 before this round and not
seen in the 8 runs since. R6 retries that answer, so the suite passes; why a
new worker with both receipts present is not ready is not established.

One earlier run failed differently and is **not explained**: a connection
reset in W3, then a five-minute headers timeout in W3a, with the machine's
load average near 40 from other jobs. It was seen once in about 60 runs. A
hosted run on a quiet machine is the next evidence to get.

435 related unit cases passed (nine files). 41 of the 42 other test files that
import the changed code passed (974 cases; they include the need-help file and
`circle.test.ts`), and so did the three hosted-check tests.
`eventFailedReads.test.ts` was left out of that run: on `e52e6e9b9` one of its
cases ran past its 240 second limit on a busy machine (a fare read answered
503 "Fare publication is unconfigured"). This branch does not edit it, and its
timing is being repaired on `claude/rc-ci-green`.

No hosted run of this suite has finished. On the latest hosted run of the
release candidate the database shards stopped earlier, in an account deletion
suite, and `check-test-registration` fails on `03b549b62` because three test files outside
this work are not registered (`db/proposals/discoveryReportSources.test.ts`,
`db/proposals/roamWithdrawalRollback.test.ts`, `roamUpcomingPlans.test.ts`).
Neither is changed here.

Nine notification unit tests were failing on the release branch (hosted run
50356225767). Both causes are in tests, not in delivery:

- `eventAdmissionAuthority.test.ts`, W5, seven modes. The retry worker claims
  with `push_retry_queue.claim_nonce`, which 4387 adds. The test's database
  double checks column names against a snapshot of the live schema, which
  predates 4387, so it answered "no such column" and the row stayed queued.
  A real database without 4387 behaves the same, and the service's readiness
  check refuses the worker there first. The W5 cases now leave that one table
  out of the column check; every assertion is kept, and all seven pass with
  the audience check above in place. Remove the exception when the snapshot is
  regenerated after 4387 is applied.
- `routerRegression.test.ts`, two tests. Since `20a200819` the router records
  the provider's ticket on every push it logs as sent (`pushTicketAccepted`,
  `pushTicketIds` in the attempt's metadata). Nothing else differs from the
  recorded decisions of `main`: who is sent what, and with which status, is
  the same, so nothing changes for users. The recorded digests are still
  `main`'s; the comparison sets those two keys aside, and a new test pins that
  they are on every sent push, on nothing else, and are the whole difference.

## How the suite is built

- **Database.** `CREATE DATABASE … TEMPLATE` from the harness database, dropped
  afterwards. PostgREST (16.8 in CI) serves the clone.
- **Workers.** Separate Node processes, each with its own supabase-js client
  behind the service client's readiness check (`withV2SchemaCapability`), so a
  call that needs 4362 is refused unless 4362's receipt is in the ledger.
  `G1`, `G2` are current code. `U1`, `U2` stand for old processes (see
  "Versions"). `GRACE` is current code with the grace window set to 300 s.
- **Receipts.** The harness replays migrations without ledger rows, so the
  suite records them on its clone, and applies 4362 and 4387 with the planner's own
  statement (`scripts/src/apply-migrations.ts`), which writes the receipt.
- **Steering.** The test can hold a worker, drop a reply, or kill the process
  at the guarded store, the plain store, the claim, the cleanup, the router's
  preference read, the dismissal write, and the provider call.
- **Sink.** A local HTTP server in place of the push provider. It appends one
  fsynced line per accepted message with its own attempt id, and can refuse.
  Its log survives worker death and records acceptance at the sink.
- **Auth.** Synthetic sessions in a file the workers read; ending a session is
  visible to every worker at once. This is not Supabase Auth (see "Not covered").

## Versions

| Role | New | Old | How "old" is stood up |
| --- | --- | --- | --- |
| Mobile client | Hook at `e124fac18` (cursor, with its refusal rules) | Hook before `a1602c863` (`offset += limit`) | Both re-typed as walkers in the suite. Approximation: no device, no app. |
| Inbox API | Route at this branch's base | Route before `a1602c863` | Re-typed in `fixtures/legacyNotificationInbox.ts`. Approximation. |
| Producer | Guarded writer, from `4b5491749` (4362) | Read-then-insert, before `4b5491749` | Current code with the guarded call answered "function not found". The fallback it takes is real code; the rest of the old process is not reproduced. Approximation. |
| Dispatcher | Claim from the handoff table, with recovery | Inline route after the insert | The same fallback path. Approximation. |
| Push retry worker | Current: asks whether each queued token is still registered | `main` at `9cb623a50`: sends to every token on the row | `main`'s own file, run as is (S3). Not an approximation. |

## Comparison with pg-boss

Read from the pg-boss documentation (pgboss.io, 12.43.0); not run here.

| | pg-boss | Rumazi dispatcher |
| --- | --- | --- |
| Enqueue with the business write | `send`/`insert` take a `db` option (`executeSql`), so the job commits or rolls back with the caller's transaction | The guarded writer inserts the notice and its handoff row in one function call |
| Claim | `SKIP LOCKED`; a fetched job is `active` | `notification_dispatch_start` stamps `started_at` and a claim id |
| Worker dies while active | Job expires (15 minutes by default, sooner with heartbeats), then is retried while `retryLimit` allows (default 2) | Never retried by anyone. It waits for reconciliation |
| Guarantee | A job can run twice; the docs tell handlers to be idempotent | At most one start per notice; a lost start is a person's decision |
| Duplicate suppression | Queue policies and `singletonKey` | Per-recipient lock and a re-check inside the writer |
| After retries | `deadLetter` queue | `uncertain` rows in the handoff table |

## Not covered

Everything above ran against a disposable PostgreSQL and a local sink. None of
it is evidence about a deployed system.

- Hosted delivery: real Expo/APNs/FCM tickets and receipts, and their timing.
- Real Auth: how fast a revoked session stops being accepted by each worker.
- Devices: native push on iOS and Android, sign-out with the app offline, two
  physical devices on one account.
- Hosted event delivery between workers (the suite's workers share only the
  database).
- 4362 and 4387 on the sanctioned CI target and on any hosted database. They were applied,
  rolled back and re-applied only on the clone.
- `pg_stat_activity` visibility under the role that will run the rollback in a
  hosted project. The script refuses when it cannot see other sessions; whether
  the hosted role can is not known.
- GitHub Actions. The hosted suite remains unverified for this revision.
- Real old binaries. The old API and app are approximations. The old retry worker uses the original source.

## Running it

```bash
cd artifacts/api-server && pnpm run test:db-local
```

```bash
cd artifacts/api-server && LOCAL_DB_URL=postgresql://postgres@127.0.0.1:54341/portava_local TRIPS_LOCAL_POSTGREST=/path/to/postgrest node --import tsx/esm --test --test-concurrency=1 src/test/db/notificationCutover.db.test.ts
```

The local cluster needs `shared_preload_libraries=pg_cron` while `up.sh`
replays the chain, and then a restart with `cron.database_name=postgres`, or
the suite cannot clone the template (CI does the same in
`prepare-ci-template.sh`).

Without `LOCAL_DB_URL` the suite skips, and the database runner counts a skip
as a failure. In CI it runs in one of the four
`api-server · kernel SQL executed on a throwaway database` jobs.
