-- Read-only. Every explicit send that has not been retired, with what Rumazi
-- itself recorded about it. Run before the 4362 rollback and again after it.
--
-- disposition
--   waiting    no worker has claimed it. An upgraded recovery worker dispatches
--              it; nothing to decide. Drain before removing the last such worker.
--   recorded   claimed, and the push channel has a stored outcome (sent,
--              delivered, suppressed or failed). The send finished and only the
--              cleanup was lost. Retire the claim. "sent" is what Rumazi wrote
--              down, not proof of delivery: Rumazi stores no provider ticket.
--              Rows written before the refused-push fix can say "sent" for a
--              request the provider refused with 4xx; since that fix a refused
--              request is "failed", or retried when the status was 429.
--   retrying   claimed, the push attempt is pending, AND push_retry_queue
--              holds a live row for it (queued or processing). The retry
--              queue owns it from here. Retire the claim.
--   uncertain  claimed, and either no push outcome was stored (the worker
--              stopped between the claim and the record) or the attempt is
--              pending with no live retry row (the router records the attempt
--              before it enqueues, and a failed enqueue is only logged, so
--              nothing will try again). Rumazi does not keep the provider's
--              ticket, so this row cannot say whether the device was reached.
--              Decide it against the provider, then retire the claim.
--              Never clear started_at or claim_id to make a worker send it again.
--
-- Retiring a claim, one row at a time, after the decision is written down:
--   DELETE FROM public.notification_dispatch_pending
--    WHERE notification_id = '<notification_id>' AND claim_id = '<claim_id>';
SELECT p.notification_id,
       p.recipient_id,
       p.claim_id,
       p.queued_at,
       p.started_at,
       count(a.id)                                     AS attempts_recorded,
       coalesce(string_agg(a.channel || ':' || a.status, ',' ORDER BY a.channel, a.created_at, a.id), '') AS channels,
       (SELECT count(*) FROM public.push_retry_queue q
         WHERE q.notification_id = p.notification_id AND q.status IN ('queued', 'processing')) AS live_retries,
       CASE
         WHEN p.started_at IS NULL THEN 'waiting'
         WHEN bool_or(a.channel = 'push' AND a.status IN ('sent', 'delivered', 'suppressed', 'failed')) THEN 'recorded'
         WHEN bool_or(a.channel = 'push' AND a.status = 'pending')
              AND EXISTS (SELECT 1 FROM public.push_retry_queue q
                           WHERE q.notification_id = p.notification_id AND q.status IN ('queued', 'processing')) THEN 'retrying'
         ELSE 'uncertain'
       END                                             AS disposition
  FROM public.notification_dispatch_pending p
  LEFT JOIN public.notification_delivery_attempts a ON a.notification_id = p.notification_id
 GROUP BY p.notification_id, p.recipient_id, p.claim_id, p.queued_at, p.started_at
 ORDER BY p.queued_at, p.notification_id;
