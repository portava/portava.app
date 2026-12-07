import { scopedSchemaQuery } from "./capability/scopedSchemaQuery.js";

// Keep spelling equivalence local to people search. Display names and handles stay verbatim.
export function foldPeopleName(value: string): string {
  return value.toLowerCase().replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/œ/g, "oe");
}

function rankedPeopleQuery(sc: any, term: string, viewerId: string, columns: string, count?: "exact") {
  return sc.rpc("discovery_people_name_matches", { p_query: term, p_viewer: viewerId }, { count })
    .select(columns + ", match_rank, match_label")
    .order("match_rank", { ascending: true })
    .order("match_label", { ascending: true })
    .order("id", { ascending: true });
}

export async function peopleNameCandidates(
  sc: any, term: string, viewerId: string, columns: string, filter: (query: any) => any,
) {
  return scopedSchemaQuery<any[]>("peopleNames", () => filter(rankedPeopleQuery(sc, term, viewerId, columns)));
}

/** Preserve the database page boundaries so every subsequent eligibility read fits the same gateway limit. */
export async function peopleNameCandidatePages(
  sc: any, term: string, viewerId: string, columns: string, offset: number, limit: number, filter: (query: any) => any,
) {
  return scopedSchemaQuery<any[][]>("peopleNames", async () => {
    const pages: any[][] = [];
    const seen = new Set<string>();
    const end = offset + limit;
    let expected: number | null = null;
    for (let at = offset; at < end;) {
      const { data, count, error } = await filter(rankedPeopleQuery(sc, term, viewerId, columns, "exact")).range(at, end - 1);
      if (error) return { error };
      if (!Array.isArray(data) || data.length > end - at ||
          (count != null && (!Number.isSafeInteger(count) || count < 0 || (data.length > 0 && at + data.length > count) || (expected !== null && count !== expected)))) {
        throw new Error("Unreadable people search window");
      }
      if (count != null) expected = count;
      if (!data.length) {
        if (expected !== null && at < expected) throw new Error("Incomplete people search window");
        break;
      }
      for (const row of data) {
        if (typeof row?.id !== "string" || !row.id || seen.has(row.id)) throw new Error("Unstable people search window");
        seen.add(row.id);
      }
      pages.push(data);
      at += data.length;
      if (expected !== null && at >= expected) break;
    }
    return { data: pages };
  });
}

// The database can see an eligible username or legal name that differs from
// the projected title and handle. Keep its match strength on the server.
const peopleNameMatch = Symbol("peopleNameMatch");
type PeopleMatch = { term: string; tier: number };
type RankedPerson = { [peopleNameMatch]?: PeopleMatch };
const tiers = [3, 2.5, 2, 1] as const;

export function peopleMatchEvidence(term: string, rank: number): RankedPerson {
  const tier = tiers[rank];
  return tier === undefined ? {} : { [peopleNameMatch]: {term: term.trim().toLowerCase(), tier} };
}

export function peopleTierFor(row: object, query: string): number | undefined {
  const match = (row as RankedPerson)[peopleNameMatch];
  return match?.term === query.trim().toLowerCase() ? match.tier : undefined;
}

export function copyPeopleMatch(row: object): RankedPerson {
  const match = (row as RankedPerson)[peopleNameMatch];
  return match ? { [peopleNameMatch]: match } : {};
}
