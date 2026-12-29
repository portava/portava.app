/**
 * docCitations.test.ts — the regression suite for the documentation-accuracy
 * check, and for the four specific defects that produced it.
 *
 * WHAT IS UNDER TEST
 * ==================
 * scripts/check-doc-citations.mjs, driven directly. Nothing here re-implements
 * the checker: every assertion calls the exported function the CLI calls, so a
 * test cannot pass against a copy of the logic that the shipped check does not
 * run.
 *
 * The last two suites are the ones that would have gone red on the defects:
 *
 *   "the real corpus"  — runs the actual checker over the actual COVERED set.
 *                        The stale `check-guard-coverage.mjs:205-213` citation
 *                        is now written anchored, so it fails HERE the next
 *                        time that registry entry moves.
 *
 *   "status vocabulary" — the ROADMAP's own rule allows four labels. A
 *                        comma-qualified label (`DONE, one requirement short`)
 *                        is not one of them, and it is the shape that decays:
 *                        the caveat travels only while someone keeps copying
 *                        it, the word DONE travels on its own.
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  COVERED,
  MIN_ANCHORED_CITATIONS,
  anchorHolds,
  evaluateCitations,
  expandLineSpec,
  extractCitations,
  resolveCitationPath,
  resolveCoveredFiles,
  SKIP_DIRS,
} from "../../scripts/check-doc-citations.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// src/test -> artifacts/api-server -> artifacts -> repo root
const REPO_ROOT = path.resolve(HERE, "..", "..", "..", "..");

// ---------------------------------------------------------------------------

describe("expandLineSpec", () => {
  it("returns every range a multi-part spec asserts, and the highest line", () => {
    assert.deepEqual(expandLineSpec("871,991,1004,1013"), {
      max: 1013,
      ranges: [
        [871, 871],
        [991, 991],
        [1004, 1004],
        [1013, 1013],
      ],
    });
  });

  it("normalises a reversed range instead of silently producing an empty one", () => {
    assert.deepEqual(expandLineSpec("216-208"), { max: 216, ranges: [[208, 216]] });
  });
});

// ---------------------------------------------------------------------------

describe("extractCitations", () => {
  it("reads a direct citation and its optional anchor", () => {
    const { citations } = extractCitations(
      "registered with a reason (`scripts/check-guard-coverage.mjs:208-216#reportDiscoveryDivergence`).",
    );
    assert.equal(citations.length, 1);
    assert.equal(citations[0]?.file, "scripts/check-guard-coverage.mjs");
    assert.equal(citations[0]?.spec, "208-216");
    assert.equal(citations[0]?.anchor, "reportDiscoveryDivergence");
    assert.equal(citations[0]?.inherited, false);
  });

  it("leaves anchor undefined — not empty string — on an un-anchored citation", () => {
    const { citations } = extractCitations("see `lib/discoveryShadow.ts:22-27` for the argument");
    assert.equal(citations.length, 1);
    assert.equal(citations[0]?.anchor, undefined);
  });

  it("lets a bare backticked path name the file a following `:NNN` continues", () => {
    // The shape that dominates docs/discovery/ROADMAP.md:
    //   `routes/discovery.ts`: Cache A is checked at `:1786`
    const { citations, orphans } = extractCitations(
      "`routes/discovery.ts`: Cache A is checked at `:1786` and returns first.",
    );
    assert.equal(orphans.length, 0);
    assert.equal(citations.length, 1);
    assert.equal(citations[0]?.file, "routes/discovery.ts");
    assert.equal(citations[0]?.spec, "1786");
    assert.equal(citations[0]?.inherited, true);
  });

  it("does NOT inherit across lines — a bare `:NNN` alone on its line is an orphan", () => {
    // THE FALSE-FAILURE REGRESSION. check-memory-citations.mjs carries
    // `lastFile` across lines, so in docs/discovery/phase-minus-1-repository-proof.md
    // the line "(`skipCache`, `:1222`, `:1262`)" — which means routes/discovery.ts,
    // 3200 lines — inherited lib/discoveryPersistentCache.ts (268 lines) from
    // eighteen lines earlier and reported two failures that were not failures.
    // Guessing a target and inventing one are the same mistake.
    const { citations, orphans } = extractCitations(
      ["cache writes are invalidated (`lib/discoveryPersistentCache.ts:173`).", "", "`sortBy=nearest` bypasses it (`skipCache`, `:1222`, `:1262`)."].join("\n"),
    );
    assert.equal(citations.length, 1, "only the direct citation is evaluable");
    assert.equal(citations[0]?.file, "lib/discoveryPersistentCache.ts");
    assert.deepEqual(
      orphans.map((o) => o.spec),
      ["1222", "1262"],
    );
  });

  it("ignores a colon-number inside a URL", () => {
    const { citations } = extractCitations("see https://example.test/docs/a.md:3 for context");
    assert.equal(citations.length, 0);
  });
});

// ---------------------------------------------------------------------------

describe("anchorHolds — the half a range check cannot do", () => {
  const file = ["zero", "one", "two", "three", "NEEDLE here", "five", "six"];

  it("is true when the needle is on the FIRST line of the cited range", () => {
    assert.equal(anchorHolds(file, [[5, 7]], "NEEDLE"), true);
  });

  it("is FALSE when the needle is inside the range but not on its first line", () => {
    // THE REASON THE RULE IS FIRST-LINE AND NOT CONTAINS-ANYWHERE, and this is
    // the assertion that would have gone red on DEFECT 2.
    //
    // `check-guard-coverage.mjs:205-213` named a nine-line registry entry. The
    // PR inserted three lines above it, moving it to 208-216 — and every token
    // of that entry is STILL somewhere inside the stale 205-213 window, so a
    // contains-anywhere anchor scores the stale citation as correct. Verified
    // against the real file by mutation: the three-line insert left a
    // contains-anywhere check green and the first-line check red.
    assert.equal(anchorHolds(file, [[3, 7]], "NEEDLE"), false);
    assert.equal(anchorHolds(file, [[5, 5]], "NEEDLE"), true);
  });

  it("is FALSE when the code moved out of the cited range entirely", () => {
    assert.equal(anchorHolds(file, [[1, 3]], "NEEDLE"), false);
  });

  it("requires the needle in EVERY part of a multi-part spec", () => {
    // DEFECT 3's shape: four call sites cited as one spec. Three surviving and
    // one moving must fail, or the citation is only three-quarters checked.
    const four = ["a", "hit", "b", "hit", "c", "hit", "d", "moved"];
    assert.equal(anchorHolds(four, [[2, 2], [4, 4], [6, 6]], "hit"), true);
    assert.equal(anchorHolds(four, [[2, 2], [4, 4], [8, 8]], "hit"), false);
  });

  it("is false rather than throwing when the range starts past the end of file", () => {
    assert.equal(anchorHolds(file, [[900, 910]], "NEEDLE"), false);
  });

  it("is false for an empty range list — an unparseable spec proves nothing", () => {
    assert.equal(anchorHolds(file, [], "NEEDLE"), false);
  });
});

// ---------------------------------------------------------------------------

describe("resolveCitationPath", () => {
  const index = new Map<string, string[]>([
    ["places.ts", ["artifacts/api-server/src/routes/places.ts", "travel-buddy-standalone/src/services/places.ts"]],
    ["migrations.md", ["docs/migrations.md"]],
  ]);

  it("narrows by path suffix when the citation carries directories", () => {
    assert.deepEqual(resolveCitationPath("routes/places.ts", index), [
      "artifacts/api-server/src/routes/places.ts",
    ]);
  });

  it("returns every candidate for a bare basename", () => {
    assert.equal(resolveCitationPath("places.ts", index).length, 2);
  });

  it("resolves a doc-relative `../` citation against the citing doc's directory", () => {
    // docs/discovery/ROADMAP.md cites `../migrations.md:327`; without this it
    // was reported as a file that does not exist in the repo.
    assert.deepEqual(resolveCitationPath("../migrations.md", index, "docs/discovery"), [
      "docs/migrations.md",
    ]);
    assert.deepEqual(resolveCitationPath("../migrations.md", index, "docs/architecture"), [
      "docs/migrations.md",
    ]);
  });
});

// ---------------------------------------------------------------------------

describe("evaluateCitations over a synthetic tree", () => {
  const tree: Record<string, string> = {
    "docs/x/GUIDE.md": [
      "range only: `src/thing.ts:3`",
      "anchored and true: `src/thing.ts:2#beta`",
      "anchored and STALE: `src/thing.ts:1#beta`",
      "past the end: `src/thing.ts:99`",
      "no such file: `src/ghost.ts:1`",
    ].join("\n"),
    "src/thing.ts": ["alpha", "beta", "gamma"].join("\n"),
  };
  const byBasename = new Map<string, string[]>([
    ["thing.ts", ["src/thing.ts"]],
    ["GUIDE.md", ["docs/x/GUIDE.md"]],
  ]);
  const readFile = (rel: string): string | null => tree[rel] ?? null;

  const res = evaluateCitations({ coveredFiles: ["docs/x/GUIDE.md"], readFile, byBasename });

  it("counts every citation it saw, and how many carried an anchor", () => {
    assert.equal(res.total, 5);
    assert.equal(res.anchored, 2);
  });

  it("reports the out-of-range and the missing file, and nothing else, as range failures", () => {
    assert.deepEqual(
      res.badRange.map((f) => f.cited).sort(),
      ["src/ghost.ts:1", "src/thing.ts:99"],
    );
  });

  it("reports exactly the anchored citation whose anchor is not at those lines", () => {
    assert.equal(res.badAnchor.length, 1);
    assert.equal(res.badAnchor[0]?.cited, "src/thing.ts:1#beta");
    assert.match(String(res.badAnchor[0]?.reason), /"beta" does not appear at src\/thing\.ts:1/);
  });

  it("does not count a citation whose file is missing as an anchor check", () => {
    // A missing file already failed the range check; charging it a second time
    // would double-count one defect.
    assert.equal(res.badAnchor.some((f) => f.cited.includes("ghost")), false);
  });
});

// ---------------------------------------------------------------------------

describe("Expo dynamic-route paths — `app/messages/[id].tsx`", () => {
  /**
   * WHY THE GRAMMAR HAS SQUARE BRACKETS IN IT.
   *
   * The client is an Expo Router app, so its route files are literally named
   * `[id].tsx`, `[slug].tsx`, `[handle].tsx`. The path segment class excluded
   * `[` and `]`, which made those citations INVISIBLE — and invisible is worse
   * than unchecked here, because the line-local inheritance rule then resolves a
   * following bare `:NNN` against whatever file WAS visible.
   *
   * Measured on the real corpus: census-telegraph.md:780 cites
   * `app/messages/[id].tsx:1247-1252` and `:1260-1266` side by side. The first
   * was not extracted at all; the second inherited `src/services/messaging.ts`
   * (767 lines) from earlier on the line and was reported as out of range. The
   * citation was right and the grammar was wrong — a false failure and a missed
   * one from a single omission. 62 lines across docs/architecture/ carry a
   * bracketed path.
   */
  it("extracts a bracketed route path as its own citation", () => {
    const { citations } = extractCitations("see `app/messages/[id].tsx:1247-1252`");
    assert.equal(citations.length, 1);
    assert.equal(citations[0]?.file, "app/messages/[id].tsx");
    assert.equal(citations[0]?.spec, "1247-1252");
  });

  it("a following bare :NNN inherits the BRACKETED file, not the one before it", () => {
    // This is the whole point. Without brackets in the grammar the second spec
    // silently belongs to messaging.ts.
    const { citations } = extractCitations(
      "`src/services/messaging.ts:238`, then `app/messages/[id].tsx:1247-1252` and `:1260-1266`",
    );
    assert.deepEqual(
      citations.map((c) => `${c.file}:${c.spec}`),
      ["src/services/messaging.ts:238", "app/messages/[id].tsx:1247-1252", "app/messages/[id].tsx:1260-1266"],
    );
  });

  it("resolves a bracketed path by its real basename", () => {
    const byBasename = new Map<string, string[]>([
      ["[id].tsx", ["travel-buddy-standalone/app/messages/[id].tsx"]],
    ]);
    assert.deepEqual(
      resolveCitationPath("app/messages/[id].tsx", byBasename),
      ["travel-buddy-standalone/app/messages/[id].tsx"],
    );
  });

  it("does not swallow a markdown link into the path", () => {
    // `[text](path.ts:12)` must not extract `[text](path.ts` — the closing
    // paren and the opening one are outside the segment class, so the path can
    // only be what follows `(`.
    const { citations } = extractCitations("[the runner](scripts/run.ts:12) does it");
    assert.deepEqual(citations.map((c) => c.file), ["scripts/run.ts"]);
  });
});

