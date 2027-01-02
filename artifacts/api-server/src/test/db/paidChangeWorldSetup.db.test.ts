/**
 * paidChangeWorld when its setup is refused: the caller hears why, nothing stays connected, the clone is gone and the
 * process ends by itself. The world is opened in a process of its own, from a template that refuses to enable payouts.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { HAVE_DB, LOCAL_DB_URL, exec, scalar, useDatabase } from "./localDb.ts";

const template = `refused_world_${process.pid}`;
const urlFor = (db: string) => LOCAL_DB_URL.replace(/\/[^/?]*(\?.*)?$/, `/${db}$1`);
const OPEN = `
  const { paidChangeWorld } = await import(${JSON.stringify(new URL("./paidChangeWorld.ts", import.meta.url).href)});
  await paidChangeWorld().then(() => { console.log("opened"); process.exit(3); }, (e) => console.log(process.pid + "|" + e.message));
`;

describe("paidChangeWorld: a refused setup", { skip: !HAVE_DB }, () => {
  before(async () => {
    useDatabase(urlFor("postgres"));
    for (let n = 0; ; n++) {
      try { exec(`CREATE DATABASE ${template} TEMPLATE ${new URL(LOCAL_DB_URL).pathname.slice(1)}`, { timeoutMs: 180_000 }); break; }
      catch (e) { if (n === 100 || !/being accessed by other users/.test(String(e))) throw e; await new Promise((r) => setTimeout(r, 100)); }
    }
    useDatabase(urlFor(template));
    exec(`CREATE OR REPLACE FUNCTION public.rab_enable_payouts(p_by text,p_reason text,p_set_aside uuid[] DEFAULT '{}') RETURNS boolean
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Payouts stay off' USING ERRCODE='RB409'; END $$`);
    useDatabase(urlFor("postgres"));
  });
  after(() => { exec(`DROP DATABASE IF EXISTS ${template} WITH (FORCE)`); useDatabase(null); });

  it("closes its connection, drops its database and lets the process end", () => {
    const child = spawnSync(process.execPath, ["--import", "tsx/esm", "--input-type=module", "-e", OPEN], {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)), env: { ...process.env, LOCAL_DB_URL: urlFor(template) }, encoding: "utf8", timeout: 240_000,
    });
    const [pid, message] = child.stdout.trim().split("\n").at(-1)!.split("|");
    const left = scalar(`SELECT count(*) FROM pg_database WHERE datname LIKE 'paid\\_change\\_${Number(pid)}\\_%'`);
    // Do not leave behind what a failure of this test left behind.
    for (const name of exec(`SELECT datname FROM pg_database WHERE datname LIKE 'paid\\_change\\_${Number(pid)}\\_%'`)) exec(`DROP DATABASE ${name} WITH (FORCE)`);
    assert.equal(message, "Payouts stay off", child.stderr);
    assert.equal(left, "0", "the clone is gone");
    assert.deepEqual([child.signal, child.status], [null, 0], "nothing keeps the process alive");
  });
});
