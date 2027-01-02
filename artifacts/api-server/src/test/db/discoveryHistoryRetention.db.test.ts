import { pr827Root } from "./replayHistory.js";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { exec, HAVE_DB } from "./localDb.js";

describe("Discovery daily aggregates and Trail retention", { skip: !HAVE_DB || !pr827Root }, () => {
  it("defaults both jobs off and keeps all history and legal holds inaccessible to client roles", () => {
    exec(`BEGIN; SET LOCAL plpgsql.check_asserts=on;
      UPDATE public.feature_flags SET enabled=false WHERE flag IN ('discovery_daily_trend_history_enabled','discovery_trail_record_retention_enabled');
      DO $$ BEGIN
        ASSERT public.refresh_discovery_daily_trend_history()->>'status'='disabled';
        ASSERT public.prune_discovery_trail_records()->>'status'='disabled';
        ASSERT NOT has_table_privilege('anon','public.discovery_daily_trend_counts','SELECT')
          AND NOT has_table_privilege('authenticated','public.discovery_daily_trend_counts','SELECT');
        ASSERT NOT has_table_privilege('service_role','public.discovery_admin_audit_holds','INSERT');
        ASSERT NOT has_function_privilege('authenticated','public.prune_discovery_trail_records()','EXECUTE');
      END $$; ROLLBACK;`);
  });

  it("aggregates each closed UTC display day once, checks independent travelers, and invalidates a changed zone", () => {
    exec(`BEGIN; SET LOCAL plpgsql.check_asserts=on;
      SET LOCAL timezone='UTC';
      UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_daily_trend_history_enabled';
      INSERT INTO public.discovery_places(id,name,city,neighborhood,category,place_type,status,lat,lng)
      VALUES ('30111111-1111-4000-8000-000000000001','QA daily east','QaDaily','East','food','cafe','active',-10,-130),
             ('30111111-1111-4000-8000-000000000002','QA daily west','QaDaily','West','food','cafe','active',-11,-131);
      INSERT INTO auth.users(id) SELECT ('30111111-1111-4000-9000-'||lpad(i::text,12,'0'))::uuid FROM generate_series(1,15) i;
      INSERT INTO public.rank_events(user_id,item_id,item_kind,position,surface,served_at)
        SELECT ('30111111-1111-4000-9000-'||lpad(i::text,12,'0'))::uuid, 'db/30111111-1111-4000-8000-000000000001','place',0,'discovery',current_date-ago + time '10:00'
        FROM generate_series(1,15) i CROSS JOIN (VALUES (0),(1),(30),(31)) days(ago);
      INSERT INTO public.rank_events(user_id,item_id,item_kind,position,surface,served_at)
        SELECT ('30111111-1111-4000-9000-'||lpad(i::text,12,'0'))::uuid, 'db/30111111-1111-4000-8000-000000000002','place',0,'discovery',current_date-1 + time '11:00'
        FROM generate_series(1,14) i CROSS JOIN generate_series(1,2);
      DELETE FROM public.discovery_daily_trend_days;
      DELETE FROM public.discovery_daily_trend_counts;
      SELECT public.refresh_discovery_daily_trend_history();
      DO $$ BEGIN
        ASSERT (SELECT count(*) FROM public.discovery_daily_trend_counts WHERE subject_key IN ('30111111-1111-4000-8000-000000000001','n:qadaily:east')
          AND day IN (current_date-1,current_date-30) AND impressions=15 AND travelers=15)=4;
        ASSERT NOT EXISTS (SELECT FROM public.discovery_daily_trend_counts WHERE day < current_date-30 OR day >= current_date OR subject_key IN ('30111111-1111-4000-8000-000000000002','n:qadaily:west'));
        ASSERT public.refresh_discovery_daily_trend_history()->>'status'='current';
        ASSERT (SELECT count(*) FROM public.discovery_daily_trend_days)=30;
        ASSERT (SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema='public' AND table_name='discovery_daily_trend_counts')=ARRAY['day','kind','subject_key','impressions','travelers'];
      END $$;
      INSERT INTO public.protected_zones(category,shape,center_lat,center_lng,radius_meters,policy_ref) VALUES ('shelter','circle',-10,-130,100,'daily-history-local');
      DO $$ BEGIN ASSERT NOT EXISTS (SELECT FROM public.discovery_daily_trend_counts); END $$;
      SELECT public.refresh_discovery_daily_trend_history();
      DO $$ BEGIN ASSERT NOT EXISTS (SELECT FROM public.discovery_daily_trend_counts WHERE subject_key IN ('30111111-1111-4000-8000-000000000001','n:qadaily:east')); END $$;
      ROLLBACK;`);
  });

  it("expires by display day, resolution and action time; retains unresolved suggestions and documented audit holds", () => {
    exec(`BEGIN; SET LOCAL plpgsql.check_asserts=on; SET LOCAL timezone='UTC';
      UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_trail_record_retention_enabled';
      INSERT INTO public.trails(id,slug,title) VALUES ('30222222-2222-4000-8000-000000000001','qa-4048-retention','QA history');
      -- Model pre-4066 history, including a day the current writer now refuses.
      ALTER TABLE public.trail_member_exposures DISABLE TRIGGER check_trail_exposure_day;
      INSERT INTO public.trail_member_exposures(trail_id,source_type,source_id,served_on,impressions,updated_at)
      SELECT '30222222-2222-4000-8000-000000000001','place',gen_random_uuid(),current_date-d,1,now() FROM (VALUES(30),(31)) dates(d);
      ALTER TABLE public.trail_member_exposures ENABLE TRIGGER check_trail_exposure_day;
      INSERT INTO public.trail_content_suggestions(trail_id,source_type,source_id,relationship,state,decided_at)
      SELECT '30222222-2222-4000-8000-000000000001','place',gen_random_uuid(),'supporting',state,decided
      FROM (VALUES ('pending',NULL::timestamptz),('accepted',now()-interval '91 days'),('declined',now()-interval '89 days')) events(state,decided);
      INSERT INTO public.discovery_admin_audit_events(action,subject_kind,subject_id,reason,idempotency_key,created_at)
      SELECT 'trail_curate','trail','qa-history','qa-4048-'||label,'qa-4048-'||label,stamp FROM (VALUES
        ('expired',now()-interval '12 months 1 day'),('new',now()-interval '12 months'+interval '1 day'),('held',now()-interval '13 months')) events(label,stamp);
      INSERT INTO public.discovery_admin_audit_holds(audit_id,document_ref)
        SELECT id,'QA case 4048' FROM public.discovery_admin_audit_events WHERE reason='qa-4048-held';
      SET LOCAL ROLE service_role;
      SELECT public.prune_discovery_trail_records();
      RESET ROLE;
      DO $$ BEGIN
        ASSERT (SELECT count(*) FROM public.trail_member_exposures WHERE trail_id='30222222-2222-4000-8000-000000000001')=1;
        ASSERT EXISTS(SELECT FROM public.trail_member_exposures WHERE trail_id='30222222-2222-4000-8000-000000000001' AND served_on=current_date-30);
        ASSERT (SELECT array_agg(state ORDER BY state) FROM public.trail_content_suggestions WHERE trail_id='30222222-2222-4000-8000-000000000001')=ARRAY['declined','pending'];
        ASSERT (SELECT array_agg(reason ORDER BY reason) FROM public.discovery_admin_audit_events WHERE reason LIKE 'qa-4048-%')=ARRAY['qa-4048-held','qa-4048-new'];
        BEGIN UPDATE public.discovery_admin_audit_events SET reason='changed' WHERE reason='qa-4048-new'; RAISE EXCEPTION 'audit accepted a mutation'; EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN DELETE FROM public.discovery_admin_audit_events WHERE reason='qa-4048-new'; RAISE EXCEPTION 'deleted unexpired audit'; EXCEPTION WHEN check_violation THEN NULL; END;
      END $$;
      DELETE FROM public.discovery_admin_audit_holds WHERE document_ref='QA case 4048';
      SELECT public.prune_discovery_trail_records();
      DO $$ BEGIN ASSERT NOT EXISTS (SELECT FROM public.discovery_admin_audit_events WHERE reason='qa-4048-held'); END $$;
      ROLLBACK;`);
  });
});