// ---------------------------------------------------------------------------

describe("an anchor that holds in TWO candidate files decides nothing", () => {
  /**
   * THE HOLE THIS CLOSES, AND WHY IT IS A RATCHET AT ZERO.
   *
   * `holding.length === 0` was the only anchor failure. "Holds for at least one
   * candidate" is the right rule when the other candidates are wrong — a 45-line
   * `app/messages/[id].tsx` beside a 2973-line one is decided by line count
   * before the anchor is ever consulted. It is the WRONG rule when two
   * candidates are BOTH long enough and the anchor sits in both, because then
   * the check is green and neither the checker nor a reader knows which file the
   * citation meant. Edit the file the author actually meant and the citation
   * stays green on the strength of the copy they did not mean: a stale citation
   * wearing a passing anchor, indistinguishable from a correct one.
   *
   * MEASURED BEFORE IT WAS WRITTEN, over the real corpus at 3eaf2436f: 648
   * ambiguous citations, of which 413 have two or more candidates long enough to
   * contain the cited line, of which 30 carry an anchor, of which 0 hold in more
   * than one file. So this forbids a shape that does not yet exist rather than
   * grandfathering one that does — the strongest kind of ratchet, and the reason
   * it could be added without repointing a single citation.
   *
   * The remedy is always available and always cheap: spell enough of the path to
   * name one file.
   */
  const tree: Record<string, string> = {
    "docs/x/GUIDE.md": [
      "both copies carry it: `services/discovery.ts:2#sharedLine`",
      "only the server copy carries it: `services/discovery.ts:3#serverOnly`",
    ].join("\n"),
    "artifacts/api-server/src/services/discovery.ts": ["a", "sharedLine here", "serverOnly here"].join("\n"),
    "travel-buddy-standalone/src/services/discovery.ts": ["a", "sharedLine here", "clientOnly here"].join("\n"),
  };
  const byBasename = new Map<string, string[]>([
    ["discovery.ts", [
      "artifacts/api-server/src/services/discovery.ts",
      "travel-buddy-standalone/src/services/discovery.ts",
    ]],
    ["GUIDE.md", ["docs/x/GUIDE.md"]],
  ]);
  const readFile = (rel: string): string | null => tree[rel] ?? null;
  const res = evaluateCitations({ coveredFiles: ["docs/x/GUIDE.md"], readFile, byBasename });

  it("refuses the citation whose anchor holds in both files", () => {
    assert.equal(res.undecidable.length, 1);
    assert.equal(res.undecidable[0]?.cited, "services/discovery.ts:2#sharedLine");
    assert.match(String(res.undecidable[0]?.reason), /holds at :2 in 2 different files/);
    assert.match(
      String(res.undecidable[0]?.detail),
      /artifacts\/api-server\/src\/services\/discovery\.ts AND travel-buddy-standalone\/src\/services\/discovery\.ts/,
    );
  });

  it("leaves alone the citation an anchor DOES decide", () => {
    // `serverOnly` is on line 3 of the server copy and nowhere in the client
    // copy, so the anchor picks one file. That is an ambiguous path made
    // unambiguous by its anchor, which is exactly what an anchor is for — and
    // charging it here would make the pass a false positive on 30 real
    // citations.
    assert.equal(
      res.undecidable.some((f) => f.cited.includes("#serverOnly")),
      false,
    );
  });

  it("does not double-charge: an undecidable anchor is not ALSO a bad anchor", () => {
    assert.equal(res.badAnchor.length, 0);
  });

  it("SEEN GOING RED: make the second anchor shared and the count rises to 2", () => {
    // A green run proves nothing until it has been seen go red. Mutate the
    // client copy so `serverOnly` appears there too, and the citation that
    // passed above must now be refused.
    const mutated: Record<string, string> = { ...tree,
      "travel-buddy-standalone/src/services/discovery.ts": ["a", "sharedLine here", "serverOnly here"].join("\n") };
    const red = evaluateCitations({
      coveredFiles: ["docs/x/GUIDE.md"],
      readFile: (rel: string): string | null => mutated[rel] ?? null,
      byBasename,
    });
    assert.equal(red.undecidable.length, 2);
  });

  it("SEEN GOING GREEN: spelling the path to name one file clears it", () => {
    // The documented remedy has to actually work, or the pass is a trap.
    const spelled: Record<string, string> = { ...tree,
      "docs/x/GUIDE.md": "`artifacts/api-server/src/services/discovery.ts:2#sharedLine`" };
    const green = evaluateCitations({
      coveredFiles: ["docs/x/GUIDE.md"],
      readFile: (rel: string): string | null => spelled[rel] ?? null,
      byBasename,
    });
    assert.equal(green.undecidable.length, 0);
    assert.equal(green.badAnchor.length, 0);
  });
});

