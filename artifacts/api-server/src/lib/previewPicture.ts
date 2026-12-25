/**
 * The pictures that chat apps show for a shared link, in the language of the page the link leads to.
 *
 * The page names its language in the picture's address (`?lang=vi`): a chat app fetches the picture by itself, sends no
 * language of its own, and may keep one copy for everybody. English addresses and English pictures are as they were.
 *
 * A server need not have a font with the letters of these languages, so ours come along (assets/preview-fonts). They are
 * used in a process of their own (previewPictureChild.ts): the library behind sharp keeps a list of fonts for each
 * thread, so in this process a thread that has drawn before would not see them and would draw empty boxes. When that
 * process fails or is too busy, the picture is the English one.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isRtlLocale, SOURCE_LOCALE, supportedLocale, type ServerLocale } from "../i18n/locale.js";
import { tr, type MessageKey, type MessageParams } from "../i18n/index.js";
import { logger } from "./logger.js";

export function pictureUrl(url: string, locale: ServerLocale): string {
  return locale === SOURCE_LOCALE ? url : `${url}${url.includes("?") ? "&" : "?"}lang=${locale}`;
}

export interface PictureLook {
  locale: ServerLocale;
  /** The font of a text that the English picture sets in `english`. */
  font(english: string): string;
  /** Where a text starts, or where a shape stands, that is at `x` in English: Arabic reads from the other side. */
  at(x: number): number;
  /** Attributes of a text that starts at a side. */
  start: string;
  /** Space between letters. Arabic letters are joined, and words of Korean, Chinese, Japanese and Thai are not torn apart. */
  gap(english: number): number;
  /** Not yet escaped. */
  say(key: MessageKey, params?: MessageParams): string;
}

const UNSPACED: ReadonlySet<ServerLocale> = new Set(["ko", "zh", "ja", "th"]); function lookOf(locale: ServerLocale, width: number): PictureLook {
  const rtl = isRtlLocale(locale);
  return {
    locale,
    font: (english) => (locale === SOURCE_LOCALE ? english : `Portava Preview, Portava Preview Arabic, ${locale === "ja" ? "Portava Preview Japanese, Portava Preview Chinese" : "Portava Preview Chinese, Portava Preview Japanese"}, Portava Preview Korean, Portava Preview Thai, ${english}`),
    at: (x) => (rtl ? width - x : x),
    start: rtl ? ' direction="rtl"' : "",
    gap: (english) => (rtl || UNSPACED.has(locale) ? 0 : english),
    say: (key, params) => tr(locale, key, params),
  };
}

/** The PNG of the SVG that `build` writes, `width` wide, for the `lang` of its address. */
export async function drawPicture(lang: unknown, width: number, build: (look: PictureLook) => string): Promise<Buffer> {
  const locale = supportedLocale(lang) ?? SOURCE_LOCALE;
  if (locale !== SOURCE_LOCALE) {
    try { return await drawApart(build(lookOf(locale, width))); } catch (err) {
      logger.warn({ err, locale }, "preview picture: could not be drawn in this language, drawing it in English");
    }
  }
  const sharp = (await import("sharp")).default;
  return sharp(Buffer.from(build(lookOf(SOURCE_LOCALE, width)))).png().toBuffer();
}

// Anybody can ask for these pictures, and each one costs a process: few at a time, and the same one only once.
const AT_ONCE = 2;
const WAITING = 8;
const KEPT = 8;
const TIMEOUT_MS = 10_000;
const kept = new Map<string, Promise<Buffer>>();
const queue: Array<() => void> = [];
let running = 0;

function drawApart(svg: string): Promise<Buffer> {
  const key = createHash("sha256").update(svg).digest("hex");
  const before = kept.get(key);
  if (before) return before;
  if (queue.length >= WAITING) return Promise.reject(new Error("too many pictures at once"));
  const picture = (async () => {
    if (running >= AT_ONCE) await new Promise<void>((go) => queue.push(go)); else running += 1;
    // The place is handed on, so that nobody who comes in between can take it.
    try { return await runChild(svg); } finally { const next = queue.shift(); if (next) next(); else running -= 1; }
  })();
  kept.set(key, picture);
  picture.catch(() => kept.delete(key));
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  return picture;
}

function runChild(svg: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const file = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./previewPictureChild.ts" : "./previewPictureChild.js", import.meta.url));
    const child = spawn(process.execPath, [...(file.endsWith(".ts") ? ["--import", "tsx/esm"] : []), file], {
      stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT_MS, killSignal: "SIGKILL",
      env: { NODE_ENV: "production", VIPS_CONCURRENCY: "1", UV_THREADPOOL_SIZE: "1" },
    });
    const parts: Buffer[] = [];
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    child.stdin.on("error", () => {}); // the child has ended; "close" says how
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(Buffer.concat(parts)) : reject(new Error(`the picture process ended with ${code}`))));
    child.stdin.end(svg);
  });
}

/** The letter that stands for a name. A Thai word can begin with a vowel that is no letter to stand alone: "เอก" gives "อ". */
export const initialOf = (locale: ServerLocale, word: string): string | undefined => (locale !== SOURCE_LOCALE && /^[\u0E40-\u0E44]./u.test(word) ? word[1] : word[0]);
