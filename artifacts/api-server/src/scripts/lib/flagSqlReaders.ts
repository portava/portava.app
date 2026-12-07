/** Each SQL-only control has a concrete branch in a named installed routine.
 * The matches use executable tokens; an INSERT seed or test DO block is never
 * read evidence. Repairs to a routine supersede older copies of its body. */
export interface SqlCapabilityReader {
  flag: string;
  routine: string;
  gating: string[];
  bookingTrigger?: string;
}

const enabled = (flag: string) => `EXISTS(SELECT FROM public.feature_flags WHERE flag='${flag}' AND enabled)`;
export const sqlCapabilityReaders: SqlCapabilityReader[] = [
  { flag: "rab_verified_booking_commission", routine: "lock_verified_booking_commission", bookingTrigger: "zz_lock_verified_booking_commission",
    gating: [`NEW.hold_booking_commission := ${enabled("rab_verified_booking_commission")}`,
      "IF NEW.hold_booking_commission AND (NEW.ledger_allocation_version<>2"] },
  { flag: "rab_cumulative_booking_allocation", routine: "lock_booking_allocation_version", bookingTrigger: "lock_booking_allocation_version",
    gating: [`NEW.ledger_allocation_version := CASE WHEN ${enabled("rab_cumulative_booking_allocation")} THEN 2 ELSE 1 END`] },
  { flag: "discovery_shadow_retention_enabled", routine: "purge_expired_discovery_shadow_serves",
    gating: ["SELECT enabled INTO STRICT active FROM public.feature_flags WHERE flag='discovery_shadow_retention_enabled' FOR SHARE",
      "IF NOT active THEN RETURN jsonb_build_object('status','disabled'", "DELETE FROM public.discovery_shadow_serves"] },
  { flag: "creator_booking_rate_publication", routine: "lock_creator_booking_rate", bookingTrigger: "lock_creator_booking_rate",
    gating: [`IF ${enabled("creator_booking_rate_publication")} THEN PERFORM pg_advisory_xact_lock_shared(4055,14)`,
      "INTO NEW.booking_rate_terms FROM public.creator_booking_rate_editions"] },
  { flag: "discovery_booking_referral_pilot", routine: "bind_booking_referral_on_creation", bookingTrigger: "bind_booking_referral_on_creation",
    gating: [`IF NOT ${enabled("discovery_booking_referral_pilot")} OR NEW.created_at IS NULL OR NEW.created_at>statement_timestamp() THEN RETURN NEW; END IF; INSERT INTO public.discovery_booking_referral_attributions`] },
];

function tokens(source: string): string {
  // Retain literal tokens that can be a flag/status name. Mask prose, quoted
  // identifiers, and nested dollar strings so SQL-looking text in one cannot match.
  return [...source.matchAll(/(\$(?:[a-z_][a-z\d_]*)?\$)[\s\S]*?\1|'(?:''|[^'])*'|"(?:""|[^"])*"|[a-z_][a-z\d_]*|\d+|[^\s]/gi)]
    .map(([token]) => /^[\$'"]/.test(token) && !/^'[a-z_][a-z\d_]*'$/i.test(token) ? "#literal" :
      (token.startsWith("'") ? token : token.toLowerCase())).join(" ");
}

type Routine = { body: string; file: string; line: number };

export function sqlFlagReaderEvidence(parse: (sql: string) => string[], readers: SqlCapabilityReader[] = sqlCapabilityReaders) {
  const names = new Set(readers.map(r => r.routine));
  const live = new Map<string, Routine>();
  const triggers = new Set<string>();

  function visit(file: string, sql: string) {
    const lower = sql.toLowerCase();
    if (![...names].some(name => lower.includes(name)) && !readers.some(r => r.bookingTrigger && lower.includes(r.bookingTrigger))) return;
    for (const stmt of parse(sql)) {
      const trigger = stmt.match(/^(CREATE(?:\s+OR\s+REPLACE)?|DROP)\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)[\s\S]+?\bON\s+public\.rent_buddy_bookings\b/i);
      if (trigger) {
        const name = trigger[2]!.toLowerCase();
        triggers.delete(name);
        const called = stmt.match(/\bEXECUTE\s+(?:FUNCTION|PROCEDURE)\s+public\.(\w+)\s*\(\s*\)\s*$/i);
        if (called && readers.some(r => r.bookingTrigger === name && r.routine === called[1]!.toLowerCase())) triggers.add(name);
      }
      const head = stmt.match(/^(CREATE(?:\s+OR\s+REPLACE)?|DROP)\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?public\.([a-z_][\w]*)\s*\(/i);
      if (!head) continue;
      const routine = head[2]!.toLowerCase();
      if (!names.has(routine)) continue;
      live.delete(routine);
      if (head[1]!.toUpperCase() === "DROP") {
        for (const item of readers) if (item.routine === routine && item.bookingTrigger) triggers.delete(item.bookingTrigger);
        continue;
      }
      const body = stmt.match(/\bAS\s*(\$(?:[a-z_][\w]*)?\$)([\s\S]*)\1\s*$/i);
      if (body) live.set(routine, { body: tokens(body[2]!), file, line: sql.slice(0, Math.max(0, lower.indexOf(head[0].toLowerCase()))).split("\n").length });
    }
  }

  function inspect() {
    const uses: { flag: string; reader: string; file: string; line: number }[] = [];
    const errors: string[] = [];
    for (const spec of readers) {
      const definition = live.get(spec.routine);
      if (!definition || !spec.gating.every(predicate => definition.body.includes(tokens(predicate)))) {
        errors.push(`SQL CAPABILITY READER DRIFT: ${spec.flag}: ${spec.routine} no longer has its reviewed enabled predicate and branch in its latest definition.`);
      }
      if (spec.bookingTrigger && !triggers.has(spec.bookingTrigger)) {
        errors.push(`SQL CAPABILITY TRIGGER DRIFT: ${spec.flag}: booking trigger ${spec.bookingTrigger} no longer invokes ${spec.routine}.`);
      }
      if (definition) {
        // Reconcile the actual literal read (including a newly introduced typo)
        // with the normal naming and phantom-seed checks, independently of proof.
        const names = definition.body.matchAll(/\bfrom public \. feature_flags where flag = '([a-z_][\w]*)'/gi);
        for (const match of names) uses.push({ flag: match[1]!, reader: "sql/" + spec.routine, file: definition.file, line: definition.line });
      }
    }
    return { uses, errors };
  }
  return { visit, inspect };
}
