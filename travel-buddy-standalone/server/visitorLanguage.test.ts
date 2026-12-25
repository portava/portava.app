/**
 * The pages this server writes are in the language the visitor's browser asks for, and in English otherwise. The other
 * server tests send no language and pin the English pages.
 *
 * Run: node --import tsx/esm --test server/visitorLanguage.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { APP_LOCALES } from "../src/i18n/locales.ts";
import { pluralForms } from "../src/i18n/plural.ts";

const require2 = createRequire(import.meta.url);
const { createRequestHandler, escapeHtml } = require2("./serve.js");
const { WORDS } = require2("./words.js") as { WORDS: Record<string, Record<string, string | Record<string, string>>> };

const TEMPLATE = path.join(path.dirname(new URL(import.meta.url).pathname), "templates", "landing-page.html");
const STAMP = "0a1b2c3d-0000-4000-8000-00000000abcd";
const card = { username: "linh", displayName: "Linh", tripCount: 3, stampCount: 11, visibility: "public" };
const realFetch = globalThis.fetch;
const saved = Object.fromEntries(["API_ORIGIN", "PORTAVA_IOS_INSTALL_URL", "PORTAVA_ANDROID_INSTALL_URL"].map((k) => [k, process.env[k]]));
let server: http.Server;
let port = 0;
/** What the API answers about the person and the stamp of the link. */
let profile: object | null = card;
let stamp: object | null = null;
/** The language each request to the API names. */
const asked: string[] = [];

