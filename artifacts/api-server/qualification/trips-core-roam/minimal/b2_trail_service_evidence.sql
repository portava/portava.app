-- B2, smallest runnable failing case: the Payments service-evidence read once
-- any mixed recovery row exists for the trip. Synthetic ids; the row is
-- inserted with constraint triggers bypassed and rolled back.
\set ON_ERROR_STOP 0
SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') AS trail_service_evidence_digest FROM pg_proc WHERE oid='public.trail_service_evidence(uuid,uuid,uuid,bigint,text)'::regprocedure;
SELECT public.trail_service_evidence('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',NULL,NULL,'USD') AS before_any_recovery;
BEGIN;
SET LOCAL session_replication_role=replica;
INSERT INTO trail_mixed_recoveries(id,trip,request,version,generation,stop,organizer,principal,rab,roam)
VALUES ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000011',
 '00000000-0000-4000-8000-000000000012',1,'00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000001',
 '00000000-0000-4000-8000-000000000014','00000000-0000-4000-8000-000000000015','00000000-0000-4000-8000-000000000016');
SET LOCAL session_replication_role=origin;
SELECT public.trail_service_evidence('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',NULL,NULL,'USD') AS with_one_recovery;
ROLLBACK;
