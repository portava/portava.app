/**
 * localTargetGuard.mjs — the FIRST import of every script that writes test data.
 *
 * It is imported for its side effect, and ciSupabaseGuard.mjs explains why that
 * works: imports run before the body of a script, in the order they are written.
 * So a refusal ends the process before supabase-js, the app or the script runs.
 *
 * It judges every argument and every address and key in the environment, for
 * every script alike. A script declares nothing, so it can forget nothing.
 *
 * There is no switch, and none should be added: a script that is meant for a
 * hosted project does not belong behind this guard. Exit code 2, as in the others.
 */
import process from "node:process";
import { localTargetRefusal } from "./localTarget.mjs";

const refusal = localTargetRefusal(process.env, process.argv.slice(2), process.execArgv);
if (refusal !== null) {
  console.error(refusal);
  process.exit(2);
}
