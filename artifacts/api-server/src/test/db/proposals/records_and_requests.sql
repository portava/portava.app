-- PROPOSAL, not a migration. Unnumbered: it goes in after market_activation.sql. Nothing applies this file except its test,
-- recordsAndRequests.db.test.ts.
--
-- Planning brief of 26 December 2026, questions 6 to 9, 11 and 12.
--
--   legal_holds            keeps particular records for a named reason, by a named person, until a day, looked at every 90 days.
--                          Never a whole account. The records are COPIED into restricted storage when the hold begins, so the
--                          account can close and be deleted meanwhile
--   legal_hold_copies      those copies. Read through one function that writes down who read them and why
--   restricted_access_log  who read what is restricted. Only grows
--   retention_tombstones   what was taken out, by number only, so that it can be taken out again after a backup was restored
--   retention_failures     what could not be taken out, and when it is tried again
--   privacy_requests       requests about personal data with both deadlines. An open report about the person stops nothing here
--   money_approvals        which person of the team decided about money: a reference, role, time, decision, reason, payment
--   staff_identities       who a reference is. Restricted, and removed once nobody needs it
--   seller_tax_records     what tax rules need about a Buddy, apart from their public page, the tax number sealed by the server
--
-- NOTHING IS TAKEN OUT while `retention_execution_enabled` is off. retention_apply() asks for the switch and for every proof
-- itself, in the same transaction, and knows only the five things that it may do. No record about money is among them.
-- Rollback: records_and_requests.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$ BEGIN IF to_regprocedure('public.market_feature_ready(text)') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (records_and_requests): market_activation.sql is not applied'; END IF; END $guard$;

CREATE OR REPLACE FUNCTION public.records_staff(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=p_user AND p.role='admin' AND p.account_status='active'
    AND NOT EXISTS (SELECT 1 FROM public.user_account_states s WHERE s.user_id=p.id AND s.state IN ('banned','suspended') AND (s.expires_at IS NULL OR s.expires_at>pg_catalog.now())));
$fn$;

CREATE TABLE IF NOT EXISTS public.restricted_access_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  who uuid NOT NULL,
  what text NOT NULL CHECK (what IN ('hold_copy','staff_identity','seller_tax','hold_placed','hold_kept','hold_renewed','hold_release_asked','hold_released','seller_tax_verified','seller_tax_settled','seller_tax_reopened')),
  record text NOT NULL,
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 10 AND 500),
  handed_to text CHECK (length(btrim(handed_to)) BETWEEN 3 AND 300),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION public.restricted_log_only_grows() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$ BEGIN RAISE EXCEPTION 'restricted_log_only_grows'; END;$fn$;
CREATE OR REPLACE TRIGGER restricted_log_only_grows BEFORE UPDATE OR DELETE ON public.restricted_access_log FOR EACH ROW EXECUTE FUNCTION public.restricted_log_only_grows();
CREATE OR REPLACE TRIGGER restricted_log_not_emptied BEFORE TRUNCATE ON public.restricted_access_log FOR EACH STATEMENT EXECUTE FUNCTION public.restricted_log_only_grows();

-- The app knows one kind of administrator. Who a staff reference is, the tax records and what a hold keeps are for fewer people: the owner of the
-- database writes them into this list by hand, and the server cannot.
CREATE TABLE IF NOT EXISTS public.restricted_readers (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reads text NOT NULL CHECK (reads IN ('staff_identity','seller_tax','hold_copy')),
  granted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, reads)
);

-- ── Legal holds ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.legal_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_name text NOT NULL CHECK (table_name IN ('reports','report_evidence','telegraph_report_evidence','moderation_reports','messages','posts','media_assets','events','trips','rent_buddy_bookings','rent_buddy_safety_events','rent_buddy_booking_payments','payment_transactions')),
  record_ids uuid[] NOT NULL CHECK (cardinality(record_ids) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('preservation_request','order','claim','duty')),
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  legal_reason text NOT NULL CHECK (length(btrim(legal_reason)) BETWEEN 20 AND 2000),
  reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 3 AND 300),
  owner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  owner_name text NOT NULL CHECK (length(btrim(owner_name)) BETWEEN 2 AND 200),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  renewals integer NOT NULL DEFAULT 0 CHECK (renewals BETWEEN 0 AND 20),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  review_due_at timestamptz NOT NULL,
  -- Letting it go needs two people: one asks and says why, and somebody else agrees.
  release_asked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  release_reason text CHECK (length(btrim(release_reason)) BETWEEN 20 AND 1000),
  released_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  released_at timestamptz,
  -- The files of what is held, copied into the restricted place: [{ bucket, path }]. `files_missing`: how many could not be copied.
  files jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(files)='array'),
  -- Empty until the server has answered: not copied yet.
  files_missing integer CHECK (files_missing>=0),
  -- Whom the held records are about. Worked out once, because the records can be gone later.
  about uuid[] NOT NULL DEFAULT '{}',
  files_removed_at timestamptz,
  CONSTRAINT legal_holds_released CHECK (released_at IS NULL OR (release_reason IS NOT NULL)),
  CONSTRAINT legal_holds_review CHECK (review_due_at <= reviewed_at + interval '90 days'),
  -- A request of the US government keeps for 90 days and once more for 90. An order in Thailand can reach two years.
  CONSTRAINT legal_holds_span CHECK (expires_at > starts_at AND expires_at <= starts_at + CASE WHEN kind='preservation_request' THEN interval '180 days' WHEN kind='order' AND market='TH' THEN interval '2 years' ELSE interval '1 year' + renewals * interval '1 year' END),
  CONSTRAINT legal_holds_request CHECK (kind<>'preservation_request' OR renewals<=1)
);
CREATE INDEX IF NOT EXISTS legal_holds_live ON public.legal_holds (table_name, expires_at) WHERE released_at IS NULL;
CREATE TABLE IF NOT EXISTS public.legal_hold_copies (
  hold_id uuid NOT NULL REFERENCES public.legal_holds(id) ON DELETE CASCADE,
  record_id uuid NOT NULL,
  -- As it was, with its time, its number and its author.
  original jsonb NOT NULL,
  original_sha256 text NOT NULL,
  copied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hold_id, record_id)
);
-- Whom the records of a hold are about: every account that a record names, and those that its report or its booking names. Who worked
-- on it does not count.
CREATE OR REPLACE FUNCTION public.legal_hold_people(p_hold uuid) RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  WITH held AS (SELECT c.original FROM public.legal_hold_copies c WHERE c.hold_id=p_hold), bookings AS (SELECT b.traveler_id, p.user_id AS buddy FROM held h JOIN public.rent_buddy_bookings b ON b.id::text IN (h.original->>'booking_id',h.original->>'id') LEFT JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id OR p.user_id=b.buddy_id)
  SELECT coalesce(array_agg(DISTINCT x),'{}') FROM (
    SELECT v.value::uuid AS x FROM held h CROSS JOIN LATERAL pg_catalog.jsonb_each_text(h.original) v WHERE v.value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND v.key NOT IN ('reviewed_by','resolver_id','held_by','released_by','operator_id')
    UNION SELECT unnest(ARRAY[r.reporter_id,r.target_id]) FROM held h JOIN public.reports r ON r.id::text=h.original->>'report_id'
    UNION SELECT unnest(ARRAY[b.traveler_id,b.buddy]) FROM bookings b) y WHERE x IS NOT NULL;
