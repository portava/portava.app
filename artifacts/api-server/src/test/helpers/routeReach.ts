/**
 * Which registered handlers can reach a declaration that names one of the given
 * tables, through any chain of calls between the server's own modules.
 *
 * Read from the source, not run. A top-level declaration is one node, and every
 * identifier in it that is declared in the module or imported is an edge, so a
 * registry of functions reaches everything in it. It therefore says "can
 * reach", never "does": a caller lists the exceptions with their reason.
 *
 * NOT SEEN: what is passed to the function that makes a router, and what a SQL
 * function reads (name the function among the tables).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const SRC = path.resolve(import.meta.dirname, "../..");
const VERBS = new Set(["get", "post", "put", "patch", "delete", "all"]);

type Edge = readonly [file: string, name: string];
/** `edges`: what a dynamic import brings. `scope`: declarations around a handler that is not at the top level. */
interface Unit { uses: Set<string>; strings: Set<string>; edges: Edge[]; scope?: Map<string, Unit> }
interface Module {
  units: Map<string, Unit>;
  imports: Map<string, Edge>;
  stars: string[];
  handlers: Array<{ key: string; unit: Unit }>;
  unnamed: string[];
}
export interface Reach { file: string; key: string; via: string[] }

function resolveModule(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), spec).replace(/\.js$/, "");
  return [`${base}.ts`, path.join(base, "index.ts")].find((file) => fs.existsSync(file)) ?? null;
}

/** The expression without brackets, casts and await. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isAwaitExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node;
}

/** Every text `node` can stand for as the path of a route: a literal, a constant, or the turns of a loop over them. */
function texts(node: ts.Expression): string[] {
  const value = bare(node);
  if (ts.isStringLiteralLike(value)) return [value.text];
  if (ts.isArrayLiteralExpression(value)) return value.elements.flatMap((e) => texts(ts.isSpreadElement(e) ? e.expression : e));
  if (ts.isTemplateExpression(value)) return value.templateSpans.reduce(
    (heads, span) => heads.flatMap((head) => texts(span.expression).map((mid) => head + mid + span.literal.text)), [value.head.text]);
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.PlusToken) return texts(value.left).flatMap((head) => texts(value.right).map((tail) => head + tail));
  if (ts.isIdentifier(value)) return declared(value).flatMap(texts);
  if (ts.isPropertyAccessExpression(value)) return member(value).flatMap(texts);
  return [];
}

/** What stands under `x.name` in the object that x is declared as. */
function member(node: ts.PropertyAccessExpression): ts.Expression[] {
  return ts.isIdentifier(node.expression) ? declared(node.expression).flatMap((object) => {
    const from = bare(object);
    return ts.isObjectLiteralExpression(from) ? from.properties.flatMap((p) => ts.isPropertyAssignment(p) && p.name.getText() === node.name.text ? [p.initializer] : []) : [];
  }) : [];
}

/** What a name gets after its declaration: let x; x = value. */
function assigned(name: ts.Identifier): ts.Expression[] {
  for (let at: ts.Node = name; at; at = at.parent) {
    if (!(ts.isBlock(at) || ts.isSourceFile(at)) || !at.statements.some((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText() === name.text))) continue;
    const found: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        && ts.isIdentifier(node.left) && node.left.text === name.text) found.push(node.right);
      ts.forEachChild(node, visit);
    };
    visit(at);
    return found;
  }
  return [];
}

/** Whether a declaration gives this name, also from inside { … } or [ … ]. */
function binds(binding: ts.BindingName, name: string): boolean {
  return ts.isIdentifier(binding) ? binding.text === name : binding.elements.some((e) => ts.isBindingElement(e) && binds(e.name, name));
}

/** The loop a name is declared in, unless a nearer declaration has it. */
function loopOf(name: ts.Identifier): ts.ForOfStatement | null {
  for (let at: ts.Node = name; at; at = at.parent) {
    if (ts.isForOfStatement(at) && ts.isVariableDeclarationList(at.initializer) && binds(at.initializer.declarations[0]!.name, name.text)) return at;
    if (ts.isFunctionLike(at) && at.parameters.some((p) => binds(p.name, name.text))) return null;
    if ((ts.isSourceFile(at) || ts.isBlock(at)) && at.statements.some((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => binds(d.name, name.text)))) return null;
  }
  return null;
}