// ---------------------------------------------------------------------------

describe("an anchored citation that goes OUT OF RANGE is still an anchored citation", () => {
  /**
   * THE DEFECT THIS PINS, AND HOW IT WAS FOUND.
   *
   * `anchored` used to be incremented AFTER the range checks, so a citation
   * whose file had shrunk past the cited line bailed out before ever being
   * counted. MIN_ANCHORED_CITATIONS sits AT the measured count by the
   * SHRINK-ONLY rule, so one moved file dropped the count below the floor and
   * the checker exited 2 with "restore the anchors, or lower the floor" — about
   * a citation whose anchor nobody had touched. The failure was real; the
   * diagnosis pointed at the wrong thing, and at an exit code that means "this
   * checker could not run honestly" rather than "your citation is stale".
   *
   * Found by mutation, not by reading: changing a live citation in
   * wall-certification.md from `WallDiversityService.ts:218#applyFeedDiversity`
   * to `:263` in a 254-line file produced exit 2 and that message. With the
   * count taken first, the same mutation now produces exit 1 and names the
   * range failure. The floor asks how many claims in the corpus are ANCHORED,
   * which is a property of the text; whether an anchor currently HOLDS is what
   * badAnchor is for.
   */
  const tree: Record<string, string> = {
    "docs/x/GUIDE.md": [
      "anchored and true: `src/thing.ts:2#beta`",
      "anchored, file has shrunk past it: `src/thing.ts:99#beta`",
      "anchored, file gone entirely: `src/ghost.ts:1#beta`",
      "not anchored, also past the end: `src/thing.ts:98`",
    ].join("\n"),
    "src/thing.ts": ["alpha", "beta", "gamma"].join("\n"),
  };
  const byBasename = new Map<string, string[]>([
    ["thing.ts", ["src/thing.ts"]],
    ["GUIDE.md", ["docs/x/GUIDE.md"]],
  ]);
  const readFile = (rel: string): string | null => tree[rel] ?? null;
  const res = evaluateCitations({ coveredFiles: ["docs/x/GUIDE.md"], readFile, byBasename });

  it("counts all three anchored citations, including the two that cannot resolve", () => {
    assert.equal(res.total, 4);
    assert.equal(res.anchored, 3);
  });

  it("reports both unresolvable citations as RANGE failures", () => {
    assert.deepEqual(
      res.badRange.map((f) => f.cited).sort(),
      ["src/ghost.ts:1#beta", "src/thing.ts:98", "src/thing.ts:99#beta"],
    );
  });

  it("charges neither of them a second time as a broken anchor", () => {
    // One defect, one finding. A citation pointing past the end of its file is
    // stale for one reason, and reporting it twice would inflate the count the
    // CLI prints and make the fix look bigger than it is.
    assert.deepEqual(res.badAnchor, []);
  });
});

