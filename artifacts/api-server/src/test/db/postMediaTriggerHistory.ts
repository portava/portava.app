/**
 * Which triggers of post_media belong to the state that 3365 met.
 *
 * postMediaWriteBoundary.db.test.ts rebuilds that state inside a transaction. A trigger
 * that a later file made, or one from another history, was not there and takes no part.
 * The files say which is which: the structure dumped on 19 August 2026 and every
 * migration up to 3365. A trigger that nothing accounts for fails the suite, so nobody
 * switches off a protection here without having looked at it.
 *
 * The same files say which triggers belong there today and what each of them calls.
 */
import { readFileSync } from "node:fs";
import { rows } from "./localDb.js";
import { installedRepoFiles } from "./replayHistory.js";

const LAST = "3365_post_media_write_boundary.sql";
const file = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/^\s*--.*$/gm, "");

/** Some databases carry this one. No file of this repository makes it: it is from another history, after 3365. */
export const OF_ANOTHER_HISTORY: Readonly<Record<string, string>> = {
  attachment_review_on_insert: "apply_attachment_review_on_insert",
};

/** What this SQL leaves of `held`, trigger by trigger with the function it calls, in the order it is written. */
function follow(sql: string, held: Map<string, string>): void {
  for (const [, does, name, rest] of sql.matchAll(/\b(CREATE|DROP)\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+(?:IF\s+EXISTS\s+)?"?(\w+)"?[^;]*?\sON\s+(?:public\.)?"?post_media"?(?![\w"])([^;]*)/gi)) {
    if (does!.toUpperCase() !== "CREATE") { held.delete(name!); continue; }
    const calls = /\bEXECUTE\s+(?:FUNCTION|PROCEDURE)\s+(?:"?public"?\.)?"?(\w+)"?\s*\(/i.exec(rest!)?.[1];
    if (!calls) throw new Error(`What does the trigger ${name} on post_media call? The files do not say it in a way this helper reads.`);
    held.set(name!, calls);
  }
}
let read: { then: ReadonlyMap<string, string>; later: ReadonlyMap<string, string>; today: ReadonlyMap<string, string> } | undefined;
function history() {
  if (read) return read;
  const then = new Map<string, string>(), later = new Map<string, string>(), files = [...installedRepoFiles].sort();
  follow(file("../baseline/20260819_baseline_structure.sql"), then);
  for (const name of files) follow(file(`migrations/${name}`), name <= LAST ? then : later);
  const today = new Map(then);
  for (const name of files) if (name > LAST) follow(file(`migrations/${name}`), today); // a later file may also take one away
  return (read = { then, later, today });
}
export const triggersThen = () => [...history().then.keys()].sort();
/** Every trigger the files leave on post_media today, as `name calls function`. */
export const triggersToday = () => [...history().today].map(([name, calls]) => `${name} calls ${calls}`).sort();

export interface LiveTrigger { name: string; calls: string }
export const liveTriggers = () => rows<LiveTrigger>(`SELECT t.tgname AS name, p.proname AS calls FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE t.tgrelid = 'public.post_media'::regclass AND NOT t.tgisinternal ORDER BY t.tgname`);

/** SQL for a transaction that is undone: takes away the triggers that came after 3365, each by its name. */
export function withoutLaterTriggers(live: readonly LiveTrigger[] = liveTriggers()): string {
  const { then, later } = history();
  return live.filter(({ name }) => !then.has(name)).map(({ name, calls }) => {
    if (!later.has(name) && OF_ANOTHER_HISTORY[name] !== calls) {
      throw new Error(`The trigger ${name} (${calls}) on post_media is in no migration. Find out which history it belongs to before the rebuilt state leaves it out.`);
    }
    return `DROP TRIGGER ${name} ON public.post_media;`;
  }).join("\n");
}
