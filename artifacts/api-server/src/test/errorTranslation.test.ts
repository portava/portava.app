/**
 * Refusals and failures in the person's language: what arrives over HTTP, the tables behind it, and the check that
 * keeps them complete (check:error-translations).
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import { ar } from "../i18n/errors/ar/index.js"; import { ko } from "../i18n/errors/ko/index.js"; import { words as koreanWords } from "../i18n/errors/ko/words.js"; import { zh } from "../i18n/errors/zh/index.js"; import { words as chineseWords } from "../i18n/errors/zh/words.js"; import { es } from "../i18n/errors/es/index.js"; import { words as spanishWords } from "../i18n/errors/es/words.js"; import { pt } from "../i18n/errors/pt/index.js"; import { words as portugueseWords } from "../i18n/errors/pt/words.js"; import { fr } from "../i18n/errors/fr/index.js"; import { words as frenchWords } from "../i18n/errors/fr/words.js"; import { ja } from "../i18n/errors/ja/index.js"; import { words as japaneseWords } from "../i18n/errors/ja/words.js"; import { th } from "../i18n/errors/th/index.js"; import { words as thaiWords } from "../i18n/errors/th/words.js";
import { translateFailureAnswers } from "../i18n/errors/failureAnswers.js";
import { compile, listOf, NUMBERS, REFUSAL, translateFailure, translateWith, type Sentences } from "../i18n/errors/translate.js"; import { words as vietnameseWords } from "../i18n/errors/vi/words.js"; import { words as arabicWords } from "../i18n/errors/ar/words.js";
import { vi } from "../i18n/errors/vi/index.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js"; import { tr } from "../i18n/index.js";
import { sendError } from "../lib/http.js";
import { publicRateLimit } from "../lib/publicRateLimit.js";
import { judge } from "../scripts/checkErrorTranslations.js";
import { extractFailureSentences, type FailureSentence } from "../scripts/lib/failureSentences.js";

interface Ask { method?: string; language?: string; body?: unknown; headers?: Record<string, string> }
interface Answer { status: number; headers: Record<string, string>; text: string }
const open: http.Server[] = [];

/** A plain request: fetch would add a language of its own. */
function client(app: http.RequestListener) {
  const server = http.createServer(app).listen(0, "127.0.0.1");
  const listening = once(server, "listening");
  open.push(server);
  return async ({ method, language, body, headers = {} }: Ask, url = "/answer") => (await listening, new Promise<Answer>((resolve, reject) => {
    const sent = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const request = http.request({
      host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: url, method: method ?? (sent === undefined ? "GET" : "POST"), agent: false,
      headers: { ...(sent === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(sent) }), ...(language === undefined ? {} : { "accept-language": language }), ...headers },
    }, (response) => {
      const parts: Buffer[] = [];
      response.on("data", (part: Buffer) => parts.push(part));
      response.on("end", () => {
        const { date: _date, ...rest } = response.headers;
        resolve({ status: response.statusCode!, headers: rest as Record<string, string>, text: Buffer.concat(parts).toString("utf8") });
      });
    });
    request.on("error", reject);
    request.end(sent);
  }));
}

/** A small server that refuses in the ways the real one does. `/answer` sends what it is told to. */
function server(withTranslation: boolean) {
  const app = express();
  if (withTranslation) app.use(translateFailureAnswers);
  app.set("trust proxy", 1);
  app.use("/limited", publicRateLimit({ readPerMin: 1, writePerMin: 1, bearerPerMin: 1, enforce: true }), (_req, res) => { res.json({ ok: true }); });
  app.use(express.json({ limit: "4kb" }));
  app.post("/answer", (req, res) => { res.status(req.body.status).json(req.body.answer); });
  app.get("/refused", (_req, res) => sendError(res, "not_found", "Trip not found", { reason: "TRIP_NOT_FOUND" }));
  app.get("/thrown", async () => { throw Object.assign(new Error("Could not read the trip. Please try again."), { status: 409, code: "conflict" }); });
  app.get("/stream", (_req, res) => {
    res.status(404).set("Content-Type", "text/event-stream");
    res.write('data: {"error":"not_found","message":"Trip not found"}\n\n');
    res.end();
  });
  app.get("/under-way", (_req, res) => {
    res.status(500).write("half ");
    try { res.json({ error: "not_found", message: "Trip not found" }); } catch (err) { res.end((err as NodeJS.ErrnoException).code); }
  });
  app.use(globalErrorHandler);
  return client(app);
}

