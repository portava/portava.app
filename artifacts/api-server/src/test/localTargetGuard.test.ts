/**
 * The guard in front of the scripts that write test data: what counts as this
 * machine, and that each of those scripts really stands behind it.
 *
 * Nothing here contacts anything but a server this file starts on 127.0.0.1.
 * The scripts themselves are run in localTargetScripts.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/localTargetGuard.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { PRODUCTION_PUBLISHABLE_KEY, PRODUCTION_SUPABASE_REF } from "../lib/deploymentEnvironment.js";
import { APP_ADDRESSES, SCRIPT_ADDRESSES, addressFault, keyFault, localTargetRefusal } from "../lib/localTarget.mjs";
import { LOCAL_TARGET_SCRIPTS } from "./helpers/localTargetScripts.js";
import { acquireTreeLock } from "./helpers/treeMutationLock.js";

const REPO = resolve(fileURLToPath(import.meta.url), "../../../../..");
const PRODUCTION_URL = `https://${PRODUCTION_SUPABASE_REF}.supabase.co`;
const LOCAL = { SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "dummy" };

describe("an address of this machine", () => {
  for (const address of [
    "http://localhost", "http://localhost:54321", "https://localhost", "HTTP://LOCALHOST:5000", "http://localhost:80/api",
    "http://127.0.0.1", "http://127.0.0.1:5000", "http://127.9.9.9", "http://127.255.255.254:80", "http://[::1]:5000", "http://[0:0:0:0:0:0:0:1]",
  ]) {
    it(`passes: ${address}`, () => assert.equal(addressFault(address), null));
  }

  describe("a spelling that passes leads here, and nowhere else", () => {
    let server: Server;
    before(async () => { server = createServer((_req, res) => res.end("this machine")); await new Promise<void>((up) => server.listen(0, "127.0.0.1", up)); });
    after(() => new Promise((down) => server.close(down)));
    // The short, octal, hexadecimal and one-number forms of 127.0.0.1. fetch and supabase-js read them the same way.
    for (const spelling of ["http://127.0.0.1", "http://127.1", "http://0177.0.0.1", "http://0x7f.1", "http://2130706433", "http://127.0.0.1.", "http://LocalHost"]) {
      it(spelling, async () => {
        assert.equal(addressFault(spelling), null);
        const url = new URL(spelling);
        url.port = String((server.address() as AddressInfo).port);
        assert.equal(await (await fetch(url)).text(), "this machine");
      });
    }
  });
});

describe("everything else is refused", () => {
  const NO_ADDRESS = /^not an address that starts with http:\/\/ or https:\/\/$/;
  const ELSEWHERE = /^not an address of this machine$/;
  const UNCLEAR = /^contains white space or a backslash$/;
  const refused: Array<[RegExp, Array<string | undefined>]> = [
    [/^not set$/, [undefined]],
    [/^empty$/, ["", "  \n"]],
    // No scheme, not an address at all, or another scheme, also when the host is this machine.
    [NO_ADDRESS, ["localhost", "localhost:54321", "127.0.0.1:5000", "//localhost", "api.example.com", "local", "http://", "http://[::1", "http://1270.0.0.1"]],
    [NO_ADDRESS, ["ftp://localhost", "ws://localhost", "file:///etc/hosts", "postgres://localhost/postgres", "data:text/plain,localhost"]],
    // Names that only look local.
    [ELSEWHERE, ["http://localhost.example.com", "http://notlocalhost", "http://api.localhost", "http://localhost.", "http://localhost.:5000", "http://localhost%2eexample.com"]],
    [ELSEWHERE, ["http://localhost@abc.supabase.co", "http://127.0.0.1@abc.supabase.co", "http://127.0.0.1.nip.io", "http://127.0.0.1.example.com"]],
    [ELSEWHERE, ["https://example.com/?host=localhost", "https://example.com/#127.0.0.1", "https://inventedproject.supabase.co"]],
    // Numbers that only look like 127: a leading zero makes 0127 octal, which is 87.
    [ELSEWHERE, ["http://0127.0.0.1", "http://126.255.255.255", "http://128.0.0.1", "http://[::ffff:127.0.0.1]", "http://[::ffff:8.8.8.8]"]],
    // Every interface, a container host, and machines in the network: a real server may answer there.
    [ELSEWHERE, ["http://0.0.0.0", "http://0", "http://[::]", "http://host.docker.internal", "http://db", "http://nas.local"]],
    [ELSEWHERE, ["http://192.168.1.10:54321", "http://10.0.0.5", "http://172.17.0.1", "http://169.254.169.254", "http://[fe80::1]"]],
    // Several addresses in one.
    [ELSEWHERE, ["http://localhost,http://abc.supabase.co", "http://localhost;http://abc.supabase.co"]],
    [/^names a hosted Supabase project behind this machine$/, ["http://localhost:8090/https://inventedproject.supabase.co"]],
    [UNCLEAR, ["http://localhost http://abc.supabase.co"]],
    // White space and backslashes, which readers of an address treat differently.
    [UNCLEAR, [" http://localhost", "http://localhost ", "http://localhost\n", "http://local\thost", "http://localhost\\@abc.supabase.co", "http://abc.supabase.co\\@localhost"]],
  ];
  for (const [why, addresses] of refused) {
    for (const address of addresses) it(JSON.stringify(address) ?? "undefined", () => assert.match(addressFault(address) ?? "PASSED", why));
  }

  it("production, by its project, its web address, its database pooler and in any spelling, and says so", () => {
    for (const address of [
      PRODUCTION_URL, `${PRODUCTION_URL}/`, ` ${PRODUCTION_URL.toUpperCase()}\n`, "https://rumazi.com/api", "https://portava.replit.app",
      `postgresql://postgres.${PRODUCTION_SUPABASE_REF}:pw@pooler.example:6543/postgres`,
    ]) assert.equal(addressFault(address), "this is the PRODUCTION project", address);
  });

  it("a database address that leads somewhere else, whatever form it has", () => {
    const [postgres, redis] = [APP_ADDRESSES["DATABASE_URL"]!, APP_ADDRESSES["REDIS_URL"]!];
    for (const ok of ["postgres://localhost/db", "postgresql://postgres:pw@127.0.0.1:54322/postgres?sslmode=disable", "postgres://[::1]/db"]) assert.equal(addressFault(ok, postgres), null, ok);
    for (const ok of ["redis://localhost:6379", "rediss://default:pw@127.0.0.1"]) assert.equal(addressFault(ok, redis), null, ok);
    for (const bad of [
      "postgres://db.example.com/db", "postgres://localhost@db.example.com/db", "postgres://localhost,db.example.com/db", "postgres://localhost:5432,db.example.com:5432/db",
      "postgres://localhost/db?host=db.example.com", "postgres://localhost/db?hostaddr=192.0.2.1", "postgres://localhost/db?service=prod", "postgres:///db", "host=db.example.com dbname=db", "http://localhost",
    ]) assert.notEqual(addressFault(bad, postgres), null, bad);
    for (const bad of ["redis://cache.example.com:6379", "cache.example.com:6379", "redis://localhost:6379,cache.example.com:6379", "6379"]) assert.notEqual(addressFault(bad, redis), null, bad);
  });
});

/** A key as Supabase makes it: the last part is a checksum over the project and the rest. */
function opaqueKey(project: string, kind: "secret" | "publishable" = "secret"): string {
  const head = `sb_${kind}_${"Ab1-".repeat(6).slice(0, 22)}`;
  return `${head}_${createHash("sha256").update(`${project}|${head}`).digest("base64url").slice(0, 8)}`;
}
function jwt(claims: unknown): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}.c2lnbmF0dXJl`;
}

describe("the key is judged too, because localhost can be a tunnel", () => {
  const passes: Array<[string, string]> = [
    ["a dummy", "dummy"],
    ["the JWT of a local stack, which names no project", jwt({ iss: "supabase-demo", role: "service_role", exp: 1983812996 })],
    ["the JWT of a self-hosted stack", jwt({ iss: "supabase", role: "service_role", iat: 1, exp: 2 })],
    ["the secret key every local stack of the CLI has", ["sb", "secret", "N7UND0UgjKTVK-Uodkm0Hg", "xSvEMPvz"].join("_")],
    ["the publishable key every local stack of the CLI has", ["sb", "publishable", "ACJWlzQHlZjBrEguHvfOxg", "3BJgxAaH"].join("_")],
    ["the secret key of a self-hosted stack", opaqueKey("supabase-self-hosted")],
  ];
  for (const [what, key] of passes) it(`passes: ${what}`, () => assert.equal(keyFault(key), null));

  const refused: Array<[string, string, RegExp]> = [
    ["the JWT of a hosted project", jwt({ iss: "supabase", ref: "inventedproject", role: "service_role" }), /^a key of a hosted project$/],
    ["the same key with blanks in front, which HTTP takes away", `  ${jwt({ ref: "inventedproject" })}`, /^a key of a hosted project$/],
    ["a token that a hosted project issued", jwt({ iss: "https://inventedproject.supabase.co/auth/v1", role: "authenticated" }), /^a key of a hosted project$/],
    ["the secret key of a hosted project", opaqueKey("inventedproject"), /^a key of a hosted project$/],
    ["the JWT of production", jwt({ iss: "supabase", ref: PRODUCTION_SUPABASE_REF, role: "service_role" }), /^a key of the PRODUCTION project$/],
    ["the secret key of production", opaqueKey(PRODUCTION_SUPABASE_REF), /^a key of the PRODUCTION project$/],
    // The real one, which is public: it shows that the checksum is the one Supabase uses.
    ["the publishable key of production", PRODUCTION_PUBLISHABLE_KEY, /^a key of the PRODUCTION project$/],
    ["a JWT that cannot be read", "eyJhbGciOiJIUzI1NiJ9.%%%.x", /cannot be read/],
    ["half a JWT", "eyJhbGciOiJIUzI1NiJ9", /cannot be read/],
  ];
  for (const [what, key, why] of refused) it(`refuses: ${what}`, () => assert.match(keyFault(key) ?? "PASSED", why));
});

describe("the whole environment is judged, and every argument", () => {
  const HOSTED = "https://inventedproject.supabase.co";

  it("lets a run pass in which everything is local", () => {
    assert.equal(localTargetRefusal(LOCAL, []), null);
    assert.equal(localTargetRefusal({
      ...LOCAL, API_BASE: "http://localhost:80/api", EXPO_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", EXPO_PUBLIC_SUPABASE_ANON_KEY: "dummy",
      DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:54322/postgres", REDIS_URL: "",
      // None of these leads to a database, and the bare project name is what other guards compare with.
      KNOWN_PROD_PROJECT_REF: PRODUCTION_SUPABASE_REF, FX_REFRESH_URL: "https://rates.example.com", ALLOWED_ORIGINS: "https://rumazi.com",
      DATABASE_IMAGE: "postgres:16", CACHE_IMAGE: "redis:7-alpine",
      // A proxy that is named but not switched on for Node, and what is not to go through it.
      HTTP_PROXY: "http://proxy.example.com:3128", NO_PROXY: "localhost,.supabase.co",
    }, ["http://127.0.0.1:5000", "--", "--keep"]), null);
  });

  const refused: Array<[string, NodeJS.ProcessEnv, string[], RegExp]> = [
    ["nothing is set", {}, [], /SUPABASE_URL: not set\./],
    ["the database is empty", { ...LOCAL, SUPABASE_URL: "" }, [], /SUPABASE_URL: empty\./],
    ["a local API stands beside a hosted database", { ...LOCAL, SUPABASE_URL: HOSTED }, ["http://127.0.0.1:5000"], /SUPABASE_URL: not an address of this machine\./],
    ["the database is production", { ...LOCAL, SUPABASE_URL: PRODUCTION_URL }, [], /SUPABASE_URL: this is the PRODUCTION project\./],
    ["the API is given as an argument", LOCAL, ["https://api.example.com"], /argument 1: not an address of this machine\./],
    ["the API is the second argument", LOCAL, ["--keep", "https://api.example.com"], /argument 2: not an address of this machine\./],
    ["the argument has no scheme", LOCAL, ["api.example.com"], /argument 1: not an address that starts with/],
    ["the argument is empty", LOCAL, [""], /argument 1: empty\./],
    ["the address hides in an option", LOCAL, ["--base=https://api.example.com"], /argument 1: not an address that starts with/],
    ["API_BASE is hosted", { ...LOCAL, API_BASE: "https://api.example.com" }, [], /API_BASE: not an address of this machine\./],
    ["API_BASE is production", { ...LOCAL, API_BASE: "https://rumazi.com/api" }, [], /API_BASE: this is the PRODUCTION project\./],
    ["API_BASE is empty, which a script would use as it is", { ...LOCAL, API_BASE: "" }, [], /API_BASE: empty\./],
    ["the app's second project address is hosted", { ...LOCAL, EXPO_PUBLIC_SUPABASE_URL: HOSTED }, [], /EXPO_PUBLIC_SUPABASE_URL: not an address of this machine\./],
    ["the direct database is hosted", { ...LOCAL, DATABASE_URL: "postgres://u:pw@db.example.com/db" }, [], /DATABASE_URL: not an address of this machine\./],
    ["the app's Redis is hosted", { ...LOCAL, REDIS_URL: "rediss://:pw@cache.example.com:6379" }, [], /REDIS_URL: not an address of this machine\./],
    ["Redis is given without a scheme", { ...LOCAL, REDIS_URL: "cache.example.com:6379" }, [], /REDIS_URL: not an address that starts with/],
    ["a variable nobody listed holds a database", { ...LOCAL, REPLICA: "postgresql://u:pw@db.example.com/db" }, [], /REPLICA: not an address of this machine\./],
    ["a variable nobody listed names a hosted project", { ...LOCAL, SUPABASE_DB_HOST: "db.inventedproject.supabase.co" }, [], /SUPABASE_DB_HOST: a hosted Supabase project\./],
    ["a variable nobody listed names production", { ...LOCAL, POOLER: `aws-0.pooler.supabase.com/postgres.${PRODUCTION_SUPABASE_REF}` }, [], /POOLER: this is the PRODUCTION project\./],
    ["a variable nobody listed holds a Redis", { ...LOCAL, CACHE: "rediss://:pw@cache.example.com:6379" }, [], /CACHE: not an address of this machine\./],
    ["a variable nobody listed holds a database in capitals", { ...LOCAL, REPLICA: "POSTGRESQL://u:pw@db.example.com/db" }, [], /REPLICA: not an address of this machine\./],
    ["a variable nobody listed names a hosted project in capitals", { ...LOCAL, OTHER: "https://INVENTEDPROJECT.SUPABASE.CO" }, [], /OTHER: a hosted Supabase project\./],
    ["a variable nobody listed names a hosted project in India", { ...LOCAL, OTHER: "https://inventedproject.supabase.in" }, [], /OTHER: a hosted Supabase project\./],
    ["a variable nobody listed names one by its other ending", { ...LOCAL, OTHER: "https://inventedproject.supabase.net" }, [], /OTHER: a hosted Supabase project\./],
    ["Node is told to use a proxy", { ...LOCAL, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: "http://proxy.example.com:3128" }, [], /NODE_USE_ENV_PROXY: sends every request through a proxy/],
    ["Node is told so in its options", { ...LOCAL, NODE_OPTIONS: "--no-warnings --use-env-proxy", https_proxy: "http://proxy.example.com:3128" }, [], /NODE_OPTIONS: sends every request through a proxy/],
    ["the service key belongs to a hosted project", { ...LOCAL, SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: "inventedproject" }) }, [], /SUPABASE_SERVICE_ROLE_KEY: a key of a hosted project\./],
    ["the service key belongs to production", { ...LOCAL, SUPABASE_SERVICE_ROLE_KEY: opaqueKey(PRODUCTION_SUPABASE_REF) }, [], /SUPABASE_SERVICE_ROLE_KEY: a key of the PRODUCTION project\./],
    ["the public key belongs to production", { ...LOCAL, EXPO_PUBLIC_SUPABASE_ANON_KEY: PRODUCTION_PUBLISHABLE_KEY }, [], /EXPO_PUBLIC_SUPABASE_ANON_KEY: a key of the PRODUCTION project\./],
  ];
  for (const [what, env, args, why] of refused) it(`refuses when ${what}`, () => assert.match(localTargetRefusal(env, args) ?? "PASSED", why));

  it("names everything that is wrong at once, and what is allowed", () => {
    const text = localTargetRefusal({ SUPABASE_URL: PRODUCTION_URL, API_BASE: "https://api.example.com", REDIS_URL: "redis://cache.example.com" }, ["http://10.0.0.5"]) ?? "";
    for (const name of ["SUPABASE_URL", "API_BASE", "REDIS_URL", "argument 1"]) assert.ok(text.includes(`  ${name}: `), `${name} is missing in:\n${text}`);
    assert.match(text, /Allowed are addresses with the host localhost, 127\.0\.0\.1 or \[::1\]/);
  });

  it("never shows a value: not a password, not a key, not the address", () => {
    const secrets = ["pa55word", "inventedproject", "db.example.com", "tok3n", "eyJ", "sb_secret_"];
    const env = {
      SUPABASE_URL: "https://user:pa55word@inventedproject.supabase.co/?apikey=tok3n", API_BASE: "https://pa55word@db.example.com",
      DATABASE_URL: "postgres://user:pa55word@db.example.com/db", REDIS_URL: "pa55word@db.example.com:6379", OTHER: "postgres://user:pa55word@db.example.com",
      SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: "inventedproject" }), SUPABASE_SECRET_KEY: opaqueKey("inventedproject"),
    };
    const text = localTargetRefusal(env, ["https://user:pa55word@db.example.com", "tok3n"]) ?? "";
    assert.equal(text.match(/^ {2}\S.*: /gm)?.length, 9, text);
    for (const secret of secrets) assert.ok(!text.includes(secret), `the message shows ${secret}:\n${text}`);
  });

  it("refuses a proxy that Node was started with", () => {
    const env = { ...LOCAL, HTTP_PROXY: "http://proxy.example.com:3128" };
    assert.match(localTargetRefusal(env, [], ["--import", "tsx/esm", "--use-env-proxy"]) ?? "PASSED", /--use-env-proxy: sends every request through a proxy/);
    assert.equal(localTargetRefusal(env, [], ["--import", "tsx/esm"]), null);
    assert.equal(localTargetRefusal(LOCAL, [], ["--use-env-proxy"]), null, "without a proxy there is nothing to go through");
  });

  it("has no switch: no variable lets a refused run pass", () => {
    const refusedRun = localTargetRefusal({ ...LOCAL, SUPABASE_URL: PRODUCTION_URL }, []);
    assert.notEqual(refusedRun, null);
    for (const name of ["ALLOW_REMOTE_VERIFY", "ALLOW_REMOTE", "FORCE", "CI", "NODE_ENV", "PORTAVA_PROD_READ_ONLY_AUDIT"]) {
      for (const value of ["1", "true", "test", "read-only-audit-against-production"]) assert.equal(localTargetRefusal({ ...LOCAL, SUPABASE_URL: PRODUCTION_URL, [name]: value }, []), refusedRun, name);
    }
  });

  it("knows production by the same name as the workflows and .replit", () => {
    const workflows = join(REPO, ".github/workflows");
    const declared = readdirSync(workflows).flatMap((file) => [...readFileSync(join(workflows, file), "utf8").matchAll(/^\s*KNOWN_PROD_PROJECT_REF:\s*'([^']*)'/gm)].map((m) => [file, m[1]] as const));
    assert.ok(declared.some(([file]) => file === "live-db.yml"), "live-db.yml no longer declares the production project");
    for (const [file, ref] of declared) assert.equal(ref, PRODUCTION_SUPABASE_REF, file);
    const replit = /^SUPABASE_URL = "([^"]+)"$/m.exec(readFileSync(join(REPO, ".replit"), "utf8"))?.[1];
    assert.equal(addressFault(replit), "this is the PRODUCTION project");
  });
});

describe("unit tests in which the server builds its own client", () => {
  // Started alone with the settings of a hosted project, the first two deleted and changed rows there.
  for (const file of ["dailyBriefCleanup", "healthExpiredStoriesSweep", "discoveryFeed"]) {
    it(`${file}.test.ts names a dead address before the client can read another`, () => {
      const text = readFileSync(join(REPO, `artifacts/api-server/src/test/${file}.test.ts`), "utf8");
      const first = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true).statements.find(ts.isImportDeclaration);
      assert.equal(first?.getText(), 'import "./helpers/deadDatabase.js";');
    });
  }
});

describe("the scripts behind the guard", () => {
  const read = (file: string) => ts.createSourceFile(file, readFileSync(join(REPO, file), "utf8"), ts.ScriptTarget.Latest, true);
  const GUARD = /(^|\/)localTargetGuard\.mjs$/;
  const importsGuard = (statement: ts.Statement) => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && GUARD.test(statement.moduleSpecifier.text);

  it("are the ones that localTargetScripts.test.ts starts, no more and no fewer", async () => {
    // guardCoverageReachability.test.ts writes a file into src for a moment, and that one imports the guard too.
    const release = await acquireTreeLock("localTargetGuard");
    try {
      const walk = (folder: string): string[] => readdirSync(join(REPO, folder), { withFileTypes: true }).flatMap((entry) => {
        const path = `${folder}/${entry.name}`;
        if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
        return /\.(ts|mts|mjs|js)$/.test(entry.name) ? [path] : [];
      });
      const files = ["artifacts/api-server/src", "artifacts/api-server/scripts", "scripts"].flatMap(walk);
      const importing = files.filter((file) => readFileSync(join(REPO, file), "utf8").includes("localTargetGuard.mjs") && read(file).statements.some(importsGuard));
      assert.deepEqual(importing.sort(), LOCAL_TARGET_SCRIPTS.map((s) => s.file).sort());
    } finally { release(); }
  });

  /** Variables that are no address and no key. */
  const HARMLESS = ["SEED_EMAIL", "SEED_DRY_RUN"];
  const judged = (name: string) => SCRIPT_ADDRESSES.includes(name) || name in APP_ADDRESSES || /SUPABASE\w*KEY/.test(name) || HARMLESS.includes(name);

  for (const { file, api } of LOCAL_TARGET_SCRIPTS) {
    it(`${file} imports it before anything else`, () => {
      const first = read(file).statements.find((s) => ts.isImportDeclaration(s) || (ts.isExportDeclaration(s) && s.moduleSpecifier !== undefined));
      assert.ok(first && importsGuard(first), `another import runs before the guard: ${first?.getText()}`);
      assert.equal((first as ts.ImportDeclaration).importClause, undefined, "an import with names can be dropped when nobody uses them");
    });

    it(`${file} falls back on nothing but this machine`, () => {
      // What stands behind ?? or in a constant is used when nobody names an address, and the guard never sees it.
      // The makers of content ask only the database; the constants there are links to pictures.
      const asksApi = api !== null || file.endsWith("/smoke-live.ts");
      const fallbacks: string[] = [];
      (function visit(node: ts.Node) {
        if (ts.isStringLiteralLike(node) && /^\s*https?:/i.test(node.text)) {
          const { parent } = node;
          if ((ts.isBinaryExpression(parent) && parent.right === node) || (asksApi && ts.isVariableDeclaration(parent) && parent.initializer === node)) fallbacks.push(node.text);
        }
        ts.forEachChild(node, visit);
      })(read(file));
      for (const address of fallbacks) assert.equal(addressFault(address), null, address);
      if (asksApi) assert.ok(fallbacks.length > 0, "its own address was not found");
    });

    it(`${file} reads no variable that nobody has judged`, () => {
      const names: string[] = [];
      (function visit(node: ts.Node) {
        if (ts.isPropertyAccessExpression(node) && node.getText() === "process.env") {
          const use = node.parent;
          names.push(ts.isPropertyAccessExpression(use) ? use.name.text
            : ts.isElementAccessExpression(use) && ts.isStringLiteral(use.argumentExpression) ? use.argumentExpression.text
            : `the whole environment, in: ${use.getText().slice(0, 80)}`);
        }
        ts.forEachChild(node, visit);
      })(read(file));
      assert.ok(names.includes("SUPABASE_URL"), "it takes the address of its database from somewhere else than the guard looks");
      assert.deepEqual(names.filter((name) => !judged(name)), [], "an address belongs into SCRIPT_ADDRESSES in localTarget.mjs, anything else into HARMLESS here");
      if (api !== null && api !== "argument") assert.ok(SCRIPT_ADDRESSES.includes(api), api);
    });
  }
});