// ---------------------------------------------------------------------------

describe("the real corpus — every covered citation resolves and every anchor holds", () => {
  const { files, missing } = resolveCoveredFiles(REPO_ROOT, COVERED);

  it("resolves every entry of the COVERED registry to a file on disk", () => {
    assert.deepEqual(missing, []);
    assert.ok(files.length > 0, "COVERED resolved to no files");
  });

  it("passes the real check", () => {
    const byBasename = new Map<string, string[]>();
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          // The script's own skip list, so the two walkers cannot disagree
          // about which tree a citation resolves against (see SKIP_DIRS).
          if (SKIP_DIRS.has(e.name)) continue;
          walk(full);
        } else if (e.isFile()) {
          const rel = path.relative(REPO_ROOT, full);
          const list = byBasename.get(e.name);
          if (list) list.push(rel);
          else byBasename.set(e.name, [rel]);
        }
      }
    };
    walk(REPO_ROOT);

    const readFile = (rel: string): string | null => {
      try {
        return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      } catch {
        return null;
      }
    };
    const res = evaluateCitations({ coveredFiles: files, readFile, byBasename });

    assert.ok(res.total > 0, "extracted 0 citations — the check would be vacuous");
    assert.deepEqual(
      res.badRange.map((f) => `${f.doc}:${f.line} ${f.cited} — ${String(f.reason)}`),
      [],
    );
    assert.deepEqual(
      res.badAnchor.map((f) => `${f.doc}:${f.line} ${f.cited} — ${String(f.reason)}`),
      [],
    );
    // A citation written in a shape NO pass can bind is not counted, not
    // checked and not reported, so an empty badRange/badAnchor says nothing
    // about it. Eight such citations sat in this corpus until 2026-09-16 and
    // four of them were stale. Asserting it HERE is what stops that recurring.
    assert.deepEqual(
      res.unbindable.map((f) => `${f.doc}:${f.line} ${f.cited} — ${String(f.reason)}`),
      [],
    );
    assert.ok(
      res.anchored >= MIN_ANCHORED_CITATIONS,
      `${res.anchored} anchored citations, floor ${MIN_ANCHORED_CITATIONS}`,
    );
  });
});

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

