-- Read only. Include retired claims and sends with no dispatch handoff.
-- A legacy success cannot distinguish an accepted push from an HTTP refusal.
-- Require independent evidence before correcting any individual outcome.
SELECT id AS attempt_id, notification_id, created_at, status AS recorded_status,
       'unverified' AS acceptance
  FROM public.notification_delivery_attempts
 WHERE channel = 'push'
   AND ((status = 'sent' AND metadata->'pushTicketAccepted' IS DISTINCT FROM 'true'::jsonb)
        -- Owner decision F: the provider answered with success and gave no ticket.
        OR status = 'accepted_unconfirmed')
 ORDER BY created_at, id;
