import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const API = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * Runs audit:schema as its own program, the way CI starts it, with managementApiStub.mjs as its only
 * connection. The project named is a placeholder, and nothing of this process's environment goes in.
 */
export function runSchemaAudit(stub: { STUB_PSQL_URL: string } | { STUB_ANSWERS: string }): { status: number | null; text: string; missing: string[]; open: string[] } {
  const r = spawnSync(process.execPath, ["--import", "./src/test/helpers/managementApiStub.mjs", "--import", "tsx/esm", "src/scripts/auditMigrationsVsLive.ts"], {
    cwd: API, encoding: "utf8", maxBuffer: 1 << 28,
    env: {
      PATH: process.env["PATH"], HOME: process.env["HOME"], ...stub,
      SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co", SUPABASE_PROJECT_TOKEN: "not-a-token",
      CI_SUPABASE_PROJECT_REF: "aaaaaaaaaaaaaaaaaaaa", KNOWN_PROD_PROJECT_REF: "bbbbbbbbbbbbbbbbbbbb",
    },
  });
  const text = `${r.stdout}${r.stderr}`;
  const lines = text.split("\n");
  let file = "";
  const missing: string[] = [];
  for (const line of lines) {
    file = /^ {2}✖ (\S+)$/.exec(line)?.[1] ?? file;
    const what = /^ {6}missing (.+)$/.exec(line)?.[1];
    if (what) missing.push(`${file.slice(0, 4)} ${what}`);
  }
  return { status: r.status, text, missing, open: lines.flatMap((l) => /^✖ service_role has (\S+ on \S+),/.exec(l)?.[1] ?? []) };
}