/**
 * A BARE `:NNN#anchor` WHOSE ANCHOR CONTAINS A QUOTE IS MATCHED BY NO PASS.
 *
 * The SPACE form was refused when it was found; the QUOTE form reaches the same
 * hole by a different route and was left open until 2026-09-16. ANCHOR excludes
 * `"` and `'` because it also reads UNBACKTICKED prose, where a quote ends the
 * anchor. So in `` `:12#a("b",` `` INHERITED_RE matches `a(`, stops at the
 * quote, and then demands a closing backtick that is several characters away.
 * FULL_ANCHOR_RE needs the path spelled out. The unbindable refusal wanted
 * whitespace and there is none. Result: not counted, not checked, not reported.
 *
 * Unlike the space form, this shape WAS in use when it was refused — eight
 * citations over fifteen occurrences across four censuses, FOUR of them stale.
 * These cases are written so that a future loosening of the refusal (say, back
 * to `\s` alone) fails here rather than silently un-checking those citations
 * again.
 */
describe("a bare `:NNN#anchor` with a QUOTE in the anchor is refused, not ignored", () => {
  const src = ['alpha', '.ilike("home_country", pat)', 'gamma'].join("\n");
  const byBasename = new Map<string, string[]>([
    ["thing.ts", ["src/thing.ts"]],
    ["GUIDE.md", ["docs/x/GUIDE.md"]],
  ]);
  const evalOne = (doc: string) =>
    evaluateCitations({
      coveredFiles: ["docs/x/GUIDE.md"],
      readFile: (rel: string): string | null =>
        rel === "docs/x/GUIDE.md" ? doc : rel === "src/thing.ts" ? src : null,
      byBasename,
    });

  it("refuses a DOUBLE-quoted anchor", () => {
    const res = evalOne('`src/thing.ts` reads at `:2#.ilike("home_country",`');
    assert.equal(res.unbindable.length, 1);
    assert.match(String(res.unbindable[0]?.cited), /home_country/);
  });

  it("refuses a SINGLE-quoted anchor", () => {
    const res = evalOne("`src/thing.ts` reads at `:2#x('my_cities',`");
    assert.equal(res.unbindable.length, 1);
  });

  it("still refuses the SPACE form the rule was originally written for", () => {
    const res = evalOne("`src/thing.ts` reads at `:2#count: rows.length`");
    assert.equal(res.unbindable.length, 1);
  });

  it("a quote-anchored citation is NOT silently counted as a passing citation", () => {
    // The whole point: before the fix this produced total=0 and zero findings,
    // which reads identically to a document with no citations in it.
    const res = evalOne('`src/thing.ts` reads at `:2#.ilike("home_country",`');
    assert.equal(res.badAnchor.length, 0);
    assert.equal(res.badRange.length, 0);
    assert.equal(res.unbindable.length, 1);
  });

  it("spelling the path is the fix, and then the anchor is actually CHECKED", () => {
    const ok = evalOne('`src/thing.ts:2#.ilike("home_country", pat)`');
    assert.equal(ok.unbindable.length, 0);
    assert.equal(ok.badAnchor.length, 0);
    assert.equal(ok.badRange.length, 0);

    // and a WRONG line now fails, which is the capability that was missing
    const stale = evalOne('`src/thing.ts:1#.ilike("home_country", pat)`');
    assert.equal(stale.unbindable.length, 0);
    assert.equal(stale.badAnchor.length, 1);
  });

  it("a FULL citation whose anchor holds a quote is fine and stays fine", () => {
    // Only the BARE inherited form was ever affected. `mapObjects.ts:105#"x",`
    // shapes bind through FULL_ANCHOR_RE and must not be caught by the refusal.
    const res = evalOne('`src/thing.ts:2#.ilike("home_country", pat)`');
    assert.equal(res.unbindable.length, 0);
    assert.equal(res.total, 1);
  });

});

