/**
 * GET /users/:username/og-image.png — visibility enforcement tests
 *
 * The OG image route must re-check resolveProfileVisibility with a null
 * viewer (crawlers are always unauthenticated) and serve the SAME generic
 * branded card for private / unavailable / unknown accounts, so the image
 * bytes never leak account state. A public profile gets a personalized card.
 *
 * Run: node --import tsx/esm --test src/test/ogImageVisibility.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http, { createServer } from "node:http"; import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs"; import { spawnSync } from "node:child_process"; import { tmpdir } from "node:os"; import path from "node:path"; import { fileURLToPath } from "node:url"; import { vi } from "../i18n/catalogs/vi/index.js"; import { ar } from "../i18n/catalogs/ar/index.js"; import { ko } from "../i18n/catalogs/ko/index.js"; import { zh } from "../i18n/catalogs/zh/index.js"; import { es } from "../i18n/catalogs/es/index.js"; import { pt } from "../i18n/catalogs/pt/index.js"; import { fr } from "../i18n/catalogs/fr/index.js"; import { ja } from "../i18n/catalogs/ja/index.js"; import { th } from "../i18n/catalogs/th/index.js"; import { drawPicture, initialOf } from "../lib/previewPicture.js";
import express from "express"; import sharp from "sharp";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import passportRouter from "../routes/passport.js";

const ALICE = "bb000000-0000-4000-a000-000000000002"; // public
const BOB   = "cc000000-0000-4000-a000-000000000003"; // private
const CARL  = "dd000000-0000-4000-a000-000000000004"; // deactivated
const FRED  = "ee000000-0000-4000-a000-000000000005"; // public, show_profile_picture_publicly=false
const GINA  = "ff000000-0000-4000-a000-000000000006"; // public, show_profile_picture_publicly=true

const TRUSTED_SUPABASE_URL = "https://sb.example.test";
const TRUSTED_AVATAR_URL = `${TRUSTED_SUPABASE_URL}/storage/v1/object/public/profile-media/avatars/x.jpg`;
// A valid, minimal 1x1 transparent PNG — stands in for a real avatar fetch.
const STUB_AVATAR_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// ── Binary-safe request helper ────────────────────────────────────────────────

function getRaw(
  server: ReturnType<typeof createServer>,
  path: string,
): Promise<{ status: number; contentType: string; cacheControl: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as import("net").AddressInfo;
    const r = http.request(
      { hostname: "127.0.0.1", port: addr.port, path, method: "GET" },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            contentType: String(res.headers["content-type"] ?? ""),
            cacheControl: String(res.headers["cache-control"] ?? ""),
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    r.on("error", reject);
    r.end();
  });
}

// ── Fake Supabase service client ──────────────────────────────────────────────

type FakeState = Record<string, any[]>;

function makeClient(state: FakeState) {
  return {
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "no token" } }),
    },
    from: (table: string) => {
      const filters: Array<(r: any) => boolean> = [];
      let _head = false;
      let _count: string | null = null;
      // Column projection for "profiles" only: without this, a mutation that
      // strips a column from the og-image route's SELECT string would go
      // unnoticed — the mock would keep returning the full fixture row
      // regardless of what was actually requested.
      let profileCols: string[] | null = null;

      function rows() {
        let r = (state[table] ?? []).filter((row) => filters.every((f) => f(row)));
        if (table === "profiles" && profileCols) {
          r = r.map((row) => Object.fromEntries(profileCols!.filter((c) => c in row).map((c) => [c, row[c]])));
        }
        return r;
      }

      const builder: any = {
        select(cols?: string, opts?: any) {
          if (table === "profiles" && typeof cols === "string" && cols !== "*") {
            profileCols = cols.split(",").map((c) => c.trim());
          }
          if (opts?.count) _count = opts.count;
          if (opts?.head) _head = true;
          return builder;
        },
        eq(col: string, val: any) { filters.push((r) => r[col] === val); return builder; },
        neq(col: string, val: any) { filters.push((r) => r[col] !== val); return builder; },
        in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return builder; },
        not() { return builder; },
        or() { return builder; },
        limit() { return builder; },
        order() { return builder; },
        maybeSingle() {
          const r = rows();
          return Promise.resolve({ data: r[0] ?? null, error: null });
        },
        single() {
          const r = rows();
          return Promise.resolve(
            r.length
              ? { data: r[0], error: null }
              : { data: null, error: { message: "no rows", code: "PGRST116" } },
          );
        },
        then(resolve: any, reject?: any) {
          if (_head && _count) {
            return Promise.resolve({ data: null, count: rows().length, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: rows(), error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

const baseState: FakeState = {
  profiles: [
    {
      id: ALICE, handle: "alice_public", username: "alice_public",
      display_name: "Alice Explorer", name: "Alice",
      avatar_url: null, // no avatar → deterministic initials card, no fetch
      is_private: false, passport_visibility: "public", account_status: "active",
    },
    {
      id: BOB, handle: "bob_private", username: "bob_private",
      display_name: "Bob Secret", name: "Bob",
      avatar_url: null,
      is_private: true, passport_visibility: "private", account_status: "active",
    },
    {
      id: CARL, handle: "carl_gone", username: "carl_gone",
      display_name: "Carl Gone", name: "Carl",
      avatar_url: null,
      is_private: false, passport_visibility: "public", account_status: "deactivated",
    },
    {
      id: FRED, handle: "fred_hidden", username: "fred_hidden",
      display_name: "Fred Hidden", name: "Fred",
      avatar_url: TRUSTED_AVATAR_URL,
      is_private: false, passport_visibility: "public", account_status: "active",
      show_profile_picture_publicly: false,
    },
    {
      id: GINA, handle: "gina_shown", username: "gina_shown",
      display_name: "Gina Shown", name: "Gina",
      avatar_url: TRUSTED_AVATAR_URL,
      is_private: false, passport_visibility: "public", account_status: "active",
      show_profile_picture_publicly: true,
    },
  ],
  blocks: [],
  user_follows: [],
  // og-image.png's own profiles SELECT does not include account_status (only
  // "id, username, display_name, name, avatar_url, passport_visibility,
  // is_private, show_profile_picture_publicly") — resolveProfileVisibility
  // falls through to this table for account-state checks on that route.
  // (Previously this test passed only because the mock ignored SELECT
  // strings entirely and always returned the full fixture row, including a
  // carl_gone.account_status the route never actually fetches — fixed by
  // making CARL's deactivation reachable through the real fallback path.)
  user_account_states: [{ user_id: CARL, state: "deactivated" }],
  profile_privacy_settings: [],
  user_friendships: [],
  trips: [
    { id: "t1", owner_id: ALICE },
    { id: "t2", owner_id: ALICE },
  ],
  stamps: [{ id: "s1", user_id: ALICE, locked: false }],
  user_stamps: [
    {
      id: "aa000000-0000-4000-a000-000000001001",
      user_id: ALICE,
      city: "Lisbon", country: "Portugal",
      earned_at: "2026-05-01T00:00:00Z",
      title_override: "Lisbon Explorer",
      visibility: "public", is_revoked: false,
      stamp_definitions: { name: "Lisbon", stamp_type: "city", universal_artwork_url: null },
    },
    {
      id: "aa000000-0000-4000-a000-000000002002",
      user_id: ALICE,
      city: "Hidden City", country: "Nowhere",
      earned_at: "2026-05-02T00:00:00Z",
      title_override: "Secret Stamp",
      visibility: "private", is_revoked: false,
      stamp_definitions: { name: "Hidden", stamp_type: "city", universal_artwork_url: null },
    },
  ],
};

const PUBLIC_STAMP_ID = baseState.user_stamps[0].id;
const PRIVATE_STAMP_ID = baseState.user_stamps[1].id;

// ── Test server ───────────────────────────────────────────────────────────────

let server: ReturnType<typeof createServer>;

const OLD_SUPABASE_URL = process.env.SUPABASE_URL;
const OLD_FETCH = globalThis.fetch;
let fetchCallUrls: string[] = [];

beforeEach(() => { fetchCallUrls = []; });

before(async () => {
  process.env.SUPABASE_URL = TRUSTED_SUPABASE_URL;
  // Stub the avatar fetch so the flag-gating tests below never touch the
  // network — a spy that both records calls (to prove the gate ran BEFORE
  // any fetch attempt, not just that the resulting image looks right) and
  // returns a valid image so the "flag on" path still gets a real data URI.
  globalThis.fetch = (async (url: any, init?: any) => {
    fetchCallUrls.push(String(url));
    if (String(url) === TRUSTED_AVATAR_URL) {
      return new Response(STUB_AVATAR_PNG, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    return OLD_FETCH(url, init);
  }) as typeof fetch;

  const app = express();
  // Minimal req.log shim (routes use req.log.warn/error on fallback paths).
  app.use((req: any, _res, next) => {
    req.log = { info() {}, warn() {}, error() {} };
    next();
  });
  const client = makeClient(JSON.parse(JSON.stringify(baseState)));
  _setTestClient(client as any, true);
  _setTestServiceClient(client as any);
  app.use("/", passportRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});

after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null as any, false);
  _setTestServiceClient(null as any);
  process.env.SUPABASE_URL = OLD_SUPABASE_URL;
  globalThis.fetch = OLD_FETCH;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

const NO_STORE = "no-store, no-cache, must-revalidate";
const GENERIC_CACHE = "public, max-age=600";

describe("GET /users/:username/og-image.png visibility enforcement", () => {
  let genericPng: Buffer;

  it("unknown user → 200 generic PNG (no 404 that would leak existence)", async () => {
    const r = await getRaw(server, "/users/does_not_exist_xyz/og-image.png");
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.ok(r.body.length > 0, "should have image bytes");
    assert.equal(r.cacheControl, GENERIC_CACHE, "generic image must stay publicly cacheable");
    genericPng = r.body;
  });

  it("private profile → byte-identical generic PNG (no name/avatar leak)", async () => {
    const r = await getRaw(server, "/users/bob_private/og-image.png");
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.equal(r.cacheControl, GENERIC_CACHE, "generic image must stay publicly cacheable");
    assert.ok(
      r.body.equals(genericPng),
      "private profile image must be identical to the unknown-user generic card",
    );
  });

  it("unavailable (deactivated) account → byte-identical generic PNG", async () => {
    const r = await getRaw(server, "/users/carl_gone/og-image.png");
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, GENERIC_CACHE);
    assert.ok(
      r.body.equals(genericPng),
      "unavailable account image must be identical to the generic card",
    );
  });

  it("@-prefixed private handle → still generic", async () => {
    const r = await getRaw(server, "/users/@bob_private/og-image.png");
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, GENERIC_CACHE);
    assert.ok(r.body.equals(genericPng));
  });

  it("public profile → personalized PNG that differs from the generic card", async () => {
    const r = await getRaw(server, "/users/alice_public/og-image.png");
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.equal(r.cacheControl, NO_STORE, "personalized image must send no-store cache headers");
    assert.ok(
      !r.body.equals(genericPng),
      "public profile should get a personalized (different) image",
    );
  });

  it("?stamp=<public id> → personalized stamp PNG with no-store cache headers", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${PUBLIC_STAMP_ID}`);
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.equal(
      r.cacheControl,
      NO_STORE,
      "personalized stamp preview must send no-store cache headers",
    );
    assert.ok(!r.body.equals(genericPng), "stamp preview should differ from the generic card");
  });

  it("?stamp=<private id> → falls back to passport card, still no-store", async () => {
    const r = await getRaw(server, `/users/alice_public/og-image.png?stamp=${PRIVATE_STAMP_ID}`);
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, NO_STORE, "fallback passport card is still personalized");
    assert.ok(!r.body.equals(genericPng));
  });

  it("?stamp on a private profile → generic PNG stays publicly cacheable", async () => {
    const r = await getRaw(server, `/users/bob_private/og-image.png?stamp=${PUBLIC_STAMP_ID}`);
    assert.equal(r.status, 200);
    assert.equal(r.cacheControl, GENERIC_CACHE);
    assert.ok(r.body.equals(genericPng));
  });

  // ── show_profile_picture_publicly enforcement ───────────────────────────────
  // OG image requests come from crawlers — always unauthenticated (see the
  // route's own comment) — so this is the surface that serves a switched-off
  // user's avatar to literally anything that fetches a link preview: chat
  // apps, Slack unfurls, social-share bots. No auth wall to hide behind.

  it("flag off → the avatar is never even fetched (gate runs before the network call)", async () => {
    const r = await getRaw(server, "/users/fred_hidden/og-image.png");
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.equal(r.cacheControl, NO_STORE, "still a personalized card (name/stats), just no photo");
    assert.deepEqual(
      fetchCallUrls, [],
      "the avatar URL must never be fetched when show_profile_picture_publicly=false",
    );
    // Falls back to the initials card, but the name/stats still personalize
    // it — must not collapse to the fully-generic unknown-user card.
    assert.ok(!r.body.equals(genericPng), "Fred's card must still be personalized (name/stats), not generic");
  });

  it("flag on → the avatar IS fetched and embedded", async () => {
    const r = await getRaw(server, "/users/gina_shown/og-image.png");
    assert.equal(r.status, 200);
    assert.match(r.contentType, /^image\/png/);
    assert.deepEqual(
      fetchCallUrls, [TRUSTED_AVATAR_URL],
      "the avatar URL must be fetched exactly once when show_profile_picture_publicly=true",
    );
  });

});

// The page names its language in the picture's address, because whoever fetches the picture says none.
describe("GET /users/:username/og-image.png?lang=<language>", () => {
  const picture = async (path: string) => (await getRaw(server, `/users/${path}`)).body;

  it("each language has its own picture; English is the one without a language, also after the others were drawn", async () => {
    for (const path of ["does_not_exist_xyz/og-image.png", "alice_public/og-image.png", `alice_public/og-image.png?stamp=${PUBLIC_STAMP_ID}`]) {
      const plain = await picture(path);
      const [en, vi, ar, unknown, ko, zh, traditional] = await Promise.all(["en", "vi", "ar", "xx", "ko", "zh", "zh-TW"].map((lang) => picture(`${path}${path.includes("?") ? "&" : "?"}lang=${lang}`)));
      assert.ok(en!.equals(plain) && unknown!.equals(plain), path);
      assert.ok(!vi!.equals(plain) && !ar!.equals(plain) && !vi!.equals(ar!), path);
      assert.ok(!ko!.equals(plain) && !zh!.equals(plain) && !ko!.equals(zh!) && traditional!.equals(plain), path);
      assert.ok((await picture(path)).equals(plain), path);
    }
  });

  it("a Thai name is shown by a letter that can stand alone", () => {
    assert.deepEqual([initialOf("th", "เอก"), initialOf("es", "ไพลิน"), initialOf("th", "น้ำ"), initialOf("th", "Ana"), initialOf("en", "Ana")], ["อ", "พ", "น", "A", "A"]);
    assert.match(readFileSync(new URL("../routes/passport.ts", import.meta.url), "utf8"), /\.map\(\(w\) => initialOf\(look\.locale, w\)\)/);
  });

  it("a private account looks like one that does not exist, in every language", async () => {
    for (const lang of ["vi", "ar", "ko", "zh", "pt", "ja", "th"]) assert.ok((await picture(`bob_private/og-image.png?lang=${lang}`)).equals(await picture(`does_not_exist_xyz/og-image.png?lang=${lang}`)));
  });

  it("a picture that cannot be drawn in its language, or that comes with too many others, is the English one", async () => {
    const svg = (text: string) => `<svg width="300" height="60" xmlns="http://www.w3.org/2000/svg"><text x="5" y="40" font-family="serif" font-size="30">${text}</text></svg>`;
    const english = await drawPicture("en", 300, () => svg("English"));
    const broken = await drawPicture("vi", 300, ({ locale }) => (locale === "en" ? svg("English") : "<svg"));
    assert.ok(broken.equals(english));
    const crowd = await Promise.all(Array.from({ length: 14 }, (_, i) => drawPicture("vi", 300, ({ locale }) => svg(locale === "en" ? "English" : `Số ${i}`))));
    const inEnglish = crowd.filter((picture) => picture.equals(english)).length;
    assert.equal(inEnglish, 4); // two are drawn at once and eight wait
    assert.equal(new Set(crowd.map((picture) => picture.toString("base64"))).size, 11);
    assert.ok(!(await drawPicture("vi", 300, ({ locale }) => svg(locale === "en" ? "English" : "Số 13"))).equals(english)); // and the next one is drawn again
  });

  it("the fonts that come along have every letter of our words in it", () => {
    /** The characters of a font: its table "cmap", format 4. */
    const letters = (file: string) => {
      const font = readFileSync(new URL(`../../assets/preview-fonts/${file}`, import.meta.url));
      const table = Array.from({ length: font.readUInt16BE(4) }, (_, i) => 12 + 16 * i).find((at) => font.toString("latin1", at, at + 4) === "cmap")!;
      const cmap = font.subarray(font.readUInt32BE(table + 8));
      const part = Array.from({ length: cmap.readUInt16BE(2) }, (_, i) => cmap.subarray(cmap.readUInt32BE(4 + 8 * i + 4))).find((sub) => sub.readUInt16BE(0) === 4)!;
      const size = part.readUInt16BE(6);
      const found = new Set<string>();
      for (let at = 14; at < 14 + size; at += 2) for (let code = part.readUInt16BE(at + size + 2); code <= part.readUInt16BE(at) && code < 0xffff; code++) found.add(String.fromCharCode(code));
      return found;
    };
    const words = (page: Record<string, unknown>, upper: string) => Object.entries(page).filter(([key]) => key.startsWith("picture") || key === "passport")
      .flatMap(([, text]) => (typeof text === "string" ? [text, text.toLocaleUpperCase(upper)] : Object.values(text as object))).join("").replace(/\{\w+\}/g, "0123456789").replace(/\s/g, "");
    for (const weight of ["Regular", "Bold"]) {
      const latin = letters(`PortavaPreview-${weight}.ttf`), arabic = letters(`PortavaPreviewArabic-${weight}.ttf`);
      assert.ok(latin.size > 300 && !latin.has("ع"));
      assert.deepEqual([...words(vi.sharePages, "vi")].filter((letter) => !latin.has(letter)), []);
      assert.deepEqual([...words(ar.sharePages, "ar")].filter((letter) => !latin.has(letter) && !arabic.has(letter)), []);
    }
    const latin = letters("PortavaPreview-Regular.ttf"), korean = letters("PortavaPreviewKorean-Regular.ttf"), chinese = letters("PortavaPreviewChinese-Regular.ttf");
    assert.deepEqual([...words(ko.sharePages, "ko")].filter((letter) => !latin.has(letter) && !korean.has(letter)), []);
    assert.deepEqual([...words(zh.sharePages, "zh")].filter((letter) => !latin.has(letter) && !chinese.has(letter)), []);
    const japanese = letters("PortavaPreviewJapanese-Regular.ttf"), thai = [letters("PortavaPreviewThai-Regular.ttf"), letters("PortavaPreviewThai-Bold.ttf")] as const;
    for (const [page, tag] of [[es, "es"], [pt, "pt"], [fr, "fr"]] as const) assert.deepEqual([...words(page.sharePages, tag)].filter((letter) => !latin.has(letter)), [], tag);
    assert.deepEqual([..."áéíóúüñ¿¡ÁÉÍÓÚÜÑàâãçêôõÀÂÃÇÊÔÕèëîïûùœæÿŒÆÈËÎÏÛÙŸ«»“”‘’…–—"].filter((letter) => !latin.has(letter)), []);
    assert.deepEqual([...words(ja.sharePages, "ja")].filter((letter) => !latin.has(letter) && !japanese.has(letter)), []);
    for (const weight of thai) assert.deepEqual([...words(th.sharePages, "th")].filter((letter) => !latin.has(letter) && !weight.has(letter)), []);
    assert.deepEqual([..."佐藤鈴木髙橋渡邊齋藤﨑翔凛葵陽菜さくらケンジヴァー々〆東京大阪京都那覇新潟"].filter((letter) => !japanese.has(letter)), []);
    assert.deepEqual([..."กรุงเทพมหานครเชียงใหม่ภูเก็ตสมชายหญิงฤทธิ์ฎีกาฏิหาริย์ฟุตบอล๑๒๓ๆฯ"].filter((letter) => !thai[0].has(letter)), []);
    // And the names people and places have there, which stand in the picture too.
    assert.deepEqual([..."김민지박서준최영희호찌민다낭쌀국수똠얌꿍쩐"].filter((letter) => !korean.has(letter)), []);
    assert.deepEqual([..."王小明陈嘉怡刘昊璇胡志明市岘港会安玥喆昇璟晞祎陳龍張劉歐陽臺灣"].filter((letter) => !chinese.has(letter)), []);
  });

  it("a font that is missing beside the built server makes the English picture, not one with empty boxes, and the build copies them all", () => {
    const source = new URL("../../assets/preview-fonts/", import.meta.url), all = readdirSync(source).filter((name) => name.endsWith(".ttf"));
    const copied = readFileSync(new URL("../../build.mjs", import.meta.url), "utf8");
    assert.deepEqual(all.filter((name) => !copied.includes(`"${name}"`)), []);
    const folder = mkdtempSync(path.join(tmpdir(), "preview-fonts-"));
    try {
      mkdirSync(path.join(folder, "preview-fonts"));
      for (const name of all) if (!name.includes("Thai")) copyFileSync(new URL(name, source), path.join(folder, "preview-fonts", name));
      copyFileSync(new URL("../lib/previewPictureChild.ts", import.meta.url), path.join(folder, "child.mts"));
      symlinkSync(fileURLToPath(new URL("../../node_modules", import.meta.url)), path.join(folder, "node_modules"));
      const draws = (text: string) => spawnSync(process.execPath, ["--import", "tsx/esm", path.join(folder, "child.mts")], { cwd: fileURLToPath(new URL("../../", import.meta.url)), input: `<svg width="60" height="40" xmlns="http://www.w3.org/2000/svg"><text y="30">${text}</text></svg>` });
      const [latin, thai] = [draws("abc"), draws("ที่")];
      assert.deepEqual([latin.status, latin.stdout.length > 100, thai.status, thai.stdout.length], [0, true, 1, 0]);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it("draws the letters of Korean, Chinese, Japanese and Thai with the font that comes along, whatever the server has or lacks", async () => {
    const line = (family: (font: (english: string) => string) => string, text: string) => ({ font }: { font: (english: string) => string }) =>
      `<svg width="300" height="60" xmlns="http://www.w3.org/2000/svg"><text x="5" y="40" font-family="${family(font)}" font-size="30">${text}</text></svg>`;
    for (const [lang, ours, text] of [["ko", "Portava Preview Korean", "가나다"], ["zh", "Portava Preview Chinese", "山水人"], ["vi", "Portava Preview Korean", "가나다"], ["ja", "Portava Preview Japanese", "桜の道"], ["ja", "Portava Preview Japanese", "直海"], ["th", "Portava Preview Thai", "ที่นี่"], ["es", "Portava Preview Thai", "น้ำ"]] as const) {
      // Drawn here and not by the program of its own, our fonts are unknown: the picture has the server's font, or empty boxes.
      const [shown, wanted] = await Promise.all([line((font) => font("serif"), text), line(() => ours, text)].map((build) => drawPicture(lang, 300, build))), without = await sharp(Buffer.from(line(() => ours, text)({ font: String }))).png().toBuffer();
      assert.ok(shown!.equals(wanted!) && !wanted!.equals(without), `${lang}: ${ours} was not used`);
    }
  });
});
