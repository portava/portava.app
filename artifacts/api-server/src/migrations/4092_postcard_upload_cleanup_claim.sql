-- A postcard completion holds a short lease on its pending slot, so a second
-- completion or a renewal cannot rewrite the slot's bytes while the first is
-- processing them (services/media/PendingUploadSweep.ts beginPostcardCompletion
-- and renewPendingSlot).
--
-- Expired-slot cleanup is not claimed here: it runs through 4039's
-- withdraw_postcard_media under the slot's row lock, and 4041 permits removing
-- only a still-`pending` source. An earlier draft of this file added a
-- `cleanup_pending` status; those guards would refuse to remove such a row, so
-- it was dropped when #827 was merged onto them.
BEGIN;
ALTER TABLE public.post_media ADD COLUMN completion_attempt_id uuid;
COMMIT;
