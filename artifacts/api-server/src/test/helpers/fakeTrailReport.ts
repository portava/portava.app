type Row = Record<string, any>;

/** The report RPC response contract for route fixtures. The DB suite tests the transaction. */
export function fakeTrailReport(tables: Record<string, Row[]>, args: Row) {
  const contentId = args.p_content_trail_id;
  if (contentId && !(tables.content_trails ?? []).some(row => row.id === contentId && row.trail_id === args.p_trail_id)) {
    return { data: "unknown", error: null };
  }
  const reports = (tables.trail_reports ??= []);
  const duplicate = reports.some(row => row.trail_id === args.p_trail_id && row.reported_by === args.p_reporter_id
    && row.reason === args.p_reason && (row.content_trail_id ?? null) === contentId && row.resolution == null);
  if (duplicate) return { data: "duplicate", error: null };
  reports.push({ trail_id: args.p_trail_id, reported_by: args.p_reporter_id, reason: args.p_reason, content_trail_id: contentId });
  return { data: "reported", error: null };
}
