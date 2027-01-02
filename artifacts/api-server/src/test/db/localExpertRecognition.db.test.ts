import { pr827Root } from "./replayHistory.js";
import { it } from "node:test";
import { HAVE_DB, exec } from "./localDb.js";

it("one noncash recognition requires an independent verified visit to the factual claim, including after token rotation", { skip: !HAVE_DB || !pr827Root }, () => {
  exec(`BEGIN;
    UPDATE public.feature_flags SET enabled=true WHERE flag IN ('intel_rewards','intel_presence_verification_enabled');
    DO $proof$
    DECLARE
      author uuid := gen_random_uuid(); visitor uuid := gen_random_uuid(); other uuid := gen_random_uuid();
      place_id uuid := gen_random_uuid(); elsewhere uuid := gen_random_uuid();
      root_id uuid; claim_id uuid; visit_id uuid; old_token uuid; party text; fact text;
      v uuid; earned record; actual_count int; before_count int; class text;
    BEGIN
      FOREACH v IN ARRAY ARRAY[author,visitor,other] LOOP
        INSERT INTO auth.users(id) VALUES(v);
        INSERT INTO public.profiles(id,name,handle) VALUES(v,'Recognition test', 'expert_'||left(v::text,8));
        INSERT INTO public.intel_contribution_consent(user_id,enabled,consent_version,consented_at)
          VALUES(v,true,'intel_contributions_v1',now()-interval '20 days');
      END LOOP;
      INSERT INTO public.places(id,name,normalized_name) VALUES(place_id,'Test stop','test stop'),(elsewhere,'Other stop','other stop');
      FOREACH class IN ARRAY ARRAY['anon','authenticated'] LOOP
        ASSERT NOT has_function_privilege(class,'public.local_expert_eligible_author(uuid,uuid)','EXECUTE');
        ASSERT NOT has_function_privilege(class,'public.record_local_expert_recognition(uuid,uuid,uuid)','EXECUTE');
        ASSERT NOT has_function_privilege(class,'authz.local_expert_confirmation_basis(uuid,uuid)','EXECUTE');
      END LOOP;
      ASSERT NOT has_function_privilege('service_role','authz.local_expert_confirmation_basis(uuid,uuid)','EXECUTE');
      old_token := public.intel_contributor_token(author,now()-interval '9 days');
      FOREACH fact IN ARRAY ARRAY['open','temporarily_closed'] LOOP
        -- Restore a real historical token computed by the database. Top-level
        -- INSERT normally replaces the ingest account with THIS week's token.
        -- Only this assignment trigger is paused for restoring the earlier row.
        ALTER TABLE public.intel_observations DISABLE TRIGGER intel_observations_contributor_token;
        INSERT INTO public.intel_observations(actor_id,subject_kind,subject_id,claim_type,value,source_class,
            capture_surface,visibility,moderation_state,observed_at,idempotency_key,group_key)
          VALUES(old_token,'experience',place_id,'closure.state',jsonb_build_object('state',fact),'firsthand_unverified',
            'quick_signal','public','allowed',now()-interval '30 minutes',gen_random_uuid()::text,'author-group')
          RETURNING id INTO root_id;
        ALTER TABLE public.intel_observations ENABLE TRIGGER intel_observations_contributor_token;
        INSERT INTO public.intel_claims(subject_kind,subject_id,claim_type,value,status,observed_at,expires_at,hard_expires_at,observation_id)
          VALUES('experience',place_id,'closure.state',jsonb_build_object('state',fact),'active',now()-interval '30 minutes',
                 now()+interval '1 hour',now()+interval '2 hours',root_id) RETURNING id INTO claim_id;
        FOREACH v IN ARRAY ARRAY[visitor,author] LOOP
          INSERT INTO public.intel_confirmations(claim_id,actor_id,stance,presence_level,observed_at)
            VALUES(claim_id,v,'agree','P4',now());
        END LOOP;
        INSERT INTO public.intel_confirmations(claim_id,actor_id,stance,presence_level,observed_at)
          VALUES(claim_id,other,'disagree','P4',now());
        -- The second fact creates a fresh place so earlier evidence cannot validate it.
        ASSERT public.local_expert_eligible_author(claim_id,visitor) IS NULL,'declared presence alone';
        FOREACH party IN ARRAY ARRAY['wrong-place','late','author-group','distinct'] LOOP
          INSERT INTO public.intel_observations(actor_id,subject_kind,subject_id,claim_type,value,source_class,
              capture_surface,visibility,moderation_state,observed_at,idempotency_key,group_key)
            VALUES(visitor,'experience',CASE WHEN party='wrong-place' THEN elsewhere ELSE place_id END,
              'queue.wait','{}','firsthand_unverified','quick_signal','public','allowed',now()-interval '5 minutes',
              gen_random_uuid()::text,party) RETURNING id INTO visit_id;
          INSERT INTO public.intel_presence_verifications(observation_id,actor_id,method,level_reached,evidence,verified_at)
            VALUES(visit_id,visitor,'dwell','P2','{"geofence":"inside"}',
              CASE WHEN party='late' THEN now()+interval '5 minutes' ELSE now() END);
          IF party <> 'distinct' THEN ASSERT public.local_expert_eligible_author(claim_id,visitor) IS NULL,party; END IF;
        END LOOP;
        ASSERT public.local_expert_eligible_author(claim_id,visitor)=old_token,'agreed fact after visit';
        ASSERT public.local_expert_eligible_author(claim_id,author) IS NULL,'self across epochs';
        ASSERT public.local_expert_eligible_author(claim_id,other) IS NULL,'wrong visitor and disagreement';
        ASSERT NOT public.record_local_expert_recognition(claim_id,visitor,other),'wrong beneficiary';
        ASSERT NOT public.record_local_expert_recognition(claim_id,author,author),'self-credit';
        SELECT count(*) INTO before_count FROM public.intel_reward_ledger WHERE actor_id=author AND source='local_expert';
        UPDATE public.intel_contribution_consent SET enabled=false WHERE user_id=author;
        ASSERT NOT public.record_local_expert_recognition(claim_id,visitor,author),'withdrawn';
        UPDATE public.intel_contribution_consent SET enabled=true WHERE user_id=author;
        ASSERT public.record_local_expert_recognition(claim_id,visitor,author),'credit';
        ASSERT public.record_local_expert_recognition(claim_id,visitor,author),'retry';
        SELECT count(*) INTO actual_count FROM public.intel_reward_ledger WHERE actor_id=author AND source='local_expert';
        ASSERT actual_count=before_count+1,'one credit for a new contribution';
        FOR earned IN SELECT * FROM public.intel_reward_ledger WHERE actor_id=author AND source='local_expert' LOOP
          ASSERT earned.earned_units=1 AND earned.qiu=0 AND earned.cash_amount=0;
          ASSERT earned.idempotency_key ~ '^local-expert:[a-f0-9]{64}$';
          ASSERT position(root_id::text IN earned.idempotency_key)=0 AND position(visitor::text IN earned.idempotency_key)=0;
        END LOOP;
        UPDATE public.intel_claims SET status='retracted' WHERE id=claim_id;
        ASSERT public.local_expert_eligible_author(claim_id,visitor) IS NULL,'retracted';
        place_id:=gen_random_uuid();
        INSERT INTO public.places(id,name,normalized_name) VALUES(place_id,'Next test stop','next test stop');
      END LOOP;
    END $proof$;
    ROLLBACK;`);
});
