#!/usr/bin/env bash
# roundtrip-4395.sh <server url> <evidence dir> <template: 4385 installed, 4395 not>
# Install 4395, refuse a repeat, roll back, refuse a repeat, and compare the whole schema with the
# template's. Then the order with 4385: neither comes off under the other, and 4395 does not go on
# without it. Finally exercise the two deletion guards on top of 4395. Undo 4411, 4403, 4395
# and 4385 in order, then reinstall in reverse. Leave cancel_after at 4395 for the suites.
# Throwaway servers only: it creates
# databases and refuses a server that already has them.
set -euo pipefail
PG=${1:?server url}; OUT=${2:?evidence directory}; TEMPLATE=${3:?template}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
FENCE=$ROOT/artifacts/api-server/src/migrations/4385_trail_capture_withdrawal_fence.sql
INSTALL=$ROOT/artifacts/api-server/src/migrations/4395_trail_payment_cancellation.sql
FENCE_OFF=$ROOT/db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql
ROLLBACK=$ROOT/db/rollback/2026-12-18-4395-trail-payment-cancellation-rollback.sql
OPEN_ENDS=$ROOT/artifacts/api-server/src/migrations/4403_account_deletion_open_ends.sql
OPEN_ENDS_OFF=$ROOT/db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql
OPERATOR=$ROOT/artifacts/api-server/src/migrations/4411_trail_payment_operator_hold.sql
OPERATOR_OFF=$ROOT/db/rollback/2026-12-22-4411-trail-payment-operator-hold-rollback.sql
PREFLIGHT=$ROOT/docs/qualification/rc-capture-withdrawal/preflight.sql
case "$PG" in postgresql://postgres@127.0.0.1:*) ;; *) echo "roundtrip: only a local throwaway server" >&2; exit 2 ;; esac
mkdir -p "$OUT"
LOG=$OUT/roundtrip-4395.log; : > "$LOG"
sql() { psql -Xq -v ON_ERROR_STOP=1 "$PG/$1" "${@:2}"; }
accepted() { sql "$1" -f "$2" >> "$LOG" 2>&1 || { echo "::error::$3 failed"; tail -5 "$LOG"; exit 1; }; echo "ok        $3" | tee -a "$LOG"; }
refused() {
  if sql "$1" -f "$2" > "$OUT/refusal.tmp" 2>&1; then echo "::error::$3 was accepted"; exit 1; fi
  grep -q "$4" "$OUT/refusal.tmp" || { echo "::error::$3: not the expected refusal"; cat "$OUT/refusal.tmp"; exit 1; }
  echo "refused   $3: $(grep -m1 -o 'ERROR.*' "$OUT/refusal.tmp")" | tee -a "$LOG"; rm "$OUT/refusal.tmp"
}
dump() { pg_dump --schema-only "$PG/$1" | grep -vE '^.(un)?restrict ' > "$2"; }
says() { grep -qx "$2" <<< "$(sql "$1" -At -f "$PREFLIGHT")" || { echo "::error::the preflight does not say: $2"; exit 1; }; echo "ok        preflight: $2" | tee -a "$LOG"; }

