/**
 * layoverEngineSource — WHICH source an engine tree is, independent of the
 * version it declares. The digest covers the runtime import closure of the
 * engine, its ledger and its replay comparator, so a tree whose arithmetic or
 * comparator was edited under an unchanged version is a different source.
 *
 * Type-only imports are outside the closure (they cannot change a decision);
 * packages are outside it too and are named by the lockfile, not here.
 * Offline tooling only. Runs no engine code.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { build, type Plugin } from "esbuild";

const AIRPORT = "src/services/airport";
const ENTRIES = ["LayoverSafetyEngine.ts", "LayoverFeasibility.ts", "layoverLedger.ts", "layoverReplay.ts"].map((f) => `${AIRPORT}/${f}`);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** One tree, by path relative to the api-server directory. `null`: no such file. */
export type ReadSource = (file: string) => string | null;

export const sourcesOnDisk = (root: string): ReadSource => (file) => {
  const at = path.join(root, file);
  return existsSync(at) && statSync(at).isFile() ? readFileSync(at, "utf8") : null;
};

/** The closure's digest and files, or null when an import cannot be resolved inside the tree. */
export async function engineSource(read: ReadSource): Promise<{ digest: string; files: string[] } | null> {
  const seen = new Map<string, string>();
  const load = (file: string): boolean => {
    if (seen.has(file)) return true;
    const text = read(file);
    if (text === null) return false;
    seen.set(file, text);
    return true;
  };
  const tree: Plugin = {
    name: "engine-tree",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (a) => {
        if (a.kind === "entry-point") return { path: a.path.replace(/^\.\//, ""), namespace: "tree" };
        if (!a.path.startsWith(".")) return { path: a.path, external: true };
        const at = path.posix.join(path.posix.dirname(a.importer), a.path);
        const found = [at.replace(/\.js$/, ".ts"), at, `${at}.ts`, `${at}/index.ts`].find(load);
        return found ? { path: found, namespace: "tree" } : { errors: [{ text: "an import is missing from the tree" }] };
      });
      b.onLoad({ filter: /.*/, namespace: "tree" }, (a) => ({ contents: seen.get(a.path)!, loader: a.path.endsWith(".json") ? "json" : "ts" }));
    },
  };
  const entries = ENTRIES.filter(load);
  if (entries.length === 0) return null;
  try {
    const out = await build({
      entryPoints: entries, bundle: true, write: false, outdir: "out", format: "esm", platform: "node", metafile: true, logLevel: "silent",
      plugins: [tree], tsconfigRaw: "{}", treeShaking: false,
    });
    const files = Object.keys(out.metafile.inputs).map((f) => f.replace(/^tree:/, "")).sort();
    return { digest: sha256(files.map((f) => `${f}\0${sha256(seen.get(f)!)}\n`).join("")), files };
  } catch {
    return null;
  }
}
