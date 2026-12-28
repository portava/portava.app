/**
 * The approximate point of a gem whose exact point is not for everybody.
 *
 * The app sends only the exact point. Without an approximate one, a gem that is
 * approximate or revealed later has no place at all for other people, so nearby
 * and the map cannot find it. The server stores the centre of the grid cell the
 * exact point is in, whatever approximate point was sent with it.
 *
 * Why the cell centre and nothing finer: the grid is the same for every gem and
 * the centre depends on the cell only. Two gems in one cell, or one gem moved
 * inside its cell, get the same point, so neither one answer nor many compared
 * say more than "somewhere in this cell" (about 2.2 by 2.2 km). An offset per
 * gem, or a rounding that starts from the point itself, would not have that
 * property.
 *
 * It has to be the grid of lib/mediaLocationVisibility.inGemCells, which decides
 * whether a post or a memory is near a gem. That answer can be asked for any
 * position, so it gives the gem's cell in that grid; a second grid here would
 * narrow the place down to where the two cells overlap. The arithmetic is
 * written the same way, and hiddenGemApproximatePoint.test.ts fails when the two
 * no longer agree.
 *
 * A protected gem never gets one: its place is not shared at any precision.
 *
 * The rows stored before this rule are for
 * src/test/db/fixtures/hiddenGemApproximatePointProposal.sql, which states the
 * same arithmetic in SQL.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";

const logger = rootLogger.child({ service: "gemApproximatePoint" });

const CELL_DEG = 0.02;
const ROWS = Math.round(180 / CELL_DEG);

/** The levels at which other people are shown an approximate point. */
export const APPROXIMATE_POINT_LEVELS: readonly string[] = ["approximate", "reveal_after_save", "reveal_after_acceptance"];

const toMetre = (deg: number): number => Number(deg.toFixed(5));

/** The centre of the grid cell this point is in. The centre of a cell is its own answer. */
export function approximateCell(lat: number, lng: number): { lat: number; lng: number } {
  const row = Math.min(ROWS - 1, Math.max(0, Math.floor((lat + 90) / CELL_DEG)));
  // Meridians meet at the poles: fewer cells go round the globe the further from the equator the row is.
  const mostPolar = Math.min(90, Math.max(Math.abs((row - 1) * CELL_DEG - 90), Math.abs((row + 2) * CELL_DEG - 90)));
  const columns = Math.max(1, Math.floor((360 / CELL_DEG) * Math.cos((mostPolar * Math.PI) / 180)));
  const turn = (lng + 180) / 360;
  const column = Math.min(columns - 1, Math.floor((turn - Math.floor(turn)) * columns));
  return { lat: toMetre((row + 0.5) * CELL_DEG - 90), lng: toMetre(((column + 0.5) * 360) / columns - 180) };
}

export interface GemPoints {
  sensitivity_level?: string | null;
  latitude?: number | null; longitude?: number | null;
  approx_latitude?: number | null; approx_longitude?: number | null;
}

/**
 * The approximate point this gem has to be stored with, or null when what it has
 * is right. At the three levels it is always the server's. A point that was sent
 * is not kept: it can lie a metre from the place, and then the level hides
 * nothing, also when an administrator chose it.
 *
 * A gem without an exact point is somewhere only by its approximate one. That is
 * put on the grid as well, and one that misses a half is no point.
 */
export function approximatePointToStore(gem: GemPoints): { approx_latitude: number | null; approx_longitude: number | null } | null {
  if (!APPROXIMATE_POINT_LEVELS.includes(gem.sensitivity_level ?? "")) return null;
  const stored = { approx_latitude: gem.approx_latitude ?? null, approx_longitude: gem.approx_longitude ?? null };
  const [lat, lng] = gem.latitude != null && gem.longitude != null
    ? [gem.latitude, gem.longitude] : [stored.approx_latitude, stored.approx_longitude];
  const cell = lat != null && lng != null ? approximateCell(lat, lng) : { lat: null, lng: null };
  return stored.approx_latitude === cell.lat && stored.approx_longitude === cell.lng
    ? null : { approx_latitude: cell.lat, approx_longitude: cell.lng };
}

/**
 * After an edit: store the approximate point the gem now needs, if any.
 * The edit itself is done, so a refused write is reported and not thrown. Until
 * the next edit the gem then simply has no approximate place, which shows
 * nothing to anybody.
 */
export async function storeApproximatePoint<T extends object | null>(db: SupabaseClient, gem: T): Promise<T> {
  const point = gem ? approximatePointToStore(gem as GemPoints) : null;
  if (!point) return gem;
  const id = (gem as { id?: string }).id;
  const { error } = await db.from("hidden_gems").update({ approx_latitude: point.approx_latitude, approx_longitude: point.approx_longitude }).eq("id", id as string);
  if (error) {
    logger.warn({ err: error, gemId: id, code: "gem_approximate_point_not_stored" }, "the gem was saved without an approximate point: others cannot find it nearby");
    return gem;
  }
  return { ...gem, ...point };
}