for name in cancel_after cancel_roundtrip; do sql postgres -c "CREATE DATABASE $name TEMPLATE $TEMPLATE"; done
says cancel_roundtrip '4385 is installed'
accepted cancel_after "$INSTALL" "install 4395"
says cancel_after '4385 and 4395 are installed: 4395 has to be rolled back first'
accepted cancel_roundtrip "$INSTALL" "install 4395 (round trip)"
refused  cancel_roundtrip "$INSTALL" "install 4395 again" "already installed"
refused  cancel_roundtrip "$FENCE_OFF" "roll back 4385 while 4395 is installed" "4385"
accepted cancel_roundtrip "$ROLLBACK" "roll back 4395"
refused  cancel_roundtrip "$ROLLBACK" "roll back 4395 again" "unexpected installed definition"
dump "$TEMPLATE" "$OUT/schema-before.sql"; dump cancel_roundtrip "$OUT/schema-rolled-back.sql"
diff "$OUT/schema-before.sql" "$OUT/schema-rolled-back.sql" > "$OUT/left-by-rollback-4395.diff" || true
# Everything the rollback leaves: the twenty-six kept columns with their eighteen comments, the table of what operators said about money sent by hand, and the guard.
left=$(grep -E '^[<>]' "$OUT/left-by-rollback-4395.diff" | grep -vE '^> *$|^> --' || true)
# The guard that refuses a refund while 4395 is off: its function, word for word as the rollback has it, its owner, its access and its trigger.
guard=$(sed -n '/^> CREATE FUNCTION public.trail_fare_refuse_refund_after_operator/,/^> END; \$\$;$/p' <<< "$left")
body() { sed 's/^> //' | awk '/^CREATE FUNCTION public.trail_fare_refuse_refund_after_operator/{seen=1} seen&&/^BEGIN$/{on=1} on; on&&/^END; /{exit}'; }
if [ -z "$guard" ] || [ "$(body <<< "$guard")" != "$(body < "$ROLLBACK")" ]; then echo "::error::the rollback does not leave the guard that it has"; exit 1; fi
left=$(sed '/^> CREATE FUNCTION public.trail_fare_refuse_refund_after_operator/,/^> END; \$\$;$/d' <<< "$left")
expected=$(printf '%s\n' "> ALTER FUNCTION public.trail_fare_refuse_refund_after_operator() OWNER TO postgres;" \
  ">     asked_at timestamp with time zone DEFAULT statement_timestamp()," \
  ">     tried_at timestamp with time zone," \
  ">     tries integer DEFAULT 0 NOT NULL," \
  ">     closed_ref text," \
  "> COMMENT ON COLUMN public.trail_fare_credit_requests.asked_at IS 'When this refund was asked for. Requests from before 4395 carry the time at which it was installed.';" \
  "> COMMENT ON COLUMN public.trail_fare_credit_requests.tried_at IS 'When the sweep or the payer last sent this refund again because it had no answer.';" \
  "> COMMENT ON COLUMN public.trail_fare_credit_requests.closed_ref IS 'The case that an operator closed while this refund had no answer, which ended it, or had been refused. It stays, whatever the processor says later.';" \
  ">     cancel_requested_at timestamp with time zone," \
  ">     operator_canceled_at timestamp with time zone," \
  ">     operator_canceled_by uuid," \
  ">     operator_case text," \
  ">     release_tried_at timestamp with time zone," \
  ">     release_tries integer DEFAULT 0 NOT NULL," \
  ">     payer_told_at timestamp with time zone," \
  ">     carrier_terms jsonb," \
  ">     carrier_until bigint," \
  ">     carrier_said_at timestamp with time zone," \
  ">     activity jsonb," \
  ">     hold_read_at timestamp with time zone," \
  ">     news_told text," \
  ">     withdrawal_requested_at timestamp with time zone," \
  ">     withdrawal_taken_back_at timestamp with time zone," \
  ">     case_closed_at timestamp with time zone," \
  ">     case_closed_by uuid," \
  ">     case_closed_ref text," \
  ">     case_closed_for jsonb," \
  ">     held_credits jsonb DEFAULT '{}'::jsonb NOT NULL," \
  ">     case_sends jsonb," \
  ">     waited_at timestamp with time zone," \
  "> COMMENT ON COLUMN public.trail_fare_instructions.cancel_requested_at IS 'When the payer or an operator first asked to cancel a payment already sent to the processor. A request, never an outcome.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.operator_case IS 'The operator''s opaque case reference. Never a name, a message or card details.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.payer_told_at IS 'When the notice was stored that this payment goes on although the trip, or the payer''s place on it, has ended.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.carrier_terms IS 'What the carrier last confirmed for this fare, as [issuer, booking, receipt, settlement], whichever payer asked. Empty when it confirmed another price or other terms than the review has. Null: not asked yet.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.carrier_until IS 'Until when this payer could pay by that answer. Only from their own review: the same fare can end earlier for another payer.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.carrier_said_at IS 'When the carrier last answered about this fare, whichever payer asked, to the minute. Null: not since the permission was given.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.activity IS 'What this pays for, kept because the review can be deleted with its trip: a digest of issuer and occurrence, the trip, plan, trail and line, and for a ride also when it may leave and who rides. Null: it could not be worked out.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.hold_read_at IS 'When this payment was last taken to be read at the processor while it waits.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.news_told IS 'The last thing about this payment that its payer was told although they did nothing (trail_fare_news).';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.withdrawal_requested_at IS 'When the payer first asked to withdraw while somebody else''s share of the fare was being taken or had been taken. A request, never an outcome.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.case_closed_at IS 'When an operator last closed the case of this payment, which had been taken. Closing moves no money and allows no charge.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.case_closed_for IS 'What had to be settled when an operator last closed the case (trail_fare_to_settle). Anything beyond it is a case again.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.held_credits IS 'Credits that the carrier stated, with the amount and when each was first seen (trail_fare_credit). open: the payer could take it at once, and nobody else has to know about it. past: the carrier states another one now. now: the amount that it states now for one that was asked for already.';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.case_sends IS 'What the operator who closed the case said that they send back by hand, and for which refunds and credits, with what was recorded since (trail_fare_sends).';" \
  "> COMMENT ON COLUMN public.trail_fare_instructions.waited_at IS 'When this share was put on hold while it could not be charged yet. Null: nothing stood in its way then.';" \
  "> CREATE TABLE public.trail_fare_outside_returns (" \
  ">     id uuid NOT NULL," \
  ">     instruction uuid NOT NULL," \
  ">     amount_minor bigint NOT NULL," \
  ">     answer text NOT NULL," \
  ">     credit text," \
  ">     same_as text," \
  ">     covers_minor bigint DEFAULT 0 NOT NULL," \
  ">     case_ref text NOT NULL," \
  ">     credits text[] NOT NULL," \
  ">     back_minor bigint NOT NULL," \
  ">     bank_minor bigint NOT NULL," \
  ">     direct_minor bigint NOT NULL," \
  ">     report_at timestamp with time zone," \
  ">     recorded_by uuid NOT NULL," \
  ">     recorded_at timestamp with time zone DEFAULT statement_timestamp() NOT NULL," \
  ">     corrected_by uuid," \
  ">     corrected_ref text," \
  ">     corrected_at timestamp with time zone," \
  ">     CONSTRAINT trail_fare_outside_returns_answer CHECK (" \
  "> CASE answer" \
  ">     WHEN 'sent'::text THEN ((amount_minor > 0) AND (same_as IS NULL) AND (covers_minor = 0))" \
  ">     WHEN 'nothing'::text THEN ((amount_minor = 0) AND (credit IS NOT NULL) AND (same_as IS NULL) AND (covers_minor = 0))" \
  ">     WHEN 'same'::text THEN ((amount_minor = 0) AND (credit IS NOT NULL) AND (covers_minor >= 0) AND ((covers_minor > 0) = (same_as IS NULL)))" \
  ">     ELSE false" \
  "> END)," \
  ">     CONSTRAINT trail_fare_outside_returns_corrected CHECK ((num_nonnulls(corrected_by, corrected_ref, corrected_at) = ANY (ARRAY[0, 3])))" \
  "> );" \
  "> ALTER TABLE public.trail_fare_outside_returns OWNER TO postgres;" \
  "> COMMENT ON TABLE public.trail_fare_outside_returns IS 'What operators said about money that goes back outside the processor. Not a refund of the processor, and in no journal. Never bank or personal details.';" \
  "> ALTER TABLE ONLY public.trail_fare_outside_returns" \
  ">     ADD CONSTRAINT trail_fare_outside_returns_pkey PRIMARY KEY (id);" \
  "> CREATE UNIQUE INDEX trail_fare_outside_returns_once ON public.trail_fare_outside_returns USING btree (instruction, case_ref, COALESCE(credit, ''::text)) WHERE ((corrected_at IS NULL) AND (amount_minor > 0));" \
  "> CREATE TRIGGER refuse_refund_after_operator BEFORE INSERT ON public.trail_fare_credit_requests FOR EACH ROW EXECUTE FUNCTION public.trail_fare_refuse_refund_after_operator();" \
  "> ALTER TABLE ONLY public.trail_fare_outside_returns" \
  ">     ADD CONSTRAINT trail_fare_outside_returns_instruction_fkey FOREIGN KEY (instruction) REFERENCES public.trail_fare_instructions(id);" \
  "> ALTER TABLE public.trail_fare_outside_returns ENABLE ROW LEVEL SECURITY;" \
  "> REVOKE ALL ON FUNCTION public.trail_fare_refuse_refund_after_operator() FROM PUBLIC;")
