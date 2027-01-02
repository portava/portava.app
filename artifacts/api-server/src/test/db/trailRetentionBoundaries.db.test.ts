import { pr827Root } from "./replayHistory.js";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.js";

it("4066 applies the display, decision and audit cutoffs before a purge and preserves held evidence", { skip: !HAVE_DB || !pr827Root }, () => {
  exec(`BEGIN;
    SET LOCAL plpgsql.check_asserts = on;
    SET LOCAL timezone = 'Pacific/Auckland';
    UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_trail_record_retention_enabled';
    DO $test$
    DECLARE
      trail uuid := gen_random_uuid(); owner_id uuid := gen_random_uuid(); who uuid := gen_random_uuid();
      source uuid := gen_random_uuid(); expired uuid := gen_random_uuid(); recent uuid := gen_random_uuid();
      unresolved uuid := gen_random_uuid(); held uuid := gen_random_uuid(); released uuid := gen_random_uuid();
      present uuid := gen_random_uuid(); cutoff timestamptz := statement_timestamp();
      today date := (cutoff AT TIME ZONE 'UTC')::date; anniversary timestamptz; inside_window timestamptz;
      payload jsonb; events jsonb; client_role text;
    BEGIN
      FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
        ASSERT NOT has_table_privilege(client_role,'public.trail_suggestions_for_decision','SELECT');
        ASSERT NOT has_function_privilege(client_role,'public.read_trail_admin_audit(uuid,uuid)','EXECUTE');
        ASSERT NOT has_function_privilege(client_role,'public.trail_decide_suggestion(uuid,uuid,text)','EXECUTE');
        ASSERT NOT has_function_privilege(client_role,'public.trail_record_member_exposures(uuid,jsonb,timestamptz)','EXECUTE');
      END LOOP;
      ASSERT has_table_privilege('service_role','public.trail_suggestions_for_decision','SELECT');
      ASSERT NOT has_table_privilege('service_role','public.discovery_admin_audit_events','SELECT');
      ASSERT NOT has_table_privilege('service_role','public.discovery_admin_audit_holds','SELECT');
      ASSERT NOT has_table_privilege('service_role','public.trail_suggestions_for_decision','UPDATE');
      INSERT INTO auth.users(id,email) VALUES (who,who||'@local.test'),(owner_id,owner_id||'@local.test');
      INSERT INTO public.profiles(id,name,handle,role) VALUES (who,'QA Staff','qa_'||left(who::text,8),'admin'),
        (owner_id,'QA Owner','qa_'||left(owner_id::text,8),'user');
      INSERT INTO public.trails(id,slug,title) VALUES (trail,'qa-'||trail,'QA Retention');
      payload := jsonb_build_array(jsonb_build_object('source_type','place','source_id',source));
      ASSERT public.trail_record_member_exposures(trail,payload,(today-30)::timestamp AT TIME ZONE 'UTC')=1;
      ASSERT public.trail_record_member_exposures(trail,payload,((today-30)::timestamp AT TIME ZONE 'UTC') - interval '1 microsecond')=0;
      ASSERT public.trail_record_member_exposures(trail,payload,((today+1)::timestamp AT TIME ZONE 'UTC'))=0;

      -- Simulate data written by 3487 before upgrading. Installation and a
      -- late replay must leave its original count intact until the purge.
      ALTER TABLE public.trail_member_exposures DISABLE TRIGGER check_trail_exposure_day;
      INSERT INTO public.trail_member_exposures VALUES (trail,'place',source,today-31,5,now());
      ALTER TABLE public.trail_member_exposures ENABLE TRIGGER check_trail_exposure_day;
      ASSERT public.trail_record_member_exposures(trail,payload,(today-31)::timestamp AT TIME ZONE 'UTC')=0;
      ASSERT (SELECT impressions FROM public.trail_member_exposures WHERE trail_id=trail AND served_on=today-31)=5;

      INSERT INTO public.trail_content_suggestions(id,owner_id,trail_id,source_type,source_id,relationship,state,created_at,decided_at)
        VALUES(expired,owner_id,trail,'place',gen_random_uuid(),'supporting','accepted',cutoff-interval '1 year',cutoff-interval '2160 hours'),
              (recent,owner_id,trail,'place',gen_random_uuid(),'supporting','declined',cutoff-interval '1 year',cutoff-interval '2160 hours'+interval '1 microsecond'),
              (unresolved,owner_id,trail,'place',gen_random_uuid(),'supporting','pending',cutoff-interval '1 year',NULL);
      ASSERT NOT EXISTS(SELECT FROM public.trail_suggestions_for_decision WHERE id=expired);
      ASSERT (SELECT count(*) FROM public.trail_suggestions_for_decision WHERE id IN(recent,unresolved))=2;
      ASSERT public.trail_decide_suggestion(expired,owner_id,'accept')='unknown';
      ASSERT public.trail_decide_suggestion(expired,owner_id,'decline')='unknown';
      ASSERT public.trail_decide_suggestion(recent,owner_id,'decline')='declined';
      ASSERT public.trail_decide_suggestion(unresolved,who,'decline')='unknown';
      ASSERT public.trail_decide_suggestion(unresolved,owner_id,'decline')='declined';
      ASSERT NOT EXISTS(SELECT FROM public.content_trails WHERE trail_id=trail);

      anniversary := ((cutoff AT TIME ZONE 'UTC')-interval '12 months') AT TIME ZONE 'UTC';
      -- February 29 has no matching calendar date in the preceding year.
      inside_window := CASE WHEN (anniversary AT TIME ZONE 'UTC') + interval '12 months' = cutoff AT TIME ZONE 'UTC'
        THEN anniversary + interval '1 microsecond' ELSE anniversary + interval '24 hours' END;
      INSERT INTO public.discovery_admin_audit_events(id,action,subject_kind,subject_id,reason,idempotency_key,created_at)
        VALUES (released,'trail_curate','trail',trail::text,'expired-unheld',released::text,anniversary),
               (held,'trail_curate','trail',trail::text,'held-evidence',held::text,anniversary-interval '1 day'),
               (present,'trail_curate','trail',trail::text,'current',present::text,inside_window);
      INSERT INTO public.discovery_admin_audit_holds(audit_id,document_ref) VALUES(held,'private-case-reference');
      ASSERT public.read_trail_admin_audit(who,trail)->>'outcome'='forbidden';
      INSERT INTO public.trail_audit_staff_assignments(trail_id,staff_id,expires_at) VALUES(trail,who,cutoff+interval '1 hour');
      events := public.read_trail_admin_audit(who,trail)->'events';
      ASSERT jsonb_array_length(events)=2 AND events::text LIKE '%held-evidence%' AND events::text LIKE '%current%';
      ASSERT events::text NOT LIKE '%expired-unheld%' AND events::text NOT LIKE '%private-case-reference%';
      ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(events) e,
        LATERAL jsonb_object_keys(e) k WHERE k NOT IN ('actor_user_id','action','subject_kind','subject_id','related_id','created_at','reason','outcome'));
      DELETE FROM public.discovery_admin_audit_holds WHERE audit_id=held;
      ASSERT jsonb_array_length(public.read_trail_admin_audit(who,trail)->'events')=1;
      ASSERT public.prune_discovery_trail_records()->>'status'='disabled';
      ASSERT EXISTS(SELECT FROM public.discovery_admin_audit_events WHERE id=held);
      ASSERT EXISTS(SELECT FROM public.trail_content_suggestions WHERE id=expired);
      UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_trail_record_retention_enabled';
      ASSERT public.prune_discovery_trail_records()->>'status'='pruned';
      ASSERT NOT EXISTS(SELECT FROM public.discovery_admin_audit_events WHERE id IN (held,released));
      ASSERT NOT EXISTS(SELECT FROM public.trail_content_suggestions WHERE id=expired);
      ASSERT NOT EXISTS(SELECT FROM public.trail_member_exposures WHERE trail_id=trail AND served_on=today-31);
      ASSERT EXISTS(SELECT FROM public.trail_member_exposures WHERE trail_id=trail AND served_on=today-30);
    END $test$;
    ROLLBACK;`);
});
