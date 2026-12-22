import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(resolve("package.json"));
const f = JSON.parse(process.env.ROAM_FIXTURE);
const store = require("@supabase/supabase-js").createClient(
  f.origin,
  f.service,
  {
    global: {
      fetch: (input, opts) =>
        fetch(String(input).replace("/rest/v1/", "/"), opts),
    },
  },
);
const src = (p) => import(pathToFileURL(resolve("src", p)).href);
const owner = (await src("services/roam/TripsCoordination.ts")).roamTripsOwner(
  process.env.ROAM_TEST_BASE,
  async () => f.tokens.manager,
);
const command = owner.command;
owner.command = async (...args) => {
  if (process.argv[2] === "pause_before_" + args[1]) {
    await new Promise(resolve => {
      process.once("message",resolve);
      process.send({ready:true,pid:process.pid});
    });
  }
  const result = await command(...args);
  if (process.argv[2] === "interrupt" && args[1] === "execute") {
    process.send({ committed: result.receipt.actionKey, pid: process.pid });
    await new Promise(() => {}); // parent terminates this process before its local acknowledgement
  }
  return result;
};
try {
  const state = await (
    await src("server/trips/roamCoordinator.ts")
  ).runRoamCoordinator(store, f.users.manager, owner);
  process.send({ state, pid: process.pid });
} catch (error) {
  if (!process.argv[2]?.startsWith("pause_before_") ||
      error.message !== "Roam coordinator lease or outcome requires reconciliation") throw error;
  process.send({ stale: true, pid: process.pid });
}
process.disconnect();