$fn$;
CREATE OR REPLACE FUNCTION public.legal_hold_about(p_hold uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.legal_holds h WHERE h.id=p_hold AND p_user=ANY(h.about));
$fn$;
CREATE OR REPLACE FUNCTION public.legal_hold_place(p jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE h uuid; staff uuid := (p->>'owner_id')::uuid; ids uuid[] := (SELECT array_agg(DISTINCT v::uuid) FROM pg_catalog.jsonb_array_elements_text(p->'record_ids') v); days integer := (p->>'days')::integer; copied integer;
BEGIN
  IF public.records_staff(staff) IS DISTINCT FROM true THEN RAISE EXCEPTION 'legal_hold_not_allowed'; END IF;
  IF p->>'kind'='preservation_request' AND days>90 THEN RAISE EXCEPTION 'legal_hold_too_long' USING HINT='90 days, and 90 more once it is renewed.'; END IF;
  INSERT INTO public.legal_holds(table_name,record_ids,kind,market,legal_reason,reference,owner_id,owner_name,expires_at,review_due_at)
    VALUES(p->>'table_name',ids,p->>'kind',p->>'market',p->>'legal_reason',p->>'reference',staff,p->>'owner_name',pg_catalog.now()+pg_catalog.make_interval(days=>days),pg_catalog.now()+least(interval '90 days',pg_catalog.make_interval(days=>days))) RETURNING id INTO h;
  EXECUTE pg_catalog.format('INSERT INTO public.legal_hold_copies(hold_id,record_id,original,original_sha256) SELECT $1,t.id,to_jsonb(t),encode(sha256(convert_to(to_jsonb(t)::text,''UTF8'')),''hex'') FROM public.%I t WHERE t.id=ANY($2)',p->>'table_name') USING h,ids;
  GET DIAGNOSTICS copied=ROW_COUNT;
  IF copied<>cardinality(ids) THEN RAISE EXCEPTION 'legal_hold_record_missing' USING HINT='Every record has to exist. Nothing was held.'; END IF;
  UPDATE public.legal_holds SET about=public.legal_hold_people(h) WHERE id=h;
  IF public.legal_hold_about(h,staff) THEN RAISE EXCEPTION 'legal_hold_not_allowed'; END IF;
  INSERT INTO public.restricted_access_log(who,what,record,purpose) VALUES(staff,'hold_placed',h::text,left(p->>'legal_reason',500)); RETURN h;
END;$fn$;
CREATE OR REPLACE FUNCTION public.legal_hold_review(p_hold uuid, p_by uuid, p_what text, p_days integer DEFAULT NULL, p_reason text DEFAULT NULL) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE h public.legal_holds;
BEGIN
  IF public.records_staff(p_by) IS DISTINCT FROM true THEN RAISE EXCEPTION 'legal_hold_not_allowed'; END IF;
  SELECT * INTO h FROM public.legal_holds WHERE id=p_hold FOR UPDATE;
  IF NOT FOUND OR h.released_at IS NOT NULL OR h.expires_at<=pg_catalog.now() THEN RETURN false; END IF;
  -- Nobody decides about a hold on what is about themselves.
  IF public.legal_hold_about(p_hold,p_by) THEN RAISE EXCEPTION 'legal_hold_not_allowed'; END IF;
  IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 20 AND 1000 THEN RAISE EXCEPTION 'legal_hold_needs_words'; END IF;
  IF p_what='release' AND h.release_asked_by IS NULL THEN UPDATE public.legal_holds SET release_asked_by=p_by, release_reason=p_reason WHERE id=p_hold;
    INSERT INTO public.restricted_access_log(who,what,record,purpose) VALUES(p_by,'hold_release_asked',p_hold::text,left(p_reason,500)); RETURN true;
  ELSIF p_what='release' THEN
    IF h.release_asked_by=p_by THEN RAISE EXCEPTION 'legal_hold_needs_second_person'; END IF;
    UPDATE public.legal_holds SET released_at=pg_catalog.now(), released_by=p_by WHERE id=p_hold; -- the copies go with the next cleaning up
  ELSIF p_what='keep' THEN UPDATE public.legal_holds SET reviewed_at=pg_catalog.now(), review_due_at=least(expires_at,pg_catalog.now()+interval '90 days') WHERE id=p_hold;
  ELSIF p_what='renew' THEN
    IF p_days IS NULL OR p_days<1 OR (h.kind='preservation_request' AND p_days>90) THEN RAISE EXCEPTION 'legal_hold_too_long'; END IF;
    UPDATE public.legal_holds SET expires_at=h.expires_at+pg_catalog.make_interval(days=>p_days), renewals=renewals+1, reviewed_at=pg_catalog.now(), review_due_at=pg_catalog.now()+interval '90 days' WHERE id=p_hold;
  ELSE RAISE EXCEPTION 'legal_hold_unknown'; END IF;
  -- Whoever keeps it on takes back a release that nobody has agreed to.
  IF p_what IN ('keep','renew') THEN UPDATE public.legal_holds SET release_asked_by=NULL, release_reason=NULL WHERE id=p_hold; END IF;
  INSERT INTO public.restricted_access_log(who,what,record,purpose) VALUES(p_by,CASE p_what WHEN 'release' THEN 'hold_released' WHEN 'keep' THEN 'hold_kept' ELSE 'hold_renewed' END,p_hold::text,left(p_reason,500));
  RETURN true;
END;$fn$;
-- Where the copies of the files are, once the server has made them.
CREATE OR REPLACE FUNCTION public.legal_hold_files_set(p_hold uuid, p_files jsonb, p_missing integer) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  WITH done AS (UPDATE public.legal_holds SET files=p_files, files_missing=p_missing WHERE id=p_hold AND released_at IS NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_files) x WHERE x->>'path' NOT LIKE '\_retained/legal-hold/'||p_hold||'/%') RETURNING 1) SELECT EXISTS (SELECT 1 FROM done);
$fn$;
CREATE OR REPLACE FUNCTION public.legal_hold_on(p_table text, p_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.legal_holds h WHERE h.table_name=p_table AND p_id=ANY(h.record_ids) AND h.released_at IS NULL AND h.expires_at>pg_catalog.now());
$fn$;
CREATE OR REPLACE FUNCTION public.legal_hold_read(p_hold uuid, p_record uuid, p_by uuid, p_purpose text, p_handed_to text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE found jsonb;
BEGIN
  IF public.records_staff(p_by) IS DISTINCT FROM true OR NOT EXISTS (SELECT 1 FROM public.restricted_readers r WHERE r.user_id=p_by AND r.reads='hold_copy') OR public.legal_hold_about(p_hold,p_by) THEN RAISE EXCEPTION 'legal_hold_not_allowed'; END IF;
  SELECT c.original INTO found FROM public.legal_hold_copies c JOIN public.legal_holds h ON h.id=c.hold_id WHERE c.hold_id=p_hold AND c.record_id=p_record AND h.released_at IS NULL AND h.expires_at>pg_catalog.now();
  IF found IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.restricted_access_log(who,what,record,purpose,handed_to) VALUES(p_by,'hold_copy',p_hold||'/'||p_record,p_purpose,p_handed_to); RETURN found;
END;$fn$;

-- ── Taking out what is over ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.retention_tombstones (
  table_name text NOT NULL, record_id uuid NOT NULL, action text NOT NULL CHECK (action IN ('strip','delete')), done_at timestamptz NOT NULL DEFAULT now(),
  -- Longer than any backup lives. How long that is has to be confirmed (backups_expire).
  forget_at timestamptz NOT NULL DEFAULT now() + interval '400 days', PRIMARY KEY (table_name, record_id, action)
);
CREATE TABLE IF NOT EXISTS public.retention_failures (
  table_name text NOT NULL, record_id uuid NOT NULL, action text NOT NULL CHECK (action IN ('strip','delete')), tries integer NOT NULL DEFAULT 1, error_code text NOT NULL CHECK (length(error_code)<=40),
  first_at timestamptz NOT NULL DEFAULT now(), next_try_at timestamptz NOT NULL, PRIMARY KEY (table_name, record_id, action)
);

-- Photos that somebody attached to a report. The row names them no more once its words are gone, so they are noted here first, and
-- the server removes the files afterwards. A failure loses none of them.
CREATE TABLE IF NOT EXISTS public.retention_files (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ref text NOT NULL CHECK (length(ref) BETWEEN 1 AND 2000), owner_id uuid, noted_at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION public.retention_files_due() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',f.id,'ref',f.ref,'owner',f.owner_id) ORDER BY f.noted_at),'[]') FROM (SELECT * FROM public.retention_files ORDER BY noted_at LIMIT 500) f
    WHERE public.market_feature_ready('retention') AND EXISTS (SELECT 1 FROM public.feature_flags x WHERE x.flag='retention_execution_enabled' AND x.enabled);
$fn$;
CREATE OR REPLACE FUNCTION public.retention_file_gone(p_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$ DELETE FROM public.retention_files WHERE id=p_id; $fn$;

-- ── Requests about personal data ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE CHECK (reference ~ '^PR-[0-9A-F]{10}$'),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('access','correct','erase','object','restrict','withdraw_consent')),
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  statement text CHECK (length(statement)<=3000),
  third_party boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now(),
  answer_due_at timestamptz NOT NULL,
  done_due_at timestamptz NOT NULL,
  longest_extension_days integer NOT NULL DEFAULT 0 CHECK (longest_extension_days BETWEEN 0 AND 60),
  answered_at timestamptz,
  extended_at timestamptz,
  extension_reason text CHECK (length(btrim(extension_reason)) BETWEEN 20 AND 1000),
  outcome text CHECK (outcome IN ('done','partly','refused')),
  outcome_reasons text CHECK (length(btrim(outcome_reasons)) BETWEEN 20 AND 3000),
  -- What was kept, why and until when: [{ what, why, until }]
  kept jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(kept)='array'),
  closed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  closed_at timestamptz,
  forget_at timestamptz,
  CONSTRAINT privacy_requests_closed CHECK ((outcome IS NULL)=(closed_at IS NULL) AND (outcome IS NULL)=(outcome_reasons IS NULL) AND (outcome IS NULL)=(forget_at IS NULL)),
  CONSTRAINT privacy_requests_log CHECK (forget_at IS NULL OR forget_at >= closed_at + interval '24 months'),
  CONSTRAINT privacy_requests_partly CHECK (outcome IS DISTINCT FROM 'partly' OR jsonb_array_length(kept)>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS privacy_requests_one_open ON public.privacy_requests (user_id, kind) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS privacy_requests_due ON public.privacy_requests (done_due_at) WHERE outcome IS NULL;
CREATE OR REPLACE FUNCTION public.privacy_request_step(p_id uuid, p_by uuid, p jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r public.privacy_requests; days integer := (p->>'days')::integer;
BEGIN
  IF public.records_staff(p_by) IS DISTINCT FROM true THEN RAISE EXCEPTION 'privacy_request_not_allowed'; END IF;
  SELECT * INTO r FROM public.privacy_requests WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR r.outcome IS NOT NULL THEN RETURN false; END IF;
  IF r.user_id=p_by THEN RAISE EXCEPTION 'privacy_request_not_allowed'; END IF;
  IF p->>'step'='answer' THEN UPDATE public.privacy_requests SET answered_at=coalesce(answered_at,pg_catalog.now()) WHERE id=p_id;
  ELSIF p->>'step'='extend' THEN
    -- Once, before the day is over, and never longer than the law of the country allows.
    IF r.extended_at IS NOT NULL OR days IS NULL OR days<1 OR days>r.longest_extension_days OR r.done_due_at<=pg_catalog.now() THEN RAISE EXCEPTION 'privacy_request_no_extension'; END IF;
    UPDATE public.privacy_requests SET extended_at=pg_catalog.now(), extension_reason=p->>'reason', done_due_at=done_due_at+pg_catalog.make_interval(days=>days), answered_at=coalesce(answered_at,pg_catalog.now()) WHERE id=p_id;
    IF length(btrim(coalesce(p->>'reason','')))<20 THEN RAISE EXCEPTION 'privacy_request_no_extension'; END IF;
  ELSIF p->>'step'='close' THEN
    -- "Everything is deleted" is no word of ours but a fact: the account is gone. Anything less is `partly`, with what stays.
    IF r.kind='erase' AND p->>'outcome'='done' AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id=r.user_id) THEN RAISE EXCEPTION 'privacy_request_not_erased'; END IF;
    UPDATE public.privacy_requests SET outcome=p->>'outcome', outcome_reasons=p->>'reasons', kept=coalesce(p->'kept','[]'), closed_by=p_by, closed_at=pg_catalog.now(), answered_at=coalesce(answered_at,pg_catalog.now()), forget_at=pg_catalog.now()+interval '24 months' WHERE id=p_id;
    -- An accepted objection takes the person out of the matching at once, if that is installed. So does a consent that was withdrawn,
    -- and a request to limit the use.
    IF r.kind IN ('object','withdraw_consent','restrict') AND p->>'outcome' IN ('done','partly') AND r.user_id IS NOT NULL AND to_regclass('public.matching_exclusions') IS NOT NULL THEN
      EXECUTE 'INSERT INTO public.matching_exclusions(user_id,accepted_by) VALUES($1,$2) ON CONFLICT DO NOTHING' USING r.user_id,p_by;
      EXECUTE 'UPDATE public.safety_matches SET state=''ended'' WHERE user_id=$1 AND state=''review''' USING r.user_id; END IF;
  ELSE RAISE EXCEPTION 'privacy_request_unknown'; END IF;
  IF r.user_id IS NOT NULL THEN
    INSERT INTO public.notifications(user_id,category,event_type,priority,title,body,action_url,source_type,source_id,metadata)
      VALUES(r.user_id,'account','admin.account_notice','urgent','Your request '||r.reference,coalesce(p->>'reasons',p->>'reason','We are working on your request.')||coalesce((SELECT string_agg(' We keep '||(k->>'what')||' until '||(k->>'until')||', because '||(k->>'why')||'.','') FROM pg_catalog.jsonb_array_elements(coalesce(p->'kept','[]')) k),''),'/privacy-requests','privacy_request',r.id::text,'{}'); END IF;
  RETURN true;
END;$fn$;

-- A child safety incident keeps every report about the same thing and the same account. It lies in a change of its own.
CREATE OR REPLACE FUNCTION public.retention_needed_by_check(p_report uuid, p_target uuid, p_account uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE yes boolean := false;
BEGIN
  IF to_regclass('public.child_safety_incidents') IS NULL THEN RETURN false; END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.child_safety_incidents i WHERE (i.report_id=$1 OR i.subject_id=$2 OR i.account_id IN ($2,$3)) AND (i.state=''triage'' OR public.child_safety_held(i.id)))' INTO yes USING p_report,p_target,p_account; RETURN yes;
END;$fn$;
-- One thing at a time, and only these. Each asks again whether it is due, held, or needed by an open appeal or a safety check.
-- `p_again`: it was taken out once, and a restored backup brought it back. Then the day does not count any more, only what holds it.
CREATE OR REPLACE FUNCTION public.retention_apply(p_table text, p_id uuid, p_action text, p_again boolean DEFAULT false) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE closed timestamptz; n integer; report uuid; whom uuid; about uuid; longer boolean := false;
BEGIN
  IF public.market_feature_ready('retention') IS DISTINCT FROM true OR NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag='retention_execution_enabled' AND f.enabled) THEN RAISE EXCEPTION 'retention_is_off'; END IF;
  IF p_again AND NOT EXISTS (SELECT 1 FROM public.retention_tombstones t WHERE t.table_name=p_table AND t.record_id=p_id AND t.action=p_action) THEN RETURN 'not_due'; END IF;
  IF public.legal_hold_on(p_table,p_id) THEN RETURN 'held'; END IF;
  IF p_table IN ('reports','telegraph_report_evidence','report_evidence') THEN
    report := CASE p_table WHEN 'reports' THEN p_id WHEN 'report_evidence' THEN (SELECT e.report_id FROM public.report_evidence e WHERE e.id=p_id) ELSE (SELECT e.report_id FROM public.telegraph_report_evidence e WHERE e.id=p_id) END;
    SELECT CASE WHEN r.status='dismissed' THEN r.reviewed_at END, r.target_id INTO closed, whom FROM public.reports r WHERE r.id=report FOR UPDATE; IF NOT FOUND THEN RETURN 'gone'; END IF;
    SELECT EXISTS (SELECT 1 FROM public.telegraph_report_evidence e WHERE e.report_id=report AND (p_table<>'telegraph_report_evidence' OR e.id=p_id) AND e.retention_until>pg_catalog.now()), (SELECT e.author_id FROM public.telegraph_report_evidence e WHERE e.report_id=report AND e.author_id IS NOT NULL LIMIT 1) INTO longer, about;
  ELSIF p_table='moderation_reports' THEN
    SELECT CASE WHEN r.status='dismissed' THEN r.resolved_at END, r.subject_id, r.subject_user_id INTO closed, whom, about FROM public.moderation_reports r WHERE r.id=p_id FOR UPDATE; IF NOT FOUND THEN RETURN 'gone'; END IF; report := p_id;
  END IF;
  IF report IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.appeals a WHERE a.appellant_id IN (whom,about) AND a.state::text IN ('submitted','under_review')) THEN RETURN 'appeal_open'; END IF;
    IF public.retention_needed_by_check(report,whom,about) THEN RETURN 'held'; END IF;
    -- Evidence of a message has a day of its own, and that can be later.
    IF longer THEN RETURN 'held'; END IF;
    -- A report that is open again in a restored backup is decided again, and nobody takes it out by a line of a log.
    IF closed IS NULL OR (NOT p_again AND closed>pg_catalog.now()-CASE p_action WHEN 'strip' THEN interval '30 days' ELSE interval '180 days' END) THEN RETURN 'not_due'; END IF;
  END IF;
  IF p_table='telegraph_report_evidence' AND p_action='strip' THEN UPDATE public.telegraph_report_evidence SET body_snapshot=NULL, media_url_snapshot=NULL, context=NULL WHERE id=p_id;
  ELSIF p_table='report_evidence' AND p_action='strip' THEN UPDATE public.report_evidence SET content_ref=NULL, metadata='{}' WHERE id=p_id;
  ELSIF p_table='reports' AND p_action='strip' THEN UPDATE public.reports SET reason_detail=NULL, moderation_notes=NULL, notes=NULL WHERE id=p_id;
  ELSIF p_table='reports' AND p_action='delete' THEN
    IF EXISTS (SELECT 1 FROM public.telegraph_report_evidence e WHERE e.report_id=p_id AND public.legal_hold_on('telegraph_report_evidence',e.id)) OR EXISTS (SELECT 1 FROM public.report_evidence e WHERE e.report_id=p_id AND public.legal_hold_on('report_evidence',e.id)) THEN RETURN 'held'; END IF;
    DELETE FROM public.report_evidence WHERE report_id=p_id; DELETE FROM public.reports WHERE id=p_id;
  ELSIF p_table='moderation_reports' AND p_action='strip' THEN
    INSERT INTO public.retention_files(ref,owner_id) SELECT x.ref,x.reporter_id FROM (SELECT r.image_url AS ref,r.reporter_id FROM public.moderation_reports r WHERE r.id=p_id UNION SELECT (pg_catalog.regexp_matches(r.details,'^Photo: (\S+)$','gn'))[1],r.reporter_id FROM public.moderation_reports r WHERE r.id=p_id) x WHERE x.ref IS NOT NULL;
    DELETE FROM public.moderation_report_captures WHERE report_id=p_id; UPDATE public.moderation_reports SET details=NULL, resolver_note=NULL, image_url=NULL WHERE id=p_id;
  ELSIF p_table='moderation_reports' AND p_action='delete' THEN
    IF EXISTS (SELECT 1 FROM public.moderation_reports r WHERE r.id=p_id AND (r.image_url IS NOT NULL OR r.details IS NOT NULL)) THEN RETURN 'words_first'; END IF; -- its photos are noted by that step
    DELETE FROM public.moderation_reports WHERE id=p_id;
  ELSIF p_table='privacy_requests' AND p_action='strip' THEN
    UPDATE public.privacy_requests SET statement=NULL WHERE id=p_id AND closed_at<=pg_catalog.now()-interval '30 days';
  ELSIF p_table='privacy_requests' AND p_action='delete' THEN
    DELETE FROM public.privacy_requests WHERE id=p_id AND forget_at<=pg_catalog.now();
  ELSE RAISE EXCEPTION 'retention_unknown: % %',p_table,p_action; END IF;
  GET DIAGNOSTICS n=ROW_COUNT; IF n=0 THEN RETURN 'gone'; END IF;
  INSERT INTO public.retention_tombstones(table_name,record_id,action) VALUES(p_table,p_id,p_action) ON CONFLICT DO NOTHING;
  DELETE FROM public.retention_failures WHERE table_name=p_table AND record_id=p_id AND action=p_action;
  RETURN 'done';