before(async () => {
  process.env.API_ORIGIN = "https://api.test";
  delete process.env.PORTAVA_IOS_INSTALL_URL;
  delete process.env.PORTAVA_ANDROID_INSTALL_URL;
  globalThis.fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
    asked.push(`${String(url).split("/").pop()} ${init?.headers?.["accept-language"] ?? "-"}`);
    const answer = String(url).endsWith("/preview") ? stamp : profile;
    return { ok: answer !== null, json: async () => answer };
  }) as unknown as typeof fetch;
  const pages = createRequestHandler(fs.readFileSync(TEMPLATE, "utf8"), "Portava");
  server = http.createServer((req, res) => { if (req.headers["x-behind-cors"]) res.setHeader("vary", "Origin"); pages(req, res); }); // as cors does in front of these pages in the API server
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
});
after(async () => {
  globalThis.fetch = realFetch;
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => { profile = card; stamp = null; asked.length = 0; });

/** Over a real connection, because fetch() is replaced above. */
const get = (route: string, language?: string, more: Record<string, string> = {}) => new Promise<{ status: number; html: string; vary: string | undefined }>((resolve, reject) => {
  const base = (process.env.BASE_PATH || "/").replace(/\/+$/, "");
  http.get({ host: "127.0.0.1", port, path: base + route, agent: false, headers: { "x-forwarded-host": "rumazi.com", ...(language ? { "accept-language": language } : {}), ...more } }, (res) => {
    let html = "";
    res.setEncoding("utf8").on("data", (part) => { html += part; }).on("end", () => resolve({ status: res.statusCode!, html, vary: res.headers.vary }));
  }).on("error", reject);
});
const meta = (html: string, name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1];

describe("the language of a visitor", () => {
  it("is the first one of the browser's list that the pages come in", async () => {
    const chosen = async (header?: string) => /<html lang="([\w-]+)" dir="(\w+)">/.exec((await get("/", header)).html)?.slice(1).join(" ");
    assert.equal(await chosen("vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7"), "vi ltr");
    assert.equal(await chosen("en-US,en;q=0.9,vi;q=0.8"), "en ltr");
    assert.equal(await chosen("de-DE,en;q=0.5,ar;q=0.9"), "ar rtl");
    assert.equal(await chosen("de-DE,vi;q=0"), "en ltr");
    assert.equal(await chosen(undefined), "en ltr");
    assert.equal(await chosen("ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7"), "ko ltr");
    assert.deepEqual(await Promise.all(["es-419,es;q=0.9", "pt-PT,pt;q=0.9,en;q=0.8", "fr-CA", "ja,en;q=0.5", "th-TH"].map(chosen)), ["es ltr", "pt-BR ltr", "fr ltr", "ja ltr", "th ltr"]);
  });

  it("is Simplified Chinese for those who read it, and the next one of the list for a reader of Traditional Chinese", async () => {
    const chosen = async (header: string) => /<html lang="([\w-]+)"/.exec((await get("/", header)).html)?.[1];
    // The tag says which signs are meant: with a bare "zh" some browsers draw the Traditional ones.
    for (const header of ["zh-CN,zh;q=0.9,en;q=0.8", "zh", "zh-Hans-HK,en;q=0.5", "zh-SG,vi;q=0.9"]) assert.equal(await chosen(header), "zh-Hans", header);
    for (const header of ["zh-TW,zh;q=0.9,vi;q=0.8", "zh-HK,vi;q=0.8,zh;q=0.7", "zh-Hant-TW,vi;q=0.8"]) assert.equal(await chosen(header), "vi", header);
    assert.equal(await chosen("zh-TW,zh;q=0.9"), "en");
    assert.equal(await chosen("zh-TW,zh-CN;q=0.9,en;q=0.8"), "zh-Hans");
  });

  it("changes every text of the page to install the app, and says so to a cache", async () => {
    const english = (await get("/", "en")).html;
    for (const language of APP_LOCALES.filter((one) => one !== "en")) {
      const { html, vary } = await get("/", language);
      assert.equal(vary, "Accept-Language");
      assert.doesNotMatch(html, /\{\{|_PLACEHOLDER/);
      const texts = Object.entries(WORDS.en!).filter(([, text]) => typeof text === "string" && english.includes(escapeHtml(text)));
      assert.ok(texts.length >= 12, "the English page holds its texts");
      for (const [key, text] of texts) {
        assert.ok(!html.includes(escapeHtml(text)), `${language}: "${text}" is still in English`);
        assert.ok(html.includes(escapeHtml(WORDS[language]![key])), `${language}: ${key} is not on the page`);
      }
    }
    process.env.PORTAVA_IOS_INSTALL_URL = "https://testflight.apple.com/join/AbC123xy";
    try {
      assert.match((await get("/", "vi")).html, /href="https:\/\/testflight\.apple\.com\/join\/AbC123xy" rel="noopener">Mở lời mời dùng Portava trong TestFlight<\/a>/);
    } finally { delete process.env.PORTAVA_IOS_INSTALL_URL; }
  });

  it("is that of the preview a chat shows for a passport, with the right plural forms", async () => {
    const shown = async (language: string) => { const { html, vary } = await get("/u/linh", language); assert.equal(vary, "Accept-Language"); return [meta(html, "og:title"), meta(html, "og:description"), /<title>(.*)<\/title>/.exec(html)?.[1]]; };
    assert.deepEqual(await shown("en"), ["Linh · Portava Passport", "3 trips · 11 stamps on Portava.", "Linh · Portava Passport"]);
    assert.deepEqual(await shown("vi"), ["Linh · Hộ chiếu Portava", "3 chuyến đi · 11 con dấu trên Portava.", "Linh · Hộ chiếu Portava"]);
    const title = "\u2068Linh\u2069 · جواز سفر \u2068Portava\u2069";
    assert.deepEqual(await shown("ko"), ["Linh · Portava 여권", "Portava에서 여행 3번 · 스탬프 11개", "Linh · Portava 여권"]);
    assert.deepEqual(await shown("zh"), ["Linh · Portava 护照", "Portava 上的 3 次旅行 · 11 枚印章。", "Linh · Portava 护照"]);
    assert.deepEqual(await shown("es"), ["Linh · Pasaporte de Portava", "3 viajes · 11 sellos en Portava.", "Linh · Pasaporte de Portava"]);
    assert.deepEqual((await shown("ja"))[1], "Portavaでの記録：旅行3件 · スタンプ11個");
    assert.deepEqual((await shown("th"))[1], "3 ทริป · ตราประทับ 11 ดวง บน Portava");
    profile = { ...card, tripCount: 0, stampCount: 1 }; // Portuguese and French write 0 like 1
    assert.deepEqual([(await shown("pt"))[1], (await shown("fr"))[1], (await shown("es"))[1]], ["0 viagem · 1 carimbo no Portava.", "0 voyage · 1 tampon sur Portava.", "0 viajes · 1 sello en Portava."]);
    profile = card;
    assert.deepEqual(await shown("ar"), [title, "\u20683 رحلات · 11 ختمًا\u2069 على \u2068Portava\u2069.", title]);
  });

  it("is that of the preview for one stamp, with and without its place", async () => {
    const description = async (language: string) => meta((await get(`/u/linh?stamp=${STAMP}`, language)).html, "og:description");
    stamp = { label: "Night Owl", city: "Da Nang" };
    assert.deepEqual([await description("en"), await description("vi")], [
      "Linh earned the &quot;Night Owl&quot; passport stamp in Da Nang on Portava.", "Linh đã nhận được con dấu hộ chiếu “Night Owl” ở Da Nang trên Portava.",
    ]);
    stamp = { label: "Night Owl" };
    assert.deepEqual([await description("en"), await description("ar")], [
      "Linh earned the &quot;Night Owl&quot; passport stamp on Portava.", "ختم «\u2068Night Owl\u2069» في جواز سفر \u2068Linh\u2069 على \u2068Portava\u2069.",
    ]);
  });

  it("leaves a private passport as silent as it is in English", async () => {
    profile = { ...card, displayName: "Secret Name", private: true };
    const { html } = await get("/u/linh", "vi");
    assert.equal(meta(html, "og:title"), "Hộ chiếu Portava");
    assert.equal(meta(html, "og:description"), "Hộ chiếu của một du khách, với các chuyến đi, con dấu và bưu thiếp.");
    assert.ok(!html.includes("Secret"));
    const arabic = (await get(`/u/linh?stamp=${STAMP}`, "ar")).html;
    assert.equal(meta(arabic, "og:title"), "جواز سفر \u2068Portava\u2069");
    assert.ok(!arabic.includes("Secret"));
    assert.match(meta(arabic, "og:image")!, /\/users\/_\/og-image\.png\?lang=ar$/);
  });

  it("is that of the whole passport page, whose picture and stamp are asked for in it", async () => {
    stamp = { label: "Night Owl", city: "Da Nang" };
    const page = async (language: string) => {
      const { html } = await get(`/u/linh?stamp=${STAMP}`, language, { "x-behind-cors": "yes" });
      return [/<html lang="([\w-]+)" dir="(\w+)">/.exec(html)!.slice(1).join(" "), /class="kicker">([^<]*)</.exec(html)?.[1], /class="btn" href="[^"]*">([^<]*)</.exec(html)?.[1], meta(html, "og:image")!.split("og-image.png").pop(), meta(html, "twitter:image") === meta(html, "og:image")];
    };
    assert.deepEqual(await page("en"), ["en ltr", "TRAVEL BUDDY · PASSPORT", "Open in Portava", `?stamp=${STAMP}`, true]);
    assert.deepEqual(await page("vi"), ["vi ltr", "PORTAVA · HỘ CHIẾU", "Mở trong Portava", `?stamp=${STAMP}&amp;lang=vi`, true]);
    assert.deepEqual(await page("ar"), ["ar rtl", "PORTAVA · جواز السفر", "الفتح في \u2068Portava\u2069", `?stamp=${STAMP}&amp;lang=ar`, true]);
    assert.deepEqual(await page("zh-CN"), ["zh-Hans ltr", "PORTAVA · 护照", "在 Portava 中打开", `?stamp=${STAMP}&amp;lang=zh`, true]);
    assert.deepEqual(asked.filter((request) => request.startsWith("preview")), ["preview en", "preview vi", "preview ar", "preview zh"]);
    // What stood there before must stay: a cache would else give one site's answer to another.
    assert.equal((await get("/u/linh", "vi", { "x-behind-cors": "yes" })).vary, "Origin, Accept-Language");
  });

  it("leaves what a person has written as it is: no markup, and a bio in its own direction behind Arabic numbers", async () => {
    profile = { ...card, displayName: "<b>Linh</b>", bio: '3 years on the road! <img src=x onerror="steal()">' };
    for (const language of ["vi", "ar"]) {
      const { html } = await get("/u/linh", language);
      assert.doesNotMatch(html, /<b>|<img/);
      assert.match(html, /&lt;b&gt;Linh[\s\S]*&lt;img src=x/);
    }
    profile = { ...card, bio: "3 years on the road!" };
    assert.equal(meta((await get("/u/linh", "en")).html, "og:description"), "3 trips · 11 stamps — 3 years on the road!");
    assert.equal(meta((await get("/u/linh", "ar")).html, "og:description"), "3 رحلات · 11 ختمًا — \u20683 years on the road!\u2069");
  });

  it("is also that of an address that leads nowhere", async () => {
    const answer = async (language: string) => { const { status, html, vary } = await get("/nothing", language); return [status, html, vary]; };
    assert.deepEqual(await answer("en"), [404, "Not Found", "Accept-Language"]);
    assert.deepEqual(await answer("vi"), [404, "Không tìm thấy trang này", "Accept-Language"]);
    assert.deepEqual(await answer("ar"), [404, "هذه الصفحة غير موجودة", "Accept-Language"]);
  });
});

it("every language of the app has every text of these pages, with the same values and all its plural forms", () => {
  const values = (entry: string | Record<string, string>) => [...new Set((typeof entry === "string" ? entry : Object.values(entry).join(" ")).match(/\{\w+\}/g) ?? [])].sort();
  assert.deepEqual(Object.keys(WORDS).sort(), [...APP_LOCALES].sort());
  for (const locale of APP_LOCALES) {
    assert.deepEqual(Object.keys(WORDS[locale]!), Object.keys(WORDS.en!));
    for (const [key, entry] of Object.entries(WORDS[locale]!)) {
      assert.deepEqual(values(entry), values(WORDS.en![key]!), `${locale} ${key}`);
      if (typeof entry !== "string") assert.deepEqual(Object.keys(entry).sort(), [...pluralForms(locale)].sort(), `${locale} ${key}`);
    }
  }
});