/**
 * The values a name has where it is used: its initializer, or the elements its loop goes through. Nothing for a
 * parameter or a part of an object: what it gets is not known here, and a constant of the same name further out is
 * another thing. `past`: look at that constant too, for a caller to whom one router too many does no harm.
 */
function declared(name: ts.Identifier, past = false): ts.Expression[] {
  for (let at: ts.Node = name; at; at = at.parent) {
    if (ts.isForOfStatement(at) && ts.isVariableDeclarationList(at.initializer) && binds(at.initializer.declarations[0]!.name, name.text)) {
      if (!ts.isIdentifier(at.initializer.declarations[0]!.name)) return [];
      const over = bare(at.expression);
      return (ts.isIdentifier(over) ? declared(over, past) : [over]).map(bare).flatMap((list) => ts.isArrayLiteralExpression(list) ? [...list.elements] : []);
    }
    if (!past && ts.isFunctionLike(at) && at.parameters.some((p) => binds(p.name, name.text))) return [];
    if (!ts.isSourceFile(at) && !ts.isBlock(at)) continue;
    for (const s of at.statements) if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations) if (binds(d.name, name.text) && (!past || (d.initializer && ts.isIdentifier(d.name)))) return d.initializer && ts.isIdentifier(d.name) ? [d.initializer] : [];
  }
  return [];
}

/** Whether something is put into the list after its declaration: list.push(x), list[0] = x, lists.own.push(x). */
function filled(list: ts.Identifier | ts.PropertyAccessExpression): boolean {
  const text = list.getText();
  const into = (node: ts.Expression) => bare(node).getText() === text;
  const visit = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(push|unshift|splice|fill)$/.test(node.expression.name.text) && into(node.expression.expression))
    || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ((ts.isElementAccessExpression(node.left) && into(node.left.expression)) || (ts.isPropertyAccessExpression(node.left) && into(node.left))))
    || !!ts.forEachChild(node, (child) => visit(child) || undefined);
  return visit(list.getSourceFile());
}

/** The path a call registers a handler for: x.get("/path", handler), or x.route("/path").get(handler). */
function registered(call: ts.CallExpression): string[] {
  if (!ts.isPropertyAccessExpression(call.expression) || !VERBS.has(call.expression.name.text)) return [];
  let from: ts.Expression = call.expression.expression;
  while (ts.isCallExpression(from) && ts.isPropertyAccessExpression(from.expression)) {
    if (from.expression.name.text === "route" && from.arguments[0]) return texts(from.arguments[0]).filter((p) => p.startsWith("/"));
    from = from.expression.expression;
  }
  return call.arguments.length > 1 ? texts(call.arguments[0]!).filter((p) => p.startsWith("/")) : [];
}

/** Whether a type or a call names what makes a router: Router(), express(), express.Router(). */
const ROUTER = /^(I?Router|express|Express|Application)$/;

/** Whether `node` is a router: made with Router(), typed as one, or a member called router. Chained calls stay on it. */
function isRouter(node: ts.Expression, seen: readonly string[] = []): boolean {
  const value = bare(node);
  if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
    const made = bare(value.expression);
    if (ts.isIdentifier(made)) return ROUTER.test(made.text);
    return ts.isPropertyAccessExpression(made) && (ROUTER.test(made.name.text) || ((made.name.text === "route" || made.name.text === "use" || VERBS.has(made.name.text)) && isRouter(made.expression, seen)));
  }
  if (ts.isPropertyAccessExpression(value)) return /router$/i.test(value.name.text);
  if (!ts.isIdentifier(value) || seen.includes(value.text)) return false; // seen: x = x.use(…)
  return typed(value) || [...declared(value, true), ...assigned(value)].some((from) => isRouter(from, [...seen, value.text]));
}

