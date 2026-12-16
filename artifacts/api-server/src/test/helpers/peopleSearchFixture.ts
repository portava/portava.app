import { foldPeopleName } from "../../lib/peopleNameSearch.js";

/** Model the service RPC's input for route tests; the concrete SQL is exercised by the DB suite. */
export function fixturePeopleRows(profiles: readonly any[], privacy: readonly any[], query: string): any[] {
  const settings = new Map(privacy.map(row => [row.user_id, row]));
  const term = foldPeopleName(query);
  return profiles.flatMap(profile => {
    const rule = settings.get(profile.id);
    if (rule?.allow_profile_discovery === false) return [];
    const name = rule?.show_real_name === true ? profile.name : null;
    const displayName = rule?.show_real_name === true ? profile.display_name : null;
    const values = [displayName, name, profile.handle, profile.username].filter((v): v is string => typeof v === "string");
    const folded = values.map(foldPeopleName);
    if (!folded.some(v => v.includes(term))) return [];
    const rank = values.some(v => v.toLowerCase() === query.toLowerCase()) ? 0
      : folded.includes(term) ? 1 : folded.some(v => v.startsWith(term)) ? 2 : 3;
    return [{ ...profile, name, display_name: displayName, match_rank: rank, match_label: (displayName ?? name ?? profile.handle ?? profile.username ?? "").toLowerCase() }];
  }).sort((a,b) => a.match_rank - b.match_rank || a.match_label.localeCompare(b.match_label) || a.id.localeCompare(b.id));
}

export function fixturePeopleRpc(from: (table: string, rows: any[]) => any, profiles: any[], privacy: any[]) {
  return (name: string, args: { p_query: string }) => {
    if (name !== "discovery_people_name_matches") throw new Error("Unexpected RPC: " + name);
    return from("profiles", fixturePeopleRows(profiles, privacy, args.p_query));
  };
}
