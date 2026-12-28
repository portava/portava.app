import type { Contract } from "../../security/authorizationContract.js";

// Shared CI already ran these five files from #827. Match their complete
// names and SHA-256 receipts, since another release reused the numbers.
// A clean main database must continue to satisfy its original contract.
export interface Receipt { filename: string; checksum: string }
const descriptions = "4047_post_media_owner_descriptions.sql";
export const descriptionQuery =
  `SELECT filename, checksum FROM public.schema_migration_ledger WHERE filename = '${descriptions}'`;

export function contractForReceipts(contract: Contract, rows: Receipt[]): Contract {
  if (!rows.length) return contract;
  if (rows.length !== 1 || rows[0].filename !== descriptions ||
      rows[0].checksum !== "81acf3f0401c3fc4038fa369ee88ae8aaeb9659638c9e1bee8edfb8f2c8e89cd") {
    throw new Error("Unexpected post_media migration receipt");
  }
  const media = { ...contract.tables.post_media, insertCols: {}, updateCols: { authenticated: ["caption", "alt_text"] } };
  return { tables: { ...contract.tables, post_media: media } };
}

// Each entry replaces one historic positive assertion with a negative
// assertion. Check effective access, including inherited and column grants.
const revocations = [
  {
    filename: "4053_trail_audit_minimization.sql",
    checksum: "3c79fc48041d2f9b315b8750c7f8cb772288364abb73bcec563899596192e3c4",
    table: "discovery_admin_audit_events", privilege: "select",
    sources: ["3486_trail_moderation_audit.sql"],
  }, {
    filename: "4059_discovery_request_event_retention.sql",
    checksum: "9bcf1841ce9ff78492806df08dd102fe1760102a37f257432820020d364e77f3",
    table: "recommendations", privilege: "select",
    sources: ["3376_discovery_recommendations_per_request.sql"],
  }, {
    filename: "4075_discovery_shadow_event_retention.sql",
    checksum: "07b668988e727b9e26f1c9cffd08e3f8e2add0e1907735af002ec6739e2e67f3",
    table: "discovery_shadow_serves", privilege: "select",
    sources: ["2092_discovery_shadow_serves.sql", "2093_discovery_shadow_serves_grants.sql"],
  }, {
    filename: "4076_creator_booking_rate_publication.sql",
    checksum: "0a47847cce1b729b9f10f203ec5f1813ae96d282deb76ebdd5685d66c79e5f53",
    table: "creator_rule_versions", privilege: "insert",
    sources: ["2920_creator_attributions.sql"],
  },
];

export interface RevocationRow extends Receipt { permitted: boolean | null }
export interface ShadowPolicy {
  receipt: string | null;
  helper: boolean;
  view: boolean;
  control_view: boolean;
  raw_read: boolean;
  safe_view: boolean;
}

export function usesShadowRetention(policy: ShadowPolicy | undefined): boolean {
  if (!policy) throw new Error("Missing shadow retention metadata");
  if (policy.receipt === null && !policy.helper && !policy.view && !policy.control_view) return false;
  const expected = revocations.find(r => r.table === "discovery_shadow_serves")!;
  if (policy.receipt !== expected.checksum || !policy.helper || !policy.view ||
      !policy.control_view || !policy.safe_view || policy.raw_read !== false) {
    throw new Error("Incomplete or unsafe shadow retention policy");
  }
  return true;
}

export const revocationQuery = `
  SELECT l.filename, l.checksum,
         has_any_column_privilege('service_role', to_regclass('public.' || v.rel), v.priv) AS permitted
  FROM public.schema_migration_ledger l
  JOIN (VALUES ${revocations.map(r => `('${r.filename}', '${r.table}', '${r.privilege}')`).join(", ")})
       AS v(filename,rel,priv) USING (filename)`;

export function verifiedRevocations(rows: RevocationRow[], grants: ReadonlySet<string>) {
  const historical = new Map<string, string>();
  for (const row of rows) {
    const rule = revocations.find(r => r.filename === row.filename);
    if (!rule || rule.checksum !== row.checksum) throw new Error(`Unexpected receipt for ${row.filename}`);
    const key = `${rule.table}.service_role.${rule.privilege}`;
    if (row.permitted !== false || grants.has(key)) {
      throw new Error(`${rule.filename} requires ${key} to be revoked`);
    }
    for (const file of rule.sources) historical.set(file, "grant:" + key);
  }
  return historical;
}