const plain = server(false);
const translated = server(true);
after(() => { for (const one of open) { one.closeAllConnections(); one.close(); } });

const NOT_FOUND = { error: "not_found", message: "Trip not found" };
const say = (status: number, answer: unknown, language?: string) => translated({ language, body: { status, answer } });
const body = async (answer: Promise<Answer>) => JSON.parse((await answer).text);

describe("a refusal over HTTP", () => {
  it("is the same to the byte, headers too, for an app in English, an app that says nothing and the list a phone or browser sends by itself", async () => {
    const questions: [Ask, string][] = [
      [{ body: { status: 404, answer: { ...NOT_FOUND, issues: [{ path: "name", message: "Required" }] } } }, "/answer"],
      [{}, "/refused"], [{}, "/thrown"], [{ body: "{" }, "/answer"], [{ body: { fill: "x".repeat(5_000) } }, "/answer"], [{}, "/nothing-here"],
    ];
    for (const [ask, url] of questions) {
      const expected = await plain(ask, url);
      for (const language of [undefined, "en", "en-GB", "de", "*", "vi-VN,vi;q=0.9,en;q=0.8", "vi-VN,vi", "ar;q=1"]) {
        assert.deepEqual(await translated({ ...ask, language }, url), expected, `${url} for ${language}`);
      }
    }
  });

  it("is read in the app's language in every field a route puts a sentence in, and nothing else changes", async () => {
    const answers: [number, object, object, object][] = [
      [404, { ...NOT_FOUND, reason: "TRIP_NOT_FOUND", retryable: true }, { message: "Không tìm thấy chuyến đi" }, { message: "لم يُعثر على الرحلة" }],
      [409, { ok: false, error: "conflict", detail: "The trip changed since you last read it", currentVersion: 7 },
        { detail: "Chuyến đi đã thay đổi kể từ lần cuối bạn xem" }, { detail: "تغيّرت الرحلة منذ آخر مرة اطّلعت عليها" }],
      [400, { error: "A valid email address is required." }, { error: "Cần có địa chỉ email hợp lệ." }, { error: "يلزم إدخال عنوان بريد إلكتروني صالح." }],
      [200, { ok: false, message: "Trip not found." }, { message: "Không tìm thấy chuyến đi." }, { message: "لم يُعثر على الرحلة." }],
    ];
    for (const [status, answer, inVietnamese, inArabic] of answers) {
      for (const [language, change] of [["vi", inVietnamese], ["vi-VN", inVietnamese], ["ar", inArabic]] as const) {
        const got = await say(status, answer, language);
        assert.deepEqual([got.status, JSON.parse(got.text), got.headers.vary], [status, { ...answer, ...change }, "Accept-Language"]);
      }
    }
  });

  it("keeps what people wrote, sentences nobody translated, and everything in an answer that did not fail", async () => {
    const same: [number, unknown][] = [
      [200, { ok: true, message: "Trip not found", detail: "Trip not found", error: "Trip not found" }],
      [200, NOT_FOUND], [201, ["Trip not found"]], [200, "Trip not found"], [404, null], [404, ["Trip not found"]],
      [404, { error: "not_found", message: "A sentence nobody has translated" }],
      [404, { error: "not_found", message: "Trip not found. A sentence nobody has translated." }],
      [409, { error: "conflict", latest: NOT_FOUND, comments: [NOT_FOUND], title: "Trip not found", issues: "Trip not found" }],
      [400, { error: { message: "Trip not found" }, message: { text: "Trip not found" }, issues: [null, "Trip not found", { path: "name", message: "Required" }] }],
    ];
    for (const [status, answer] of same) {
      assert.deepEqual(await say(status, answer, "vi"), await plain({ body: { status, answer } }), JSON.stringify(answer));
    }
    const mixed = { ...NOT_FOUND, latest: NOT_FOUND, comments: [NOT_FOUND], title: "Trip not found" };
    assert.deepEqual(await body(say(409, mixed, "vi")), { ...mixed, message: "Không tìm thấy chuyến đi" });
  });

  it("covers what refuses before and behind the routes, and leaves streams and answers under way alone", async () => {
    const ask = (url: string, more: Ask = {}) => translated({ language: "vi", ...more }, url);
    assert.deepEqual(await body(ask("/refused")), { ...NOT_FOUND, message: "Không tìm thấy chuyến đi", reason: "TRIP_NOT_FOUND" });
    assert.deepEqual(await body(ask("/thrown")), { error: "conflict", message: "Không thể đọc chuyến đi. Vui lòng thử lại." });
    const tooLarge = await ask("/answer", { body: { fill: "x".repeat(5_000) } });
    assert.deepEqual([tooLarge.status, JSON.parse(tooLarge.text).message], [413, "Nội dung gửi lên quá lớn"]);
    const somebody = { headers: { "x-forwarded-for": "8.8.8.8" } };
    assert.equal((await ask("/limited", somebody)).status, 200);
    const limited = await ask("/limited", somebody);
    assert.deepEqual([limited.status, JSON.parse(limited.text).message], [429, "Quá nhiều yêu cầu. Vui lòng thử lại sau."]);
    for (const url of ["/stream", "/under-way"]) assert.deepEqual(await ask(url), await plain({}, url), url);
  });

  it("arrives in English, whole, when its translation fails", async (t) => {
    const endsWith = String.prototype.endsWith;
    t.mock.method(String.prototype, "endsWith", function (this: string, end: string, at?: number) {
      if (String(this) === NOT_FOUND.message) throw new Error("a fault in the tables");
      return endsWith.call(this, end, at);
    });
    assert.deepEqual(await translated({ language: "vi" }, "/refused"), await plain({}, "/refused"));
    assert.throws(() => translateFailure("vi", NOT_FOUND.message), /a fault in the tables/);
  });

  it("is mounted in the server's own app, in front of its body parser and its routes", async () => {
    const real = client((await import("../app.js")).default);
    const cases: [Ask, string, number, string][] = [
      [{ body: { email: "nobody" } }, "/api/auth/lookup-username", 400, "error"],
      [{ body: { email: "nobody" } }, "/api/auth/signup", 400, "message"],
      [{ body: { fill: "x".repeat(300_000) } }, "/api/auth/signup", 413, "message"],
      [{}, "/api/me/profile", 401, "message"],
    ];
    for (const [ask, url, status, field] of cases) {
      const [english, vietnamese] = [await real(ask, url), await real({ ...ask, language: "vi" }, url)];
      assert.deepEqual([english.status, vietnamese.status], [status, status], url);
      const sentence = JSON.parse(english.text)[field];
      assert.deepEqual(JSON.parse(vietnamese.text), { ...JSON.parse(english.text), [field]: translateFailure("vi", sentence) }, url);
      assert.notEqual(vietnamese.text, english.text, url);
      assert.match(vietnamese.headers.vary!, /Accept-Language/);
      assert.equal((await real({ ...ask, language: "vi-VN,vi;q=0.9" }, url)).text, english.text, url);
    }
  });
});

