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