/** Whether a parameter or a variable around `name` declares it with the type of a router. */
function typed(name: ts.Identifier): boolean {
  for (let at: ts.Node = name; at; at = at.parent) {
    const here = ts.isFunctionLike(at) ? [...at.parameters]
      : ts.isBlock(at) || ts.isSourceFile(at) ? at.statements.flatMap((s) => ts.isVariableStatement(s) ? [...s.declarationList.declarations] : []) : [];
    const found = here.find((d) => d.name.getText() === name.text);
    if (found) return !!found.type && (found.type.getText().match(/\w+/g) ?? []).some((word) => ROUTER.test(word));
  }
  return false;
}

/** Whether `node` brings a function: written here, named (declared in this file or imported), or given to a wrapper. */
function isHandler(node: ts.Expression): boolean {
  const value = bare(node);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return true;
  if (ts.isCallExpression(value)) return value.arguments.some(isHandler);
  if (ts.isArrayLiteralExpression(value)) return value.elements.some(isHandler);
  if (!ts.isIdentifier(value)) return false;
  return declared(value, true).some(isHandler) || value.getSourceFile().statements.some((s) => ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly
    && (s.importClause?.name?.text === value.text || !!s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) && s.importClause.namedBindings.elements.some((e) => e.name.text === value.text)))
    || functionAround(value);
}

/** Whether a function declaration in a block around `name` has that name. */
function functionAround(name: ts.Identifier): boolean {
  for (let at: ts.Node = name; at; at = at.parent)
    if ((ts.isBlock(at) || ts.isSourceFile(at)) && at.statements.some((s) => ts.isFunctionDeclaration(s) && s.name?.text === name.text)) return true;
  return false;
}

/** Whether every path `node` stands for can be read: a list, a loop or a part of a text may hold one that cannot. */
function readable(node: ts.Expression): boolean {
  const value = bare(node);
  const all = (parts: readonly ts.Expression[]) => parts.length > 0 && parts.every(readable);
  if (ts.isSpreadElement(value)) return readable(value.expression);
  if (ts.isArrayLiteralExpression(value)) return all(value.elements); // an empty list is one that something else fills
  if (ts.isTemplateExpression(value)) return value.templateSpans.every((span) => readable(span.expression));
  if (ts.isBinaryExpression(value)) return texts(value).length > 0 && readable(value.left) && readable(value.right);
  if (ts.isIdentifier(value)) {
    const over = loopOf(value) && bare(loopOf(value)!.expression);
    if (over && ts.isIdentifier(over) && filled(over)) return false;
    return !assigned(value).length && !filled(value) && all(declared(value)); // texts() reads the declaration only
  }
  return ts.isPropertyAccessExpression(value) ? !filled(value) && all(member(value)) : texts(value).length > 0;
}

/**
 * A handler given for a path that cannot be read, on a router or with a function
 * as its last argument. A cache's `get(key, fallback)` is neither.
 */
function unnamedRoute(call: ts.CallExpression): string | null {
  if (!ts.isPropertyAccessExpression(call.expression) || !VERBS.has(call.expression.name.text)) return null;
  const on = call.expression.expression, verb = call.expression.name.text.toUpperCase();
  // x.route(path).get(handler): the path is the argument of route().
  for (let from: ts.Expression = on; ts.isCallExpression(from) && ts.isPropertyAccessExpression(from.expression); from = from.expression.expression)
    if (from.expression.name.text === "route" && from.arguments[0]) return call.arguments.length && !readable(from.arguments[0]) ? `${verb} ${from.arguments[0].getText()}` : null;
  const first = call.arguments[0], last = call.arguments.at(-1);
  if (first && ts.isSpreadElement(first)) return isRouter(on) ? `${verb} ${first.getText()}` : null; // path and handler in one list
  if (call.arguments.length < 2 || readable(first!) || !(isRouter(on) || isHandler(last!))) return null;
  return `${verb} ${first!.getText()}`;
}

