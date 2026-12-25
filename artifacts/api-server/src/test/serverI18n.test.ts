import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localesForUsers, requestLocale, render, tr, visitorLocale, SERVER_LOCALES, type Catalog, type ServerLocale } from "../i18n/index.js";
import { colon, comma, formatDate, formatList, semicolon, sentences, utcMoment, withUnit } from "../i18n/format.js"; import { countryForReader, placeWithCountry } from "../i18n/countries.js"; import { languageForReader, languageInside } from "../i18n/languages.js"; import { isWrittenIn } from "../i18n/writtenIn.js"; import { APP_LOCALES } from "../../../../travel-buddy-standalone/src/i18n/locales.ts";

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

  // There is one Spanish, one Portuguese and one French here, whatever country the phone is set to.
  it("is the same for every country a language is written in", () => {
    assert.deepEqual(["es", "es-MX", "es-419", "pt", "pt-BR", "pt-PT", "fr", "fr-CA", "ja-JP", "th", "th-TH"].map(app), ["es", "es", "es", "pt", "pt", "pt", "fr", "fr", "ja", "th", "th"]);
    assert.deepEqual(["es-AR,es;q=0.9,en;q=0.8", "de-CH,de;q=0.9,fr;q=0.8,en;q=0.7", "ja,en-US;q=0.9", "th-TH,th;q=0.9,en;q=0.8"].map(browser), ["es", "fr", "ja", "th"]);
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
    assert.equal(browser("de-DE,de;q=0.9,en;q=0.5,vi;q=0.8"), "vi");
    assert.equal(browser("en;q=0.4, ar;q=0.7"), "ar");
    assert.equal(browser("vi"), "vi");
  });

  it("is English for no header, an unknown language, a refused one or nonsense", () => {
    for (const header of [undefined, "", "de", "vi;q=0", ";;;,,,q=", "*"]) assert.deepEqual([app(header), browser(header)], ["en", "en"], String(header));
  });
});