describe("the tables", () => {
  const namesIn = (key: string) => [...key.matchAll(/\{(\w+)\}/g)].map((found) => found[1]!);

  it("answer every sentence with its own entry and its own values", () => {
    const keys = Object.keys(vi);
    // Each translation is replaced by the number of its entry and the values, so a wrong entry shows.
    const lists = Object.fromEntries(Object.entries(vietnameseWords).map(([name, list]) => [name, Object.fromEntries(Object.keys(list).map((word) => [word, word]))]));
    const numbered = compile(Object.fromEntries(keys.map((key, i) => [key, [`#${i}`, ...namesIn(key).map((name) => `{${name}}`)].join("|")])), lists);
    const refusal = keys.findIndex((key) => key.includes(" ") && !key.includes("{"));
    // What can stand under each name: a number, a word of its list, another refusal, or anything.
    const sample = (name: string, word: number) => (NUMBERS.has(name) ? "3" : name === REFUSAL ? keys[refusal]!.replace(/\.$/, "") : Object.keys(lists[listOf(name)] ?? {}).at(word)?.replace(/\{\w+\}/g, "Asia") ?? `Some ${name}`);
    const written = new Set(keys.map((key) => key.replace(/\.$/, "")));
    const wrong: string[] = [], allWritten: string[] = [];
    keys.forEach((key, i) => {
      const filled = (word: number) => key.replace(/\{(\w+)\}/g, (_, name: string) => sample(name, word));
      // A word for which the table has no sentence of its own ("... is already accepted" beside "... is already {status}").
      let word = 0; while (namesIn(key).length && written.has(filled(word).replace(/\.$/, ""))) word += 1;
      if (word > 0 && filled(word).includes("Some ")) { allWritten.push(key); return; } // each word has a sentence of its own; several at once take this one
      const value = (name: string) => (name === REFUSAL ? `#${refusal}` : sample(name, word));
      const got = translateWith(numbered, "en", filled(word));
      const expected = [`#${i}`, ...namesIn(key).map(value)].join("|") + (/[^.]\.$/.test(key) ? "." : "");
      if (got !== expected) wrong.push(`${key} → ${got}, not ${expected}`);
    });
    assert.deepEqual(wrong, []);
    assert.deepEqual(allWritten, ["This Memory is set to {memorySettings}, so it is not sent to the AI"]);
    assert.ok(keys.length > 2_000 && keys.filter((key) => namesIn(key).length).length > 100);
  });

  const hours = (place: string) => `${place} no longer has verified hours for the proposed time`;

  it("carry a value over as it is, also one that reads like a known sentence or a placeholder", () => {
    for (const place of ["Trip not found", "St. Louis", "{place} $& $1", "مقهى", "Quán Cô Ba"]) {
      assert.equal(translateFailure("vi", hours(place)), `${place} không còn giờ mở cửa đã xác minh cho thời gian được đề xuất`);
      assert.equal(translateFailure("ar", hours(place)), `لم تعد لدى \u2068${place}\u2069 ساعات عمل موثّقة للوقت المقترح`);
    }
    // A value never runs on into the next sentence, which would stay English inside the translation.
    assert.equal(translateFailure("vi", `${hours("Osteria Uno")}. Nobody translated this`), null);
  });

  it("use the form the number asks for, several sentences one by one, and the name of the field in front", () => {
    const wait = (days: number) => translateFailure("ar", `Username can only be changed once every 30 days. ${days} day${days === 1 ? "" : "s"} remaining.`);
    assert.deepEqual([1, 2, 5, 12].map((days) => wait(days)!.split(". ")[1]), ["يتبقى يوم واحد.", "يتبقى يومان.", "يتبقى 5 أيام.", "يتبقى 12 يومًا."]);
    assert.equal(translateFailure("vi", "title: Required"), "title: Bắt buộc");
    assert.equal(translateFailure("vi", "Trip not found; Required"), "Không tìm thấy chuyến đi; Bắt buộc");
  });

  it("have the punctuation of each language between and behind the sentences, and none that the English lacks", () => {
    const refused = "Cannot start a booking in status 'disputed'. Please try again.";
    assert.equal(translateFailure("zh", refused), "无法开始状态为“存在争议”的预约。请重试。");
    assert.equal(translateFailure("ko", refused), "‘분쟁 중’ 상태인 예약은 시작할 수 없어요. 다시 시도해 주세요.");
    assert.deepEqual(["Trip not found", "title: Required", "Trip not found; Required."].map((text) => translateFailure("zh", text)), ["找不到该旅行", "title：必填", "找不到该旅行；必填。"]);
    assert.deepEqual(["Trip not found", "title: Required", "Trip not found; Required."].map((text) => translateFailure("ko", text)), ["여행을 찾을 수 없어요", "title: 필수 항목이에요", "여행을 찾을 수 없어요; 필수 항목이에요."]);
    // A place in Chinese letters closes up, one in Latin letters does not.
    assert.deepEqual(["会安", "Hội An"].map((place) => /^(?:会安|Hội An)(?= ?\p{Script=Han}) ?/u.exec(translateFailure("zh", hours(place))!)?.[0]), ["会安", "Hội An "]);
  });

  it("end and join the sentences of Spanish, French, Japanese and Thai as these write them", () => {
    const table = (gone: string, closed: string, again: string, needed: string) => compile({ "Trip not found": gone, "This place closes at {time}": closed, "Please try again": again, Required: needed });
    const said = (locale: "es" | "fr" | "ja" | "th", own: ReturnType<typeof table>) =>
      ["Trip not found. Please try again.", "Trip not found", "This place closes at 18:00. Please try again.", "title: Required", "Trip not found; Required."].map((text) => translateWith(own, locale, text));
    assert.deepEqual(said("es", table("No se encontró el viaje", "Este lugar cierra a las {time}.", "Inténtalo de nuevo.", "Obligatorio")),
      ["No se encontró el viaje. Inténtalo de nuevo.", "No se encontró el viaje", "Este lugar cierra a las 18:00. Inténtalo de nuevo.", "title: Obligatorio", "No se encontró el viaje; Obligatorio."]);
    assert.deepEqual(said("fr", table("Voyage introuvable", "Ce lieu ferme à {time}", "Veuillez réessayer", "Obligatoire")),
      ["Voyage introuvable. Veuillez réessayer.", "Voyage introuvable", "Ce lieu ferme à 18:00. Veuillez réessayer.", "title\u00a0: Obligatoire", "Voyage introuvable\u00a0; Obligatoire."]);
    assert.deepEqual(said("ja", table("旅行が見つかりません", "この場所は{time}に閉まります。", "もう一度お試しください。", "必須です")),
      ["旅行が見つかりません。もう一度お試しください。", "旅行が見つかりません", "この場所は18:00に閉まります。もう一度お試しください。", "title：必須です", "旅行が見つかりません；必須です。"]);
    // The point at the end belongs to the word น. (o'clock), Thai has no full stop.
    assert.deepEqual(said("th", table("ไม่พบทริป", "สถานที่นี้ปิดเวลา {time} น.", "โปรดลองอีกครั้ง", "จำเป็น")),
      ["ไม่พบทริป โปรดลองอีกครั้ง", "ไม่พบทริป", "สถานที่นี้ปิดเวลา 18:00 น. โปรดลองอีกครั้ง", "title: จำเป็น", "ไม่พบทริป; จำเป็น"]);
  });

  // "las etapas", "o título" and "un Cercle" come with their article, because it depends on the word.
  it("have no second article in front of a word that brings its own", () => {
    const withArticle = /\{(?:tripPart|eventAudience|zones|flightTime)\}/;
    const article = /(?<!\p{L})(?:el|la|los|las|un|una|su|sus|del|al|o|a|os|as|do|da|dos|das|no|na|um|uma|seu|sua|ao|le|les|une|du|des|au|aux|son|sa|ses|leurs?) (?=\{)/iu;
    for (const table of [es, pt, fr]) {
      const said = Object.entries(table).filter(([key]) => withArticle.test(key)).map(([, entry]) => entry as string);
      assert.ok(said.length >= 5);
      assert.deepEqual(said.filter((text) => article.test(text.slice(0, text.search(withArticle) + 1))), []);
    }
  });

  it("call the settings of a memory what the other texts of the server call them", () => {
    const named = { "“Do not bring this up again”": "memoryText.control_DO_NOT_RESURFACE", "“Don't include in recaps”": "memoryText.control_DO_NOT_INCLUDE_IN_RECAPS", "“Keep private forever”": "memoryText.control_KEEP_PRIVATE_FOREVER", "“Don't use for personalization”": "memoryText.control_RETAIN_BUT_DO_NOT_PERSONALIZE" } as const;
    const lists = { vi: vietnameseWords, ar: arabicWords, ko: koreanWords, zh: chineseWords, es: spanishWords, pt: portugueseWords, fr: frenchWords, ja: japaneseWords, th: thaiWords };
    for (const [locale, words] of Object.entries(lists) as [keyof typeof lists, typeof vietnameseWords][]) {
      assert.deepEqual(words.memorySettings, Object.fromEntries(Object.entries(named).map(([english, key]) => [english, tr(locale, key)])), locale);
    }
  });

  it("have no Korean particle behind a value that depends on its last sound, and no words of ours in English", () => {
    const forms = (table: Sentences) => Object.entries(table).flatMap(([key, entry]) => (typeof entry === "string" ? [entry] : Object.values(entry)).map((text) => [key, text] as const));
    assert.deepEqual(forms(ko).filter(([, text]) => /\}[’”]?(?:은|는|이|가|을|를|와|과|로|으로|이에요|예요)(?!\p{L})/u.test(text)).map(([, text]) => text), []);
    for (const [lists, letters] of [[koreanWords, /\p{Script=Hangul}/u], [chineseWords, /\p{Script=Han}/u], [japaneseWords, /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u], [thaiWords, /\p{Script=Thai}/u]] as const) {
      assert.deepEqual(Object.values(lists).flatMap((list) => forms(list)).filter(([, word]) => !letters.test(word) || /[A-Za-z]{3}/.test(word.replace(/\{\w+\}/g, ""))), []);
    }
  });

  it("answer long and awkward texts at once", () => {
    const table = Object.keys(vi);
    const near = table.filter((key) => key.includes("{")).slice(0, 12).map((key) => `${key.replace(/\{\w+\}/g, "a b c")}!`).join(" ").slice(0, 1_500);
    const texts = [near, "a ".repeat(750), "Only the ".repeat(166), ". ".repeat(700), `${"Trip not found. ".repeat(11)}No`, "x: ".repeat(400), "Trip not found. ".repeat(100_000)];
    const started = performance.now();
    for (let i = 0; i < 20; i += 1) for (const text of texts) assert.equal(translateFailure("vi", text), null);
    assert.ok(performance.now() - started < 5_000, "140 look-ups took more than five seconds");
  });
});

