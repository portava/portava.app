BEGIN;
-- Only an inline writer that matched a literal handle supplies this proof.
-- Older rows and ID-only tags have no known spelling. Never infer their
-- original text from a profile's present handle or backfill a historic alias.
ALTER TABLE public.tags ADD COLUMN IF NOT EXISTS mention_token_digest text
  CHECK (mention_token_digest IS NULL OR mention_token_digest ~ '^[a-f0-9]{64}$');

CREATE OR REPLACE FUNCTION public.guard_tag_mention_token_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE recipient_handle text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.source_type, NEW.source_id, NEW.tagged_user_id) IS DISTINCT FROM
       (OLD.source_type, OLD.source_id, OLD.tagged_user_id) THEN
      -- A moved tag has no evidence about the new source text.
      NEW.mention_token_digest := NULL;
    ELSIF NEW.mention_token_digest IS NOT NULL AND NEW.mention_token_digest IS DISTINCT FROM OLD.mention_token_digest THEN
      RAISE EXCEPTION 'The original mention binding is immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.mention_token_digest IS NULL THEN RETURN NEW; END IF;
  SELECT handle INTO recipient_handle FROM public.profiles WHERE id=NEW.tagged_user_id FOR SHARE;
  IF recipient_handle IS NULL OR NEW.mention_token_digest IS DISTINCT FROM
    encode(sha256(convert_to(NEW.source_type || ':' || NEW.source_id::text || ':' ||
      NEW.tagged_user_id::text || ':' || lower(recipient_handle), 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'Mention no longer matches the recipient' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_tag_mention_token_binding() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS tags_mention_token_binding ON public.tags;
CREATE TRIGGER tags_mention_token_binding BEFORE INSERT OR UPDATE OF source_type,source_id,tagged_user_id,mention_token_digest
  ON public.tags FOR EACH ROW EXECUTE FUNCTION public.guard_tag_mention_token_binding();
-- Existing mobile displays hold the 4035 opaque revision while displaying
-- a verified mention. Invalidate them on a rename as well as an opt-out.
DROP TRIGGER IF EXISTS tag_display_handle_changed ON public.profiles;
CREATE TRIGGER tag_display_handle_changed AFTER UPDATE OF handle ON public.profiles
  FOR EACH ROW WHEN (lower(OLD.handle) IS DISTINCT FROM lower(NEW.handle))
  EXECUTE FUNCTION public.advance_tag_display_revision();
COMMIT;
