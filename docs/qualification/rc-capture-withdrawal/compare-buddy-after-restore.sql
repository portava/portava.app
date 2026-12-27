-- Read only. The same comparison as compare-after-restore.sql, for the money of Buddy bookings (DRAIN.md, "Money returned by hand", step 8):
--   psql -XqAt -v ON_ERROR_STOP=1 "$DAMAGED"  -f compare-buddy-after-restore.sql > damaged-buddy.txt
--   psql -XqAt -v ON_ERROR_STOP=1 "$RESTORED" -f compare-buddy-after-restore.sql > restored-buddy.txt
--   diff damaged-buddy.txt restored-buddy.txt
-- One line for every value of every row: table, key of the row, column, checksum of the value. The values themselves are not printed.
-- It fails without 4392, 4393 and 4394, on purpose: install what is missing on the restored database first.
BEGIN TRANSACTION READ ONLY;
SET LOCAL TimeZone = 'UTC';
SELECT r.name, r.key::text, v.key AS field, md5(v.value::text) AS checksum
 FROM (
  SELECT 'rent_buddy_booking_payments' AS name, jsonb_build_array(p.id) AS key, to_jsonb(p) AS body FROM public.rent_buddy_booking_payments p
  UNION ALL SELECT 'rent_buddy_payment_refunds', jsonb_build_array(f.id), to_jsonb(f) FROM public.rent_buddy_payment_refunds f
  UNION ALL SELECT 'rab_finance_decisions', jsonb_build_array(d.id), to_jsonb(d) FROM public.rab_finance_decisions d
  UNION ALL SELECT 'rab_refund_reconciliations', jsonb_build_array(c.id), to_jsonb(c) FROM public.rab_refund_reconciliations c
  UNION ALL SELECT 'rent_buddy_monthly_payouts', jsonb_build_array(o.id), to_jsonb(o) FROM public.rent_buddy_monthly_payouts o
  UNION ALL SELECT 'rab_payout_reconciliations', jsonb_build_array(s.id), to_jsonb(s) FROM public.rab_payout_reconciliations s
  UNION ALL SELECT 'rab_payout_responsibility', jsonb_build_array(b.payment_id, b.revision), to_jsonb(b) FROM public.rab_payout_responsibility b
 ) r, LATERAL jsonb_each(r.body) v
 ORDER BY r.name COLLATE "C", r.key::text COLLATE "C", v.key COLLATE "C";
COMMIT;
