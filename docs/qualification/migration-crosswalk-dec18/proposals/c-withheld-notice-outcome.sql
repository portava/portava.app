-- PROPOSAL C, ADOPTED: release migration 4387 contains this block. Kept as the record of what
-- was proposed and tested. It needs no number, and applying it after 4387 changes nothing.
-- 4067 and 4071 drop a tag notice the recipient did not consent to by returning
-- NULL from a BEFORE INSERT trigger. 4362 does not check that a row came back: it
-- answers "created" with an empty row, and its dispatching overload then fails
-- with 23502, which the service treats as retryable.
-- This answers "duplicate" with reason "consent_withheld", the final refusal the
-- service at e124fac18 already understands. A separate outcome name would be
-- clearer but needs a service change first (NotificationService.ts:427).
-- Rollback: only together with 4362 and 4387, see ../../rc-notification-cutover/README.md.
DO $patch$
DECLARE
  fn CONSTANT regprocedure := 'public.notification_insert_unless_duplicate(jsonb,jsonb)';
  anchor CONSTANT text := E'INTO v_row USING p_row;\n';
  fix CONSTANT text := E'  IF v_row.id IS NULL THEN\n    RETURN jsonb_build_object(''outcome'', ''duplicate'', ''reason'', ''consent_withheld'');\n  END IF;\n';
  body text;
BEGIN
  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid = fn;
  IF position(fix IN body) > 0 THEN RETURN; END IF;
  IF md5(body) <> '525b464f6a0f729dd7db7deaa405b290' THEN RAISE EXCEPTION 'unexpected definition of %', fn; END IF;
  EXECUTE replace(pg_get_functiondef(fn), anchor, anchor || fix);
END $patch$;