describe("check:error-translations", () => {
  /** A server in miniature: one sentence for each way a sentence reaches an answer, and some that are not for people. */
  const FILES: Record<string, string> = {
    "lib/http.ts": `export function sendError(res: any, code: string, message?: string, opts?: { exposeDetail?: boolean }) { res.status(400).json({ error: code, message }); }`,
    "lib/z.ts": `export const z: any = {};`,
    "services/capacity.ts": `
      export class TooLate extends Error { status = 409; constructor(day: string) { super(\`The door closed on \${day}\`); } }
      const FULL: Record<string, string> = Object.freeze({ trip: "This trip has no seat left", event: "This event has no seat left" });
      export function seat(kind: string): { ok: true } | { ok: false; why: string } { return kind ? { ok: true } : { ok: false, why: FULL[kind] ?? "Nothing here has a seat left" }; }
      export function audience(scope: string, refusal: () => { error: string; message: string }): { ok: true } | { ok: false; status: number; body: object } { const body = refusal(); return scope ? { ok: true } : { ok: false, status: 422, body }; }
      export const outcome = (httpStatus: number, body: object) => ({ httpStatus, body });
      export const joined = (late: boolean) => (late ? outcome(409, { message: "The guest list is closed" }) : outcome(late ? 202 : 200, { message: "You are on the guest list" }));
      export function onlyLogged() { console.log("A line for the log"); }`,
    "routes/trips.ts": `
      import { sendError } from "../lib/http.js"; import { refusalInLanguage } from "../i18n/errors/failureAnswers.js"; import { z } from "../lib/z.js"; import { audience, joined, seat, TooLate } from "../services/capacity.js";
      declare const router: any;
      function passOn(res: any, gate: { status: number; body: object }) { res.status(gate.status).json(gate.body); }
      const Name = z.object({ name: z.string().min(1, "Please give the trip a name") });
      router.post("/trips", (req: any, res: any) => {
        const shown = audience(req.body.scope, () => ({ error: "scope", message: "Friends of friends cannot be chosen yet" }));
        if (!shown.ok) { passOn(res, shown); return; }
        const free = seat(req.body.kind), guest = joined(req.body.late);
        if (req.body.guest) { res.status(guest.httpStatus).json(guest.body); return; }
        if (!free.ok) { sendError(res, "conflict", free.why); return; }
        if (req.late) throw new TooLate(req.day);
        if (req.old) { res.status(409).json({ ok: false, error: "conflict", detail: "The plan is older than the trip" }); return; }
        if (req.many) { sendError(res, "invalid_payload", \`Choose at most \${req.many} friends\`); return; }
        if (!req.body.tripId) { sendError(res, "invalid_payload", "tripId is required"); return; }
        sendError(res, "db_error", "A message of the database"); res.json({ message: "All went well here", why: refusalInLanguage(req, "Somebody else has this name") });
      });
      router.get("/admin/trips", (_req: any, res: any) => sendError(res, "forbidden", "Only the team may look here"));`,
  };
  const FOR_PEOPLE = [
    "Choose at most {} friends", "Friends of friends cannot be chosen yet", "Nothing here has a seat left", "Please give the trip a name", "Somebody else has this name", "The door closed on {}", "The plan is older than the trip",
    "The guest list is closed", "This event has no seat left", "This trip has no seat left",
  ].sort();
  let folder = "";
  let sentences: FailureSentence[] = [];
  before(() => {
    folder = mkdtempSync(path.join(tmpdir(), "error-translations-"));
    for (const [name, text] of Object.entries(FILES)) { mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); writeFileSync(path.join(folder, name), text); }
    ({ sentences } = extractFailureSentences(folder));
  });
  after(() => rmSync(folder, { recursive: true, force: true }));

  const entry = (text: string) => text.replace("{} friends", "{count} friends").replace("{}", "{until}");
  const tableOf = (texts: string[]): Sentences => Object.fromEntries(texts.map((text) => [entry(text), `xx ${entry(text)}`]));
  const verdict = (texts: string[], baseline: string[] = [], more: Record<string, Sentences> = {}) => judge(sentences, { vi: tableOf(texts), ar: tableOf(texts), ...more }, baseline).problems;

  it("asks for every sentence a person can read, wherever it was written, and only for those", () => {
    assert.deepEqual(verdict([]).map((problem) => /^no translation for "(.*)" \(/.exec(problem)?.[1] ?? problem).sort(), FOR_PEOPLE);
    assert.deepEqual(sentences.filter((s) => s.audience !== "person").map((s) => `${s.audience}: ${s.text}`).sort(), ["staff: Only the team may look here", "technical: tripId is required"]);
    assert.deepEqual(verdict(FOR_PEOPLE), []);
  });

  it("fails on one new sentence, and lets the baseline only shrink", () => {
    const [added, ...known] = FOR_PEOPLE as [string, ...string[]];
    assert.deepEqual(verdict(known), [`no translation for "${added}" (routes/trips.ts:14)`]);
    assert.deepEqual(verdict(known, [added]), []);
    assert.deepEqual(verdict(FOR_PEOPLE, [added]), [`"${added}" is translated now: take it out of the baseline`]);
    assert.deepEqual(verdict(FOR_PEOPLE, ["Nobody says this"]), ['the baseline lists "Nobody says this", which no route sends to people any more: take it out']);
  });

  it("fails on a translation that is for another sentence, for none, for one language only, or that drops a value", () => {
    const loose = FOR_PEOPLE.filter((text) => !text.endsWith("seat left"));
    assert.match(verdict([...loose, "{} has no seat left"].map((text) => text.replace("{} has", "{until} has"))).join("\n"), /"This trip has no seat left" .* is answered with the translation of "\{until\} has no seat left", taking "This trip" for a value/);
    assert.deepEqual(verdict([...FOR_PEOPLE, "The moon is full"]), ['"The moon is full" is translated, but no route sends it any more']);
    // A value that is a whole refusal of its own hides nothing: the sentences beside it still belong to a route.
    const beside = "{} The host was told. Ask again tomorrow.", known: Sentences = { "The host was told": "a", "Ask again tomorrow": "b" };
    assert.deepEqual(judge([{ text: beside, audience: "person", origins: ["routes/a.ts:1"] }], { vi: known, ar: known }, [beside]).problems, []);
    const { [entry(FOR_PEOPLE[2]!)]: _gone, ...fewer } = tableOf(FOR_PEOPLE);
    assert.deepEqual(verdict(FOR_PEOPLE, [], { ar: fewer }), ['"Nothing here has a seat left" is translated for vi but not for ar']);
    assert.deepEqual(verdict(FOR_PEOPLE, [], { ar: { ...tableOf(FOR_PEOPLE), "The door closed on {until}": "closed" } }), ['ar: "The door closed on {until}" loses {until}']);
  });
});