// ---------------------------------------------------------------------------

describe("status vocabulary — the ROADMAP's own four labels", () => {
  const roadmap = fs.readFileSync(path.join(REPO_ROOT, "docs/discovery/ROADMAP.md"), "utf8");

  it("states the rule it is being held to", () => {
    // If the rule is ever reworded, this test must be re-derived from the new
    // wording rather than left asserting a rule the document no longer makes.
    assert.match(roadmap, /Use `DONE`, `IN PROGRESS`,\s*\n?> `BLOCKED — <reason>`, or `NOT STARTED`\./);
  });

  it("carries no comma-qualified status label", () => {
    // `**DONE, one requirement short**` was the shape. An em-dash elaboration
    // (`**DONE — measured, not estimated.**`) is fine: it expands a verdict it
    // does not retract. A comma-qualified label retracts part of the verdict
    // inside the label itself, so the caveat can be dropped by anyone who
    // copies just the word.
    const offenders: string[] = [];
    const bold = /\*\*([^*\n]{1,160})\*\*/g;
    let m: RegExpExecArray | null;
    while ((m = bold.exec(roadmap)) !== null) {
      const label = (m[1] ?? "").trim();
      if (/^(DONE|IN PROGRESS|NOT STARTED|BLOCKED)\s*,/.test(label)) offenders.push(label);
    }
    assert.deepEqual(offenders, []);
  });

  it("labels Phase C's C3 unit IN PROGRESS with its met-requirement count", () => {
    // The positive half: the relabel is asserted, not merely the absence of the
    // old string, so deleting the row would not make this suite green.
    assert.match(roadmap, /\*\*C3 IN PROGRESS\*\*/);
    assert.match(roadmap, /\*\*C3\*\* — the divergence report \| \*\*IN PROGRESS\*\* \(5 of 6 requirements\)/);
  });
});

// ---------------------------------------------------------------------------
// EXPO ROUTE GROUPS — appended 2026-09-27 (census-media §38.7). Appended rather
// than inserted so that no line above moves; ESM hoists the two imports below.
// ---------------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import os from "node:os";

/**
 * WHY THE GRAMMAR HAS ROUTE GROUPS IN IT.
 *
 * The client groups its Expo Router routes in parenthesised directories:
 * `app/(tabs)/ai.tsx`, `app/(auth)/onboarding.tsx`, `app/(rent-a-buddy)/…`.
 * The path segment class had no parenthesis, so until 2026-09-27 such a path
 * matched NOTHING — not counted, not checked, not reported — by this checker
 * or by check:citation-targets and check:citation-symbols, which import its
 * grammar. census-media §38.4 found it by moving three anchors into
 * `travel-buddy-standalone/app/(tabs)/ai.tsx` one line each and watching every
 * guard stay green. Measured when it was closed: 44 direct citations in 11
 * covered documents, plus 9 bare `:NNN` continuations on the same lines.
 *
 * Every case in the "is read", "CHECKED" and other-guards suites below was run
 * against the old grammar and failed there. The "NEVER" suite is the design
 * constraint: it fails on the obvious wrong fix (parentheses as segment
 * characters) instead, and its third case fails on the old grammar too.
 */