END;$fn$;
CREATE OR REPLACE FUNCTION public.retention_failed(p_table text, p_id uuid, p_action text, p_code text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  INSERT INTO public.retention_failures AS f(table_name,record_id,action,error_code,next_try_at) VALUES(p_table,p_id,p_action,left(coalesce(p_code,'unknown'),40),pg_catalog.now()+interval '1 hour')
    ON CONFLICT (table_name,record_id,action) DO UPDATE SET tries=f.tries+1, error_code=excluded.error_code, next_try_at=pg_catalog.now()+least(f.tries*interval '6 hours',interval '3 days') RETURNING next_try_at;
$fn$;
-- What has run out here goes by itself: the copies of a hold that is over, and old tombstones.
CREATE OR REPLACE FUNCTION public.records_forget() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE gone integer := 0; n integer;
BEGIN
  IF public.market_feature_ready('retention') IS DISTINCT FROM true OR NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag='retention_execution_enabled' AND f.enabled) THEN RAISE EXCEPTION 'retention_is_off'; END IF;
  DELETE FROM public.legal_hold_copies c USING public.legal_holds h WHERE h.id=c.hold_id AND (h.expires_at<=pg_catalog.now() OR h.released_at IS NOT NULL); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  DELETE FROM public.retention_tombstones WHERE forget_at<=pg_catalog.now(); GET DIAGNOSTICS n=ROW_COUNT; gone := gone+n;
  DELETE FROM public.staff_identities WHERE needed_until<(pg_catalog.now() AT TIME ZONE 'UTC')::date; GET DIAGNOSTICS n=ROW_COUNT; RETURN gone+n;
