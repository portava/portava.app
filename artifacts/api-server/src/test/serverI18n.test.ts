import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localesForUsers, requestLocale, render, tr, SERVER_LOCALES, type Catalog, type ServerLocale } from "../i18n/index.js";
import { APP_LOCALES } from "../../../../travel-buddy-standalone/src/i18n/locales.ts";

const from = (header?: string) => requestLocale({ headers: header === undefined ? {} : { "accept-language": header } });

/** A profiles table with a limit on ids per read, so a loop of single reads or one giant read both show. */
function profiles(stored: Record<string, string | null>, failing = false) {
  const reads: string[][] = [];
  const db = {
    from: (table: string) => ({
      select: () => ({
        in: async (_column: string, ids: string[]) => {
          assert.equal(table, "profiles");
          reads.push(ids);
          return failing
            ? { data: null, error: { message: "unavailable" } }
            : { data: ids.filter((id) => id in stored).map((id) => ({ id, default_language: stored[id] })), error: null };
        },
      }),
    }),
  };
  return { db: db as never, reads };
}

describe("languages", () => {
  it("are the ones the app has", () => {
    assert.deepEqual([...SERVER_LOCALES].sort(), [...APP_LOCALES].sort());
  });
});

describe("the language of a request", () => {
  it("is the app's plain header, or the best match in a browser's weighted list", () => {
    assert.equal(from("vi"), "vi");
    assert.equal(from("ar-EG"), "ar");
    assert.equal(from("fr-FR,fr;q=0.9,en;q=0.5,vi;q=0.8"), "vi");
    assert.equal(from("en;q=0.4, ar;q=0.7"), "ar");
  });

  it("is English for no header, an unknown language, a refused one or nonsense", () => {
    for (const header of [undefined, "", "fr", "vi;q=0", ";;;,,,q=", "*"]) assert.equal(from(header), "en", String(header));
  });
});

describe("the stored language of people", () => {
  it("is read in groups, and is English for whoever has none, an unsupported one or no row", async () => {
    const { db, reads } = profiles({ a: "vi", b: "ar-SA", c: null, d: "fr" });
    const locales = await localesForUsers(db, ["a", "b", "c", "d", "gone", "a"]);
    assert.deepEqual([...locales], [["a", "vi"], ["b", "ar"], ["c", "en"], ["d", "en"], ["gone", "en"]]);
    assert.equal(reads.length, 1);
    const many = profiles({});
    await localesForUsers(many.db, Array.from({ length: 401 }, (_, i) => `u${i}`));
    assert.deepEqual(many.reads.map((ids) => ids.length), [200, 200, 1]);
  });

  it("is English, not an exception, when the table cannot be read", async () => {
    assert.deepEqual([...(await localesForUsers(profiles({ a: "vi" }, true).db, ["a"]))], [["a", "en"]]);
    assert.deepEqual([...(await localesForUsers(null, ["a"]))], [["a", "en"]]);
  });
});

describe("texts", () => {
  const catalogs: Record<ServerLocale, Catalog> = {
    en: { t: { hello: "Hello {name}", photos: { one: "{count} photo", other: "{count} photos" }, late: "Only in English" } },
    vi: { t: { hello: "Chào {name}", photos: { other: "{count} ảnh" } } },
    ar: { t: { hello: "مرحبا {name}", photos: { one: "صورة", two: "صورتان", few: "{count} صور", other: "{count} صورة" } } },
  };
  const say = (locale: ServerLocale, key: string, params?: Record<string, string | number>) => render(catalogs, locale, key, params);

  it("are written in the language asked for, with plurals and direction marks", () => {
    assert.equal(say("vi", "t.hello", { name: "Linh" }), "Chào Linh");
    assert.equal(say("ar", "t.hello", { name: "Linh" }), "مرحبا \u2068Linh\u2069");
    assert.deepEqual([1, 2, 5].map((count) => say("ar", "t.photos", { count })), ["صورة", "صورتان", "5 صور"]);
    assert.deepEqual([1, 2].map((count) => say("en", "t.photos", { count })), ["1 photo", "2 photos"]);
  });

  it("are English when the translation is missing, and never read a value as a placeholder", () => {
    assert.equal(say("vi", "t.late"), "Only in English");
    assert.equal(say("vi", "t.hello", { name: "{name} $&" }), "Chào {name} $&");
  });

  it("differ between people served by the same process", () => {
    assert.deepEqual([tr("vi", "common.someone"), tr("en", "common.someone")], ["Ai đó", "Someone"]);
  });
});
