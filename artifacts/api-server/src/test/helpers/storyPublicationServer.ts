/**
 * The real API and Story migrations for the app's restart suite. Synthetic accounts, loopback only.
 *
 *   PORTAVA_TEST_POSTGRES_BIN=<bin> SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *     node --import tsx/esm src/test/helpers/storyPublicationServer.ts <command> [arguments]
 *
 * Starts the server, runs the command with STORY_RECOVERY_SERVER set to its address, removes
 * the database, and exits with the command's code.
 */
import { spawn } from "node:child_process";
import { listen, openStoryWorld, people, RESET } from "./storyPublicationWorld.js";

const binaries = process.env.PORTAVA_TEST_POSTGRES_BIN;
const [command, ...args] = process.argv.slice(2);
if (!binaries || !command) { console.error("Set PORTAVA_TEST_POSTGRES_BIN and name a command to run."); process.exit(2); }

const http = await import("../../lib/http.js");
const { default: app } = await import("../../app.js");
const world = await openStoryWorld(binaries);
// The app sends its own access tokens. Only the two synthetic accounts are ever accepted.
const tokens: Record<string, string> = {};
http._setTestClient(world.connect(tokens).client, true);
const known = new Set<string>(Object.values(people).map((p) => p.id));

const api = await listen(async (req: any, res: any) => {
  try {
    if (req.url === "/fixture/reset") {
      await world.sql(RESET);
      res.end("{}"); return;
    }
    if (req.url === "/fixture/state") {
      const stories = await world.sql("SELECT * FROM stories ORDER BY created_at, id");
      const receipts = await world.sql("SELECT operation_id, upload_key, state FROM story_publication_receipts");
      res.end(JSON.stringify({ stories, receipts })); return;
    }
    const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    try {
      const { sub } = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString());
      if (known.has(sub)) tokens[token] = sub;
    } catch { /* The API refuses it. */ }
    app(req, res);
  } catch (error) { res.statusCode = 500; res.end(String(error)); }
});
let code = 1;
try {
  console.error(`Story API on ${api.url}, PostgreSQL ${world.version}`);
  code = await new Promise<number>((done) => {
    const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, STORY_RECOVERY_SERVER: api.url } });
    child.once("error", (error) => { console.error(error); done(1); });
    child.once("exit", (status) => done(status ?? 1));
  });
} finally {
  await api.close();
  await world.close();
}
process.exit(code);
