import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

// A style never supplies an award, a city, verification, a URL or SVG markup.
export const frontSchema = z.object({
  light: z.enum(["original", "dawn", "day", "sunset", "night"]),
  activity: z.enum(["none", "cafe", "market", "beach", "trail", "dining", "music", "museum", "boat", "transit", "bike", "camera", "garden"]),
  season: z.enum(["spring","summer","autumn","winter"]).optional(),
  weather: z.enum(["sun","rain","snow","fog"]).optional(),
  trip: z.enum(["solo","couple","family","friends","business"]).optional(),
  occasion: z.enum(["honeymoon","birthday","anniversary","first"]).optional(),
  culture: z.enum(["food","ride","festival","buildings"]).optional(),
  edition: z.enum(["first","second","third","return"]).optional(),
  inscription: z.string().min(1).max(52).regex(/^[\p{L}\p{M}\p{N} .’'-]+$/u)
    .refine(s => [...s].length <= 26 && s === s.normalize("NFC").trim().replace(/\s+/g, " ")).optional(),
  date: z.string().regex(/^[1-9]\d{3}-\d{2}-\d{2}$/).refine(s => {
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === s;
  }).optional(),
  district: z.string().max(44).regex(/^[\p{L}\p{M}\p{N} .’'-]*$/u)
    .refine(s => [...s].length <= 22 && s === s.normalize("NFC").trim().replace(/\s+/g, " ")),
}).strict();

export const patchStyleSchema = z.object({
  personalStyle: frontSchema.nullable(),
  expectedVersion: z.number().int().min(0).max(2147483646),
}).strict();

export type StampStyle = z.infer<typeof frontSchema>;
export type StampFront = { personalStyle: StampStyle | null; styleVersion: number };
interface PlacedRow { id: string; city?: string | null; is_revoked?: boolean }

// Call after audience and presence filtering. The public DTO receives the
// decoration alone. The version belongs to the account editing that stamp.
export async function readStampStyles(sc: SupabaseClient | null | undefined, rows: readonly PlacedRow[]) {
  const out = new Map<string, StampFront>();
  const ids = [...new Set(rows.filter(r => !r.is_revoked && r.city?.trim() && r.id).map(r => r.id))];
  if (!sc || !ids.length) return out;
  // The decoration is optional during a rolling deployment. A failed read
  // is different from an empty row and must not manufacture version zero.
  for (let start = 0; start < ids.length; start += 100) {
    const page = ids.slice(start, start + 100);
    try {
      const { data, error } = await sc.from("passport_stamp_styles")
        .select("user_stamp_id, style, revision").in("user_stamp_id", page);
      if (error || !Array.isArray(data)) continue;
      for (const id of page) out.set(id, { personalStyle: null, styleVersion: 0 });
      for (const row of data) {
        if (!page.includes(row.user_stamp_id)) continue;
        const decoded = frontSchema.nullable().safeParse(row.style);
        if (!decoded.success || !Number.isSafeInteger(row.revision) || row.revision < 1) {
          out.delete(row.user_stamp_id);
          continue;
        }
        out.set(row.user_stamp_id, { personalStyle: decoded.data, styleVersion: row.revision });
      }
    } catch { /* Existing stamp readers are still usable before the migration. */ }
  }
  return out;
}

export function visibleFront(front: StampFront | undefined, owner: boolean) {
  if (owner && front) return front;
  return front?.personalStyle ? { personalStyle: front.personalStyle } : {};
}

/**
 * The designs this reader may see. A public stamp is shown to everybody, its
 * personal design (with the neighborhood) only to who may open the passport.
 * One owner: the full rule, so a follower or friend counts. Several owners, as in
 * the lists of new stamps and of a place: only designs of passports open to all,
 * so that no account is asked for one stamp at a time. Anything unread withholds.
 */
export async function readableFronts(sc: SupabaseClient | null | undefined,
  rows: readonly (PlacedRow & { user_id?: string; visibility?: string })[], viewerId?: string | null) {
  const fronts = await readStampStyles(sc, rows);
  if (!sc) return fronts;
  const external = rows.filter(r => r.user_id !== viewerId && fronts.get(r.id)?.personalStyle);
  if (!external.length) return fronts;
  const owners = [...new Set(external.map(r => r.user_id).filter((v): v is string => !!v))];
  const allowed = new Set<string>();
  try {
    const { data, error } = await sc.from("profiles")
      .select("id, passport_visibility, is_private, account_status").in("id", owners);
    if (!error && Array.isArray(data)) {
      if (owners.length === 1 && data.length === 1) {
        const { resolveProfileVisibility } = await import("../../lib/profileVisibility.js");
        const profile = data[0]!;
        const audience = await resolveProfileVisibility(sc, viewerId ?? null, profile.id, profile);
        const open = !profile.is_private && (!profile.passport_visibility || profile.passport_visibility === "public");
        if (!audience.privacySettingsUnavailable && audience.privacySettings?.show_stamps !== false &&
          (audience.visibility === "followers_only" || (audience.visibility === "full" && open))) allowed.add(profile.id);
      } else {
        const settings = await sc.from("profile_privacy_settings")
          .select("user_id, show_stamps, profile_visibility").in("user_id", owners);
        if (!settings.error && Array.isArray(settings.data)) {
          for (const profile of data) {
            const rule = settings.data.find(r => r.user_id === profile.id);
            if (profile.account_status === "active" && !profile.is_private && profile.passport_visibility === "public" &&
              rule?.show_stamps !== false && (!rule?.profile_visibility || rule.profile_visibility === "public")) allowed.add(profile.id);
          }
        }
      }
    }
  } catch { /* Withhold personal details if privacy cannot be established. */ }
  for (const row of external) {
    if (!row.user_id || !allowed.has(row.user_id) ||
      !(row.visibility === "public" || (viewerId && row.visibility === "friends_only"))) fronts.delete(row.id);
  }
  return fronts;
}