END;$fn$;

-- The files of a hold that is over. The server removes them, and then says so.
CREATE OR REPLACE FUNCTION public.legal_hold_files_over() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('hold',h.id,'files',h.files)),'[]') FROM public.legal_holds h WHERE (h.released_at IS NOT NULL OR h.expires_at<=pg_catalog.now()) AND h.files<>'[]' AND h.files_removed_at IS NULL
    AND public.market_feature_ready('retention') AND EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag='retention_execution_enabled' AND f.enabled);
$fn$;
CREATE OR REPLACE FUNCTION public.legal_hold_files_gone(p_hold uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  WITH done AS (UPDATE public.legal_holds SET files_removed_at=pg_catalog.now() WHERE id=p_hold AND (released_at IS NOT NULL OR expires_at<=pg_catalog.now()) AND files_removed_at IS NULL RETURNING 1) SELECT EXISTS (SELECT 1 FROM done);
$fn$;

-- ── After a backup was restored ─────────────────────────────────────────────
-- A restored database knows nothing of what happened after the backup, and the list of what was taken out is in it. So the server
-- writes every line of this list into its own log as well, which lies elsewhere. Numbers only, nobody's name.
CREATE OR REPLACE FUNCTION public.restore_list(p_since timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE taken jsonb; ended jsonb := '[]'; lifted jsonb := '[]'; objected jsonb := '[]';
BEGIN
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('table',t.table_name,'id',t.record_id,'action',t.action,'at',t.done_at) ORDER BY t.done_at),'[]') INTO taken FROM public.retention_tombstones t WHERE t.done_at>p_since;
  IF to_regclass('public.safety_cases') IS NOT NULL THEN
    EXECUTE 'SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''table'',''safety_cases'',''id'',c.case_ref,''action'',c.ended_why,''at'',c.ended_at) ORDER BY c.ended_at),''[]'') FROM public.safety_cases c WHERE c.ended_at>$1' INTO ended USING p_since;
    EXECUTE 'SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''table'',''safety_restrictions'',''id'',r.case_number,''action'',r.state,''at'',r.ended_at) ORDER BY r.ended_at),''[]'') FROM public.safety_restrictions r WHERE r.ended_at>$1' INTO lifted USING p_since;
    EXECUTE 'SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''table'',''matching_exclusions'',''id'',x.user_id,''action'',''objected'',''at'',x.accepted_at) ORDER BY x.accepted_at),''[]'') FROM public.matching_exclusions x WHERE x.accepted_at>$1' INTO objected USING p_since; END IF;
  RETURN taken||ended||lifted||objected;
