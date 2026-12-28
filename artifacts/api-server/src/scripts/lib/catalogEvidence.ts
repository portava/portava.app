import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProductionSnapshot } from "../../lib/capability/prerequisitesCore.js";
import { buildCanonicalSchema, stripSqlComments } from "./canonicalSchema.js";

const src = join(dirname(fileURLToPath(import.meta.url)), "../..");
interface Observation {
  migration: string;
  observedOn: string;
  present: string[];
  ledgerRow: { filename: string; checksum: string; table: string; readOn: string };
}

function observations(): Observation[] {
  const path = join(src, "test/fixtures/productionCatalogObservations.json");
  return JSON.parse(readFileSync(path, "utf8")).observations;
}

// Read the same dated evidence as the column scan. These are observations of
// individual names, never a replacement capture or an inferred migration run.
// Verify each name against the *exact file* recorded in the public ledger.
export function observedObjects(captureDate: string, rows = observations()) {
  const tables = new Map<string, Set<string>>();
  const functions = new Set<string>();
  for (const { migration, observedOn, present, ledgerRow } of rows) {
    if (!/^\d{4}-\d\d-\d\d$/.test(observedOn) || observedOn <= captureDate ||
        ledgerRow.readOn !== observedOn || ledgerRow.table !== "public.schema_migration_ledger" ||
        !/^\d+_[a-z0-9_]+$/.test(migration) || ledgerRow.filename !== migration + ".sql") {
      throw new Error(`Invalid or stale catalog observation for ${migration}`);
    }
    const path = join(src, "migrations", ledgerRow.filename);
    const bytes = readFileSync(path);
    if (createHash("sha256").update(bytes).digest("hex") !== ledgerRow.checksum) {
      throw new Error(`Production ledger checksum mismatch for ${migration}`);
    }
    const declared = buildCanonicalSchema(path, []).columns;
    const sql = stripSqlComments(bytes.toString("utf8"));
    const fns = new Set([...sql.matchAll(/\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?(\w+)\s*\(/gi)].map(m => m[1]));
    for (const name of present) {
      const [kind, object, extra] = name.split(" ");
      if (!extra && kind === "table" && declared.has(object) && !tables.has(object)) {
        tables.set(object, new Set());
      } else if (!extra && kind === "function" && fns.has(object) && !functions.has(object)) {
        functions.add(object);
      } else if (!extra && kind === "column" && /^\w+\.\w+$/.test(object)) {
        const [table, column] = object.split(".");
        const columns = tables.get(table);
        if (!columns || columns.has(column) || !declared.get(table)?.has(column)) {
          throw new Error(`Undeclared or duplicate observation: ${name}`);
        }
        columns.add(column);
      } else {
        throw new Error(`Undeclared or duplicate observation: ${name}`);
      }
    }
    console.log(`  Catalog observation ${observedOn} (${migration}): ${present.join(", ")}`);
  }
  return { tables, functions };
}

// Never overwrite a captured object. Once refreshed, remove the observation.
export function withCatalogEvidence(snapshot: ProductionSnapshot): ProductionSnapshot {
  const observed = observedObjects(snapshot.capturedAt.slice(0, 10));
  const tables = new Map(snapshot.tables);
  const functions = new Set(snapshot.functions);
  for (const [table, columns] of observed.tables) {
    if (tables.has(table)) throw new Error(`Already captured: ${table}`);
    tables.set(table, columns);
  }
  for (const name of observed.functions) {
    if (functions.has(name)) throw new Error(`Already captured: ${name}`);
    functions.add(name);
  }
  return { ...snapshot, tables, functions };
}
