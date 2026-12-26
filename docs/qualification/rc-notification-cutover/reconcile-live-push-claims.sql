-- Read alongside reconcile-started-deliveries.sql while intake is stopped.
-- One row per live queue claim, even before its notification exists. A queue
-- id is not a dispatch claim id. Only the recovery worker may drain these.
-- Never expose the message, device tokens or a worker's claim nonce.
SELECT q.id AS queue_id,
       q.user_id AS recipient_id,
       coalesce(q.notification_id::text, q.payload #>> '{data,notificationId}') AS notification_id,
       q.status,
       q.created_at,
       q.updated_at,
       q.next_retry_at,
       CASE
         WHEN q.payload->>'asked' = 'true' THEN 'outcome_unknown'
         WHEN q.payload->>'early' = 'true' THEN 'early'
         WHEN q.payload->>'firstDispatch' = 'true' THEN 'first_dispatch'
         ELSE 'retry'
       END AS phase
  FROM public.push_retry_queue q
 WHERE q.status IN ('queued', 'processing')
 ORDER BY q.created_at, q.id;
