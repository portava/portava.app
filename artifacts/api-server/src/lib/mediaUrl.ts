/**
 * mediaUrl — validates that a client-supplied media URL points at THIS app's
 * own Supabase Storage, and extracts its bucket + object path.
 *
 * Why: the events and messaging media endpoints accepted ANY `z.string().url()`
 * — an external-URL injection hole (hotlinking, trackers, other users' objects
 * by guessed URL, SSRF-on-render). Every client-passed media URL must resolve
 * to one of our allowed buckets or be rejected.
 */

const ALLOWED_BUCKETS = new Set(["post-media", "profile-media"]);

export interface AppStorageRef {
  bucket: string;
  path: string;
}

/**
 * Parse + validate an app-storage URL or bare storage path.
 *
 * Accepts two formats:
 *   1. Full public URL: `/storage/v1/object/public/<bucket>/<path>` and the
 *      image-transform variant `/storage/v1/render/image/public/<bucket>/<path>`,
 *      on the configured SUPABASE_URL origin only. Query strings are ignored.
 *   2. Bare storage path: `<bucket>/<path>` (e.g. `post-media/generated-visuals/…`)
 *      — used by the AI visuals service which stores bare paths after upload.
 *
 * Returns null for anything else — callers must reject.
 */
export function appStorageUrlInfo(rawUrl: string): AppStorageRef | null {
  if (!rawUrl) return null;

  // ── Format 1: full Supabase public/render URL ────────────────────────────
  const base = process.env.SUPABASE_URL;
  if (base) {
    try {
      const url = new URL(rawUrl);
      const origin = new URL(base).origin;
      if (url.origin === origin) {
        const m = url.pathname.match(/^\/storage\/v1\/(?:object|render\/image)\/public\/([^/]+)\/(.+)$/);
        if (m) {
          const bucket = decodeURIComponent(m[1]);
          const object = canonicalStorageObject(bucket, m[2]);
          if (ALLOWED_BUCKETS.has(bucket) && object && !object.path.includes("..")) {
            return object;
          }
        }
        // Valid URL for our origin but no matching storage path → reject.
        return null;
      }
      // Valid URL but wrong origin → reject (foreign URL injection).
      return null;
    } catch {
      // Not a valid URL — fall through to bare-path parsing.
    }
  }

  // ── Format 2: bare storage path `<bucket>/<path>` ────────────────────────
  // e.g. "post-media/generated-visuals/event/uuid/uuid/hero.webp"
  // Reject anything that looks like an absolute or scheme-relative URL so we
  // never silently accept a non-storage string.
  if (rawUrl.startsWith("//") || rawUrl.includes("://")) return null;
  const slash = rawUrl.indexOf("/");
  if (slash < 1) return null;
  const bucket = rawUrl.slice(0, slash);
  const object = canonicalStorageObject(bucket, rawUrl.slice(slash + 1));
  if (!ALLOWED_BUCKETS.has(bucket)) return null;
  if (!object || object.path.includes("..")) return null;
  return object;
}

/**
 * The configured Supabase storage origin (scheme, host and port), or null when
 * none is configured or it does not parse. postSchemas.appMediaRef accepts an
 * `http:` media URL only on this origin (verifier M3 D82-1).
 */
export function configuredStorageOrigin(): string | null {
  const base = process.env.SUPABASE_URL;
  if (!base) return null;
  try { return new URL(base).origin; } catch { return null; }
}

// ── One address, one file ───────────────────────────────────────────────────
// Appended at the tail so no cited line above moves; function declarations hoist.

/** Control characters: a web address drops some of them, and no file name of ours has any. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Whether `bucket`/`path` is an address that everybody reads as the same file.
 *
 * The storage client puts the path into a web address as it is, and the web
 * address rules then change some paths: they resolve dot segments (encoded ones
 * too), drop tabs and line breaks, turn a backslash into a slash, and end the
 * path at `?` or `#`. The storage server decodes what is left. A check that
 * looked at the path before all that has looked at another file. So the rule is
 * the result itself: build the address, read it back, and the bucket and every
 * segment must be what they were.
 *
 * This is the one rule. The parsers here and in lib/media/postMediaModerationHold
 * apply it to a stored reference, lib/mediaPathOwnership and lib/mediaAccess to a
 * path they decide about, and lib/media/storageAddressGuard to every path just
 * before the service client uses it. A `%` never passes, because the server would
 * decode it; Storage accepts no name with one. Spaces, plus signs, parentheses
 * and letters of any script pass.
 */
export function isExactObjectPath(bucket: unknown, path: unknown): path is string {
  if (typeof bucket !== "string" || typeof path !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bucket)) return false;
  const segments = path.split("/");
  if (CONTROL_CHARACTER.test(path) || path !== path.trim() || segments.some((s) => s === "" || s === "." || s === "..")) return false;
  try {
    const base = "http://storage.invalid/storage/v1/object/";
    const url = new URL(`${base}${bucket}/${path}`);
    if (url.search !== "" || url.hash !== "" || !url.href.startsWith(`${base}${bucket}/`)) return false;
    const read = url.pathname.slice("/storage/v1/object/".length).split("/").map(decodeURIComponent);
    return read.length === segments.length + 1 && read[0] === bucket && segments.every((s, i) => s === read[i + 1]);
  } catch { return false; } // a stray `%`
}

/**
 * The file that the part of a reference after its bucket names: query and
 * fragment cut, leading slashes dropped, percent-encoding decoded once. Null when
 * the result is not an exact path. Both parsers use this, so the same text can not
 * be one file to the first and another to the second.
 */
export function canonicalStorageObject(bucket: string, rawPath: string): AppStorageRef | null {
  let path = rawPath.split(/[?#]/)[0]!.replace(/^\/+/, "");
  try { path = decodeURIComponent(path).replace(/^\/+/, ""); } catch { return null; }
  return isExactObjectPath(bucket, path) ? { bucket, path } : null;
}