if [ "$left" != "$expected" ]; then echo "::error::the rollback leaves something else behind"; cat "$OUT/left-by-rollback-4395.diff"; exit 1; fi
echo "same      the whole schema after a rollback, except the twenty-six kept columns, the table of what operators said about money sent by hand and the guard that refuses a refund while 4395 is off" | tee -a "$LOG"
rm "$OUT/schema-before.sql" "$OUT/schema-rolled-back.sql"
# The table stays. One that an earlier version of 4395 left has the same name and another rule for what counts once, or no column for the report: 4395 does not take it for its own.
ONCE="CREATE UNIQUE INDEX trail_fare_outside_returns_once ON public.trail_fare_outside_returns (instruction, case_ref"
sql cancel_roundtrip -c "DROP INDEX public.trail_fare_outside_returns_once" -c "$ONCE) WHERE corrected_at IS NULL AND amount_minor > 0"
refused  cancel_roundtrip "$INSTALL" "install 4395 over the table of an earlier version" "an earlier version of this file left trail_fare_outside_returns behind"
sql cancel_roundtrip -c "DROP INDEX public.trail_fare_outside_returns_once" -c "$ONCE, (coalesce(credit,''))) WHERE corrected_at IS NULL AND amount_minor > 0" -c "ALTER TABLE public.trail_fare_outside_returns RENAME COLUMN report_at TO earlier"
refused  cancel_roundtrip "$INSTALL" "install 4395 over a table without the time of the report" "an earlier version of this file left trail_fare_outside_returns behind"
sql cancel_roundtrip -c "ALTER TABLE public.trail_fare_outside_returns RENAME COLUMN earlier TO report_at"
# The order, in full: 4395 off, 4385 off; then 4395 refuses to go on first.
accepted cancel_roundtrip "$FENCE_OFF" "roll back 4385 after 4395"
refused  cancel_roundtrip "$INSTALL" "install 4395 without 4385" "PRECONDITION FAILED (4395)"
accepted cancel_roundtrip "$FENCE" "install 4385 again"
accepted cancel_roundtrip "$INSTALL" "install 4395 again after both rollbacks"
says cancel_roundtrip '4385 and 4395 are installed: 4395 has to be rolled back first'
# 4403 names trail_fare_settled only inside a function body, so PostgreSQL would let it go.
asks() { [ "$(sql "$1" -At -c "SELECT public.account_trail_payment_open('00000000-0000-4000-8000-000000000001')")" = f ] || { echo "::error::4403 gets no answer $2"; exit 1; }; echo "ok        4403 gets its answer $2" | tee -a "$LOG"; }
for file in "$ROOT"/artifacts/api-server/src/migrations/*.sql; do
  name=$(basename "$file")
  if [[ "$name" > 4396 && "$name" < 4403 ]]; then accepted cancel_roundtrip "$file" "install ${name%%_*}"; fi
done
operator_answers() {
  local answer
  answer=$(sql cancel_roundtrip -At -c "SELECT public.account_trail_payment_needs_operator('00000000-0000-0000-0000-000000000001')")
  [ "$answer" = f ] || { echo "::error::4411 gave no clear answer for an empty account $1"; exit 1; }
  echo "ok        4411 answers $1" | tee -a "$LOG"
}
refused  cancel_roundtrip "$OPERATOR" "install 4411 before 4403" "4411 needs 4395 and 4403"
accepted cancel_roundtrip "$OPEN_ENDS" "install 4403"
dump cancel_roundtrip "$OUT/before-4411.sql"
accepted cancel_roundtrip "$OPERATOR" "install 4411"
refused  cancel_roundtrip "$PREFLIGHT" "preflight under 4411" "Not ready: 4411 is installed"
refused  cancel_roundtrip "$ROLLBACK" "roll back 4395 under 4411" "4395 rollback: 4411 is installed"
refused  cancel_roundtrip "$OPEN_ENDS_OFF" "roll back 4403 under 4411" "roll back 4411 first"
asks cancel_roundtrip "under 4411 after all refusals"
operator_answers "after all refusals"
accepted cancel_roundtrip "$OPERATOR_OFF" "roll back 4411 before 4403"
dump cancel_roundtrip "$OUT/after-4411-rollback.sql"
diff -u "$OUT/before-4411.sql" "$OUT/after-4411-rollback.sql" > "$OUT/left-by-rollback-4411.diff" || {
  echo "::error::4411 rollback did not restore the 4403 schema"; exit 1;
}
echo "same      schema before 4411 and after its rollback" | tee -a "$LOG"
refused  cancel_roundtrip "$PREFLIGHT" "preflight while 4403 is installed" "Not ready: 4403 is installed"
refused  cancel_roundtrip "$ROLLBACK" "roll back 4395 while 4403 is installed" "4403 is installed"
asks cancel_roundtrip "after the refusal"
accepted cancel_roundtrip "$OPEN_ENDS_OFF" "roll back 4403"
says cancel_roundtrip 'ready'
accepted cancel_roundtrip "$ROLLBACK" "roll back 4395 after 4403"
accepted cancel_roundtrip "$FENCE_OFF" "roll back 4385 after both"
accepted cancel_roundtrip "$FENCE" "install 4385 once more"
refused  cancel_roundtrip "$OPEN_ENDS" "install 4403 without 4395" "trail_fare_settled"
accepted cancel_roundtrip "$INSTALL" "install 4395 once more"
accepted cancel_roundtrip "$OPEN_ENDS" "install 4403 once more"
accepted cancel_roundtrip "$OPERATOR" "install 4411 once more"
asks cancel_roundtrip "after all four went on again"
operator_answers "after all four went on again"
