-- Retention upgrade R1 and R3 (docs/qualification/retention-upgrade-implementation.md).
--
-- R1. ONE SHARED ALLOWANCE PER RECIPIENT for the pushes Rumazi chooses to send (recommendations, nudges, review
-- questions). Each producer has its own cap today, and none of them sees the others. The record is owned by the
-- notification delivery path (services/notifications/NotificationRouter.ts, lib/pushWithRetry.ts, lib/pushRetryQueue.ts):
-- it is asked last, after preferences, quiet hours, the attention gate and the address checks, and directly before the
-- provider. It sends nothing and is no second record of delivery: notification_delivery_attempts stays that.
--   One unit = one notification to one person, on every external channel, device and retry of it. In-app is free.
--   notification_allowance_reserve()  decides and charges, under the lock that notification_insert_unless_duplicate holds
--     for the same person, so two producers cannot both take the last unit.
--   notification_allowance_settle()   accepted | uncertain | not_delivered. Only a confirmed non-delivery gives the unit
--     back. An uncertain answer keeps it. A reservation nobody settles (a server that died) is never freed early: it
--     leaves with its window, because the provider may have been asked.
--   Windows are elapsed hours on this database's clock. No calendar day, no time zone.
--   A unit counts in every later window under every later policy: a new policy, a deployment, or off and on again
--     resets nothing. A push sent while the switch is off is not charged, so run `observe` for one full window first.
--
-- R3. ONE CONTROLLED TRIAL of that allowance. Assignment is per person, random, stored once and never changed. Both arms
-- are recorded alike; only the treatment arm is held to the allowance. Protocol: docs/retention/allowance-trial-protocol.md.
--
-- WHO DECIDES WHAT IS LIMITED: the server's closed list (lib/notificationAllowance.ts), not the producer. Safety, service,
-- direct messages and answers to what a person asked for never come here.
--
-- STARTS OFF, AND CANNOT RUN AS INSTALLED: the switch notification_shared_allowance_enabled is seeded false, and no policy
-- and no trial is seeded, because no number has been decided. Its metadata carries the mode:
--   {"mode":"observe","policy_version":"…"}  everybody is recorded, nobody is limited
--   {"mode":"all","policy_version":"…"}      everybody is limited
--   {"mode":"trial","trial_key":"…"}         only people assigned to that running trial; the policy is the trial's. What
--                                            somebody got before the assignment counts only if `observe` had recorded it
-- On with anything else: the discretionary push is refused (allowance_misconfigured). Nothing else is affected.
--
-- notification_allowance_switches keeps every change of that switch, so a report can say when the trial was in effect.
-- Units are deleted after 30 days (notification_allowance_prune, hourly maintenance); a trial keeps only their counts.
-- Applied nowhere. Rollback: db/rollback/2027-01-02-4508-notification-shared-allowance-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regclass('public.feature_flags') IS NULL OR to_regprocedure('public.notification_insert_unless_duplicate(jsonb,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'install the feature flags and 4362 first';
  END IF;
  IF to_regclass('public.notification_allowance_units') IS NOT NULL
     OR EXISTS (SELECT FROM public.feature_flags WHERE flag = 'notification_shared_allowance_enabled') THEN
    RAISE EXCEPTION 'the shared notification allowance is there already';
  END IF;
END
$pre$;

-- ── Policies ────────────────────────────────────────────────────────────────
-- 1 to 4 windows, each {"hours": 1..720, "limit": 1..100}, no two of the same length. 720 hours is also how long a unit is
-- kept, so no window can look further back than the record goes.
CREATE FUNCTION public.notification_allowance_windows_valid(p_windows jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  w jsonb;
  seen numeric[] := '{}';
  h numeric;
  l numeric;
BEGIN
  IF p_windows IS NULL OR jsonb_typeof(p_windows) <> 'array' OR jsonb_array_length(p_windows) NOT BETWEEN 1 AND 4 THEN RETURN false; END IF;
  FOR w IN SELECT * FROM jsonb_array_elements(p_windows) LOOP
    IF jsonb_typeof(w) <> 'object' OR (w - 'hours' - 'limit') <> '{}'::jsonb
       OR jsonb_typeof(w -> 'hours') IS DISTINCT FROM 'number' OR jsonb_typeof(w -> 'limit') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
    h := (w ->> 'hours')::numeric;
    l := (w ->> 'limit')::numeric;
    IF h <> trunc(h) OR l <> trunc(l) OR h NOT BETWEEN 1 AND 720 OR l NOT BETWEEN 1 AND 100 OR h = ANY (seen) THEN RETURN false; END IF;
    seen := seen || h;
  END LOOP;
  RETURN true;
END $$;

CREATE TABLE public.notification_allowance_policies (
  version    text PRIMARY KEY CHECK (version ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  windows    jsonb NOT NULL CHECK (public.notification_allowance_windows_valid(windows)),
  note       text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.notification_allowance_policies IS
  'Versions of the shared allowance for discretionary pushes. Written by an operator and never changed afterwards: a new number is a new version. None is seeded.';

-- ── The trial ───────────────────────────────────────────────────────────────
CREATE TABLE public.notification_allowance_trials (
  trial_key          text PRIMARY KEY CHECK (trial_key ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  protocol_version   text NOT NULL CHECK (length(btrim(protocol_version)) BETWEEN 1 AND 64),
  metric_version     text NOT NULL CHECK (length(btrim(metric_version)) BETWEEN 1 AND 64),
  policy_version     text NOT NULL REFERENCES public.notification_allowance_policies(version),
  treatment_share    numeric(4,3) NOT NULL CHECK (treatment_share > 0 AND treatment_share < 1),
  target_assigned    integer NOT NULL CHECK (target_assigned BETWEEN 2 AND 1000000),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','running','stopped')),
  approval_reference text,
  baseline_reference text,
  started_at         timestamptz,
  stopped_at         timestamptz,
  history            jsonb NOT NULL DEFAULT '[]'::jsonb,
  removed_treatment  integer NOT NULL DEFAULT 0 CHECK (removed_treatment >= 0),
  removed_control    integer NOT NULL DEFAULT 0 CHECK (removed_control >= 0),
  past_exposures     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- coalesce: a CHECK that is NULL passes
  CHECK (status = 'draft' OR (started_at IS NOT NULL AND length(btrim(coalesce(approval_reference, ''))) > 0 AND length(btrim(coalesce(baseline_reference, ''))) > 0))
);
CREATE UNIQUE INDEX notification_allowance_trials_one_running ON public.notification_allowance_trials ((true)) WHERE status = 'running';
COMMENT ON TABLE public.notification_allowance_trials IS
  'The controlled trial of the shared allowance: its versions, its approval, whether it runs. removed_*: people who left the record (account deleted, or withdrew), as a count only. past_exposures: counts of units that were deleted after 30 days.';

CREATE TABLE public.notification_allowance_assignments (
  trial_key           text NOT NULL REFERENCES public.notification_allowance_trials(trial_key),
  recipient_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  arm                 text NOT NULL CHECK (arm IN ('treatment','control')),
  assigned_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  protocol_version    text NOT NULL,
  policy_version      text NOT NULL,
  first_evaluated_at  timestamptz,
  first_over_limit_at timestamptz,
  PRIMARY KEY (trial_key, recipient_id)
);
CREATE INDEX notification_allowance_assignments_recipient ON public.notification_allowance_assignments (recipient_id);
COMMENT ON TABLE public.notification_allowance_assignments IS
  'Who is in which arm of the allowance trial. Assigned once, never moved. The row goes with the account, and with a withdrawal.';

CREATE TABLE public.notification_allowance_objections (
  recipient_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  objected_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.notification_allowance_objections IS
  'People who said they do not want to take part in a trial of the allowance. It names no trial and no arm. Without it the next enrolment would draw them again. It goes with the account.';

-- ── Units ───────────────────────────────────────────────────────────────────
CREATE TABLE public.notification_allowance_units (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id   uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  delivery_key   text NOT NULL UNIQUE CHECK (length(delivery_key) BETWEEN 3 AND 300),
  kind           text NOT NULL CHECK (length(kind) BETWEEN 1 AND 120),
  holder         uuid NOT NULL,
  state          text NOT NULL CHECK (state IN ('reserved','accepted','uncertain','released','refused')),
  policy_version text NOT NULL REFERENCES public.notification_allowance_policies(version),
  enforced       boolean NOT NULL,
  over_limit     boolean NOT NULL,
  trial_key      text REFERENCES public.notification_allowance_trials(trial_key),
  arm            text CHECK (arm IN ('treatment','control')),
  reserved_at    timestamptz NOT NULL,
  settled_at     timestamptz,
  CHECK (state <> 'refused' OR (enforced AND over_limit)),
  CHECK ((trial_key IS NULL) = (arm IS NULL)),
  CHECK ((state = 'reserved') = (settled_at IS NULL))
);
-- What the decision counts: one person's charged units inside a window.
CREATE INDEX notification_allowance_units_charged ON public.notification_allowance_units (recipient_id, reserved_at)
  WHERE state IN ('reserved','accepted','uncertain');
CREATE INDEX notification_allowance_units_age ON public.notification_allowance_units (reserved_at);
CREATE INDEX notification_allowance_units_trial ON public.notification_allowance_units (trial_key, arm) WHERE trial_key IS NOT NULL;
COMMENT ON TABLE public.notification_allowance_units IS
  'One row per discretionary push that was about to be sent while the shared allowance was on. Charged: reserved, accepted, uncertain. Not charged: released (known not delivered), refused (over the allowance). Written only by notification_allowance_reserve / _settle; deleted after 30 days.';

-- ── When the switch was what ────────────────────────────────────────────────
-- A trial whose treatment was off for a while measured something else. The flag row only knows its present value.
CREATE TABLE public.notification_allowance_switches (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  enabled        boolean NOT NULL,
  mode           text,
  policy_version text,
  trial_key      text
);
COMMENT ON TABLE public.notification_allowance_switches IS
  'Every state the switch notification_shared_allowance_enabled has had, written by a trigger on feature_flags. Who changed it stands in feature_flag_audit_log.';
CREATE FUNCTION public.notification_allowance_note_switch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_meta jsonb := CASE WHEN TG_OP <> 'DELETE' AND jsonb_typeof(NEW.metadata) = 'object' THEN NEW.metadata END;
BEGIN
  INSERT INTO public.notification_allowance_switches (enabled, mode, policy_version, trial_key)
    VALUES (TG_OP <> 'DELETE' AND NEW.enabled, v_meta ->> 'mode', v_meta ->> 'policy_version', v_meta ->> 'trial_key');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.notification_allowance_note_switch() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER notification_allowance_switch_on AFTER INSERT ON public.feature_flags
  FOR EACH ROW WHEN (NEW.flag = 'notification_shared_allowance_enabled') EXECUTE FUNCTION public.notification_allowance_note_switch();
CREATE TRIGGER notification_allowance_switch_changed AFTER UPDATE ON public.feature_flags
  FOR EACH ROW WHEN (NEW.flag = 'notification_shared_allowance_enabled' AND (NEW.enabled, NEW.metadata) IS DISTINCT FROM (OLD.enabled, OLD.metadata))
  EXECUTE FUNCTION public.notification_allowance_note_switch();
CREATE TRIGGER notification_allowance_switch_gone AFTER DELETE ON public.feature_flags
  FOR EACH ROW WHEN (OLD.flag = 'notification_shared_allowance_enabled') EXECUTE FUNCTION public.notification_allowance_note_switch();

-- ── What may not change ─────────────────────────────────────────────────────
CREATE FUNCTION public.notification_allowance_keep_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME = 'notification_allowance_policies' THEN
    RAISE EXCEPTION 'an allowance policy is never changed or removed: add a new version' USING ERRCODE = '55000';
  END IF;
  IF TG_TABLE_NAME = 'notification_allowance_switches' THEN
    RAISE EXCEPTION 'the record of the switch is only added to' USING ERRCODE = '55000';
  END IF;
  IF TG_TABLE_NAME = 'notification_allowance_trials' THEN
    IF TG_OP = 'DELETE' THEN
      IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'a trial that has started stays on record' USING ERRCODE = '55000'; END IF;
      RETURN OLD;
    END IF;
    IF OLD.status <> 'draft' AND (NEW.trial_key, NEW.protocol_version, NEW.metric_version, NEW.policy_version, NEW.treatment_share, NEW.target_assigned, NEW.started_at, NEW.created_at, NEW.approval_reference, NEW.baseline_reference)
        IS DISTINCT FROM (OLD.trial_key, OLD.protocol_version, OLD.metric_version, OLD.policy_version, OLD.treatment_share, OLD.target_assigned, OLD.started_at, OLD.created_at, OLD.approval_reference, OLD.baseline_reference) THEN
      RAISE EXCEPTION 'a trial that has started keeps its protocol, policy, allocation and target' USING ERRCODE = '55000';
    END IF;
    IF NEW.status = 'draft' AND OLD.status <> 'draft' THEN RAISE EXCEPTION 'a trial that has started cannot become a draft again' USING ERRCODE = '55000'; END IF;
    RETURN NEW;
  END IF;
  -- notification_allowance_assignments
  IF TG_OP = 'DELETE' THEN
    -- With the account, or after the person withdrew. Any other deletion would let somebody be drawn a second time.
    IF EXISTS (SELECT FROM auth.users u WHERE u.id = OLD.recipient_id) AND NOT EXISTS (SELECT FROM public.notification_allowance_objections o WHERE o.recipient_id = OLD.recipient_id) THEN
      RAISE EXCEPTION 'an assignment goes only with the account or with a withdrawal' USING ERRCODE = '55000';
    END IF;
    PERFORM FROM public.notification_allowance_trials WHERE trial_key IN (SELECT a.trial_key FROM public.notification_allowance_assignments a WHERE a.recipient_id = OLD.recipient_id)
      ORDER BY trial_key FOR NO KEY UPDATE; -- somebody in two trials: always in this order, or two deletions could wait for each other
    UPDATE public.notification_allowance_trials SET
      removed_treatment = removed_treatment + (OLD.arm = 'treatment')::int,
      removed_control   = removed_control   + (OLD.arm = 'control')::int
     WHERE trial_key = OLD.trial_key;
    RETURN OLD;
  END IF;
  IF (NEW.trial_key, NEW.recipient_id, NEW.arm, NEW.assigned_at, NEW.protocol_version, NEW.policy_version)
     IS DISTINCT FROM (OLD.trial_key, OLD.recipient_id, OLD.arm, OLD.assigned_at, OLD.protocol_version, OLD.policy_version) THEN
    RAISE EXCEPTION 'an assignment is made once and never moved' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notification_allowance_keep_record() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER notification_allowance_policies_keep BEFORE UPDATE OR DELETE ON public.notification_allowance_policies
  FOR EACH ROW EXECUTE FUNCTION public.notification_allowance_keep_record();
CREATE TRIGGER notification_allowance_trials_keep BEFORE UPDATE OR DELETE ON public.notification_allowance_trials
  FOR EACH ROW EXECUTE FUNCTION public.notification_allowance_keep_record();
CREATE TRIGGER notification_allowance_switches_keep BEFORE UPDATE OR DELETE ON public.notification_allowance_switches
  FOR EACH ROW EXECUTE FUNCTION public.notification_allowance_keep_record();
CREATE TRIGGER notification_allowance_assignments_keep BEFORE UPDATE OR DELETE ON public.notification_allowance_assignments
  FOR EACH ROW EXECUTE FUNCTION public.notification_allowance_keep_record();

-- ── The decision ────────────────────────────────────────────────────────────
-- Answers {"outcome": "baseline"}                                 the allowance does not apply: send as before, nothing is charged
--         {"outcome": "granted", "hold": true|false, …}           send; with hold, the caller settles it afterwards
--         {"outcome": "refused", "reason": "allowance_spent" | "allowance_already_used" | "allowance_misconfigured"}
-- p_holder names one dispatch and its retries. The same holder asking again for its own reservation is granted and not
-- charged again. Another dispatch of the same notification is refused where the allowance is enforced.
CREATE FUNCTION public.notification_allowance_reserve(p_recipient uuid, p_delivery_key text, p_kind text, p_holder uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET lock_timeout = '5s' AS $$
DECLARE
  v_enabled  boolean;
  v_meta     jsonb;
  v_mode     text;
  v_now      timestamptz;
  v_unit     public.notification_allowance_units;
  v_has_unit boolean;
  v_trial    public.notification_allowance_trials;
  v_arm      text;
  v_windows  jsonb;
  v_policy   text;
  v_enforced boolean;
  v_over     boolean;
  v_state    text;
BEGIN
  -- As notification_insert_unless_duplicate: an older snapshot would not see the unit that the lock waited for.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'notification_allowance_reserve needs READ COMMITTED' USING ERRCODE = '25001';
  END IF;
  IF p_recipient IS NULL OR p_holder IS NULL OR p_delivery_key IS NULL OR p_kind IS NULL THEN
    RAISE EXCEPTION 'recipient, delivery key, kind and holder are required' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('notification_dedup:' || p_recipient::text, 0));
  v_now := clock_timestamp(); -- after the wait, or a unit taken meanwhile would lie in the future
  -- From here every other writer of this person's notices waits for this call, a safety notice too, and gives up after 5 s.
  PERFORM set_config('lock_timeout', '1s', true);

  SELECT enabled, metadata INTO v_enabled, v_meta FROM public.feature_flags WHERE flag = 'notification_shared_allowance_enabled';
  IF v_enabled IS NOT TRUE THEN RETURN jsonb_build_object('outcome', 'baseline'); END IF;

  SELECT * INTO v_unit FROM public.notification_allowance_units WHERE delivery_key = p_delivery_key FOR UPDATE;
  v_has_unit := FOUND;
  IF v_has_unit AND v_unit.recipient_id <> p_recipient THEN
    RAISE EXCEPTION 'this delivery key belongs to another recipient' USING ERRCODE = '22023';
  END IF;
  -- A retry of a push that already holds its unit, whatever has happened to the settings since.
  IF v_has_unit AND v_unit.state = 'reserved' AND v_unit.holder = p_holder THEN
    RETURN jsonb_build_object('outcome', 'granted', 'hold', true, 'enforced', v_unit.enforced, 'over_limit', v_unit.over_limit);
  END IF;

  v_mode := CASE WHEN jsonb_typeof(v_meta) = 'object' THEN v_meta ->> 'mode' END;
  IF v_mode IN ('observe','all') THEN
    v_policy := v_meta ->> 'policy_version';
    v_enforced := v_mode = 'all';
  ELSIF v_mode = 'trial' THEN
    SELECT * INTO v_trial FROM public.notification_allowance_trials WHERE trial_key = v_meta ->> 'trial_key';
    IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'refused', 'reason', 'allowance_misconfigured'); END IF;
    IF v_trial.status <> 'running' THEN RETURN jsonb_build_object('outcome', 'baseline'); END IF; -- not started, or stopped
    SELECT arm INTO v_arm FROM public.notification_allowance_assignments WHERE trial_key = v_trial.trial_key AND recipient_id = p_recipient;
    IF v_arm IS NULL THEN RETURN jsonb_build_object('outcome', 'baseline'); END IF; -- not in the trial: nothing is recorded either
    v_policy := v_trial.policy_version;
    v_enforced := v_arm = 'treatment';
  END IF;
  SELECT windows INTO v_windows FROM public.notification_allowance_policies WHERE version = v_policy;
  IF v_windows IS NULL THEN RETURN jsonb_build_object('outcome', 'refused', 'reason', 'allowance_misconfigured'); END IF;

  IF v_has_unit THEN
    IF v_unit.state IN ('reserved','accepted','uncertain') THEN
      -- This notification has its unit: another dispatch has it, or the provider has (or may have) taken it.
      IF v_enforced THEN RETURN jsonb_build_object('outcome', 'refused', 'reason', 'allowance_already_used'); END IF;
      RETURN jsonb_build_object('outcome', 'granted', 'hold', false, 'enforced', false, 'over_limit', v_unit.over_limit);
    ELSIF v_unit.state = 'refused' AND v_enforced THEN
      RETURN jsonb_build_object('outcome', 'refused', 'reason', 'allowance_spent'); -- a refusal stands: a repeat is no way round it
    END IF;
  END IF;

  -- Where nothing is held back, over_limit says what this policy WOULD have held back: a push it would have held back
  -- would not have used anything up either, so it is left out of that count. Where it is enforced, everything sent counts.
  -- What was sent before the trial counts alike in both arms: only what this trial itself let through is left out.
  SELECT bool_or((SELECT count(*) FROM public.notification_allowance_units u
                   WHERE u.recipient_id = p_recipient AND u.state IN ('reserved','accepted','uncertain') AND (v_enforced OR NOT (u.over_limit AND u.policy_version = v_policy AND u.trial_key IS NOT DISTINCT FROM v_trial.trial_key))
                     AND u.reserved_at > v_now - make_interval(hours => (w ->> 'hours')::int)) >= (w ->> 'limit')::int)
    INTO STRICT v_over FROM jsonb_array_elements(v_windows) w;
  v_state := CASE WHEN v_enforced AND v_over THEN 'refused' ELSE 'reserved' END;

  INSERT INTO public.notification_allowance_units AS u
      (recipient_id, delivery_key, kind, holder, state, policy_version, enforced, over_limit, trial_key, arm, reserved_at, settled_at)
    VALUES (p_recipient, p_delivery_key, p_kind, p_holder, v_state, v_policy, v_enforced, v_over, v_trial.trial_key, v_arm, v_now,
            CASE WHEN v_state = 'refused' THEN v_now END)
    ON CONFLICT (delivery_key) DO UPDATE SET kind = EXCLUDED.kind, holder = EXCLUDED.holder, state = EXCLUDED.state,
      policy_version = EXCLUDED.policy_version, enforced = EXCLUDED.enforced, over_limit = EXCLUDED.over_limit,
      trial_key = EXCLUDED.trial_key, arm = EXCLUDED.arm, reserved_at = EXCLUDED.reserved_at, settled_at = EXCLUDED.settled_at;
  IF v_arm IS NOT NULL THEN
    UPDATE public.notification_allowance_assignments SET first_evaluated_at = coalesce(first_evaluated_at, v_now),
        first_over_limit_at = coalesce(first_over_limit_at, CASE WHEN v_over THEN v_now END)
      WHERE trial_key = v_trial.trial_key AND recipient_id = p_recipient
        AND (first_evaluated_at IS NULL OR (v_over AND first_over_limit_at IS NULL));
  END IF;
  IF v_state = 'refused' THEN RETURN jsonb_build_object('outcome', 'refused', 'reason', 'allowance_spent'); END IF;
  RETURN jsonb_build_object('outcome', 'granted', 'hold', true, 'enforced', v_enforced, 'over_limit', v_over);
END $$;

-- What became of a reservation. Works whether or not the switch is still on. Answers the state the unit is in afterwards,
-- or 'missing' when this holder has none. Repeating it changes nothing, so a unit is never given back twice.
CREATE FUNCTION public.notification_allowance_settle(p_delivery_key text, p_holder uuid, p_outcome text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET lock_timeout = '5s' AS $$
DECLARE
  v_to text := CASE p_outcome WHEN 'accepted' THEN 'accepted' WHEN 'uncertain' THEN 'uncertain' WHEN 'not_delivered' THEN 'released' END;
  v_state text;
BEGIN
  IF v_to IS NULL OR p_delivery_key IS NULL OR p_holder IS NULL THEN
    RAISE EXCEPTION 'unknown allowance outcome' USING ERRCODE = '22023';
  END IF;
  UPDATE public.notification_allowance_units SET state = v_to, settled_at = clock_timestamp()
   WHERE delivery_key = p_delivery_key AND holder = p_holder AND (state = 'reserved' OR (state = 'uncertain' AND v_to = 'accepted'))
   RETURNING state INTO v_state;
  IF NOT FOUND THEN
    SELECT state INTO v_state FROM public.notification_allowance_units WHERE delivery_key = p_delivery_key AND holder = p_holder;
  END IF;
  RETURN coalesce(v_state, 'missing');
END $$;

-- What the delivery record says about a push: 'reached' (the provider's receipt names a device that got it), 'not_reached'
-- (its receipts name none), 'unknown' (no receipt read, or a push that has no attempt row). Accepted is no proof of delivery.
CREATE FUNCTION public.notification_allowance_observed(p_delivery_key text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT CASE WHEN bool_or(r.ok > 0) THEN 'reached' WHEN bool_or(r.ok = 0) THEN 'not_reached' ELSE 'unknown' END
    FROM (SELECT CASE WHEN jsonb_typeof(a.metadata #> '{receipts,ok}') = 'number' THEN (a.metadata #>> '{receipts,ok}')::numeric END AS ok
            FROM public.notification_delivery_attempts a
           WHERE a.channel = 'push' AND a.notification_id = CASE WHEN p_delivery_key ~ '^notice:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN substr(p_delivery_key, 8)::uuid END) r;
$$;

-- Deletes units older than 30 days. None of them can count any more (no window is longer). A trial keeps the numbers.
-- It waits for nobody: a unit, or a trial, that somebody else has just now is left for the next run. Waiting here could stop a
-- withdrawal or the deletion of an account.
CREATE FUNCTION public.notification_allowance_prune(p_limit integer DEFAULT 5000)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog SET lock_timeout = '5s' AS $$
DECLARE
  g record;
  v_total integer := 0;
  v_free text[];
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50000 THEN RAISE EXCEPTION 'p_limit must be 1 to 50000' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(array_agg(x.trial_key), '{}') INTO v_free FROM (SELECT t.trial_key FROM public.notification_allowance_trials t FOR NO KEY UPDATE SKIP LOCKED) x;
  FOR g IN
    WITH gone AS (
      DELETE FROM public.notification_allowance_units WHERE id IN (
        SELECT id FROM public.notification_allowance_units WHERE reserved_at < clock_timestamp() - interval '720 hours' AND (trial_key IS NULL OR trial_key = ANY (v_free))
        ORDER BY reserved_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
      RETURNING trial_key, arm, state, over_limit, delivery_key)
    SELECT trial_key, arm, arm || '/' || state || '/' || CASE WHEN over_limit THEN 'over' ELSE 'within' END AS k, true AS unit, count(*)::int AS n FROM gone GROUP BY 1,2,3
    UNION ALL
    SELECT trial_key, arm, arm || '/observed/' || public.notification_allowance_observed(delivery_key), false, count(*)::int
      FROM gone WHERE trial_key IS NOT NULL AND state IN ('accepted','uncertain') GROUP BY 1,2,3
  LOOP
    IF g.unit THEN v_total := v_total + g.n; END IF;
    IF g.trial_key IS NOT NULL THEN
      UPDATE public.notification_allowance_trials SET past_exposures = past_exposures || jsonb_build_object(g.k, coalesce((past_exposures ->> g.k)::int, 0) + g.n)
       WHERE trial_key = g.trial_key;
    END IF;
  END LOOP;
  RETURN v_total;
END $$;

-- ── Operator steps of the trial. No server role may run them. ───────────────
-- One at a time, whatever trial they are about: each takes this lock first. A withdrawal has to wait for an enrolment that it
-- cannot see yet, for example one in the same transaction as the start.
-- p_alone: a stop and a withdrawal each need a transaction of their own. They keep trials locked until the commit. A second
-- step would then ask for an account, while the deletion of that account waits for the trial: one of the two would be cancelled,
-- and it was the deletion, which is sent only once. For the same reason such a transaction may not idle: until its commit the
-- deletion of any participant waits, and after a withdrawal every notice to that person too, a safety notice as well, which
-- gives up after 5 seconds.
CREATE FUNCTION public.notification_allowance_trial_step(p_alone boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE v_before text := coalesce(current_setting('notification_allowance.step', true), '');
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN -- an older snapshot would not see what the lock waited for
    RAISE EXCEPTION 'the steps of the allowance trial need READ COMMITTED' USING ERRCODE = '25001';
  END IF;
  IF v_before = 'alone' OR (p_alone AND v_before <> '') THEN
    RAISE EXCEPTION 'a stop and a withdrawal each need a transaction of their own' USING ERRCODE = '25001';
  END IF;
  PERFORM set_config('notification_allowance.step', CASE WHEN p_alone THEN 'alone' ELSE 'any' END, true);
  IF p_alone THEN PERFORM set_config('idle_in_transaction_session_timeout', '3s', true); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('notification_allowance_trial', 0));
END $$;

CREATE FUNCTION public.notification_allowance_trial_start(p_trial_key text, p_approval text, p_baseline text, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE t public.notification_allowance_trials;
BEGIN
  PERFORM public.notification_allowance_trial_step(false);
  SELECT * INTO t FROM public.notification_allowance_trials WHERE trial_key = p_trial_key FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no such trial' USING ERRCODE = '22023'; END IF;
  IF t.status = 'running' THEN RAISE EXCEPTION 'the trial is running already' USING ERRCODE = '55000'; END IF;
  IF length(btrim(coalesce(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'say why it is started' USING ERRCODE = '22023'; END IF;
  IF t.status = 'draft' AND (length(btrim(coalesce(p_approval, ''))) = 0 OR length(btrim(coalesce(p_baseline, ''))) = 0) THEN
    RAISE EXCEPTION 'a trial needs a reference to its approval and to the measured baseline it was sized with' USING ERRCODE = '22023';
  END IF;
  IF t.metric_version <> 'retention-tasks/v1' THEN -- it cannot be corrected afterwards, and the comparison would stay withheld
    RAISE EXCEPTION 'no installed report counts by %', quote_literal(t.metric_version) USING ERRCODE = '22023';
  END IF;
  -- A restart keeps every assignment, the protocol and the first approval.
  UPDATE public.notification_allowance_trials SET status = 'running', stopped_at = NULL,
      started_at = coalesce(started_at, clock_timestamp()),
      approval_reference = coalesce(approval_reference, p_approval), baseline_reference = coalesce(baseline_reference, p_baseline),
      history = history || jsonb_build_array(jsonb_build_object('at', clock_timestamp(), 'to', 'running', 'reason', p_reason))
   WHERE trial_key = p_trial_key;
END $$;

CREATE FUNCTION public.notification_allowance_trial_stop(p_trial_key text, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.notification_allowance_trial_step(true);
  IF length(btrim(coalesce(p_reason, ''))) = 0 THEN RAISE EXCEPTION 'say why it is stopped' USING ERRCODE = '22023'; END IF;
  UPDATE public.notification_allowance_trials SET status = 'stopped', stopped_at = clock_timestamp(),
      history = history || jsonb_build_array(jsonb_build_object('at', clock_timestamp(), 'to', 'stopped', 'reason', p_reason))
   WHERE trial_key = p_trial_key AND status = 'running';
  IF NOT FOUND THEN RAISE EXCEPTION 'that trial is not running' USING ERRCODE = '55000'; END IF;
END $$;

-- Who may take part, as far as it can be known before an assignment: an active account of an ordinary user, not recorded as
-- under 18, that has a push address, has not switched pushes off, is under no restriction and has not objected. 4509 measures
-- the baseline on the same people.
CREATE FUNCTION public.notification_allowance_eligible(p_at timestamptz)
RETURNS TABLE (recipient_id uuid) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT p.id FROM public.profiles p
   WHERE p.account_status = 'active' AND p.role = 'user' AND p.is_official IS NOT TRUE AND p.created_at <= p_at
     AND (p.date_of_birth IS NULL OR p.date_of_birth <= (p_at AT TIME ZONE 'UTC')::date - interval '18 years')
     AND (p.expo_push_token IS NOT NULL OR EXISTS (SELECT FROM public.notification_devices d WHERE d.user_id = p.id))
     AND NOT EXISTS (SELECT FROM public.notification_preferences n WHERE n.user_id = p.id AND NOT n.push_enabled)
     AND NOT EXISTS (SELECT FROM public.user_account_states s WHERE s.user_id = p.id AND s.state <> 'active' AND (s.expires_at IS NULL OR s.expires_at > p_at))
     AND NOT EXISTS (SELECT FROM public.notification_allowance_objections o WHERE o.recipient_id = p.id)
     AND NOT EXISTS (SELECT FROM public.trust_restrictions r WHERE r.user_id = p.id AND r.lifted_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > p_at));
$$;

-- Assigns up to p_batch eligible people who are not in the trial yet, by independent draws at the trial's share, until the
-- target is reached. Eligibility uses only what is known before the assignment, and does not ask whether anything was sent
-- or opened. Only while the trial runs AND the switch is on in trial mode for it: nobody is assigned to an arm that is not
-- in effect. Somebody who is in the trial already keeps the arm.
CREATE FUNCTION public.notification_allowance_trial_enrol(p_trial_key text, p_batch integer)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  t public.notification_allowance_trials;
  v_now timestamptz;
  v_room integer;
  v_made integer;
BEGIN
  IF p_batch IS NULL OR p_batch NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'p_batch must be 1 to 100000' USING ERRCODE = '22023'; END IF;
  PERFORM public.notification_allowance_trial_step(false);
  -- NO KEY: a push of somebody in the trial records a unit that refers to this row, and must not wait.
  SELECT * INTO t FROM public.notification_allowance_trials WHERE trial_key = p_trial_key FOR NO KEY UPDATE;
  IF NOT FOUND OR t.status <> 'running' OR NOT EXISTS (SELECT FROM public.feature_flags
      WHERE flag = 'notification_shared_allowance_enabled' AND enabled AND metadata ->> 'mode' = 'trial' AND metadata ->> 'trial_key' = p_trial_key) THEN
    RAISE EXCEPTION 'nobody is assigned while the trial is not running under the switch' USING ERRCODE = '55000';
  END IF;
  v_now := clock_timestamp(); -- after the waits, or people would be assigned before the switch came on
  SELECT t.target_assigned - t.removed_treatment - t.removed_control - count(*) INTO v_room
    FROM public.notification_allowance_assignments WHERE trial_key = p_trial_key;
  IF v_room <= 0 THEN RETURN 0; END IF;
  INSERT INTO public.notification_allowance_assignments (trial_key, recipient_id, arm, assigned_at, protocol_version, policy_version)
  SELECT t.trial_key, e.id, CASE WHEN random() < t.treatment_share THEN 'treatment' ELSE 'control' END, v_now, t.protocol_version, t.policy_version
    FROM (SELECT p.recipient_id AS id FROM public.notification_allowance_eligible(v_now) p
           WHERE NOT EXISTS (SELECT FROM public.notification_allowance_assignments a WHERE a.trial_key = t.trial_key AND a.recipient_id = p.recipient_id)
           ORDER BY random() LIMIT least(p_batch, v_room)) e
  ON CONFLICT (trial_key, recipient_id) DO NOTHING;
  GET DIAGNOSTICS v_made = ROW_COUNT;
  RETURN v_made;
END $$;

-- A person who does not want to take part, or no longer. Their assignment is deleted and the trial counts one participant
-- fewer; their pushes stay recorded for the allowance without the trial and the arm. For the 30 days until they are deleted,
-- their number and the policy's version can still show that the limit was not applied to this person. What stays is the
-- objection itself, which names no trial: it holds for every later trial, also when they were never assigned. Answers how many
-- assignments were deleted. One person in one transaction, committed at once: see notification_allowance_trial_step.
CREATE FUNCTION public.notification_allowance_trial_withdraw(p_recipient uuid)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE v_n integer;
BEGIN
  IF p_recipient IS NULL THEN RAISE EXCEPTION 'who withdraws?' USING ERRCODE = '22023'; END IF;
  PERFORM public.notification_allowance_trial_step(true); -- waits for an open enrolment, before this person's pushes have to wait for anything
  -- The account, its trials, then its pushes: the order in which the deletion of an account goes.
  INSERT INTO public.notification_allowance_objections (recipient_id) VALUES (p_recipient) ON CONFLICT (recipient_id) DO NOTHING;
  PERFORM FROM public.notification_allowance_trials WHERE trial_key IN (SELECT a.trial_key FROM public.notification_allowance_assignments a WHERE a.recipient_id = p_recipient)
    ORDER BY trial_key FOR NO KEY UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('notification_dedup:' || p_recipient::text, 0));
  DELETE FROM public.notification_allowance_units WHERE recipient_id = p_recipient AND trial_key IS NOT NULL AND state = 'refused'; -- never sent, charges nothing
  UPDATE public.notification_allowance_units SET trial_key = NULL, arm = NULL, enforced = false, over_limit = false WHERE recipient_id = p_recipient AND trial_key IS NOT NULL;
  DELETE FROM public.notification_allowance_assignments WHERE recipient_id = p_recipient;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- When, between two times, the trial was NOT in effect (stopped, or the switch off or set to something else):
-- {"since": the first such moment, "hours": how long in all}, or NULL when it was in effect throughout.
CREATE FUNCTION public.notification_allowance_trial_out_of_effect(p_trial_key text, p_from timestamptz, p_to timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH switch AS (
    SELECT s.changed_at AS at, s.id, s.enabled AND s.mode IS NOT DISTINCT FROM 'trial' AND s.trial_key IS NOT DISTINCT FROM p_trial_key AS good
      FROM public.notification_allowance_switches s WHERE s.changed_at < p_to
  ), run AS (
    SELECT (h.entry ->> 'at')::timestamptz AS at, h.n AS id, h.entry ->> 'to' = 'running' AS good
      FROM public.notification_allowance_trials t CROSS JOIN LATERAL jsonb_array_elements(t.history) WITH ORDINALITY h(entry, n)
     WHERE t.trial_key = p_trial_key AND (h.entry ->> 'at')::timestamptz < p_to
  ), moments AS (
    SELECT p_from AS at WHERE p_from < p_to UNION SELECT at FROM switch WHERE at > p_from UNION SELECT at FROM run WHERE at > p_from
  ), stretches AS (
    SELECT m.at, lead(m.at, 1, p_to) OVER (ORDER BY m.at) AS until,
           coalesce((SELECT good FROM switch WHERE switch.at <= m.at ORDER BY id DESC LIMIT 1), false)
           AND coalesce((SELECT good FROM run WHERE run.at <= m.at ORDER BY id DESC LIMIT 1), false) AS good
      FROM moments m
  )
  SELECT CASE WHEN count(*) > 0 THEN jsonb_build_object('since', min(at), 'hours', round((extract(epoch FROM sum(until - at)) / 3600)::numeric, 2)) END
    FROM stretches WHERE NOT good;
$$;

-- What an administrator reads about the trial: counts only, per arm. Assigned people and people who left; the attempts that
-- reached the allowance (an attempted exposure) by what became of them (reserved, accepted, uncertain, released, refused); what
-- the provider's receipts say about the accepted and uncertain ones (observed); since when and how long it was not in effect, if ever, until the
-- last D28 window ended; and
-- rows whose versions are not the trial's, which must be 0.
CREATE FUNCTION public.notification_allowance_trial_report(p_trial_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH seen AS MATERIALIZED (
    SELECT u.trial_key, u.arm, public.notification_allowance_observed(u.delivery_key) AS observed
      FROM public.notification_allowance_units u WHERE u.trial_key = p_trial_key AND u.state IN ('accepted','uncertain')
  )
  SELECT jsonb_build_object(
    'trial_key', t.trial_key, 'protocol_version', t.protocol_version, 'metric_version', t.metric_version, 'policy_version', t.policy_version,
    'windows', p.windows, 'treatment_share', t.treatment_share, 'target_assigned', t.target_assigned, 'status', t.status,
    'started_at', t.started_at, 'stopped_at', t.stopped_at, 'history', t.history,
    'in_effect', EXISTS (SELECT FROM public.feature_flags f WHERE f.flag = 'notification_shared_allowance_enabled' AND f.enabled
        AND f.metadata ->> 'mode' = 'trial' AND f.metadata ->> 'trial_key' = t.trial_key) AND t.status = 'running',
    'first_assigned_at', x.a, 'last_assigned_at', x.b, 'out_of_effect', CASE WHEN x.a IS NOT NULL THEN public.notification_allowance_trial_out_of_effect(t.trial_key, x.a, least(x.b + make_interval(hours => 696), clock_timestamp())) END,
    'arms', (SELECT jsonb_object_agg(a.arm, jsonb_build_object(
        'assigned_now', n.now_n, 'removed', CASE a.arm WHEN 'treatment' THEN t.removed_treatment ELSE t.removed_control END,
        'evaluated', n.evaluated, 'over_limit', n.over_limit,
        'exposures', coalesce((SELECT jsonb_object_agg(x.k, x.n) FROM (
            SELECT y.k, sum(y.n)::int AS n FROM (
              SELECT u.state || '/' || CASE WHEN u.over_limit THEN 'over' ELSE 'within' END AS k, count(*) AS n
                FROM public.notification_allowance_units u WHERE u.trial_key = t.trial_key AND u.arm = a.arm GROUP BY 1
              UNION ALL
              SELECT substr(e.key, length(a.arm) + 2), e.value::bigint FROM jsonb_each_text(t.past_exposures) e WHERE e.key LIKE a.arm || '/%' AND e.key NOT LIKE a.arm || '/observed/%'
            ) y GROUP BY y.k) x), '{}'::jsonb),
        'observed', (SELECT jsonb_object_agg(o.k, coalesce((t.past_exposures ->> (a.arm || '/observed/' || o.k))::int, 0) + (SELECT count(*)::int FROM seen WHERE seen.trial_key = t.trial_key AND seen.arm = a.arm AND seen.observed = o.k))
          FROM (VALUES ('reached'), ('not_reached'), ('unknown')) o(k))))
      FROM (VALUES ('treatment'), ('control')) a(arm)
      CROSS JOIN LATERAL (SELECT count(*)::int AS now_n, count(s.first_evaluated_at)::int AS evaluated, count(s.first_over_limit_at)::int AS over_limit
        FROM public.notification_allowance_assignments s WHERE s.trial_key = t.trial_key AND s.arm = a.arm) n),
    'version_mismatches', (SELECT count(*)::int FROM public.notification_allowance_assignments s WHERE s.trial_key = t.trial_key
        AND (s.protocol_version, s.policy_version) IS DISTINCT FROM (t.protocol_version, t.policy_version))
      + (SELECT count(*)::int FROM public.notification_allowance_units u WHERE u.trial_key = t.trial_key
        AND (u.policy_version IS DISTINCT FROM t.policy_version OR u.enforced IS DISTINCT FROM (u.arm = 'treatment'))))
  FROM public.notification_allowance_trials t JOIN public.notification_allowance_policies p ON p.version = t.policy_version
  CROSS JOIN LATERAL (SELECT min(s.assigned_at) AS a, max(s.assigned_at) AS b FROM public.notification_allowance_assignments s WHERE s.trial_key = t.trial_key) x
  WHERE t.trial_key = p_trial_key;
$$;

-- ── Who may touch what ──────────────────────────────────────────────────────
ALTER TABLE public.notification_allowance_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_allowance_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_allowance_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_allowance_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_allowance_objections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_allowance_switches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_allowance_policies, public.notification_allowance_trials, public.notification_allowance_assignments, public.notification_allowance_units,
  public.notification_allowance_objections, public.notification_allowance_switches
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.notification_allowance_policies, public.notification_allowance_trials, public.notification_allowance_assignments, public.notification_allowance_units,
  public.notification_allowance_objections, public.notification_allowance_switches TO service_role;
REVOKE ALL ON FUNCTION public.notification_allowance_windows_valid(jsonb), public.notification_allowance_reserve(uuid,text,text,uuid),
  public.notification_allowance_settle(text,uuid,text), public.notification_allowance_prune(integer), public.notification_allowance_trial_start(text,text,text,text),
  public.notification_allowance_trial_stop(text,text), public.notification_allowance_trial_enrol(text,integer), public.notification_allowance_trial_withdraw(uuid), public.notification_allowance_trial_step(boolean), public.notification_allowance_eligible(timestamptz),
  public.notification_allowance_trial_report(text), public.notification_allowance_observed(text), public.notification_allowance_trial_out_of_effect(text,timestamptz,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.notification_allowance_reserve(uuid,text,text,uuid), public.notification_allowance_settle(text,uuid,text), public.notification_allowance_prune(integer),
  public.notification_allowance_trial_report(text), public.notification_allowance_eligible(timestamptz), public.notification_allowance_observed(text),
  public.notification_allowance_trial_out_of_effect(text,timestamptz,timestamptz) TO service_role;

INSERT INTO public.feature_flags (flag, enabled, description) VALUES ('notification_shared_allowance_enabled', false,
  '4508: one shared allowance per person for the pushes Rumazi chooses to send. Off: every producer keeps only its own cap. Needs metadata (mode and policy_version, or trial_key); on without it, discretionary pushes are refused.');

DO $post$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['policies','trials','assignments','units','objections','switches'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.notification_allowance_' || t)) THEN RAISE EXCEPTION 'row security is off on notification_allowance_%', t; END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_table_privilege(r, 'public.notification_allowance_' || t, 'INSERT,UPDATE,DELETE,TRUNCATE') OR (r <> 'service_role' AND has_table_privilege(r, 'public.notification_allowance_' || t, 'SELECT')) THEN
        RAISE EXCEPTION '% must not have that right on notification_allowance_%', r, t;
      END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('anon', 'public.notification_allowance_reserve(uuid,text,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.notification_allowance_settle(text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.notification_allowance_trial_enrol(text,integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.notification_allowance_reserve(uuid,text,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the rights on the allowance functions are not as intended';
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag = 'notification_shared_allowance_enabled') THEN RAISE EXCEPTION 'the switch of the allowance is missing'; END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
