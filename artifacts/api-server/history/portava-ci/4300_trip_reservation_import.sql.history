BEGIN;
CREATE TABLE public.trip_reservation_import_receipts(
 trip uuid NOT NULL REFERENCES public.trips ON DELETE CASCADE,actor uuid NOT NULL,command uuid NOT NULL,
 body_hash text NOT NULL,ids uuid[] NOT NULL,created_count int NOT NULL,updated_count int NOT NULL,ambiguous_count int NOT NULL,
 PRIMARY KEY(trip,actor,command)
);
ALTER TABLE public.trip_reservation_import_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_reservation_import_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.trip_write_reservation_import(actor uuid,target uuid,batch jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE receipt public.trip_reservation_import_receipts; observed jsonb; ids uuid[]:='{}'; data jsonb; entry jsonb; rid uuid;
 cmd uuid:=(batch->>'command')::uuid; created int:=0; updated int:=0; ambiguous int:=(batch->>'ambiguous')::int;
BEGIN
 IF NOT (EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor
   AND (m.status='accepted' OR m.status IS NULL) AND m.role IN ('owner','co_host','member','viewer')
   AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
   OR EXISTS(SELECT FROM public.trips t WHERE t.id=target AND t.owner_id=actor AND NOT EXISTS
     (SELECT FROM public.trip_members m WHERE m.trip_id=target AND m.user_id=actor))) OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='reservation_import_enabled' AND enabled)
 THEN RETURN '{"error":"forbidden"}'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(target::text||actor::text,4123));
 SELECT * INTO receipt FROM public.trip_reservation_import_receipts x WHERE x.trip=target AND x.actor=trip_write_reservation_import.actor AND x.command=cmd;
 IF FOUND THEN
  IF receipt.body_hash IS DISTINCT FROM batch->>'hash' THEN RETURN '{"error":"conflict"}'; END IF;
  ids:=receipt.ids;created:=receipt.created_count;updated:=receipt.updated_count;ambiguous:=receipt.ambiguous_count;
 ELSE
  SELECT coalesce(jsonb_object_agg(q.id::text,q.version),'{}') INTO observed FROM
   (SELECT r.id,r.version FROM public.trip_reservations r WHERE r.trip_id=target AND r.user_id=actor AND r.status<>'cancelled'
    AND r.confirmation_ref IN (SELECT jsonb_array_elements_text(batch->'refs')) ORDER BY r.id FOR UPDATE) q;
  IF observed IS DISTINCT FROM batch->'prior' THEN RETURN '{"error":"conflict"}'; END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(batch->'changes') LOOP
   data:=entry->'facts';
   IF entry?'id' THEN
    UPDATE public.trip_reservations r SET type=data->>'type',title=data->>'title',starts_at=(data->>'starts_at')::timestamptz,
     ends_at=(data->>'ends_at')::timestamptz,location_name=data->>'location_name',confirmation_ref=data->>'confirmation_ref',
     cancellation_deadline_at=(data->>'cancellation_deadline_at')::timestamptz,raw_text=data->>'raw_text',extraction=data->'extraction',
     extraction_confidence=(data->>'extraction_confidence')::numeric,updated_at=statement_timestamp()
    WHERE r.id=(entry->>'id')::uuid AND r.trip_id=target AND r.user_id=actor AND r.status<>'cancelled' AND observed?r.id::text RETURNING r.id INTO STRICT rid;
    updated:=updated+1;
   ELSE
    INSERT INTO public.trip_reservations(trip_id,user_id,type,title,starts_at,ends_at,location_name,confirmation_ref,cancellation_deadline_at,
      raw_text,extraction,extraction_confidence,status,created_from)
    VALUES(target,actor,data->>'type',data->>'title',(data->>'starts_at')::timestamptz,(data->>'ends_at')::timestamptz,data->>'location_name',
     data->>'confirmation_ref',(data->>'cancellation_deadline_at')::timestamptz,data->>'raw_text',data->'extraction',
     (data->>'extraction_confidence')::numeric,'pending_confirm','paste') RETURNING id INTO rid;
    created:=created+1;
   END IF;
   ids:=array_append(ids,rid);
  END LOOP;
  IF cmd IS NOT NULL THEN INSERT INTO public.trip_reservation_import_receipts VALUES(target,actor,cmd,batch->>'hash',ids,created,updated,ambiguous);END IF;
 END IF;
 RETURN jsonb_build_object('reservations',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY array_position(ids,r.id)) FROM public.trip_reservations r
  WHERE r.id=ANY(ids) AND r.trip_id=target AND r.user_id=actor),'[]'),'createdCount',created,'updatedCount',updated,'ambiguousReferences',ambiguous,'needsConfirmation',true);
END; $$;
REVOKE ALL ON FUNCTION public.trip_write_reservation_import(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_write_reservation_import(uuid,uuid,jsonb) TO service_role;
COMMIT;