function parse(file: string): Module {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const module: Module = { units: new Map(), imports: new Map(), stars: [], handlers: [], unnamed: [] };
  const read = (root: ts.Node, scope?: Map<string, Unit>): Unit => {
    const unit: Unit = { uses: new Set(), strings: new Set(), edges: [], scope };
    /** Names that hold a whole module inside this declaration. */
    const spaces = new Map<string, string>();
    /** What of `target` a binding takes: some names, or the module as one name. */
    const bind = (binding: ts.BindingName, target: string) => {
      if (ts.isIdentifier(binding)) spaces.set(binding.text, target);
      else if (ts.isObjectBindingPattern(binding)) for (const e of binding.elements) unit.edges.push([target, e.dotDotDotToken ? "*" : (e.propertyName ?? e.name).getText(source)]);
      else unit.edges.push([target, "*"]);
    };
    const load = (call: ts.CallExpression, target: string) => {
      let node: ts.Node = call;
      while (ts.isParenthesizedExpression(node.parent) || ts.isAwaitExpression(node.parent) || ts.isAsExpression(node.parent)) node = node.parent;
      const to = node.parent;
      if (ts.isVariableDeclaration(to)) return bind(to.name, target);
      if (ts.isPropertyAccessExpression(to)) {
        if (to.name.text !== "then" || !ts.isCallExpression(to.parent)) { unit.edges.push([target, to.name.text]); return; }
        const next = to.parent.arguments[0];
        if (next && (ts.isArrowFunction(next) || ts.isFunctionExpression(next)) && next.parameters[0]) return bind(next.parameters[0].name, target);
      }
      // const [{ a }, { b }] = await Promise.all([import("x"), import("y")])
      if (ts.isArrayLiteralExpression(to)) {
        let all: ts.Node = to.parent;
        while (ts.isCallExpression(all) || ts.isAwaitExpression(all) || ts.isParenthesizedExpression(all)) all = all.parent;
        const part = ts.isVariableDeclaration(all) && ts.isArrayBindingPattern(all.name) ? all.name.elements[to.elements.indexOf(node as ts.Expression)] : undefined;
        if (part && ts.isBindingElement(part)) return bind(part.name, target);
      }
      unit.edges.push([target, "*"]);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) unit.uses.add(node.text);
      else if (ts.isStringLiteralLike(node)) unit.strings.add(node.text);
      else if (ts.isTypeNode(node)) return;
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        const target = resolveModule(file, node.arguments[0].text);
        if (target) load(node, target);
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
    /** x.name where x is a whole module: an edge to that name. x alone: to everything in it. */
    const members = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node)) {
        const target = spaces.get(node.text) ?? (module.imports.get(node.text)?.[1] === "*" ? module.imports.get(node.text)![0] : undefined);
        const parent = node.parent;
        if (target && !((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node) && !((ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.name === node))
          unit.edges.push([target, ts.isPropertyAccessExpression(parent) ? parent.name.text : "*"]);
      }
      ts.forEachChild(node, members);
    };
    members(root);
    return unit;
  };
  /** The declarations around a node inside functions, with what each name stands for. */
  const around = (node: ts.Node): Map<string, Unit> | undefined => {
    const scope = new Map<string, Unit>();
    const put = (binding: ts.BindingName, unit: Unit): void => {
      if (ts.isIdentifier(binding)) { if (!scope.has(binding.text)) scope.set(binding.text, unit); return; }
      for (const e of binding.elements) if (ts.isBindingElement(e)) put(e.name, unit);
    };
    for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
      if (ts.isBlock(at)) for (const s of at.statements) {
        if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) put(d.name, read(d, scope));
        else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name) put(s.name, read(s, scope));
      }
      if (ts.isFunctionLike(at)) for (const p of at.parameters) if (p.initializer) put(p.name, read(p.initializer, scope));
    }
    return scope.size ? scope : undefined;
  };
  const handlers = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const paths = registered(node), unnamed = unnamedRoute(node);
      if (unnamed) module.unnamed.push(unnamed);
      if (paths.length) {
        const scope = around(node);
        const parts = node.arguments.map((a) => read(a, scope));
        const unit: Unit = { uses: new Set(parts.flatMap((p) => [...p.uses])), strings: new Set(parts.flatMap((p) => [...p.strings])), edges: parts.flatMap((p) => p.edges), scope };
        const verb = (node.expression as ts.PropertyAccessExpression).name.text.toUpperCase();
        for (const p of paths) module.handlers.push({ key: `${verb} ${p}`, unit });
      }
    }
    ts.forEachChild(node, handlers);
  };
  // First what is imported: a declaration may use a name that is imported below it.
  for (const s of source.statements) {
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
      else module.imports.set(s.exportClause.name.text, [target, "*"]);
    }
  }
  const put = (binding: ts.BindingName, unit: Unit): void => {
    if (ts.isIdentifier(binding)) module.units.set(binding.text, unit);
    else for (const e of binding.elements) if (ts.isBindingElement(e)) put(e.name, unit);
  };
  for (const s of source.statements) {
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && (s.name || s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))) {
      const unit = read(s);
      if (s.name) module.units.set(s.name.text, unit);
      if (s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) module.units.set("default", unit);
    } else if (ts.isExportAssignment(s)) module.units.set("default", read(s.expression));
    else if (ts.isExportDeclaration(s) && !s.moduleSpecifier && s.exportClause && ts.isNamedExports(s.exportClause)) {
      for (const e of s.exportClause.elements) if (e.propertyName) module.units.set(e.name.text, read(e.propertyName));
    } else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) put(d.name, read(d));
  }
  handlers(source);
  return module;
}

