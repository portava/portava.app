import { logger as out } from "./logger";
type Logger = { warn: (o: unknown, m: string) => void };
/** A wrapper: the value belongs to the callers. */
export function reportProblem(fields: { text: string }, log = out) { log.warn({ text: fields.text }, "wrapper"); }
export function viaOptions(params: { id: string; log: Logger; note: string }) { const { log, note } = params; log.warn({ note }, "options"); }
export function viaCall(secretNote: string) { out.error.call(out, { body: secretNote }, "call"); }
