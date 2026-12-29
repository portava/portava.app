-- Extend the optional decoration only. Preserve existing grants, owners and revisions.
BEGIN;
ALTER TABLE public.passport_stamp_styles DROP CONSTRAINT stamp_style_shape,
  ADD CONSTRAINT stamp_style_shape CHECK (style IS NULL OR (
    jsonb_typeof(style) = 'object'
    AND style ?& ARRAY['light','activity','district']
    AND style - ARRAY['light','activity','district','season','weather','trip','occasion','culture','edition','date','inscription']::text[] = '{}'::jsonb
    AND jsonb_typeof(style->'district') = 'string' AND char_length(style->>'district') <= 22
    AND jsonb_typeof(style->'light') = 'string'
    AND style->>'light' IN ('original','dawn','day','sunset','night')
    AND jsonb_typeof(style->'activity') = 'string'
    AND style->>'activity' IN ('none','cafe','market','beach','trail','dining','music','museum','boat','transit','bike','camera','garden')
    AND (NOT style ? 'season' OR style->>'season' IS NOT NULL AND style->>'season' IN ('spring','summer','autumn','winter'))
    AND (NOT style ? 'weather' OR style->>'weather' IS NOT NULL AND style->>'weather' IN ('sun','rain','snow','fog'))
    AND (NOT style ? 'trip' OR style->>'trip' IS NOT NULL AND style->>'trip' IN ('solo','couple','family','friends','business'))
    AND (NOT style ? 'occasion' OR style->>'occasion' IS NOT NULL AND style->>'occasion' IN ('honeymoon','birthday','anniversary','first'))
    AND (NOT style ? 'culture' OR style->>'culture' IS NOT NULL AND style->>'culture' IN ('food','ride','festival','buildings'))
    AND (NOT style ? 'edition' OR style->>'edition' IS NOT NULL AND style->>'edition' IN ('first','second','third','return'))
    AND (NOT style ? 'inscription' OR (jsonb_typeof(style->'inscription')='string'
      AND char_length(style->>'inscription') BETWEEN 1 AND 26 AND style->>'inscription' !~ '[<>&[:cntrl:]]'))
    AND (NOT style ? 'date' OR (jsonb_typeof(style->'date')='string'
      AND style->>'date' ~ '^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$' AND (style->>'date')::date IS NOT NULL))
  ));
COMMIT;
