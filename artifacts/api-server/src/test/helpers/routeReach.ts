/**
 * Which registered handlers can reach a declaration that names one of the given
 * tables, through any chain of calls between the server's own modules.
 *
 * Read from the source, not run. A top-level declaration is one node, and every
 * identifier in it that is declared in the module or imported by name is an
 * edge, so a registry of functions reaches everything in it. It therefore says
 * "can reach", never "does": a caller lists the exceptions with their reason.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const SRC = path.resolve(import.meta.dirname, "../..");
const VERBS = new Set(["get", "post", "put", "patch", "delete"]);

interface Unit { uses: Set<string>; strings: Set<string> }
interface Module {
  units: Map<string, Unit>;
  imports: Map<string, [file: string, name: string]>;
  stars: string[];
  handlers: Array<{ key: string; unit: Unit }>;
}
export interface Reach { file: string; key: string; via: string[] }

function resolveModule(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), spec).replace(/\.js$/, "");
  return [`${base}.ts`, path.join(base, "index.ts")].find((file) => fs.existsSync(file)) ?? null;
}

function parse(file: string): Module {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const module: Module = { units: new Map(), imports: new Map(), stars: [], handlers: [] };
  const names = (binding: ts.BindingName, target: string) => {
    if (!ts.isObjectBindingPattern(binding)) return;
    for (const e of binding.elements) if (ts.isIdentifier(e.name)) module.imports.set(e.name.text, [target, (e.propertyName ?? e.name).getText(source)]);
  };
  const read = (root: ts.Node): Unit => {
    const unit: Unit = { uses: new Set(), strings: new Set() };
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) unit.uses.add(node.text);
      else if (ts.isStringLiteralLike(node)) unit.strings.add(node.text);
      else if (ts.isTypeNode(node)) return;
      else if (ts.isVariableDeclaration(node) && node.initializer) {
        const load = ts.isAwaitExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (ts.isCallExpression(load) && load.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(load.arguments[0]!)) {
          const target = resolveModule(file, load.arguments[0].text);
          if (target) names(node.name, target);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
    return unit;
  };
  const handler = (statement: ts.Node): boolean => {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return false;
    const { expression: callee, arguments: args } = statement.expression;
    if (!ts.isPropertyAccessExpression(callee) || !VERBS.has(callee.name.text) || !args[0]) return false;
    const paths = ts.isArrayLiteralExpression(args[0]) ? [...args[0].elements] : [args[0]];
    const literal = paths.filter(ts.isStringLiteralLike);
    if (!literal.length) return false;
    const unit = read(statement);
    for (const p of literal) module.handlers.push({ key: `${callee.name.text.toUpperCase()} ${p.text}`, unit });
    return true;
  };
  const statements = (list: readonly ts.Statement[]) => {
    for (const s of list) {
      if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
        const target = resolveModule(file, s.moduleSpecifier.text);
        const bindings = s.importClause?.namedBindings;
        if (!target || s.importClause?.isTypeOnly) continue;
        if (s.importClause?.name) module.imports.set(s.importClause.name.text, [target, "default"]);
        if (bindings && ts.isNamedImports(bindings)) for (const e of bindings.elements) module.imports.set(e.name.text, [target, (e.propertyName ?? e.name).text]);
        if (bindings && ts.isNamespaceImport(bindings)) module.imports.set(bindings.name.text, [target, "*"]);
      } else if (ts.isExportDeclaration(s) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)) {
        const target = resolveModule(file, s.moduleSpecifier.text);
        if (!target) continue;
        if (!s.exportClause) module.stars.push(target);
        else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) module.imports.set(e.name.text, [target, (e.propertyName ?? e.name).text]);
      } else if (handler(s)) continue;
      else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) {
        module.units.set(s.name.text, read(s));
        // A function that registers routes: its handlers are the statements in it.
        if (ts.isFunctionDeclaration(s) && s.body) for (const inner of s.body.statements) handler(inner);
      } else if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) {
          const unit = read(d);
          if (ts.isIdentifier(d.name)) module.units.set(d.name.text, unit);
        }
      }
    }
  };
  statements(source.statements);
  return module;
}

/** Every handler under `roots` that can reach a table of `tables`. `stop` names functions not to look into, as "file.ts:name". */
export function handlersReaching(roots: readonly string[], tables: ReadonlySet<string>, stop: ReadonlySet<string> = new Set()): { handlers: number; reached: Reach[] } {
  const modules = new Map<string, Module>();
  const get = (file: string) => { let m = modules.get(file); if (!m) modules.set(file, m = parse(file)); return m; };
  const label = (file: string, name: string) => `${path.basename(file)}:${name}`;

  /** The shortest chain from a handler to a table, or null. */
  function search(file: string, unit: Unit): string[] | null {
    const queue: Array<{ file: string; unit: Unit; via: string[] }> = [{ file, unit, via: [] }];
    const seen = new Set<string>();
    for (let at = queue.shift(); at; at = queue.shift()) {
      const table = [...at.unit.strings].find((s) => tables.has(s));
      if (table) return [...at.via, table];
      for (const name of at.unit.uses) {
        const target = lookup(at.file, name);
        if (!target || seen.has(`${target.file}#${target.name}`)) continue;
        seen.add(`${target.file}#${target.name}`);
        if (stop.has(label(target.file, target.name))) continue;
        queue.push({ file: target.file, unit: target.unit, via: [...at.via, label(target.file, target.name)] });
      }
    }
    return null;
  }
  function lookup(file: string, name: string, depth = 0): { file: string; name: string; unit: Unit } | null {
    const module = get(file);
    const own = module.units.get(name);
    if (own) return { file, name, unit: own };
    const imported = module.imports.get(name);
    if (depth > 6) return null;
    if (imported) return imported[1] === "*" ? null : lookup(imported[0], imported[1], depth + 1);
    for (const star of module.stars) { const found = lookup(star, name, depth + 1); if (found) return found; }
    return null;
  }

  const files = roots.flatMap((root) => fs.readdirSync(path.join(SRC, root), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.includes("__tests__") && !name.endsWith(".test.ts")).map((name) => path.join(SRC, root, name)));
  let handlers = 0;
  const reached: Reach[] = [];
  for (const file of files) for (const { key, unit } of get(file).handlers) {
    handlers += 1;
    const via = search(file, unit);
    if (via) reached.push({ file: path.relative(SRC, file), key, via });
  }
  return { handlers, reached };
}
