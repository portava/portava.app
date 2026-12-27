/**
 * The names of the people of a whole Trail, as each of them shows them.
 *
 * The database functions behind these pages (4274, 4276, 4305) join `profiles`
 * and answer with the name itself, for everybody on the trip. Here it is
 * replaced before it leaves the server: who does not show a real name is their
 * @handle, and the reader keeps their own name. What cannot be read is no name.
 */
import { readByIds } from "../idParts.js";
import { nameVisibilitySet, resolveHandle } from "../publicIdentity.js";

interface Named { id: string; name: string | null }

/** Every list of people in an answer: `members`, and the `payers` of the split. The `payers` that are only ids stay as they are. */
function peopleIn(answer: unknown): Named[] {
  if (!answer || typeof answer !== "object") return [];
  if (Array.isArray(answer)) return answer.flatMap(peopleIn);
  return Object.entries(answer).flatMap(([key, value]) => (key === "members" || key === "payers") && Array.isArray(value)
    ? value.filter((one): one is Named => !!one && typeof one === "object" && typeof one.id === "string" && "name" in one)
    : peopleIn(value));
}

/** Changes the answer it is given, which nobody else holds. */
export async function withShownNames<T>(db: any, answer: T, readerId: unknown): Promise<T> {
  const others = peopleIn(answer).filter((one) => one.id !== readerId), ids = [...new Set(others.map((one) => one.id))];
  if (ids.length === 0) return answer;
  const [shown, handles] = await Promise.all([
    nameVisibilitySet(db, ids),
    readByIds<any>(ids, (part) => db.from("profiles").select("id, handle, username").in("id", part)).then(({ data, error }) => (error ? [] : data ?? []), () => []),
  ]);
  const handleOf = new Map(handles.map((row) => [row.id, resolveHandle(row)]));
  for (const one of others) {
    if (shown.has(one.id) && one.name) continue;
    const handle = handleOf.get(one.id);
    one.name = handle ? `@${handle.replace(/^@/, "")}` : null;
  }
  return answer;
}
