-- Disposable rehearsal only. Both operations must use this entry point together.
-- Default-off adapter only. No numbered migration or change to private collections.
CREATE OR REPLACE FUNCTION public.compass_outcome_transition(
  p_user uuid, p_rec text, p_item text, p_stage text, p_reason text, p_source text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  rec public.compass_served_recommendations%ROWTYPE;
  points constant jsonb := '{"viewed":1,"saved":3,"went":8,"stayed":10,"liked":5,"invited":8,"made_memory":10,"returned":12}';
  scores constant jsonb := '{"viewed":15,"saved":35,"went":65,"stayed":75,"liked":70,"invited":85,"made_memory":95,"returned":100}';
  prediction numeric;
  realized integer;
  delta numeric;
  prior numeric;
  adjusted numeric;
  step numeric := 0;
  event_id uuid;
  reversal record;
  removed integer;
  reversed jsonb := '{}';
BEGIN
  SELECT * INTO rec FROM public.compass_served_recommendations
    WHERE user_id=p_user AND recommendation_id=p_rec FOR UPDATE;
  IF NOT FOUND OR rec.item_id IS DISTINCT FROM p_item THEN
    RETURN jsonb_build_object('state','no_recommendation');
  END IF;
  IF rec.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('state','revoked'); END IF;

  IF p_reason IS NOT NULL THEN
    IF p_stage IS NOT NULL OR p_reason NOT IN ('user_withdrawn','consent_withdrawn','place_unavailable','operator') THEN
      RAISE EXCEPTION 'invalid withdrawal';
    END IF;
    FOR reversal IN
      SELECT item_type, -sum(weight_nudge) AS change FROM public.compass_outcome_events
      WHERE user_id=p_user AND recommendation_id=p_rec AND weight_nudge IS NOT NULL
      GROUP BY item_type HAVING sum(weight_nudge) <> 0
    LOOP
      UPDATE public.compass_user_preferences SET category_weights=jsonb_set(category_weights,
        ARRAY[reversal.item_type],to_jsonb(greatest(-10,least(10,
        coalesce((category_weights->>reversal.item_type)::numeric,0)+reversal.change)))),updated_at=now()
        WHERE user_id=p_user;
      IF NOT FOUND THEN RAISE EXCEPTION 'missing preferences for reversal'; END IF;
      reversed := reversed || jsonb_build_object(reversal.item_type,reversal.change);
    END LOOP;
    DELETE FROM public.compass_outcome_events WHERE user_id=p_user AND recommendation_id=p_rec;
    GET DIAGNOSTICS removed = ROW_COUNT;
    UPDATE public.compass_served_recommendations SET revoked_at=now(), revocation_reason=p_reason WHERE id=rec.id;
    RETURN jsonb_build_object('state','withdrawn','removed',removed,'reversal',reversed);
  END IF;

  IF p_stage IS NULL OR NOT (points ? p_stage) THEN RAISE EXCEPTION 'invalid stage'; END IF;
  IF p_stage='saved' AND rec.item_type='place' AND rec.first_visible_at IS NULL THEN
    RETURN jsonb_build_object('state','no_recommendation');
  END IF;
  IF jsonb_typeof(rec.ranking_factors->'compassMatch')='number' THEN
    prediction := (rec.ranking_factors->>'compassMatch')::numeric;
  END IF;
  INSERT INTO public.compass_outcome_events(user_id,recommendation_id,item_id,item_type,stage,stage_value,predicted_match,source)
    VALUES(p_user,p_rec,p_item,rec.item_type,p_stage,(points->>p_stage)::integer,prediction,p_source)
    ON CONFLICT(user_id,recommendation_id,stage) DO NOTHING RETURNING id INTO event_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','duplicate'); END IF;
  SELECT max((scores->>stage)::integer) INTO realized FROM public.compass_outcome_events
    WHERE user_id=p_user AND recommendation_id=p_rec;
  delta := floor((realized-prediction)*100+0.5)/100;
  IF abs(delta)>=20 THEN
    INSERT INTO public.compass_user_preferences(user_id) VALUES(p_user) ON CONFLICT(user_id) DO NOTHING;
    SELECT coalesce((category_weights->>rec.item_type)::numeric,0) INTO STRICT prior
      FROM public.compass_user_preferences WHERE user_id=p_user FOR UPDATE;
    IF abs(prior)<=10 THEN
      adjusted := greatest(-10,least(10,prior+sign(delta)));
      step := adjusted-prior;
      IF step<>0 THEN
        UPDATE public.compass_user_preferences SET category_weights=jsonb_set(category_weights,
          ARRAY[rec.item_type],to_jsonb(adjusted)),updated_at=now() WHERE user_id=p_user;
        UPDATE public.compass_outcome_events SET weight_nudge=step WHERE id=event_id;
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('state','recorded','step',step,'predicted',prediction,'realized',realized,'delta',delta);
END;
$$;
REVOKE ALL ON FUNCTION public.compass_outcome_transition(uuid,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.compass_outcome_transition(uuid,text,text,text,text,text) TO service_role;
