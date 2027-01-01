/**
 * PR-TREL-5 (lead ruling, 2026-10-10) — §15.3 "Blocking must cascade across …
 * LOCATION …" on the READ path (census-telegraph T219, §76).
 *
 * A LOCATION message carries a place: `label`, `approximateLabel`, `placeId`
 * and — when the sender opted into `exact` — `lat`/`lng`. P-T5 withholds a
 * blocked person's IDENTITY in a shared group thread but leaves their content;
 * for a location that is not enough. So a viewer in a block with the sender, in
 * EITHER direction, gets a placeholder in place of the payload: the kind is
 * kept (the thread still shows that something was shared), and nothing that
 * says where. When block state cannot be read, every other sender's LOCATION is
 * withheld (fail closed) — the request itself still answers, and the placeholder
 * does not say that the share has ended, because nobody knows that.
 *
 * ONE helper for every surface that serialises a message body to a viewer, so
 * the surfaces cannot disagree: the thread page and its quoted replies, the
 * inbox preview, saved messages, edit history, the content drawer and in-thread
 * search, the layers / catch-up / safety-mode projections, memory drafts and
 * plan recaps. Cross-conversation search DROPS a withheld row instead (the match
 * itself was made against withheld text). The realtime bus and the stream
 * replays never carry a body (ids, kind and timestamps only); there is no
 * message push.
 *
 * Expired LOCATION payloads are withheld even from their sender. A current
 * location remains visible to its sender and to every member not
 * in a block with the sender. The line that a crew call started has its starter's name in its text and is held to the same rule.
 */
import { readBlockExclusions } from "../../lib/exclusionSet.js";
import { parseKindEnvelope } from "./messageKinds.js";

export const LOCATION_MSG_TYPE = "location";

// A past deadline keeps a withheld place out of live-location layers and
// prevents the placeholder itself from becoming a map search destination.
export const LOCATION_WITHHELD_PAYLOAD = Object.freeze({
  label: "Location shared, ended", precision: "area" as const, expiresAt: new Date(0).toISOString(),
});
export const LOCATION_WITHHELD_BODY = JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: LOCATION_WITHHELD_PAYLOAD });
/** In place of a share that may still run: who may see it could not be read. */
export const LOCATION_UNCHECKED_BODY = JSON.stringify({ kind: "LOCATION", envelopeVersion: "1", payload: { ...LOCATION_WITHHELD_PAYLOAD, label: "Location shared" } });
export const CALL_START_UNNAMED_BODY = "A crew member started a Crew Call."; // lib/calls/callSignaling.ts writes this sentence with the starter's name

function hasEnded(row: { msg_type?: unknown }, keys: readonly string[], now: number): boolean {
  if (!isLocationRow(row)) return false;
  return keys.some(key => {
    const body = (row as Record<string, unknown>)[key];
    if (body == null) return false;
    const envelope = parseKindEnvelope("location", typeof body === "string" ? body : null);
    if (!envelope) return true;
    const { expiresAt } = envelope.payload as { expiresAt?: string | null };
    return expiresAt != null && !(Date.parse(expiresAt) > now);
  });
}

/** Marker on a row whose payload was withheld, for callers that must also skip derived reads (translations, spans). */
export const LOCATION_WITHHELD = Symbol.for("telegraph.locationWithheld");

export function isLocationRow(row: { msg_type?: unknown } | null | undefined): boolean {
  return typeof row?.msg_type === "string" && row.msg_type.toLowerCase() === LOCATION_MSG_TYPE;
}

export function isLocationWithheld(row: unknown): boolean {
  return Boolean(row && typeof row === "object" && (row as Record<symbol, unknown>)[LOCATION_WITHHELD]);
}

const namesItsSender = (row: { msg_type?: unknown; subtype?: unknown }): boolean => row.msg_type === "system" && row.subtype === "call_started"; /**
 * Which of these rows the viewer may NOT see the location of (or, for a call's start, who began it). One block read
 * for every other sender of a LOCATION row; unreadable ⇒ all of them, and `unchecked` gets those that are not over.
 */
export async function withheldLocationIds(
  sc: any,
  viewerId: string,
  rows: ReadonlyArray<{ id?: unknown; sender_id?: unknown; msg_type?: unknown; subtype?: unknown }>,
  bodyKeys: readonly string[] = ["body"],
  unchecked: Set<string> = new Set(),
): Promise<Set<string>> {
  const loc = rows.filter((r) => (isLocationRow(r) || namesItsSender(r)) && typeof r.sender_id === "string" && r.sender_id !== viewerId);
  const withheld = new Set<string>(), unknown = new Set<string>();
  if (loc.length) {
    const senders = [...new Set(loc.map((r) => String(r.sender_id)))];
    let blocked: ReadonlySet<string> | null = null;
    try {
      const ex = await readBlockExclusions(sc, viewerId, { among: senders });
      if (ex.ok) blocked = ex.ids;
    } catch {
      blocked = null;
    }
    for (const r of loc) if (blocked === null || blocked.has(String(r.sender_id))) (blocked ? withheld : unknown).add(String(r.id));
  }
  // Read the clock after any database wait, including for the sender's rows.
  const now = Date.now();
  for (const row of rows) if (hasEnded(row, bodyKeys, now)) withheld.add(String(row.id));
  for (const id of unknown) if (!withheld.has(id)) { unchecked.add(id); withheld.add(id); }
  return withheld;
}

/**
 * Rows with each withheld LOCATION payload replaced by the placeholder (copies;
 * the inputs are not mutated). `bodyKeys` names every field on the row that
 * carries the envelope (e.g. `body`, an edit's `previous_body`).
 */
export async function withholdLocationAcrossBlocks<T extends { id?: unknown; sender_id?: unknown; msg_type?: unknown; subtype?: unknown }>(
  sc: any,
  viewerId: string,
  rows: T[],
  bodyKeys: readonly string[] = ["body"],
): Promise<{ rows: T[]; withheld: Set<string> }> {
  const unchecked = new Set<string>();
  const withheld = await withheldLocationIds(sc, viewerId, rows, bodyKeys, unchecked);
  if (withheld.size === 0) return { rows, withheld };
  const out = rows.map((r) => {
    if (!withheld.has(String(r.id))) return r;
    const copy: Record<string | symbol, unknown> = { ...(r as Record<string, unknown>) };
    for (const k of bodyKeys) if (k in copy) copy[k] = !isLocationRow(r) ? CALL_START_UNNAMED_BODY : unchecked.has(String(r.id)) ? LOCATION_UNCHECKED_BODY : LOCATION_WITHHELD_BODY;
    if ("subtype" in copy && isLocationRow(r)) copy.subtype = LOCATION_WITHHELD_PAYLOAD.precision;
    copy[LOCATION_WITHHELD] = true;
    return copy as T;
  });
  return { rows: out, withheld };
}
