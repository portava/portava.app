-- Owner decision, 26 December 2026: when a trip that was over goes on with new dates, the organizer can invite somebody
-- who holds only the record of it again. They are back on the trip only if they accept, as a full member.
--
-- The invitation is the reviewed return invitation of 4328, with its checks: the same organizer, no block, no wait after
-- a decline, a trip that is not over. What the person held is kept in `departure`, as 4328 keeps a departure.
--   Accepted: 4325 and 4326 write a member without the record's limits. Nothing of the record is copied.
--   Declined or cancelled: the record comes back as it was: role, permissions, dates.
--   Not answered until the trip is over: trip_return_unanswered_records() gives it back. The server runs it once an hour.
--   It writes no event: nobody acted, and nobody's place on the trip changed.
-- A record takes nobody's place on a trip, so it comes back also when the trip is full by then. Only that one change is
-- left out of the member limit. enforce_trip_max_members stays as it is, so tripMemberLimitProposal.sql goes in before or after.
--
-- The trip chat follows its own rules (4329, and tripRemovedChatReturnProposal.sql for somebody who was removed): this
-- file opens no chat, and a record that comes back is no acceptance.
--
-- Needs 4329. The server that offers these people needs this file; without it the invitation is refused and nothing changes.
-- Undo this before 4328 is undone; the 4328 rollback refuses while these texts are installed.
-- Rollback: db/rollback/2026-12-26-4427-trip-record-invited-again-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.trip_return_unanswered_records()') IS NOT NULL THEN
    RAISE EXCEPTION 'inviting the holder of a record again is already installed';
  END IF;
  IF to_regprocedure('public.resume_trip_chat_after_acceptance()') IS NULL THEN
    RAISE EXCEPTION 'install 4329 first';
  END IF;
  -- Type 23: for each row, before an insert or an update. Of the status only, and without a condition.
  IF NOT EXISTS (SELECT FROM pg_trigger t JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attname='status'
      WHERE t.tgrelid='public.trip_members'::regclass AND t.tgname='trip_members_max_members_guard' AND t.tgtype=23
        AND t.tgattr::text=a.attnum::text AND t.tgqual IS NULL AND t.tgfoid='public.enforce_trip_max_members()'::regprocedure) THEN
    RAISE EXCEPTION 'the member limit is not checked by the 0115 trigger';
  END IF;
END
$guard$;

ALTER TABLE public.trip_return_invitations DROP CONSTRAINT trip_return_invitations_departure_check;
ALTER TABLE public.trip_return_invitations ADD CONSTRAINT trip_return_invitations_departure_check CHECK (
  departure->>'status'='left' OR (departure->>'status'='accepted' -- the first half is the check of 4328, unchanged
    AND departure#>>'{permissions,access}' IS NOT DISTINCT FROM 'retained_record_only'));

DO $patch$
DECLARE
  part record;
  body text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb)'::regprocedure,'26bf2b3e304eaf4c1d378c94e0763d36','2575f34d2ef312b15ee5223771cc4b64',$old$  IF NOT FOUND OR m.status IS DISTINCT FROM 'left'
     OR m.role::text NOT IN ('member','viewer','co_host') OR m.permissions->>'access'='retained_record_only'
$old$,$new$  -- Somebody who left, or who holds only the record of the trip as it was when it ended.
  IF NOT FOUND OR m.status IS DISTINCT FROM (CASE WHEN m.permissions->>'access'='retained_record_only' THEN 'accepted' ELSE 'left' END)
     OR m.role::text NOT IN ('member','viewer','co_host')
$new$),
    ('public.trip_close_return_invite(uuid,uuid)'::regprocedure,'767fdf87c1e011f6e4a45b299b77853d','6f9da49cc3f9e019e8e04afbda4ecebe',$old$BEGIN
  UPDATE public.trip_members m SET status='left',role='member',updated_at=clock_timestamp(),
$old$,$new$BEGIN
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
$new$),
    ('public.trip_invitation_response_once(jsonb,boolean)'::regprocedure,'dcb9123d807edaaa6e4fed03ee347242','04858afe479a9373befa71db7c1d2fdf',$old$       AND NOT (m.status='left' AND m.created_at IS NOT DISTINCT FROM prior.invited_at AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at))) THEN
$old$,$new$       AND NOT (m.status='left' AND m.created_at IS NOT DISTINCT FROM prior.invited_at AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at))
       -- The record that came back after this very invitation, and no later one.
       AND NOT (m.status='accepted' AND m.permissions->>'access' IS NOT DISTINCT FROM 'retained_record_only' AND EXISTS (
         SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at=prior.invited_at
           AND r.departure->>'status'='accepted' AND (r.departure->>'created_at')::timestamptz IS NOT DISTINCT FROM m.created_at)
         AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
           WHERE r.trip_id=trip AND r.traveler_id=target AND r.invited_at>prior.invited_at))) THEN
$new$)
  ) edits(owner,was,becomes,needle,replacement) LOOP
    body:=pg_get_functiondef(part.owner);
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=part.owner) IS DISTINCT FROM part.was
       OR length(body)-length(replace(body,part.needle,''))<>length(part.needle) THEN
      RAISE EXCEPTION '% is not the 4328 text',part.owner;
    END IF;
    EXECUTE replace(body,part.needle,part.replacement);
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=part.owner) IS DISTINCT FROM part.becomes THEN
      RAISE EXCEPTION '% was not written as expected',part.owner;
    END IF;
  END LOOP;
END $patch$;

-- The limit is asked for every new row, as before, and for every change of a status but this one.
DROP TRIGGER trip_members_max_members_guard ON public.trip_members;
CREATE TRIGGER trip_members_max_members_guard BEFORE INSERT ON public.trip_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_trip_max_members();
CREATE TRIGGER trip_members_max_members_guard_update BEFORE UPDATE OF status ON public.trip_members
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM 'invited' OR NEW.permissions->>'access' IS DISTINCT FROM 'retained_record_only')
  EXECUTE FUNCTION public.enforce_trip_max_members();

CREATE FUNCTION public.trip_return_unanswered_records()
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  item record;
  given_back integer:=0;
BEGIN
  FOR item IN
    SELECT r.trip_id,r.traveler_id FROM public.trip_return_invitations r
      JOIN public.trip_members m ON m.trip_id=r.trip_id AND m.user_id=r.traveler_id AND m.created_at=r.invited_at
     WHERE r.departure->>'status'='accepted' AND m.role='invited' AND m.status='invited'
     ORDER BY r.trip_id,r.traveler_id
  LOOP
    -- The order of every membership write: trip, then member. A trip somebody is changing right now waits for the next run.
    -- The same end rule as trip_open_return_invite.
    PERFORM FROM public.trips t WHERE t.id=item.trip_id AND (t.status::text IN ('completed','archived','cancelled')
        OR t.end_date < (clock_timestamp() AT TIME ZONE coalesce(
             (SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC'))::date)
      FOR UPDATE SKIP LOCKED;
    IF FOUND AND public.trip_close_return_invite(item.trip_id,item.traveler_id) THEN given_back:=given_back+1; END IF;
  END LOOP;
  RETURN given_back;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_return_unanswered_records() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trip_return_unanswered_records() TO service_role;
COMMIT;
