BEGIN;

-- 4027 protects held originals and controls expiry. Serialize with its purge
-- and with incoming holds so conversion never changes a held row.
SELECT pg_advisory_xact_lock(4027,2);
LOCK TABLE public.discovery_admin_audit_holds IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.discovery_admin_audit_events IN ACCESS EXCLUSIVE MODE;

-- A technical replay receipt is private and expires with the action. Keys are
-- caller-supplied arbitrary text and must not be copied into the Trail audit.
CREATE TABLE IF NOT EXISTS public.discovery_admin_replay_receipts (
  key_hash bytea PRIMARY KEY CHECK (octet_length(key_hash)=32),
  audit_id uuid NOT NULL CONSTRAINT discovery_admin_replay_receipts_audit_id_key UNIQUE REFERENCES public.discovery_admin_audit_events(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  request_hash bytea CHECK (octet_length(request_hash)=32)
);
-- The DB administrator grants a named staff member access to one affected
-- Trail until the end of the assignment. Audit survives a deleted Trail.
CREATE TABLE IF NOT EXISTS public.trail_audit_staff_assignments (
  trail_id uuid NOT NULL,
  staff_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(trail_id,staff_id)
);
ALTER TABLE public.discovery_admin_replay_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trail_audit_staff_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discovery_admin_replay_receipts,public.trail_audit_staff_assignments FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.trail_audit_outcome(p_action text,p_detail jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE
    WHEN p_action='trail_lifecycle' AND coalesce(p_detail->>'to',p_detail#>>'{request,to}',p_detail->>'outcome') IN ('proposed','active','needs_update','stale','archived')
      THEN coalesce(p_detail->>'to',p_detail#>>'{request,to}',p_detail->>'outcome')
    WHEN p_action='trail_edge_review' AND coalesce(p_detail#>>'{request,verdict}',p_detail->>'outcome') IN ('accepted','rejected')
      THEN coalesce(p_detail#>>'{request,verdict}',p_detail->>'outcome')
    WHEN p_action='trend_integrity_review' AND coalesce(p_detail#>>'{request,verdict}',p_detail->>'outcome') IN ('confirmed','suspect','suppressed','cleared')
      THEN coalesce(p_detail#>>'{request,verdict}',p_detail->>'outcome')
    WHEN p_action='trail_merge' THEN 'merged'
    WHEN p_action='trail_curate' THEN 'curated'
    ELSE 'recorded' END
$fn$;
REVOKE ALL ON FUNCTION public.trail_audit_outcome(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Held and non-Trail originals retain their original data. Their receipts
-- allow the original shared idempotency namespace to remain globally unique.
INSERT INTO public.discovery_admin_replay_receipts(key_hash,audit_id,request_hash)
SELECT sha256(convert_to(idempotency_key,'UTF8')),id,sha256(convert_to((detail->'request')::text,'UTF8'))
  FROM public.discovery_admin_audit_events WHERE idempotency_key IS NOT NULL
ON CONFLICT (audit_id) DO NOTHING;
ALTER TABLE public.discovery_admin_audit_events ALTER COLUMN idempotency_key DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.minimize_new_trail_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF NEW.idempotency_key IS NULL OR length(NEW.idempotency_key)=0 THEN
    RAISE EXCEPTION 'audit action requires a replay key' USING ERRCODE='check_violation';
  END IF;
  INSERT INTO public.discovery_admin_replay_receipts(key_hash,audit_id,request_hash)
  VALUES (sha256(convert_to(NEW.idempotency_key,'UTF8')),NEW.id,sha256(convert_to((NEW.detail->'request')::text,'UTF8')));
  IF NEW.subject_kind IN ('trail','trail_edge') THEN
    NEW.detail := jsonb_build_object('outcome',public.trail_audit_outcome(NEW.action,NEW.detail));
    NEW.idempotency_key := NULL;
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.minimize_new_trail_audit() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS daae_minimize_insert ON public.discovery_admin_audit_events;
CREATE TRIGGER daae_minimize_insert BEFORE INSERT ON public.discovery_admin_audit_events FOR EACH ROW EXECUTE FUNCTION public.minimize_new_trail_audit();

-- The sole update exception removes a previously retained raw envelope. It
-- requires the hold-release definer and can never change the underlying fact.
CREATE OR REPLACE FUNCTION public.guard_trail_audit_redaction()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  IF current_user=pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid='public.redact_released_trail_audit()'::regprocedure))
     AND OLD.subject_kind IN ('trail','trail_edge') AND OLD.idempotency_key IS NOT NULL AND NEW.idempotency_key IS NULL
     AND NEW.detail=jsonb_build_object('outcome',public.trail_audit_outcome(OLD.action,OLD.detail))
     AND (to_jsonb(NEW)-'detail'-'idempotency_key')=(to_jsonb(OLD)-'detail'-'idempotency_key')
     AND EXISTS (SELECT FROM public.discovery_admin_replay_receipts r WHERE r.audit_id=OLD.id)
     AND NOT EXISTS (SELECT FROM public.discovery_admin_audit_holds h WHERE h.audit_id=OLD.id) THEN RETURN NEW;
  END IF;
  RAISE EXCEPTION 'discovery_admin_audit_events is append-only (%)',TG_OP USING ERRCODE='check_violation';
END;
$fn$;
CREATE OR REPLACE FUNCTION public.redact_released_trail_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    RAISE EXCEPTION 'release individual documented audit holds so their records can be minimized' USING ERRCODE='check_violation';
  END IF;
  UPDATE public.discovery_admin_audit_events a SET idempotency_key=NULL,detail=jsonb_build_object('outcome',public.trail_audit_outcome(a.action,a.detail))
  WHERE a.id=OLD.audit_id AND a.subject_kind IN ('trail','trail_edge') AND a.idempotency_key IS NOT NULL
    AND NOT EXISTS(SELECT FROM public.discovery_admin_audit_holds h WHERE h.audit_id=a.id);
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.guard_trail_audit_redaction(),public.redact_released_trail_audit() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS daae_append_only ON public.discovery_admin_audit_events;
CREATE TRIGGER daae_append_only BEFORE DELETE ON public.discovery_admin_audit_events FOR EACH ROW EXECUTE FUNCTION public.guard_discovery_admin_audit_retention();
DROP TRIGGER IF EXISTS daae_guard_updates ON public.discovery_admin_audit_events;
CREATE TRIGGER daae_guard_updates BEFORE UPDATE ON public.discovery_admin_audit_events FOR EACH ROW EXECUTE FUNCTION public.guard_trail_audit_redaction();
DROP TRIGGER IF EXISTS trail_audit_hold_released ON public.discovery_admin_audit_holds;
CREATE TRIGGER trail_audit_hold_released AFTER DELETE OR UPDATE OF audit_id ON public.discovery_admin_audit_holds FOR EACH ROW EXECUTE FUNCTION public.redact_released_trail_audit();
DROP TRIGGER IF EXISTS trail_audit_holds_no_truncate ON public.discovery_admin_audit_holds;
CREATE TRIGGER trail_audit_holds_no_truncate BEFORE TRUNCATE ON public.discovery_admin_audit_holds FOR EACH STATEMENT EXECUTE FUNCTION public.redact_released_trail_audit();
UPDATE public.discovery_admin_audit_events a SET idempotency_key=NULL,detail=jsonb_build_object('outcome',public.trail_audit_outcome(a.action,a.detail))
WHERE a.subject_kind IN ('trail','trail_edge') AND a.idempotency_key IS NOT NULL
  AND NOT EXISTS (SELECT FROM public.discovery_admin_audit_holds h WHERE h.audit_id=a.id);

CREATE OR REPLACE FUNCTION public.discovery_admin_replay(p_key text,p_action text,p_subject text,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE held record;
BEGIN
  SELECT a.action,a.subject_id,a.subject_kind,a.detail,r.request_hash INTO held
    FROM public.discovery_admin_replay_receipts r JOIN public.discovery_admin_audit_events a ON a.id=r.audit_id
   WHERE r.key_hash=sha256(convert_to(p_key,'UTF8'));
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF held.action=p_action AND held.subject_id=p_subject AND held.request_hash=sha256(convert_to(p_request::text,'UTF8')) THEN
    IF held.subject_kind IN ('trail','trail_edge') THEN RETURN jsonb_build_object('outcome','replayed'); END IF;
    RETURN jsonb_build_object('outcome','replayed','detail',held.detail);
  END IF;
  RETURN jsonb_build_object('outcome','conflict','reason','idempotency_key_reused');
END;
$fn$;
REVOKE ALL ON FUNCTION public.discovery_admin_replay(text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.discovery_admin_replay(text,text,text,jsonb) TO service_role;

CREATE INDEX IF NOT EXISTS idx_daae_trail_audit_window ON public.discovery_admin_audit_events(subject_id,created_at DESC,id DESC)
  WHERE subject_kind IN ('trail','trail_edge');

-- The API supplies its verified staff identity to this service-only door.
-- An admin role and an unexpired assignment must both hold at query time.
CREATE OR REPLACE FUNCTION public.trail_admin_audit_assigned(p_staff uuid,p_trail uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
  SELECT EXISTS (SELECT FROM public.trail_audit_staff_assignments a JOIN public.profiles p ON p.id=a.staff_id
    WHERE a.staff_id=p_staff AND a.trail_id=p_trail AND a.expires_at>statement_timestamp() AND p.role='admin')
$fn$;
CREATE OR REPLACE FUNCTION public.read_trail_admin_audit(p_staff uuid,p_trail uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE events jsonb;
BEGIN
  IF NOT public.trail_admin_audit_assigned(p_staff,p_trail) THEN RETURN jsonb_build_object('outcome','forbidden'); END IF;
  SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('action',a.action,'subject_kind',a.subject_kind,'subject_id',a.subject_id,
    'related_id',a.related_id,'actor_user_id',a.actor_user_id,'created_at',a.created_at,'reason',a.reason,
    'outcome',public.trail_audit_outcome(a.action,a.detail))) ORDER BY a.created_at DESC,a.id DESC) INTO events
  FROM (SELECT * FROM public.discovery_admin_audit_events WHERE subject_id=p_trail::text AND subject_kind IN ('trail','trail_edge')
        ORDER BY created_at DESC,id DESC LIMIT 200) a;
  RETURN jsonb_build_object('outcome','read','events',coalesce(events,'[]'::jsonb));
END;
$fn$;
REVOKE SELECT ON public.discovery_admin_audit_events FROM service_role;
REVOKE ALL ON FUNCTION public.read_trail_admin_audit(uuid,uuid),public.trail_admin_audit_assigned(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.read_trail_admin_audit(uuid,uuid),public.trail_admin_audit_assigned(uuid,uuid) TO service_role;
COMMIT;