END;$fn$;
-- One line of that list, on the restored database. A case and a restriction end again at once, with or without any switch: what was
-- wrong must not come back. What was taken out goes through retention_apply, with everything that it asks.
CREATE OR REPLACE FUNCTION public.restore_replay(p jsonb) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE done boolean;
BEGIN
  IF p->>'table'='safety_cases' THEN EXECUTE 'SELECT public.safety_case_end($1,$2)' INTO done USING p->>'id',p->>'action'; RETURN CASE WHEN done THEN 'done' ELSE 'gone' END;
  ELSIF p->>'table'='safety_restrictions' THEN EXECUTE 'SELECT public.safety_restriction_end(r.id,$2,NULL) FROM public.safety_restrictions r WHERE r.case_number=$1' INTO done USING p->>'id',p->>'action'; RETURN CASE WHEN done THEN 'done' ELSE 'gone' END;
  ELSIF p->>'table'='matching_exclusions' THEN EXECUTE 'WITH made AS (INSERT INTO public.matching_exclusions(user_id,accepted_at) SELECT u.id,$2 FROM auth.users u WHERE u.id=$1 ON CONFLICT DO NOTHING RETURNING 1) SELECT EXISTS (SELECT 1 FROM made)' INTO done USING (p->>'id')::uuid,(p->>'at')::timestamptz; RETURN CASE WHEN done THEN 'done' ELSE 'gone' END; END IF;
  IF p->>'table' NOT IN ('reports','report_evidence','telegraph_report_evidence','moderation_reports','privacy_requests') THEN RAISE EXCEPTION 'restore_unknown'; END IF;
  IF public.market_feature_ready('retention') IS DISTINCT FROM true OR NOT EXISTS (SELECT 1 FROM public.feature_flags f WHERE f.flag='retention_execution_enabled' AND f.enabled) THEN RAISE EXCEPTION 'retention_is_off'; END IF;
  INSERT INTO public.retention_tombstones(table_name,record_id,action,done_at) VALUES(p->>'table',(p->>'id')::uuid,p->>'action',(p->>'at')::timestamptz) ON CONFLICT DO NOTHING;
  RETURN public.retention_apply(p->>'table',(p->>'id')::uuid,p->>'action',true);