it("every language has the same sentences", () => { for (const other of [ar, ko, zh, es, pt, fr, ja, th]) assert.deepEqual(Object.keys(other).sort(), Object.keys(vi).sort()); });

describe("refusals that are written inside the database", () => {
  const body = (text: string) => `BEGIN;\nCREATE OR REPLACE FUNCTION public.note_save(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $fn$\nDECLARE v_why text;\nBEGIN\n${text}\nEND $fn$;\nCOMMIT;\n`;
  const answers = (detail: string) => `  RETURN jsonb_build_object('ok', false, 'reason', 'NOTE_MALFORMED', 'detail', ${detail}, 'contract_version', 1);`;
  /** A chain in miniature: a function that is replaced, then edited where it is installed; one that is skipped; one for the team. */
  const CHAIN: Record<string, string> = {
    "0001_notes.sql": body(answers("'a sentence that nobody installs any more'")),
    "0002_notes_again.sql": body([answers("'a note needs its text'"), answers("'the note is ' || p->>'state' || ' already'"), answers("format('key already used for %s', p->>'type')"), "  v_why := 'the owner''s note is too long';", answers("v_why"),
      answers("SQLERRM"), answers("'fallback_of'"), "  RAISE EXCEPTION 'a failure of the database';"].join("\n")),
    "0003_notes_patch.sql": `DO $mig$ DECLARE d text; BEGIN\n  SELECT pg_get_functiondef(p.oid) INTO d FROM pg_proc p WHERE p.proname = 'note_save';\n  d := replace(d, 'END', $more$\n${answers("'a note has one colour'")}\nEND$more$);\n  EXECUTE d;\nEND $mig$;\n`,
    "0004_skipped.sql": body(answers("'a file that is never applied'")),
    "0005_team.sql": body(answers("'the deciding admin is required'")).replace("note_save", "trail_review_decide"),
    "ORDER_OVERRIDES.json": JSON.stringify({ overrides: [{ skip: "0004_skipped.sql", superseded_by: ["0002_notes_again.sql"] }] }),
  };
  const folder = mkdtempSync(path.join(tmpdir(), "sql-sentences-"));
  for (const [name, text] of Object.entries(CHAIN)) writeFileSync(path.join(folder, name), text);
  after(() => rmSync(folder, { recursive: true, force: true }));

  it("are read from what is installed: the newest version of a function and what a later migration put into it", () => {
    assert.deepEqual(extractSqlSentences(folder).map(({ text, audience, origins }) => `${audience}: ${text} (${origins})`), [
      "person: a note needs its text (migrations/0002_notes_again.sql:5)", "person: the note is {} already (migrations/0002_notes_again.sql:6)", "person: key already used for {} (migrations/0002_notes_again.sql:7)",
      "person: the owner's note is too long (migrations/0002_notes_again.sql:8)", "person: a note has one colour (migrations/0003_notes_patch.sql:4)", "staff: the deciding admin is required (migrations/0005_team.sql:5)",
    ]);
  });

  it("stop the check when one is written in a way that is not understood, rather than losing the rest of it", () => {
    writeFileSync(path.join(folder, "0006_new_form.sql"), body(answers("'a note ' + p_kind + ' cannot be saved'")).replace("note_save", "note_drop"));
    assert.throws(() => extractSqlSentences(folder), /migrations\/0006_new_form\.sql:5: this detail cannot be read to its end: 'a note '/);
    rmSync(path.join(folder, "0006_new_form.sql"));
  });

  it("have a translation, each its own, and are given on in the detail of a refusal", () => {
    const ours = extractSqlSentences(fileURLToPath(new URL("../migrations", import.meta.url)));
    assert.ok(ours.length > 100, `only ${ours.length} found in the migrations`);
    const table = (language: Sentences) => Object.fromEntries(Object.entries(language).filter(([key]) => !(key in libraries)));
    assert.deepEqual(judge(ours, { vi: table(vi), ar: table(ar), ko: table(ko), zh: table(zh), es: table(es), pt: table(pt), fr: table(fr), ja: table(ja), th: table(th) }, [], {}, { vi: vietnameseWords, ar: arabicWords, ko: koreanWords, zh: chineseWords, es: spanishWords, pt: portugueseWords, fr: frenchWords, ja: japaneseWords, th: thaiWords }).problems.filter((problem) => !/is translated, but no route sends it any more$/.test(problem)), []);
    const refused = failureInLanguage("vi", 409, { ok: false, error: "conflict", reason: "TRIP_MEETING_INVALID_TRANSITION", detail: "the checkpoint is already cancelled" });
    assert.deepEqual(refused, { ok: false, error: "conflict", reason: "TRIP_MEETING_INVALID_TRANSITION", detail: "điểm hẹn này đã bị hủy từ trước" });
  });
});

import { fileURLToPath } from "node:url";
import { failureInLanguage } from "../i18n/errors/failureAnswers.js";
import { libraries } from "../i18n/errors/vi/libraries.js";
import { extractSqlSentences } from "../scripts/lib/sqlSentences.js";
