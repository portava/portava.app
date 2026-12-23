/**
 * Every route the server registers, with its full address.
 *
 * Express does not keep the path a router is mounted at, so this notes it while
 * the routers are built: IMPORT THIS FILE BEFORE ANYTHING THAT BUILDS ONE.
 * A router made inside a request handler is not in the app before a request
 * comes; its routes are read from the source instead.
 *
 * NOT SEEN: a middleware that answers a request by itself, without a route.
 */
import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import ts from "typescript";

const SRC = path.resolve(import.meta.dirname, "../..");
const VERBS = new Set(["get", "post", "put", "patch", "delete", "all"]);

const mounts = new WeakMap<object, string[]>();
const use = Router.prototype.use;
Router.prototype.use = function (this: any, ...args: any[]) {
  const from = this.stack.length;
  const out = use.apply(this, args as any);
  const first = [args[0]].flat(Infinity);
  const at = typeof first[0] === "function" ? ["/"] : first.map(String);
  for (const layer of this.stack.slice(from)) mounts.set(layer, at);
  return out;
};

export interface AppRoute {
  /** Method and full address below /api, as lib/sensitiveRoutes.ts writes it. Outside /api: "GET (site) /u/:username". */
  key: string;
  /** What requireUser sees: the method, and the path as the route itself registers it. */
  named: string;
  /** Whether the registered path is not the address, so that no row can name it. */
  relative: boolean;
}

/** The routes of `router`, nested ones included. `at` is where it is mounted. */
export function routesOf(router: any, at = ""): AppRoute[] {
  return (router.stack ?? []).flatMap((layer: any): AppRoute[] => {
    if (!layer.route) {
      if (!layer.handle?.stack) return [];
      const paths = mounts.get(layer);
      if (!paths) throw new Error("a router was built before helpers/appRoutes.ts was loaded");
      return paths.flatMap((p) => routesOf(layer.handle, at + (p === "/" ? "" : p)));
    }
    const methods = new Set<string>(layer.route.stack.map((s: any) => String(s.method ?? "all").toUpperCase()));
    return [layer.route.path].flat().flatMap((p: unknown) => [...methods].map((method) => {
      const address = `${at}${p === "/" && at ? "" : p}`;
      return { key: `${method} ${address}`, named: `${method} ${p}`, relative: String(p) !== address };
    }));
  });
}

/** The routes of the whole app: the address below /api, or marked as outside it. */
export function appRoutes(app: any): AppRoute[] {
  return routesOf(app.router).map(({ key, named }) => {
    const [method, address] = key.split(" ") as [string, string];
    const short = address.startsWith("/api/") ? address.slice(4) : `(site) ${address}`;
    return { key: `${method} ${short}`, named, relative: named !== `${method} ${short}` };
  });
}

/** Every `x.get("/path", handler)` in the server's own source, as method and path. */
export function routesInSource(): Array<{ key: string; file: string }> {
  const found: Array<{ key: string; file: string }> = [];
  const files = fs.readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.startsWith("test/") && !name.includes("__tests__") && !name.endsWith(".test.ts"));
  for (const file of files) {
    const text = fs.readFileSync(path.join(SRC, file), "utf8");
    if (!/\.(get|post|put|patch|delete|all)\(/.test(text)) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && VERBS.has(node.expression.name.text) && node.arguments.length > 1) {
        const first = node.arguments[0]!;
        for (const p of ts.isArrayLiteralExpression(first) ? first.elements : [first]) {
          if (ts.isStringLiteralLike(p) && p.text.startsWith("/")) found.push({ key: `${node.expression.name.text.toUpperCase()} ${p.text}`, file });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  }
  return found;
}