END;$fn$;

-- ── Who decided about money ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.staff_identities (
  staff_ref text PRIMARY KEY DEFAULT 'ST-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,10)) CHECK (staff_ref ~ '^ST-[0-9A-F]{10}$'),
  -- Without a key on the account on purpose: who approved a payment is found also after they left.
  staff_user_id uuid NOT NULL UNIQUE,
  name text,
  first_used_at timestamptz NOT NULL DEFAULT now(),
  -- Empty: nobody has said yet when it is over, so it stays.
  needed_until date
);
CREATE TABLE IF NOT EXISTS public.money_approvals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_ref text NOT NULL, role text NOT NULL, decided_at timestamptz NOT NULL DEFAULT now(),
  decision text NOT NULL, reason text NOT NULL, transaction_ref text NOT NULL, source_table text NOT NULL, source_id text NOT NULL,
  -- The moment that the row itself names, so that the same person can decide the same thing twice and both are here.
  decided_as_of timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS money_approvals_once ON public.money_approvals (source_table, source_id, decision, staff_ref, coalesce(decided_as_of,'-infinity'));
CREATE OR REPLACE TRIGGER money_approvals_only_grow BEFORE UPDATE OR DELETE ON public.money_approvals FOR EACH ROW EXECUTE FUNCTION public.restricted_log_only_grows();
-- Every table in which somebody of the team decides about money writes here by itself, whichever program made the decision.
-- Arguments: the columns of the person, the decision, the reason, the payment, the row's own number, and the moment. A payout
-- can be held, released and held again by the same person: then only the moment changes, and that is a new decision.
CREATE OR REPLACE FUNCTION public.money_approval_note() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE was jsonb := CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) END; is_now jsonb := to_jsonb(NEW); staff uuid := (is_now->>TG_ARGV[0])::uuid; ref text;
BEGIN
  IF staff IS NULL OR (TG_OP='UPDATE' AND was->>TG_ARGV[0] IS NOT DISTINCT FROM is_now->>TG_ARGV[0] AND (TG_ARGV[5]='' OR is_now->>TG_ARGV[5] IS NULL OR was->>TG_ARGV[5] IS NOT DISTINCT FROM is_now->>TG_ARGV[5])) THEN RETURN NULL; END IF;
  INSERT INTO public.staff_identities(staff_user_id,name) SELECT staff,(SELECT coalesce(p.full_name,p.display_name,p.name) FROM public.profiles p WHERE p.id=staff) ON CONFLICT (staff_user_id) DO NOTHING;
  SELECT s.staff_ref INTO STRICT ref FROM public.staff_identities s WHERE s.staff_user_id=staff;
  INSERT INTO public.money_approvals(staff_ref,role,decision,reason,transaction_ref,source_table,source_id,decided_as_of)
    VALUES(ref,coalesce((SELECT p.role FROM public.profiles p WHERE p.id=staff),'unknown'),TG_TABLE_NAME||'.'||coalesce(is_now->>TG_ARGV[1],TG_ARGV[1]),coalesce(nullif(btrim(is_now->>TG_ARGV[2]),''),'No reason was recorded.'),coalesce(is_now->>TG_ARGV[3],TG_TABLE_NAME||':'||coalesce(is_now->>TG_ARGV[4],'none')),TG_TABLE_NAME,coalesce(is_now->>TG_ARGV[4],'none'),CASE WHEN TG_ARGV[5]<>'' THEN (is_now->>TG_ARGV[5])::timestamptz END) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;$fn$;