/**
 * Every handler of the server that can reach a table of `tables`, and the key of
 * every handler that was read, once for each place it is registered at. `stop`
 * names functions not to look into, as "file.ts:name".
 */
export function handlersReaching(tables: ReadonlySet<string>, stop: ReadonlySet<string> = new Set(), root = SRC): { handlers: string[]; reached: Reach[]; stopped: Set<string>; unnamed: string[] } {
  const modules = new Map<string, Module>();
  const get = (file: string) => { let m = modules.get(file); if (!m) modules.set(file, m = parse(file)); return m; };
  const label = (file: string, name: string) => `${path.basename(file)}:${name}`;
  const stopped = new Set<string>();

  /** The shortest chain from a handler to a table, or null. */
  function search(file: string, unit: Unit): string[] | null {
    const queue: Array<{ file: string; unit: Unit; via: string[] }> = [{ file, unit, via: [] }];
    const seen = new Set<Unit>();
    for (let at = queue.shift(); at; at = queue.shift()) {
      const table = [...at.unit.strings].find((s) => tables.has(s));
      if (table) return [...at.via, table];
      const targets = [
        ...[...at.unit.uses].map((name) => { const near = at!.unit.scope?.get(name); return near ? { file: at!.file, name, unit: near } : lookup(at!.file, name); }),
        ...at.unit.edges.flatMap(([from, name]) => name === "*" ? everything(from) : [lookup(from, name)]),
      ];
      for (const target of targets) {
        if (!target || seen.has(target.unit)) continue;
        seen.add(target.unit);
        const name = label(target.file, target.name);
        if (stop.has(name)) { stopped.add(name); continue; }
        queue.push({ file: target.file, unit: target.unit, via: [...at.via, name] });
      }
    }
    return null;
  }
  type Found = { file: string; name: string; unit: Unit };
  function everything(file: string): Found[] {
    return [...get(file).units].map(([name, unit]) => ({ file, name, unit }));
  }
  function lookup(file: string, name: string, depth = 0): Found | null {
    const module = get(file);
    const own = module.units.get(name);
    if (own) return { file, name, unit: own };
    const imported = module.imports.get(name);
    if (depth > 6) return null;
    if (imported) return imported[1] === "*" ? null : lookup(imported[0], imported[1], depth + 1);
    for (const star of module.stars) { const found = lookup(star, name, depth + 1); if (found) return found; }
    return null;
  }

  const files = fs.readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && !/^(test|scripts)\//.test(name) && !name.includes("__tests__") && !name.endsWith(".test.ts")).map((name) => path.join(root, name))
    .filter((file) => /\.(get|post|put|patch|delete|all)\(/.test(fs.readFileSync(file, "utf8")));
  const handlers: string[] = [];
  const reached: Reach[] = [];
  for (const file of files) for (const { key, unit } of get(file).handlers) {
    handlers.push(key);
    const via = search(file, unit);
    if (via) reached.push({ file: path.relative(root, file), key, via });
  }
  return { handlers, reached, stopped, unnamed: files.flatMap((file) => get(file).unnamed.map((at) => `${path.relative(root, file)}: ${at}`)) };
}
