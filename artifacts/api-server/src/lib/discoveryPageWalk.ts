import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Offset cursors still select the same window unless the reader also asks for
// continuity. The token stores only an issue time and a bitmap of served rows
// in canonical ID order. No cache, snapshot of content or permission travels
// between workers. A changed eligible set requires a fresh first page.
const TTL_MS = 10 * 60_000;
const MAX_ROWS = 8192; // At most 1 KiB of bits. A continuation never grows with page number.
const PURPOSE = "rumazi/discovery/places/walk/v1";
const IV = 12, TAG = 16, CLOCK = 8;
type Place = { id: string };
type Window<T> = {
  places: T[];
  fields: { pageWalk?: string | null };
  seen?: ReadonlySet<string>;
};

export function discoverySlice<T extends Place>(
  rows: T[], offset: number, size: number, seen?: ReadonlySet<string>,
): T[] {
  return seen ? rows.filter(row => !seen.has(row.id)).slice(0, size) : rows.slice(offset, offset + size);
}

export function discoveryPage<T extends Place>(
  rows: T[], viewer: string | null | undefined, query: Record<string, unknown>,
  offset: number, size: number, now = Date.now(),
): Window<T> | null {
  const token = query.walk;
  if (token === undefined) return { places: discoverySlice(rows, offset, size), fields: {} };
  const secret = process.env.SESSION_SECRET;
  if (!secret || typeof token !== "string" || !Number.isSafeInteger(offset) ||
      offset < 0 || offset % size !== 0 || rows.length > MAX_ROWS) return null;

  const ids = rows.map(row => row.id).sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  if (index.size !== ids.length) return null;
  const filters = Object.keys(query).filter(k => !["walk","page","cursor"].includes(k))
    .sort().map(k => [k, query[k]]);
  const scope = (skip: number) => Buffer.from(JSON.stringify([viewer ?? null, filters, size, skip, ids]));
  const key = Buffer.from(hkdfSync("sha256", secret, "", PURPOSE, 32));
  let bits = Buffer.alloc(CLOCK + Math.ceil(ids.length / 8));
  if (token === "start") {
    if (offset !== 0) return null;
    bits.writeDoubleBE(now);
  } else {
    if (offset === 0 || offset >= ids.length || token.length > 1500) return null;
    try {
      const raw = Buffer.from(token, "base64url");
      if (raw.length !== IV + TAG + bits.length || raw.toString("base64url") !== token) return null;
      const cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV));
      cipher.setAAD(scope(offset));
      cipher.setAuthTag(raw.subarray(-TAG));
      bits = Buffer.concat([cipher.update(raw.subarray(IV, -TAG)), cipher.final()]);
      const age = now - bits.readDoubleBE();
      if (age < 0 || age >= TTL_MS) return null;
    } catch { return null; }
  }
  const seen = new Set(ids.filter((_, i) => (bits[CLOCK + (i >> 3)]! & (1 << (i % 8))) !== 0));
  if (seen.size !== offset) return null;
  const places = discoverySlice(rows, offset, size, seen);
  const next = offset + places.length;
  if (next === rows.length) return { places, fields: { pageWalk: null }, seen };
  for (const row of places) {
    const i = index.get(row.id)!;
    const byte = CLOCK + (i >> 3);
    bits[byte] = bits[byte]! | (1 << (i % 8));
  }
  const iv = randomBytes(IV);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(scope(next));
  const pageWalk = Buffer.concat([iv, cipher.update(bits), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  return { places, fields: { pageWalk }, seen };
}