describe("Expo route groups — `app/(tabs)/ai.tsx` is read", () => {
  it("extracts an unanchored route-group citation", () => {
    const { citations } = extractCitations("the effect is at `app/(tabs)/ai.tsx:399` today");
    assert.deepEqual(citations.map((c) => `${c.file}:${c.spec}`), ["app/(tabs)/ai.tsx:399"]);
    assert.equal(citations[0]?.anchor, undefined);
  });

  it("extracts an anchored route-group citation, with its anchor", () => {
    const { citations } = extractCitations(
      "the guard is `travel-buddy-standalone/app/(tabs)/ai.tsx:112-118#if` and nothing else",
    );
    assert.equal(citations.length, 1);
    assert.equal(citations[0]?.file, "travel-buddy-standalone/app/(tabs)/ai.tsx");
    assert.equal(citations[0]?.spec, "112-118");
    assert.equal(citations[0]?.anchor, "if");
  });

  it("reads a dynamic `[id]` or catch-all segment inside a group", () => {
    const { citations } = extractCitations(
      "`app/(rent-a-buddy)/[id].tsx:7#bookingId` and `app/(tabs)/(home)/[...slug].tsx:3`",
    );
    assert.deepEqual(
      citations.map((c) => `${c.file}:${c.spec}${c.anchor ? "#" + c.anchor : ""}`),
      ["app/(rent-a-buddy)/[id].tsx:7#bookingId", "app/(tabs)/(home)/[...slug].tsx:3"],
    );
  });

  it("reads unbackticked prose the same way", () => {
    const { citations } = extractCitations("see app/(tabs)/ai.tsx:399 for the call");
    assert.deepEqual(citations.map((c) => `${c.file}:${c.spec}`), ["app/(tabs)/ai.tsx:399"]);
  });

  it("a following bare :NNN inherits the ROUTE-GROUP file, not the one before it", () => {
    // Without groups in the grammar the second spec silently belongs to a.ts —
    // the same false attribution the `[id].tsx` suite above was written for.
    const { citations } = extractCitations(
      "`src/services/a.ts:238`, then `app/(tabs)/ai.tsx:112` and `:118`",
    );
    assert.deepEqual(
      citations.map((c) => `${c.file}:${c.spec}`),
      ["src/services/a.ts:238", "app/(tabs)/ai.tsx:112", "app/(tabs)/ai.tsx:118"],
    );
  });

  it("a bare backticked route-group path names the file a following :NNN continues", () => {
    const { citations, orphans } = extractCitations("`app/(tabs)/ai.tsx`: the guard is at `:112`");
    assert.equal(orphans.length, 0);
    assert.deepEqual(citations.map((c) => `${c.file}:${c.spec}:${c.inherited}`), ["app/(tabs)/ai.tsx:112:true"]);
  });
});

describe("Expo route groups — a parenthesis is NEVER taken into an ordinary path", () => {
  // The design constraint. A group is a whole directory segment followed by
  // `/`, never a character of the segment class: with `(` and `)` added to SEG
  // (the obvious wrong fix) all three of these go red, as does the real corpus.
  it("leaves a prose parenthesis outside the path", () => {
    const { citations } = extractCitations("the fix (routes/x.ts:12) landed");
    assert.deepEqual(citations.map((c) => c.file), ["routes/x.ts"]);
  });

  it("reads a group inside a parenthesised aside, and leaves the aside's own parenthesis out", () => {
    const { citations } = extractCitations("the screen ((tabs)/ai.tsx:3) renders it");
    assert.deepEqual(citations.map((c) => c.file), ["(tabs)/ai.tsx"]);
  });

  it("still does not swallow a markdown link", () => {
    const { citations } = extractCitations("[the runner](scripts/run.ts:12) does it");
    assert.deepEqual(citations.map((c) => c.file), ["scripts/run.ts"]);
  });
});

