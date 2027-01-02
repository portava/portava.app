/**
 * The kinds of trip decision that the server records, on the table with its real CHECK. The table refuses 'route_chain',
 * so how a trip's route was worked out cannot be explained once the server has restarted. The proposal
 * trip_decisions_route_chain.sql adds the word; it is applied here only, in a throwaway copy.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";

import { TRIP_DECISION_TYPES } from "../../domain/trips/services/TripDecisionLedger.ts";
import { LOCAL_DB_URL, command, exec, kernel, scalar, seedUser } from "./localDb.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

const proposal = (name: string) => readFileSync(new URL(`./proposals/${name}`, import.meta.url), "utf8");
const rule = () => scalar("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'trip_decisions_type_known' AND conrelid = 'public.trip_decisions'::regclass");

it("with the proposal every kind of decision that the server records can be kept", { skip: !LOCAL_DB_URL }, () => onOwnCopy("route_chain", async () => {
  const trip = randomUUID(), owner = seedUser("route_chain_owner");
  const made = kernel(command({ actor_user_id: owner, trip_id: trip, type: "CREATE_TRIP", payload: { title: "Route", destination_city: "Paris", destination_country: "France", visibility: "private" } }));
  assert.equal(made.ok, true, JSON.stringify(made));
  const keep = (type: string) => exec(
    `SET LOCAL ROLE service_role;
     INSERT INTO public.trip_decisions (decision_id, trip_id, decision_type, calculated_at) VALUES ('${randomUUID()}', '${trip}', '${type}', now());`, { single: true });
  const refused = (type: string) => assert.throws(() => keep(type), /trip_decisions_type_known/, type);
  const kept = () => scalar(`SELECT count(*)::text FROM public.trip_decisions WHERE trip_id = '${trip}' AND decision_type = 'route_chain'`);
  const before = rule();

  // As it is: the one kind that the table has no word for.
  for (const type of TRIP_DECISION_TYPES) if (type === "route_chain") refused(type); else keep(type);

  exec(proposal("trip_decisions_route_chain.sql"));
  for (const type of TRIP_DECISION_TYPES) keep(type);
  // The words that only older rows or later engines use stay, and an unknown one is still refused.
  for (const type of ["opportunities", "meeting_point", "disruption", "experience"]) keep(type);
  refused("made_up_projection");
  assert.equal(kept(), "1");

  // A second run, or a table whose list has changed since, is refused: the proposal must not take a word away.
  assert.throws(() => exec(proposal("trip_decisions_route_chain.sql")), /REFUSED/);

  // The way back refuses while such a record stands, and then restores the rule exactly.
  assert.throws(() => exec(proposal("trip_decisions_route_chain.rollback.sql")), /ROLLBACK REFUSED/);
  assert.equal(kept(), "1", "a refused way back removes nothing");
  exec(`DELETE FROM public.trip_decisions WHERE trip_id = '${trip}' AND decision_type = 'route_chain'`);
  exec(proposal("trip_decisions_route_chain.rollback.sql"));
  assert.equal(rule(), before);
  refused("route_chain");
  exec(proposal("trip_decisions_route_chain.sql"));
  keep("route_chain");
}));
