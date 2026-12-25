import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localesForUsers, requestLocale, render, tr, visitorLocale, SERVER_LOCALES, type Catalog, type ServerLocale } from "../i18n/index.js";
import { formatList, sentences, withUnit } from "../i18n/format.js"; import { APP_LOCALES } from "../../../../travel-buddy-standalone/src/i18n/locales.ts";

const asking = (header?: string) => ({ headers: header === undefined ? {} : { "accept-language": header } });
const app = (header?: string) => requestLocale(asking(header));
const browser = (header?: string) => visitorLocale(asking(header));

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
  it("is what the app says about itself", () => {
    assert.equal(app("vi"), "vi");
    assert.equal(app("ar-EG"), "ar");
    assert.deepEqual(["ko", "ko-KR", "zh", "zh-CN", "zh-Hans", "zh_SG", "zh-Hans-HK"].map(app), ["ko", "ko", "zh", "zh", "zh", "zh", "zh"]);
  });

  // Our Chinese is Simplified. Whoever writes Traditional Chinese gets the next language of the list, as in the app.
  it("is not Chinese for somebody who has only Traditional Chinese", () => {
    for (const tag of ["zh-Hant", "zh-TW", "zh-HK", "zh-MO", "zh_TW", "zh-Hant-CN", "ZH-hant-tw"]) assert.deepEqual([app(tag), browser(`${tag},vi;q=0.8`)], ["en", "vi"], tag);
    assert.equal(browser("zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7"), "en", "the bare zh is the browser's own echo of zh-TW");
    assert.equal(browser("zh-HK,zh;q=0.9,zh-CN;q=0.8,en;q=0.7"), "zh", "who also reads Simplified says so");
    assert.equal(browser("zh-CN,zh;q=0.9,zh-TW;q=0.8,en;q=0.7"), "zh");
    assert.equal(browser("ko-KR,ko;q=0.9,en-US;q=0.8"), "ko");
  });

  // An iPhone adds its own list to every request of an app version that is English throughout.
  it("is English for an app that says nothing about itself, whatever the phone adds", () => {
    for (const header of ["vi-VN,vi;q=0.9,en;q=0.8", "ar;q=0.7", "vi,en"]) assert.equal(app(header), "en", header);
  });

  it("is the best match in a browser's list for our own pages", () => {
    assert.equal(browser("fr-FR,fr;q=0.9,en;q=0.5,vi;q=0.8"), "vi");
    assert.equal(browser("en;q=0.4, ar;q=0.7"), "ar");
    assert.equal(browser("vi"), "vi");
  });

  it("is English for no header, an unknown language, a refused one or nonsense", () => {
    for (const header of [undefined, "", "fr", "vi;q=0", ";;;,,,q=", "*"]) assert.deepEqual([app(header), browser(header)], ["en", "en"], String(header));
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
    ko: { t: { hello: "{name}님, 안녕하세요", photos: { other: "사진 {count}장" } } }, zh: { t: { hello: "你好，{name}", photos: { other: "{count} 张照片" }, near: "在 {name} 附近 · {place}" } },
  };
  const say = (locale: ServerLocale, key: string, params?: Record<string, string | number>) => render(catalogs, locale, key, params);

  it("are written in the language asked for, with plurals and direction marks", () => {
    assert.equal(say("vi", "t.hello", { name: "Linh" }), "Chào Linh");
    assert.equal(say("ar", "t.hello", { name: "Linh" }), "مرحبا \u2068Linh\u2069");
    assert.deepEqual([1, 2, 5].map((count) => say("ar", "t.photos", { count })), ["صورة", "صورتان", "5 صور"]);
    assert.deepEqual([1, 2].map((count) => say("en", "t.photos", { count })), ["1 photo", "2 photos"]);
    assert.deepEqual([1, 5].flatMap((count) => [say("ko", "t.photos", { count }), say("zh", "t.photos", { count })]), ["사진 1장", "1 张照片", "사진 5장", "5 张照片"]);
  });

  it("are English when the translation is missing, and never read a value as a placeholder", () => {
    assert.equal(say("vi", "t.late"), "Only in English");
    assert.equal(say("vi", "t.hello", { name: "{name} $&" }), "Chào {name} $&");
  });

  it("have a space in Chinese beside Latin letters and digits only", () => {
    assert.deepEqual(["Hội An", "会安", "24号楼", "旧城 5"].map((name) => say("zh", "t.near", { name, place: "会安" })), ["在 Hội An 附近 · 会安", "在会安附近 · 会安", "在 24号楼附近 · 会安", "在旧城 5 附近 · 会安"]);
    assert.deepEqual([formatList("zh", ["小明", "小红"]), formatList("zh", ["Ana", "小红", "Ben"]), formatList("ko", ["지도", "사진"])], ["小明和小红", "Ana、小红和 Ben", "지도 및 사진"]);
    assert.deepEqual([withUnit("zh", "10–20", "minute"), withUnit("zh", 3, "kilometer"), withUnit("ko", 90, "minute")], ["10-20 分钟", "3 km", "90분"]);
    assert.deepEqual([sentences("zh", ["已保存。", "“好的。”", "Saved.", "请重试。"]), sentences("ko", ["저장했어요.", "다시 시도해 주세요."])], ["已保存。“好的。”Saved. 请重试。", "저장했어요. 다시 시도해 주세요."]);
  });

  it("differ between people served by the same process", () => {
    assert.deepEqual([tr("vi", "common.someone"), tr("en", "common.someone")], ["Ai đó", "Someone"]);
  });
});
