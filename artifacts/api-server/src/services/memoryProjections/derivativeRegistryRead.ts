/**
 * The SERVE path for public.memory_derivative_registry — the only module that
 * SELECTs the registry in order to hand a derivative to a reader.
 *
 * ── WHY THIS IS A SEPARATE FILE ──────────────────────────────────────────────
 * `check:projection-consumers` exists to catch DECORATIVE ARCHITECTURE: a
 * producer that runs, a table that fills, and nothing that reads it. It found
 * this table on 2026-09-08 and was right to: every read AND every write lived in
 * derivativeRegistry.ts, so the projection had no consumer that was not its own
 * producer, and the guard cannot tell that shape apart from a stranded table.
 *
 * The answer is not a registry entry claiming a consumer the checker cannot see,
 * and it is not a new `kind` to exempt this one table — that is how a guard
 * stops being a guard. The answer is that build and serve really are two
 * responsibilities, §18 really does treat them separately, and they now live in
 * two files that can be audited apart:
 *
 *   derivativeRegistry.ts      BUILDS and REVOKES. Writes the registry.
 *   derivativeRegistryRead.ts  SERVES. Reads the registry, and never writes it.
 *
 * services/memoryRetrieval/searchMemories.ts consumes this module, which is the
 * chain the registry entry now states and the checker can now verify.
 *
 * WHAT WOULD TURN THIS RED: add a write to this file — an insert, update or
 * upsert on DERIVATIVE_REGISTRY_TABLE — and the seam it exists for is gone.
 */
import {
  DERIVATIVE_REGISTRY_TABLE, deriveProjection, readDisplayableMemoryTags,
  type ClientLike,
  type ProjectionResult,
  type RegistrationRow,
} from "./derivativeRegistry.js";
import type { ProjectedRow, ProjectionId, ProjectionScope } from "./projectionRegistry.js";
import { scopeKeyOf } from "./projectionRegistry.js";
import { isTableAbsentError } from "../../lib/tableAbsence.js";

/** Columns a registration read needs. Kept here so the SERVE path owns its own shape. */
const REGISTRATION_COLUMNS =
  "id, owner_id, projection_id, scope_key, audience, destination, builder_version, " +
  "source_tables, source_memory_ids, source_version, source_version_json, payload_json, " +
  "row_count, generated_at, revocation_state, revoked_at, revocation_reason";

/**
 * A missing TABLE is not retryable (lib/tableAbsence). A bare /does not exist/
 * on the message also matched a missing column, function or operator, and
 * marked an ordinary read failure as one no retry could fix.
 */
function isSchemaAbsent(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  return isTableAbsentError(err);
}

/**
 * Section 15 reads derivatives, not canonical rows. This is the only reader on
 * the serve path: it returns the registered payload, and refuses when the
 * registration is missing, revoked or unreadable rather than returning [].
 *
 * It issues its OWN select rather than calling derivativeRegistry.readRegistration,
 * which would make the two modules a cycle. See that file's note.
 */
export async function readRegisteredPayload(
  client: ClientLike,
  projectionId: ProjectionId,
  scope: ProjectionScope,
): Promise<ProjectionResult<{ rows: ProjectedRow[]; registration: RegistrationRow }>> {
  const key = scopeKeyOf(projectionId, scope);
  const res = await client
    .from(DERIVATIVE_REGISTRY_TABLE)
    .select(REGISTRATION_COLUMNS)
    .eq("projection_id", projectionId)
    .eq("scope_key", key);
  if (res.error) {
    return {
      ok: false, reason: "registry_unavailable", table: DERIVATIVE_REGISTRY_TABLE,
      detail: `registry unreadable: ${res.error.message ?? "unknown error"}`,
      retryable: !isSchemaAbsent(res.error),
    };
  }
  const rows = Array.isArray(res.data) ? (res.data as RegistrationRow[]) : [];
  if (rows.length === 0) {
    return { ok: false, reason: "not_registered", detail: `no registration for ${key}`, retryable: false };
  }
  const registration = rows[0]!;
  if (registration.revocation_state === "REVOKED" || registration.revocation_state === "PURGED") {
    return {
      ok: false, reason: "not_registered",
      detail: `derivative ${registration.scope_key} is ${registration.revocation_state}`,
      retryable: false,
    };
  }
  const payload = Array.isArray(registration.payload_json) ? registration.payload_json : [];
  const ids = [...new Set(payload.flatMap(row => typeof row.memory_id === "string" ? [row.memory_id] : []))];
  let current = payload;
  if (projectionId === "NarrativeDerivative" && ids.length) {
    // A stored sentence may contain only a count. Render those registered
    // Memories again from current participants before returning any old prose.
    const rebuilt = await deriveProjection(client, projectionId, scope);
    if (!rebuilt.ok) return rebuilt;
    const registeredIds = new Set(ids);
    current = rebuilt.value.rows.filter(row => typeof row.memory_id === "string" && registeredIds.has(row.memory_id));
  } else if (payload.some(row => typeof row.person_id === "string" || (Array.isArray(row.people) && row.people.length > 0))) {
    const tags = await readDisplayableMemoryTags(client, ids);
    if (tags.error) return { ok: false, reason: "source_unavailable", table: "memory_tags", detail: "Memory participants could not be verified", retryable: !isSchemaAbsent(tags.error) };
    const approved = new Map<string, Set<string>>();
    for (const tag of tags.data) {
      if (tag.status !== "approved") continue;
      const people = approved.get(tag.memory_id) ?? new Set<string>();
      people.add(tag.tagged_user_id);
      approved.set(tag.memory_id, people);
    }
    current = payload.flatMap(row => {
      const eligible = approved.get(String(row.memory_id));
      if (typeof row.person_id === "string" && !eligible?.has(row.person_id)) return [];
      return [Array.isArray(row.people) ? { ...row, people: row.people.filter(id => eligible?.has(id)) } : row];
    });
  }
  if (current === payload) return { ok: true, value: { rows: payload, registration } };
  const currentIds = new Set(current.map(row => row.memory_id));
  return { ok: true, value: { rows: current, registration: { ...registration, payload_json: current,
    source_memory_ids: registration.source_memory_ids.filter(id => currentIds.has(id)), row_count: current.length } } };
}
