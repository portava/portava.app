/**
 * People read one name for the app: Rumazi (decided by the owner, 25 December 2026).
 *
 * The old name lives on in names nobody reads: files, types, environment variables,
 * headers, stored values, web addresses and the handle of the official account. So this
 * test reads the TEXTS of the app and the server (strings, templates, JSX text), never
 * comments or identifiers, and lists what may still say the old name, with the reason.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { validateUsername } from "../lib/usernameRules.js";
import { scanLinks } from "../domain/telegraph/policies/travelScamSignals.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SOURCES = ["travel-buddy-standalone/app", "travel-buddy-standalone/src", "travel-buddy-standalone/server", "artifacts/api-server/src"];

/** Files whose sentences no screen and no message shows; nearly all are notes for the people who build the app. */
const NOTES_FOR_BUILDERS = [
  "artifacts/api-server/src/lib/dataRights.ts",
  "artifacts/api-server/src/lib/d6Classifications.ts",
  "artifacts/api-server/src/lib/creatorTypes.ts",
  "artifacts/api-server/src/lib/creatorLedgerEntries.ts",
  "artifacts/api-server/src/lib/creatorTypeAttribution.ts",
  "artifacts/api-server/src/lib/locationPurposes.ts",
  // Written beside the same line of the database's own list of sources.
  "artifacts/api-server/src/lib/sourceRegistry.ts",
  // Not a note: it knows the former names, to find the texts that were stored with them.
  "artifacts/api-server/src/i18n/formerName.ts",
];

/** Technical words that contain the old name. */
const TECHNICAL = [
  /^PORTAVA$/, // the value of a menu section and of a tab; the screen writes the new name
  /^X-Portava-[A-Za-z-]+$/, // headers
  /^Portava\/\d/, // how the server names itself to a map service
  /^Portava Dark$/, // the inner name of a map style
  /^,? ?Portava Preview(?: (?:Arabic|Korean|Chinese|Japanese|Thai))?(?:, Portava Preview(?: (?:Arabic|Korean|Chinese|Japanese|Thai))?)*,?$/, // the fonts of the drawn preview pictures
];

const isTest = (file: string) => /(__tests__|__mocks__|\.test\.|\/test\/|\/scripts\/|\/migrations\/)/.test(file);

function textsOf(file: string): { line: number; text: string }[] {
  const source = readFileSync(resolve(ROOT, file), "utf8");
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : file.endsWith(".js") ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const out: { line: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)
    ) out.push({ line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, text: node.text });
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return out;
}

const OLD_NAME = /\b(?:Portava|PORTAVA)\b|\b(?:Travel Buddy|TRAVEL BUDDY)\b|\btravel-buddy\.app\b/;

describe("the name of the app", () => {
  it("is never the old one in a text people read", () => {
    const files = execFileSync("git", ["grep", "-l", "-E", "Portava|PORTAVA|Travel Buddy|TRAVEL BUDDY|travel-buddy\\.app", "--", ...SOURCES], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 })
      .split("\n").filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !isTest(`/${f}`) && !NOTES_FOR_BUILDERS.includes(f));
    assert.ok(files.length > 100, `only ${files.length} files read: the search itself is broken`);
    const found = files.flatMap((f) => textsOf(f)
      .filter(({ text }) => OLD_NAME.test(text) && !TECHNICAL.some((t) => t.test(text.trim())))
      .map(({ line, text }) => `${f}:${line} ${text.trim().replace(/\s+/g, " ").slice(0, 100)}`));
    assert.deepEqual(found, []);
  });

  it("is the new one in the app's settings, its permission questions and its web pages", () => {
    const settings = JSON.parse(readFileSync(resolve(ROOT, "travel-buddy-standalone/app.json"), "utf8")).expo;
    assert.equal(settings.name, "Rumazi");
    for (const [key, question] of Object.entries(settings.ios.infoPlist)) {
      if (typeof question === "string") assert.doesNotMatch(question, OLD_NAME, key);
    }
    // The same questions in other languages, as soon as the settings name their files.
    for (const file of Object.values<string>(settings.locales ?? {})) {
      assert.doesNotMatch(readFileSync(resolve(ROOT, "travel-buddy-standalone", file), "utf8"), OLD_NAME, file);
    }
    for (const page of ["landing-page.html", "privacy-policy.html"]) {
      const html = readFileSync(resolve(ROOT, "travel-buddy-standalone/server/templates", page), "utf8");
      assert.doesNotMatch(html, OLD_NAME, page);
      // The landing page takes its words, in every language, from words.js.
      const words = page === "landing-page.html" ? readFileSync(resolve(ROOT, "travel-buddy-standalone/server/words.js"), "utf8") : html;
      assert.match(words, /Rumazi/, page);
    }
  });

  it("does not touch what must stay for installed apps and old links", () => {
    const settings = JSON.parse(readFileSync(resolve(ROOT, "travel-buddy-standalone/app.json"), "utf8")).expo;
    assert.equal(settings.ios.bundleIdentifier, "com.passporttravelbuddy.app");
    assert.equal(settings.android.package, "com.passporttravelbuddy.app");
    assert.equal(settings.slug, "travel-buddy");
    assert.equal(settings.scheme, "travelbuddy");
  });

  it("cannot be taken as a username", () => {
    for (const name of ["rumazi", "rumazi_official", "portava", "portava_official"]) assert.equal(validateUsername(name).valid, false, name);
    assert.equal(validateUsername("rumazi_fan").valid, true);
  });

  it("is protected in links: the own address is fine, an imitation is reported", () => {
    const findings = (link: string) => scanLinks(`look ${link}`)[0]?.findings ?? [];
    for (const own of ["https://rumazi.com/trip", "https://www.rumazi.com/"]) assert.deepEqual(findings(own), [], own);
    for (const fake of ["https://rumazl.com/login", "https://rumazi.com.secure-login.example/", "https://portava.app.secure-login.example/"]) {
      assert.ok(findings(fake).includes("LOOKALIKE_OFFICIAL_HOST"), fake);
    }
    assert.ok(!findings("https://example.com/rumazi").includes("LOOKALIKE_OFFICIAL_HOST"));
  });
});