describe("the stored language of people", () => {
  it("is read in groups, and is English for whoever has none, an unsupported one or no row", async () => {
    const { db, reads } = profiles({ a: "vi", b: "ar-SA", c: null, d: "de" });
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
    es: { t: { photos: { one: "{count} foto", other: "{count} fotos" } } }, pt: { t: { photos: { one: "{count} foto", other: "{count} fotos" } } }, fr: { t: { photos: { one: "{count} photo", other: "{count} photos" } } },
    ja: { t: { photos: { other: "写真{count}枚" } } }, th: { t: { photos: { other: "รูปภาพ {count} รูป" } } },
  };
  const say = (locale: ServerLocale, key: string, params?: Record<string, string | number>) => render(catalogs, locale, key, params);

  it("are written in the language asked for, with plurals and direction marks", () => {
    assert.equal(say("vi", "t.hello", { name: "Linh" }), "Chào Linh");
    assert.equal(say("ar", "t.hello", { name: "Linh" }), "مرحبا \u2068Linh\u2069");
    assert.deepEqual([1, 2, 5].map((count) => say("ar", "t.photos", { count })), ["صورة", "صورتان", "5 صور"]);
    assert.deepEqual([1, 2].map((count) => say("en", "t.photos", { count })), ["1 photo", "2 photos"]);
    assert.deepEqual([1, 5].flatMap((count) => [say("ko", "t.photos", { count }), say("zh", "t.photos", { count })]), ["사진 1장", "1 张照片", "사진 5장", "5 张照片"]);
  });

  // Spanish says "0 fotos", Portuguese and French "0 foto" and "0 photo". Whole millions have a form of their own in the rules of the runtime, which we leave out.
  it("have the form that a number takes in Spanish, Portuguese and French", () => {
    const forms = (locale: ServerLocale) => [0, 1, 2, 1_000_000].map((count) => say(locale, "t.photos", { count }));
    assert.deepEqual(forms("es"), ["0 fotos", "1 foto", "2 fotos", "1000000 fotos"]);
    assert.deepEqual(forms("pt"), ["0 foto", "1 foto", "2 fotos", "1000000 fotos"]);
    assert.deepEqual(forms("fr"), ["0 photo", "1 photo", "2 photos", "1000000 photos"]);
    assert.deepEqual([...forms("ja").slice(0, 2), ...forms("th").slice(0, 2)], ["写真0枚", "写真1枚", "รูปภาพ 0 รูป", "รูปภาพ 1 รูป"]);
  });

  it("are put together the way each language does it", () => {
    const abc = ["Ana", "Ben", "Inés"], five = ["es", "pt", "fr", "ja", "th"] as const;
    assert.deepEqual(five.map((locale) => formatList(locale, abc)), ["Ana, Ben e Inés", "Ana, Ben e Inés", "Ana, Ben et Inés", "Ana、Ben、Inés", "Ana, Ben และ Inés"]);
    assert.deepEqual(five.map((locale) => formatList(locale, ["a", "b"], ", ", "disjunction")), ["a o b", "a ou b", "a ou b", "aまたはb", "a หรือ b"]);
    assert.deepEqual([formatList("es", ["mapa", "fotos"]), formatList("th", ["แผนที่"]), formatList("th", []), formatList("th", ["แผนที่", "รูปภาพ"])], ["mapa y fotos", "แผนที่", "", "แผนที่ และ รูปภาพ"]);
    assert.deepEqual([sentences("ja", ["保存しました。", "「はい。」", "もう一度お試しください。"]), sentences("th", ["บันทึกแล้ว", "โปรดลองอีกครั้ง"]), sentences("fr", ["C’est fait.", "Merci."])], ["保存しました。「はい。」もう一度お試しください。", "บันทึกแล้ว โปรดลองอีกครั้ง", "C’est fait. Merci."]);
    assert.deepEqual(five.map((locale) => [comma, semicolon, colon].map((sign) => sign(locale)).join("|")), [", |; |: ", ", |; |: ", ", |\u00a0; |\u00a0: ", "、|；|：", ", |; |: "]);
    assert.deepEqual(five.map((locale) => withUnit(locale, 90, "minute")), ["90 minutos", "90 minutos", "90 minutes", "90分", "90 นาที"]);
    assert.deepEqual([withUnit("ja", 3, "kilometer"), withUnit("ja", "10–20", "minute"), withUnit("th", 3.5, "kilometer"), withUnit("th", 200, "meter")], ["3 km", "10～20分", "3.5 km", "200 m"]);
  });

  it("have years of the Gregorian calendar and digits 0-9 in Thai", () => {
    assert.equal(formatDate("th", "2026-12-24T12:00:00Z", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }), "24 ธันวาคม 2026");
    assert.match(utcMoment("th", "2026-12-24T18:05:00Z"), /^24 ธ\.ค\. 2026 18:05 UTC$/);
  });

  it("call the first of a month the first in French and Portuguese", () => {
    const said = (locale: "fr" | "pt" | "es", day: string) => formatDate(locale, `${day}T12:00:00Z`, { month: "long", day: "numeric", timeZone: "UTC" });
    assert.deepEqual([said("fr", "2026-06-01"), said("pt", "2026-06-01"), said("es", "2026-06-01"), said("fr", "2026-06-11"), said("pt", "2026-05-31")], ["1er juin", "1º de junho", "1 de junio", "11 juin", "31 de maio"]);
  });

  it("name countries and languages as the reader does", () => {
    assert.deepEqual((["es", "pt", "fr", "ja", "th"] as const).map((locale) => placeWithCountry(locale, "Miami, United States")), ["Miami, Estados Unidos", "Miami, Estados Unidos", "Miami, États-Unis", "Miami、アメリカ", "Miami, สหรัฐอเมริกา"]);
    assert.equal(countryForReader("fr", "Vietnam"), "Vietnam");
    assert.deepEqual([languageForReader("es", "Vietnamese"), languageInside("es", "Vietnamese"), languageForReader("fr", "French"), languageForReader("ja", "Thai")], ["Vietnamita", "vietnamita", "Français", "タイ語"]);
  });

  // Spanish, Portuguese and French have the letters of English, and Japanese shares its characters with Chinese.
  it("can be told from English ones when a model wrote them", () => {
    const english = "A calm café by the river, known for egg coffee and its view of the old bridge in Hội An.";
    const own = {
      vi: "Quán cà phê yên tĩnh bên sông, nổi tiếng với cà phê trứng.", ar: "مقهى هادئ على ضفة النهر.", ko: "강가의 조용한 카페예요.", zh: "河边的安静咖啡馆。",
      es: "Café tranquilo junto al río, conocido por su café con huevo y las vistas del puente antiguo de Hội An.", pt: "Café tranquilo à beira do rio, conhecido pelo café com ovo e pela vista da ponte antiga de Hội An.",
      fr: "Un café calme au bord de la rivière, connu pour son café à l’œuf et sa vue sur le vieux pont de Hội An.", ja: "川沿いの静かなカフェ。エッグコーヒーとHội Anの古い橋の眺めで知られています。", th: "คาเฟ่เงียบสงบริมแม่น้ำใน Hội An ขึ้นชื่อเรื่องกาแฟไข่และวิวสะพานเก่า",
    };
    for (const [locale, text] of Object.entries(own) as [keyof typeof own, string][]) assert.deepEqual([isWrittenIn(locale, text), isWrittenIn(locale, english)], [true, false], locale);
    assert.equal(isWrittenIn("ja", own.zh), false, "Chinese is not Japanese");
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

  it("have the singular article for the hour after one in Spanish and Portuguese, in our own words only", () => {
    const say = (locale: "es" | "pt", time: string) => tr(locale, "heartbeat.overlaps", { first: "a las 1:05", second: "B", start: "0:30", end: "2:00", time });
    assert.match(say("es", "1:05"), /a las 1:05.*a la 1:05/);
    assert.match(say("es", "13:05"), /a las 13:05/);
    assert.match(say("pt", "1:05"), / à 1:05/);
    assert.match(say("pt", "11:05"), / às 11:05/);
  });

  it("differ between people served by the same process", () => {
    assert.deepEqual([tr("vi", "common.someone"), tr("en", "common.someone")], ["Ai đó", "Someone"]);
  });
});