DO $money$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('rab_finance_decisions','INSERT','operator_id','kind','reason','payment_id','id',''),('rab_payout_reconciliations','INSERT','operator_id','outcome','reason','payout_id','id',''),('rab_refund_reconciliations','INSERT','operator_id','outcome','reason','refund_id','id',''),
      ('rab_segment_decisions','INSERT','decided_by','decided','reference','booking_id','booking_id',''),('trail_fare_outside_returns','INSERT','recorded_by','answer','case_ref','instruction','id',''),('rab_payout_responsibility','INSERT','recorded_by','disposition','reference','payment_id','payment_id',''),
      ('rent_buddy_payouts','INSERT OR UPDATE','released_by','released','notes','booking_id','id','released_at'),('rent_buddy_payouts','INSERT OR UPDATE','held_by','held','hold_reason','booking_id','id','held_at'),
      ('rent_buddy_monthly_payouts','INSERT OR UPDATE','released_by','released','release_reason','payout_ref','id','released_at'),('rent_buddy_monthly_payouts','INSERT OR UPDATE','held_by','held','hold_reason','payout_ref','id','held_at')) v(tab,ev,staff,decision,reason,payment,own,moment) LOOP
    IF to_regclass('public.'||t.tab) IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (records_and_requests): % is missing',t.tab; END IF;
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.money_approval_note(%L,%L,%L,%L,%L,%L)','money_note_'||t.staff,t.ev,t.tab,t.staff,t.decision,t.reason,t.payment,t.own,t.moment);
  END LOOP;
END $money$;
CREATE OR REPLACE FUNCTION public.staff_identity_read(p_ref text, p_by uuid, p_purpose text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE found jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.restricted_readers r WHERE r.user_id=p_by AND r.reads='staff_identity') OR public.records_staff(p_by) IS DISTINCT FROM true THEN RAISE EXCEPTION 'restricted_not_allowed'; END IF;
  SELECT pg_catalog.jsonb_build_object('staff_ref',s.staff_ref,'name',s.name,'needed_until',s.needed_until) INTO found FROM public.staff_identities s WHERE s.staff_ref=p_ref; IF found IS NULL THEN RETURN NULL; END IF;
  INSERT INTO public.restricted_access_log(who,what,record,purpose) VALUES(p_by,'staff_identity',p_ref,p_purpose); RETURN found;
END;$fn$;

