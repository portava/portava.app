-- Takes market_sellers.sql out again. Afterwards the server finds no check, and bookings in the five countries are refused.
BEGIN;
DROP FUNCTION IF EXISTS public.guide_eligible(uuid,text), public.guide_eligibility_decide(jsonb);
DROP TABLE IF EXISTS public.guide_eligibility, public.guide_free_services;
COMMIT;
