import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const API = fileURLToPath(new URL("../../../", import.meta.url));

type Stub = { STUB_PSQL_URL: string } | { STUB_ANSWERS: string };

/**
 * Runs a check of the hosted database as its own program, the way CI starts it, with managementApiStub.mjs
 * as its only connection. The project named is a placeholder, and nothing of this process's environment goes in.
 */
export function runHostedCheck(script: string, stub: Stub): { status: number | null; text: string } {
  const r = spawnSync(process.execPath, ["--import", "./src/test/helpers/managementApiStub.mjs", "--import", "tsx/esm", `src/scripts/${script}`], {
    cwd: API, encoding: "utf8", maxBuffer: 1 << 28,
    env: {
      PATH: process.env["PATH"], HOME: process.env["HOME"], ...stub,
      SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co", SUPABASE_PROJECT_TOKEN: "not-a-token",
      CI_SUPABASE_PROJECT_REF: "aaaaaaaaaaaaaaaaaaaa", KNOWN_PROD_PROJECT_REF: "bbbbbbbbbbbbbbbbbbbb",
    },
  });
  return { status: r.status, text: `${r.stdout}${r.stderr}` };
}

/** audit:schema, and what it reports read into lists. */
export function runSchemaAudit(stub: Stub): { status: number | null; text: string; missing: string[]; open: string[] } {
  const { status, text } = runHostedCheck("auditMigrationsVsLive.ts", stub);
  const lines = text.split("\n");
  let file = "";
  const missing: string[] = [];
  for (const line of lines) {
    file = /^ {2}✖ (\S+)$/.exec(line)?.[1] ?? file;
    const what = /^ {6}missing (.+)$/.exec(line)?.[1];
    if (what) missing.push(`${file.slice(0, 4)} ${what}`);
  }
  return { status, text, missing, open: lines.flatMap((l) => /^✖ service_role has (\S+ on \S+),/.exec(l)?.[1] ?? []) };
}
