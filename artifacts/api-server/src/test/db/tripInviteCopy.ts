/**
 * A copy of the test database for the trip invite suites. Installing 4396 cancels every invite link
 * there is, so a test that commits it does so in a copy of its own, dropped afterwards.
 */
import { LOCAL_DB_URL, exec, useDatabase } from "./localDb.ts";
import { pressedPostgresServer } from "./pressedPostgres.ts";

const urlFor = (name: string) => { const url = pressedPostgresServer(LOCAL_DB_URL); url.pathname = `/${name}`; return url.toString(); };

/** Runs `work` with every localDb call, and the URL it is given, pointing at the copy. */
export async function onOwnCopy(label: string, work: (url: string) => Promise<void>): Promise<void> {
  const copy = `${label}_${process.pid}`;
  const admin = (sql: string) => { useDatabase(urlFor("postgres")); exec(sql); };
  admin(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE);`);
  try {
    admin(`CREATE DATABASE "${copy}" TEMPLATE "${pressedPostgresServer(LOCAL_DB_URL).pathname.slice(1)}";`);
    useDatabase(urlFor(copy));
    await work(urlFor(copy));
  } finally {
    try { admin(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE);`); } finally { useDatabase(null); }
  }
}
