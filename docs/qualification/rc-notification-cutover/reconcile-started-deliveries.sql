-- Read-only. Inspect after quiescing workers and before rollback.
-- waiting    Leave for the current dispatcher.
-- retrying   Live queue owns the retry. Use retry_owned after checking it.
-- recorded   Completed local outcome. A positive ticket only proves provider
--            acceptance of that destination. Never infer device delivery.
-- uncertain  No conclusive result, an old unverified success, a success the
--            provider gave no ticket for (accepted_unconfirmed) or an orphaned
--            pending attempt. Review against provider and incident evidence.
-- See README for resolve_notification_dispatch. Never clear a claim to replay.
SELECT p.notification_id,
       p.recipient_id,
       p.claim_id,
       p.queued_at,
       p.started_at,
       coalesce(jsonb_agg(a.metadata->'pushTicketIds' ORDER BY a.created_at, a.id)
         FILTER (WHERE a.channel = 'push' AND a.metadata ? 'pushTicketIds'), '[]'::jsonb) AS ticket_batches,
       count(a.id)                                     AS attempts_recorded,
       coalesce(string_agg(a.channel || ':' || a.status, ',' ORDER BY a.channel, a.created_at, a.id), '') AS channels,
       (SELECT count(*) FROM public.push_retry_queue q
         WHERE q.notification_id = p.notification_id AND q.status IN ('queued', 'processing')) AS live_retries,
       CASE
         WHEN p.started_at IS NULL THEN 'waiting'
         WHEN EXISTS (SELECT 1 FROM public.push_retry_queue q
                      WHERE q.notification_id = p.notification_id AND q.status IN ('queued', 'processing')) THEN 'retrying'
         WHEN bool_or(a.channel = 'push' AND (a.status IN ('pending', 'accepted_unconfirmed') OR
                      (a.status = 'sent' AND a.metadata->'pushTicketAccepted' IS DISTINCT FROM 'true'::jsonb))) THEN 'uncertain'
         WHEN bool_or(a.channel = 'push' AND a.status IN ('sent', 'delivered', 'suppressed', 'failed')) THEN 'recorded'
         ELSE 'uncertain'
       END                                             AS disposition
  FROM public.notification_dispatch_pending p
  LEFT JOIN public.notification_delivery_attempts a ON a.notification_id = p.notification_id
 GROUP BY p.notification_id, p.recipient_id, p.claim_id, p.queued_at, p.started_at
 ORDER BY p.queued_at, p.notification_id;
