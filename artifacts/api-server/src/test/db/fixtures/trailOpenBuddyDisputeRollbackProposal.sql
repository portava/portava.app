-- Restore the 4491 departure rule. Leave recorded disputes and balances in place.
-- Change only departure eligibility. Preserve 4491's service, tax and gross capture checks.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog;
DO $change$
DECLARE
  target regprocedure := 'public.trail_departure_facts(uuid,uuid,uuid,uuid)'::regprocedure;
  previous constant text := '72b58db9a991deb7caca0b1070332d5bbe78ca550305b68b7332d031e99be851';
  wanted constant text := 'a80ecf36f778bb1adce2bc22613255c072f07314a7916eeed693f208d1de8c02';
  needle constant text := $old$
     -- Decision 48 affects participation alone. Keep the payment, dispute and debt unchanged.
     -- Read the retained evidence even on a database without the 4344 helper functions.
     AND CASE WHEN jsonb_typeof(b.disputes)='object' THEN (
       SELECT coalesce(bool_and(coalesce(
         length(d.ref) BETWEEN 1 AND 255
         AND d.e=jsonb_build_object('accepted',jsonb_build_object(
           'state',d.e#>'{accepted,state}','amountMinor',d.e#>'{accepted,amountMinor}',
           'currency',d.e#>'{accepted,currency}','updatedAt',d.e#>'{accepted,updatedAt}'),
           'reconcile',NULL)
         AND d.e#>>'{accepted,currency}' ~ '^[A-Z]{3}$'
         AND d.e#>>'{accepted,state}' IN ('needs_response','under_review','won','lost')
         AND d.e#>>'{accepted,currency}'=b.currency
         AND jsonb_typeof(d.e#>'{accepted,amountMinor}')='number'
         AND CASE WHEN d.e#>>'{accepted,amountMinor}' ~ '^[0-9]{1,15}$'
                  THEN (d.e#>>'{accepted,amountMinor}')::numeric<=b.amount_captured_minor ELSE false END
         AND d.e#>>'{accepted,updatedAt}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$',
         false)),true)
       AND CASE
         WHEN count(*) FILTER (WHERE d.e#>>'{accepted,state}'='lost')>0 THEN b.state='reversed'
         WHEN count(*) FILTER (WHERE d.e#>>'{accepted,state}' IN ('needs_response','under_review'))>0 THEN b.state='disputed'
         ELSE b.state='succeeded'
       END
       FROM jsonb_each(b.disputes) d(ref,e)
     ) ELSE false END
$old$;
  replacement constant text := $new$
     -- Owner, 27 Dec 2026: a payment lost in a bank dispute stops nobody. Every dispute on it has to be closed.
     AND (b.state='succeeded' OR b.state='reversed' AND (SELECT count(*) FILTER(WHERE d.e#>>'{accepted,state}'='lost')>0
       AND bool_and(coalesce(d.e->'reconcile'='null' AND d.e#>>'{accepted,state}' IN ('won','lost'),false)) FROM jsonb_each(b.disputes) d(ref,e)))
$new$;
  original pg_proc%ROWTYPE;
  final_row pg_proc%ROWTYPE;
  installed text;
BEGIN
  SELECT * INTO STRICT original FROM pg_proc WHERE oid=target;
  IF original.prorettype <> 'jsonb'::regtype OR NOT original.prosecdef
     OR original.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
     OR original.proacl IS NULL OR NOT has_function_privilege('service_role',target,'EXECUTE')
     OR EXISTS (SELECT FROM aclexplode(original.proacl) a
                 WHERE a.grantee NOT IN (original.proowner, 'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION '4503: unexpected departure permissions or configuration';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.rent_buddy_booking_payments'::regclass
    AND attname='disputes' AND atttypid='jsonb'::regtype AND NOT attisdropped) THEN
    RAISE EXCEPTION '4503: missing dispute evidence column';
  END IF;
  installed := encode(sha256(convert_to(original.prosrc,'UTF8')),'hex');
  IF installed = wanted THEN RETURN; END IF;
  IF installed IS DISTINCT FROM previous OR cardinality(string_to_array(original.prosrc,needle)) <> 2 THEN
    RAISE EXCEPTION '4503: unexpected departure body or migration order';
  END IF;
  EXECUTE replace(pg_get_functiondef(target),needle,replacement);
  SELECT * INTO STRICT final_row FROM pg_proc WHERE oid=target;
  IF encode(sha256(convert_to(final_row.prosrc,'UTF8')),'hex') IS DISTINCT FROM wanted
     OR final_row.proowner <> original.proowner OR final_row.proacl IS DISTINCT FROM original.proacl
     OR final_row.proconfig IS DISTINCT FROM original.proconfig
     OR final_row.prosecdef <> original.prosecdef OR final_row.provolatile <> original.provolatile THEN
    RAISE EXCEPTION '4503: departure definition did not match its postcondition';
  END IF;
END $change$;
DO $ledger$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4503_trail_open_buddy_dispute.sql';
  END IF;
END $ledger$;

COMMIT;