describe("4053 migration of earlier audit rows", { skip: !HAVE_DB || !pr827Root }, () => {
  it("minimizes earlier unheld data, preserves held originals, recognizes old retries, and removes receipts on expiry", () => {
    const upgrade = readFileSync(new URL("../../migrations/4053_trail_audit_minimization.sql",import.meta.url),"utf8")
      .replace(/^BEGIN;\s*/, "").replace(/COMMIT;\s*$/, "");
    exec(`BEGIN; SET LOCAL plpgsql.check_asserts=on;
      -- Recreate the pre-4053 write interface with two synthetic historical rows.
      ALTER TABLE public.discovery_admin_audit_events DISABLE TRIGGER daae_minimize_insert;
      INSERT INTO public.discovery_admin_audit_events(id,action,subject_kind,subject_id,reason,detail,idempotency_key,created_at)
      VALUES ('40320000-0000-4000-8000-000000000001','trend_integrity_review','trail','40320000-0000-4000-8000-000000000003','legacy fixture',
        '{"request":{"subject_kind":"trail","verdict":"confirmed"},"evidence":{"raw":"private fixture"}}','legacy-4053-open',now()),
        ('40320000-0000-4000-8000-000000000002','trend_integrity_review','trail','40320000-0000-4000-8000-000000000003','legacy fixture',
        '{"request":{"subject_kind":"trail","verdict":"confirmed"},"evidence":{"raw":"private fixture"}}','legacy-4053-held',now()-interval '13 months');
      ALTER TABLE public.discovery_admin_audit_events ENABLE TRIGGER daae_minimize_insert;
      INSERT INTO public.discovery_admin_audit_holds(audit_id,document_ref) VALUES('40320000-0000-4000-8000-000000000002','4053 fixture hold');
      ${upgrade}
      INSERT INTO auth.users(id,email) VALUES ('40320000-0000-4000-8000-000000000004','4053-fixture@local.test');
      INSERT INTO public.profiles(id,handle,name,role) VALUES ('40320000-0000-4000-8000-000000000004','audit4053fixture','QA Staff','admin');
      INSERT INTO public.trail_audit_staff_assignments(trail_id,staff_id,expires_at)
        VALUES ('40320000-0000-4000-8000-000000000003','40320000-0000-4000-8000-000000000004',now()+interval '1 hour');
      DO $$ DECLARE held record; projected jsonb; BEGIN
        BEGIN TRUNCATE public.discovery_admin_audit_holds; RAISE EXCEPTION 'bulk hold release bypassed redaction'; EXCEPTION WHEN check_violation THEN NULL; END;
        projected := public.read_trail_admin_audit('40320000-0000-4000-8000-000000000004','40320000-0000-4000-8000-000000000003');
        ASSERT jsonb_array_length(projected->'events')=2 AND projected::text NOT LIKE '%private fixture%' AND projected::text NOT LIKE '%legacy-4053-held%';
        SELECT * INTO held FROM public.discovery_admin_audit_events WHERE id='40320000-0000-4000-8000-000000000002';
        ASSERT held.detail#>>'{evidence,raw}'='private fixture' AND held.idempotency_key='legacy-4053-held';
        ASSERT EXISTS(SELECT FROM public.discovery_admin_audit_events WHERE id='40320000-0000-4000-8000-000000000001'
          AND detail='{"outcome":"confirmed"}'::jsonb AND idempotency_key IS NULL);
        ASSERT public.discovery_admin_replay('legacy-4053-held','trend_integrity_review','40320000-0000-4000-8000-000000000003','{"subject_kind":"trail","verdict":"confirmed"}')='{"outcome":"replayed"}'::jsonb;
        ASSERT public.discovery_admin_replay('legacy-4053-open','trend_integrity_review','40320000-0000-4000-8000-000000000003','{"verdict":"confirmed","subject_kind":"trail"}')='{"outcome":"replayed"}'::jsonb;
        ASSERT public.discovery_admin_replay('legacy-4053-open','trend_integrity_review','40320000-0000-4000-8000-000000000003','{"subject_kind":"trail","verdict":"suspect"}')->>'reason'='idempotency_key_reused';
      END $$;
      UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_trail_record_retention_enabled';
      SELECT public.prune_discovery_trail_records();
      DO $$ BEGIN ASSERT EXISTS(SELECT FROM public.discovery_admin_replay_receipts WHERE audit_id='40320000-0000-4000-8000-000000000002'); END $$;
      DELETE FROM public.discovery_admin_audit_holds WHERE audit_id='40320000-0000-4000-8000-000000000002';
      DO $$ BEGIN ASSERT EXISTS(SELECT FROM public.discovery_admin_audit_events WHERE id='40320000-0000-4000-8000-000000000002' AND idempotency_key IS NULL AND detail='{"outcome":"confirmed"}'::jsonb); END $$;
      SELECT public.prune_discovery_trail_records();
      DO $$ BEGIN ASSERT NOT EXISTS(SELECT FROM public.discovery_admin_replay_receipts WHERE audit_id='40320000-0000-4000-8000-000000000002'); END $$;
      ROLLBACK;`);
  });
});
