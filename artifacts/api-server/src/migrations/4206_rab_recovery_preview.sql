BEGIN;

CREATE INDEX rab_request_offer_order ON public.rent_buddy_bookings(rab_request_id, rab_quote_version DESC)
  WHERE rab_request_id IS NOT NULL;

-- The traveler, current assignment, inventory and service history are read
-- together. Browsing creates no receipts, grants or reservations.
CREATE FUNCTION public.rab_recovery_snapshot(p_viewer uuid, p_offer uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE
  logical_request uuid;
  current_offer public.rent_buddy_bookings;
  inventory jsonb;
  candidates jsonb;
  mode text;
BEGIN
  SELECT rab_request_id INTO logical_request FROM public.rent_buddy_bookings
    WHERE id=p_offer AND traveler_id=p_viewer;
  IF logical_request IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO STRICT current_offer FROM public.rent_buddy_bookings
    WHERE rab_request_id=logical_request AND traveler_id=p_viewer
    ORDER BY rab_quote_version DESC LIMIT 1;
  IF current_offer.id<>p_offer THEN RETURN jsonb_build_object('currentOfferId',current_offer.id); END IF;

  IF current_offer.rab_starts_at > statement_timestamp() THEN
    IF current_offer.status IN ('scheduled','confirmed') THEN mode:='preview';
    ELSIF current_offer.status IN ('requested','declined','expired','cancelled_by_buddy') THEN mode:='review';
    END IF;
  END IF;
  IF mode IS NULL THEN RETURN jsonb_build_object('currentOfferId',p_offer,'mode','closed'); END IF;

  inventory:=public.rab_read_inventory(p_viewer,current_offer.rab_terms_digest);
  IF inventory IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(c ORDER BY c->>'id'),'[]'::jsonb) INTO candidates
    FROM jsonb_array_elements(inventory->'candidates') c
    WHERE NOT EXISTS (
      SELECT FROM public.rent_buddy_bookings b JOIN public.rab_action_receipts r ON r.booking_id=b.id
      WHERE b.rab_request_id=logical_request AND r.action='confirm' AND r.buddy_id=(c->>'id')::uuid
    );
    inventory:=jsonb_set(inventory,'{candidates}',candidates);
  END IF;
  RETURN jsonb_build_object('currentOfferId',p_offer,'mode',mode,
    'termsDigest',current_offer.rab_terms_digest,'quoteVersion',current_offer.rab_quote_version,
    'generation',current_offer.rab_generation,'zone',current_offer.rab_zone,
    'meetingLabel',current_offer.rab_meeting_label,'inventory',inventory);
END;
$$;
REVOKE ALL ON FUNCTION public.rab_recovery_snapshot(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_recovery_snapshot(uuid,uuid) TO service_role;
COMMIT;
