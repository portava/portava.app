// Keep spelling equivalence local to people search. Display names and handles stay verbatim.
export function foldPeopleName(value: string): string {
  return value.toLowerCase().replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/œ/g, "oe");
}

export async function peopleNameCandidates(
  sc: any, term: string, viewerId: string, columns: string, filter: (query: any) => any,
): Promise<{ data: any[] | null; error: unknown }> {
  try {
    const ranked = sc.rpc("discovery_people_name_matches", { p_query: term, p_viewer: viewerId }).select(columns + ", match_rank, match_label")
      .order("match_rank", { ascending: true })
      .order("match_label", { ascending: true })
      .order("id", { ascending: true });
    return await filter(ranked);
  } catch (error) {
    return { data: null, error };
  }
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
