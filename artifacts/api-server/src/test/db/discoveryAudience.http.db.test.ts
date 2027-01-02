/**
 * Runs discoveryAudience.postgrest.local.ts in the database job: who may see, act on and earn credit
 * for a community recommendation after a block, a mute, a removal or a change of viewer, through the
 * mounted routes and PostgREST. The lab counts its rows, keeps its people and turns a flag on, so it
 * gets a copy of the test database for itself, dropped afterwards.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, it } from "node:test";

import { pressedPostgresServer } from "./pressedPostgres.ts";

const source = (process.env["LOCAL_DB_URL"] ?? "").trim();

if (!source) {
  it("community recommendations after a change of access", { skip: "LOCAL_DB_URL is not set" }, () => {});
} else {
  const server = pressedPostgresServer(source);
  const template = decodeURIComponent(server.pathname.slice(1));
  assert.match(template, /^[a-z_][a-z0-9_]*$/, "a plain database name");
  const copy = `discovery_audience_${randomUUID().replaceAll("-", "")}`;
  const urlFor = (name: string) => { const url = new URL(server); url.pathname = `/${name}`; return url.toString(); };

  // localDb.ts and the lab read their settings when they are loaded, so these come first.
  process.env["LOCAL_DB_URL"] = urlFor(copy);
  process.env["AUDIENCE_LAB_POSTGREST"] = process.env["TRIPS_LOCAL_POSTGREST"] ?? "";
  const { exec, useDatabase } = await import("./localDb.ts");
  const admin = (sql: string) => {
    useDatabase(urlFor("postgres"));
    try { exec(sql); } finally { useDatabase(null); }
  };
  after(() => admin(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE);`));
  admin(`CREATE DATABASE "${copy}" TEMPLATE "${template}";`);
  await import("./discoveryAudience.postgrest.local.ts");
}
