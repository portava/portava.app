-- Undoes 4427_trip_record_invited_again.sql. Run it before the 4328 rollback.
-- Pause invitations first. It refuses while the holder of a record has an invitation that is not answered: 4328 alone
-- would not give the record back. Cancel those, or give the records back with trip_close_return_invite(trip, traveler).
-- People who accepted stay members. The history of these invitations stays, and so does the wider check on it.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_return_unanswered_records()'))
     IS DISTINCT FROM 'ef664da60e3f85a7492a8d586f4bba64' THEN
    RAISE EXCEPTION 'inviting the holder of a record again is not the 4427 one';
  END IF;
  IF EXISTS (SELECT FROM public.trip_members m JOIN public.trip_return_invitations r
      ON (r.trip_id,r.traveler_id,r.invited_at)=(m.trip_id,m.user_id,m.created_at)
      WHERE m.role='invited' AND m.status='invited' AND r.departure->>'status'='accepted') THEN
    RAISE EXCEPTION 'the holder of a record has an invitation that is not answered';
  END IF;
END
$guard$;

DROP FUNCTION public.trip_return_unanswered_records();
DROP TRIGGER trip_members_max_members_guard_update ON public.trip_members;
DROP TRIGGER trip_members_max_members_guard ON public.trip_members;
CREATE TRIGGER trip_members_max_members_guard BEFORE INSERT OR UPDATE OF status ON public.trip_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_trip_max_members();

DO $patch$
DECLARE
  part record;
  body text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb)'::regprocedure,'2575f34d2ef312b15ee5223771cc4b64','26bf2b3e304eaf4c1d378c94e0763d36',$new$  -- Somebody who left, or who holds only the record of the trip as it was when it ended.
  IF NOT FOUND OR m.status IS DISTINCT FROM (CASE WHEN m.permissions->>'access'='retained_record_only' THEN 'accepted' ELSE 'left' END)
     OR m.role::text NOT IN ('member','viewer','co_host')
$new$,$old$  IF NOT FOUND OR m.status IS DISTINCT FROM 'left'
     OR m.role::text NOT IN ('member','viewer','co_host') OR m.permissions->>'access'='retained_record_only'
$old$),
    ('public.trip_close_return_invite(uuid,uuid)'::regprocedure,'6f9da49cc3f9e019e8e04afbda4ecebe','767fdf87c1e011f6e4a45b299b77853d',$new$BEGIN
  -- A record comes back as it was, with its own creation time: that tells it from an acceptance of this invitation.
  UPDATE public.trip_members m SET status='accepted',role=(r.departure->>'role')::public.member_role,
    created_at=(r.departure->>'created_at')::timestamptz,joined_at=(r.departure->>'joined_at')::timestamptz,
    invite_link_id=(SELECT id FROM public.trip_invite_links WHERE id=(r.departure->>'invite_link_id')::uuid),
    permissions=r.departure->'permissions',permissions_version=m.permissions_version+1,updated_at=clock_timestamp()
    FROM public.trip_return_invitations r
    WHERE m.trip_id=p_trip AND m.user_id=p_guest AND m.role='invited' AND m.status='invited'
      AND r.trip_id=p_trip AND r.traveler_id=p_guest AND r.invited_at=m.created_at AND r.departure->>'status'='accepted';
  IF FOUND THEN RETURN true; END IF;
  UPDATE public.trip_members m SET status='left',role='member',updated_at=clock_timestamp(),
$new$,$old$BEGIN
  UPDATE public.trip_members m SET status='left',role='member',updated_at=clock_timestamp(),
$old$),
    ('public.trip_invitation_response_once(jsonb,boolean)'::regprocedure,'04858afe479a9373befa71db7c1d2fdf','dcb9123d807edaaa6e4fed03ee347242',$new$       AND NOT (m.status='left' AND m.created_at IS NOT DISTINCT FROM prior.invited_at AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at))
       -- The record that came back after this very invitation, and no later one.
       AND NOT (m.status='accepted' AND m.permissions->>'access' IS NOT DISTINCT FROM 'retained_record_only' AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at
           AND r.departure->>'status'='accepted' AND (r.departure->>'created_at')::timestamptz IS NOT DISTINCT FROM m.created_at)
         AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
           WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at>prior.invited_at))) THEN
$new$,$old$       AND NOT (m.status='left' AND m.created_at IS NOT DISTINCT FROM prior.invited_at AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at))) THEN
$old$)
  ) edits(owner,was,becomes,needle,replacement) LOOP
    body:=pg_get_functiondef(part.owner);
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=part.owner) IS DISTINCT FROM part.was
       OR length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
      RAISE EXCEPTION '% is not the 4427 text',part.owner;
    END IF;
    EXECUTE replace(body,part.needle,part.replacement);
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=part.owner) IS DISTINCT FROM part.becomes THEN
      RAISE EXCEPTION '% was not written as expected',part.owner;
    END IF;
  END LOOP;
END $patch$;
DELETE FROM public.schema_migration_ledger WHERE filename='4427_trip_record_invited_again.sql';
COMMIT;