-- ── What tax rules need about a Buddy ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.seller_tax_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Without a key on the account: a duty can outlive the public page. The number stays here only.
  seller_user_id uuid NOT NULL,
  market text NOT NULL CHECK (market IN ('US','VN','JP','PH','TH')),
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 2 AND 200),
  tax_residence text NOT NULL CHECK (tax_residence ~ '^[A-Z]{2}$'),
  -- Sealed by the server (AES-256-GCM). The key is not in the database.
  tax_id_sealed text CHECK (tax_id_sealed ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  provider_reference text CHECK (length(provider_reference)<=200),
  verified_at timestamptz,
  -- After the last payment is settled only a purpose of tax opens it.
  settled_at timestamptz,
  keep_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A corrected record takes its place, and the earlier one stays: a form that was filed rests on it.
  replaced_at timestamptz,
  -- Bank details stay with the payment provider: nothing that looks like an account or a card number.
  CONSTRAINT seller_tax_records_no_bank CHECK (provider_reference !~ '\d{9,}' AND legal_name !~ '\d{6,}')
);
CREATE UNIQUE INDEX IF NOT EXISTS seller_tax_records_now ON public.seller_tax_records (seller_user_id, market) WHERE replaced_at IS NULL;
-- A Buddy gives or corrects their own record. A corrected one is not verified any more, and one that was closed stays closed: only
-- the team opens it again.
CREATE OR REPLACE FUNCTION public.seller_tax_write(p_seller uuid, p_market text, p_name text, p_residence text, p_sealed text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE before public.seller_tax_records;
BEGIN
  IF public.market_feature_ready('payments') IS DISTINCT FROM true THEN RAISE EXCEPTION 'market_feature_not_ready: payments'; END IF;
  UPDATE public.seller_tax_records SET replaced_at=pg_catalog.now() WHERE seller_user_id=p_seller AND market=p_market AND replaced_at IS NULL RETURNING * INTO before;
  INSERT INTO public.seller_tax_records(seller_user_id,market,legal_name,tax_residence,tax_id_sealed,provider_reference,settled_at,keep_until) VALUES(p_seller,p_market,p_name,p_residence,coalesce(p_sealed,before.tax_id_sealed),before.provider_reference,before.settled_at,before.keep_until);
END;$fn$;
-- `verified`: somebody compared it with a document at the provider. `settled`: the last payment is done, and from then on only a purpose of
-- tax opens it. `reopened`: the Buddy works again. Each of them is written down.
CREATE OR REPLACE FUNCTION public.seller_tax_step(p_seller uuid, p_market text, p_by uuid, p_step text, p_reference text DEFAULT NULL) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF public.records_staff(p_by) IS DISTINCT FROM true OR p_by=p_seller THEN RAISE EXCEPTION 'restricted_not_allowed'; END IF;
  IF p_step='verified' THEN UPDATE public.seller_tax_records SET verified_at=pg_catalog.now(), provider_reference=coalesce(p_reference,provider_reference) WHERE seller_user_id=p_seller AND market=p_market AND replaced_at IS NULL AND settled_at IS NULL;
  ELSIF p_step='settled' THEN UPDATE public.seller_tax_records SET settled_at=pg_catalog.now() WHERE seller_user_id=p_seller AND market=p_market AND replaced_at IS NULL AND settled_at IS NULL;
  ELSIF p_step='reopened' THEN UPDATE public.seller_tax_records SET settled_at=NULL WHERE seller_user_id=p_seller AND market=p_market AND replaced_at IS NULL AND settled_at IS NOT NULL;
  ELSE RAISE EXCEPTION 'seller_tax_unknown_step'; END IF;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.restricted_access_log(who,what,record,purpose) VALUES(p_by,'seller_tax_'||p_step,p_seller||'/'||p_market,'The step itself: '||p_step); RETURN true;
END;$fn$;
-- What a Buddy sees of their own. Not the number, and not whether anybody has read it.
CREATE OR REPLACE FUNCTION public.seller_tax_mine(p_seller uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('market',t.market,'legal_name',t.legal_name,'tax_residence',t.tax_residence,'has_tax_id',t.tax_id_sealed IS NOT NULL,'verified',t.verified_at IS NOT NULL) ORDER BY t.market),'[]') FROM public.seller_tax_records t WHERE t.seller_user_id=p_seller AND t.replaced_at IS NULL;
$fn$;
CREATE OR REPLACE FUNCTION public.seller_tax_read(p_seller uuid, p_market text, p_by uuid, p_use text, p_purpose text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r public.seller_tax_records;
BEGIN
  IF public.records_staff(p_by) IS DISTINCT FROM true OR p_by=p_seller OR p_use NOT IN ('operations','tax') OR (p_use='tax' AND NOT EXISTS (SELECT 1 FROM public.restricted_readers x WHERE x.user_id=p_by AND x.reads='seller_tax')) THEN RAISE EXCEPTION 'restricted_not_allowed'; END IF;
  SELECT * INTO r FROM public.seller_tax_records t WHERE t.seller_user_id=p_seller AND t.market=p_market AND t.replaced_at IS NULL; IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_use='operations' AND r.settled_at IS NOT NULL THEN RAISE EXCEPTION 'seller_tax_settled'; END IF;
  INSERT INTO public.restricted_access_log(who,what,record,purpose) VALUES(p_by,'seller_tax',r.id::text,p_use||': '||p_purpose);
  RETURN pg_catalog.jsonb_build_object('legal_name',r.legal_name,'tax_residence',r.tax_residence,'verified_at',r.verified_at,'provider_reference',r.provider_reference) || CASE WHEN p_use='tax' THEN pg_catalog.jsonb_build_object('tax_id_sealed',r.tax_id_sealed,'earlier',(SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('legal_name',t.legal_name,'tax_residence',t.tax_residence,'verified_at',t.verified_at,'settled_at',t.settled_at,'replaced_at',t.replaced_at,'tax_id_sealed',t.tax_id_sealed) ORDER BY t.replaced_at DESC),'[]')
      FROM public.seller_tax_records t WHERE t.seller_user_id=p_seller AND t.market=p_market AND t.replaced_at IS NOT NULL)) ELSE '{}' END;
END;$fn$;

DO $rights$
DECLARE t text; f regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY['restricted_access_log','restricted_readers','legal_holds','legal_hold_copies','retention_tombstones','retention_failures','retention_files','privacy_requests','staff_identities','money_approvals','seller_tax_records'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated,service_role',t); END LOOP;
  -- The server may look at the lists. The copies, the names behind a reference and the tax records it gets only through the functions that log it.
  GRANT SELECT ON public.legal_holds, public.retention_tombstones, public.retention_failures, public.privacy_requests, public.money_approvals, public.restricted_access_log TO service_role;
  GRANT INSERT ON public.privacy_requests TO service_role;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY(ARRAY['records_staff','restricted_log_only_grows','legal_hold_place','legal_hold_about','legal_hold_people','retention_files_due','retention_file_gone','legal_hold_files_set','legal_hold_files_over','legal_hold_files_gone','legal_hold_review','retention_needed_by_check','restore_list','restore_replay','seller_tax_write','seller_tax_step','seller_tax_mine','legal_hold_on','legal_hold_read','privacy_request_step','retention_apply','retention_failed','records_forget','money_approval_note','staff_identity_read','seller_tax_read']) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',f);
    IF f::text !~ '(records_staff|legal_hold_about|legal_hold_people|retention_needed_by_check|restricted_log_only_grows|money_approval_note)\(' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f); END IF; END LOOP;
END $rights$;
COMMENT ON TABLE public.legal_holds IS 'Keeps particular records for a named reason until a day. Never a whole account. Server only.';
COMMENT ON TABLE public.staff_identities IS 'Who a staff reference is. Restricted: read through staff_identity_read(), which logs it.';
COMMIT;
