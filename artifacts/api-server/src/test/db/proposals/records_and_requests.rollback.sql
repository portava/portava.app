-- Takes records_and_requests.sql out again. It refuses while the switches are on, while a legal hold is in force and while a
-- request about personal data is open. What was recorded goes with it: export money_approvals, privacy_requests and
-- seller_tax_records first if a duty to keep them exists.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE t text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.feature_flags WHERE enabled AND flag IN ('retention_execution_enabled','privacy_requests_enabled')) THEN RAISE EXCEPTION 'records_and_requests: turn the switches off first'; END IF;
  IF EXISTS (SELECT 1 FROM public.legal_holds WHERE released_at IS NULL AND expires_at>now()) OR EXISTS (SELECT 1 FROM public.privacy_requests WHERE outcome IS NULL) THEN RAISE EXCEPTION 'records_and_requests: a legal hold is in force or a request is open'; END IF;
  FOREACH t IN ARRAY ARRAY['rab_finance_decisions','rab_payout_reconciliations','rab_refund_reconciliations','rab_segment_decisions','trail_fare_outside_returns','rab_payout_responsibility','rent_buddy_payouts','rent_buddy_monthly_payouts'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS money_note_operator_id ON public.%I; DROP TRIGGER IF EXISTS money_note_decided_by ON public.%I; DROP TRIGGER IF EXISTS money_note_recorded_by ON public.%I; DROP TRIGGER IF EXISTS money_note_released_by ON public.%I; DROP TRIGGER IF EXISTS money_note_held_by ON public.%I',t,t,t,t,t); END LOOP;
END $guard$;
DROP TABLE IF EXISTS public.seller_tax_records, public.money_approvals, public.staff_identities, public.privacy_requests, public.retention_failures, public.retention_files, public.retention_tombstones, public.legal_hold_copies, public.legal_holds, public.restricted_readers, public.restricted_access_log;
DROP FUNCTION IF EXISTS public.records_staff(uuid), public.restricted_log_only_grows(), public.legal_hold_place(jsonb), public.legal_hold_review(uuid,uuid,text,integer,text), public.legal_hold_about(uuid,uuid), public.legal_hold_people(uuid), public.retention_files_due(), public.retention_file_gone(uuid), public.legal_hold_files_set(uuid,jsonb,integer), public.legal_hold_files_over(), public.legal_hold_files_gone(uuid), public.retention_needed_by_check(uuid,uuid,uuid), public.restore_list(timestamptz), public.restore_replay(jsonb), public.seller_tax_write(uuid,text,text,text,text), public.seller_tax_step(uuid,text,uuid,text,text), public.seller_tax_mine(uuid), public.legal_hold_on(text,uuid), public.legal_hold_read(uuid,uuid,uuid,text,text), public.privacy_request_step(uuid,uuid,jsonb),
  public.retention_apply(text,uuid,text,boolean), public.retention_failed(text,uuid,text,text), public.records_forget(), public.money_approval_note(), public.staff_identity_read(text,uuid,text), public.seller_tax_read(uuid,text,uuid,text,text);
COMMIT;