describe("Expo route groups — citations are CHECKED, not only read", () => {
  const tree: Record<string, string> = {
    "docs/x/GUIDE.md": [
      "anchored and true: `travel-buddy-standalone/app/(tabs)/ai.tsx:2#send(prefill`",
      "anchored and STALE: `travel-buddy-standalone/app/(tabs)/ai.tsx:1#send(prefill`",
      "whole anchor STALE, first word true: `travel-buddy-standalone/app/(tabs)/ai.tsx:3#const b = 2`",
      "past the end: `app/(auth)/sign-in.tsx:99`",
      "short path, decided by its anchor against the root mock: `app/(tabs)/ai.tsx:2#send(prefill`",
    ].join("\n"),
    "travel-buddy-standalone/app/(tabs)/ai.tsx": ["useEffect(() => {", "send(prefillMessage);", "const b = 3;"].join("\n"),
    "app/(tabs)/ai.tsx": ["// a mock at the repo root", "export {};"].join("\n"),
    "travel-buddy-standalone/app/(auth)/sign-in.tsx": ["a", "b"].join("\n"),
  };
  const byBasename = new Map<string, string[]>([
    ["ai.tsx", ["travel-buddy-standalone/app/(tabs)/ai.tsx", "app/(tabs)/ai.tsx"]],
    ["sign-in.tsx", ["travel-buddy-standalone/app/(auth)/sign-in.tsx"]],
    ["GUIDE.md", ["docs/x/GUIDE.md"]],
  ]);
  const readFile = (rel: string): string | null => tree[rel] ?? null;
  const res = evaluateCitations({ coveredFiles: ["docs/x/GUIDE.md"], readFile, byBasename });

  it("counts all five, and the four that carry an anchor", () => {
    assert.equal(res.total, 5);
    assert.equal(res.anchored, 4);
  });

  it("reports the anchor that moved", () => {
    assert.deepEqual(
      res.badAnchor.map((f: { cited: string }) => f.cited),
      ["travel-buddy-standalone/app/(tabs)/ai.tsx:1#send(prefill"],
    );
  });

  it("reports the WHOLE anchor whose first word still holds", () => {
    // Line 2's moved anchor fails this pass too; line 3 fails ONLY here, which
    // is what makes the whole-anchor pass the one that has to read the group.
    assert.deepEqual(res.badFullAnchor.map((f: { line: number }) => f.line), [2, 3]);
    assert.match(String(res.badFullAnchor[1]?.cited), /^travel-buddy-standalone\/app\/\(tabs\)\/ai\.tsx:3#const b = 2/);
    assert.equal(res.badAnchor.some((f: { line: number }) => f.line === 3), false);
  });

  it("reports the citation past the end of its file", () => {
    assert.deepEqual(res.badRange.map((f: { cited: string }) => f.cited), ["app/(auth)/sign-in.tsx:99"]);
  });

  it("decides a short path by its anchor, as for any other path with a twin", () => {
    assert.equal(res.undecidable.length, 0);
    assert.ok(res.ambiguous.some((a: { line: number }) => a.line === 5), "the short path has two candidates");
  });
});

describe("Expo route groups — check:citation-targets and check:citation-symbols read them too", () => {
  // Both import this grammar, and neither has a suite of its own, so they are
  // driven here as the CLI runs them: over a throwaway tree (each accepts a
  // root argument). On the old grammar both judged nothing on this tree.
  const scripts = path.resolve(HERE, "..", "..", "scripts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "route-groups-"));
  const put = (rel: string, lines: string[]): void => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), lines.join("\n"));
  };
  put("docs/architecture/GUIDE.md", [
    "lands on a bracket: `travel-buddy-standalone/app/(tabs)/ai.tsx:3`",
    "names a symbol the file lacks: `travel-buddy-standalone/app/(tabs)/ai.tsx:2` `renderGhostThing`",
    "names a symbol the file has: `travel-buddy-standalone/app/(auth)/sign-in.tsx:2` `signInNow`",
  ]);
  put("travel-buddy-standalone/app/(tabs)/ai.tsx", ["useEffect(() => {", "send(prefillMessage);", "})}"]);
  put("travel-buddy-standalone/app/(auth)/sign-in.tsx", ["export const a = 1;", "export function signInNow() {}"]);
  const run = (script: string, fixture = root) =>
    spawnSync(process.execPath, [path.join(scripts, script), fixture], { encoding: "utf8" });

  it("check:citation-targets judges route-group citations and finds the one on a bracket", () => {
    const r = run("check-citation-targets.mjs");
    assert.match(r.stdout, /— 3 single-line unanchored citation\(s\) judged, 1 land on nothing/);
    assert.equal(r.status, 2, "a single empty target must fail the check");
    assert.match(r.stderr, /1 citation\(s\) land on nothing, ceiling is 0/);
  });

  it("check:citation-symbols judges route-group citations and finds the absent symbol", () => {
    const r = run("check-citation-symbols.mjs");
    assert.match(r.stdout, /— 2 symbol-naming citation\(s\) judged, 1 name a symbol the cited file does not contain/);
    assert.equal(r.status, 1, "an absent symbol is over the ceiling of 0");
    assert.match(r.stderr, /ABSENT .*renderGhostThing/);
  });

  it("check:citation-symbols rejects one misplaced symbol even when the file contains it", (t) => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "misplaced-symbol-"));
    t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
    const guide = path.join(fixture, "docs/architecture/GUIDE.md");
    const route = "travel-buddy-standalone/app/(tabs)/plans.tsx";
    fs.mkdirSync(path.dirname(guide), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(fixture, route)), { recursive: true });
    fs.writeFileSync(path.join(fixture, route), "// Plans tab\nexport const title = 'Plans';\n\n\nexport function showPlans() {}\n");
    fs.writeFileSync(guide, "`" + route + ":2` `showPlans`");
    const r = run("check-citation-symbols.mjs", fixture);
    assert.match(r.stdout, /1 symbol-naming citation\(s\) judged, 0 name a symbol the cited file does not contain/);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /1 citation\(s\) point more than 2 line\(s\) from the symbol they name, against a ceiling of 0/);

    fs.writeFileSync(guide, "`" + route + ":5` `showPlans`");
    const fixed = run("check-citation-symbols.mjs", fixture);
    assert.equal(fixed.status, 0, fixed.stderr);
  });
});
