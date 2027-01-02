# Story recovery release record

**Pending.** 4410 is outside the approved 83 migrations. Keep the release hold and existing backup, review and recovery requirements. The [expected ledger entry](ledger-4410.csv) records source bytes only. Never insert a receipt by hand.

1. Verify the target and obtain separate approval for the expanded plan. Confirm the 4399 receipt and absence of client INSERT grants on Stories, including column grants.
2. Apply 4410 through the migration runner with writers stopped. Save the target, UTC time, source revision, runner output and actual ledger row separately for each environment. Run [verification](verify-4410.sql) as owner. Stop on an error, missing result or false value.
3. Deploy the reviewed combined server including 4410 receipt checks. Verify the running revision, publication and cancellation on isolated beta. Keep the old app until the server is verified.
4. Release the matching app with account-scoped Story recovery only after internal beta qualification and release clearance. Follow the release recovery plan on failure. The historical rollback experiment does not authorize reversing individual migrations.

## Schema census

The service-only table public.story_publication_receipts has eight columns (id, owner_id, operation_id, upload_key, state, request_hash, story_id, created_at), owner-scoped uniqueness for operation and upload, and a partial story_id index. RLS policy story_publication_receipt_service permits the service role. Story deletion preserves the receipt. Deleting auth.users cascades to it. Account file collection reads cancelled uploads before deletion.

The stories_record_publication trigger calls record_story_publication after insert. Helpers story_upload_key and story_request_hash identify retries. The server calls publish_story and cancel_story_publication. See [server evidence and replay limits](server-receipts-20261222.md).

## Device isolation review

The internal beta profile in travel-buddy-standalone/eas.json points to rumazi-staging.onrender.com and project emfpckykpzfturllshly. Production uses rumazi.com and ajrurzioarfkagpuxfnb. Beta uses the preview environment for build variables. Verify the effective release build separately. Profile values cannot establish backend database, Auth or storage isolation.

All six evidence rows in [device checks](device-checks-20261222.md) remain open. No hosted apply or device run is recorded here.
