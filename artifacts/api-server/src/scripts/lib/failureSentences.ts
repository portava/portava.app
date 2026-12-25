/**
 * Which English sentences can a failure answer carry?
 *
 * Starts at every place that writes one (`sendError(res, code, message)`, `res.status(4xx).json({ message })`,
 * an error thrown with a `status`, the messages of zod checks) and follows the value back to the text it was
 * written as: through constants, conditions, helper functions, their callers, tables, error classes and what a
 * `catch` can have caught. A sentence in a helper therefore counts as soon as a route sends it, and a log line
 * never does.
 *
 * LIMITS. A value of type `any` (a database error, a library's text) cannot be followed. `untraced` names those
 * places, and check:error-translations lets no file get more of them; src/test/errorTranslation.test.ts covers the
 * library texts people can meet. A database failure's own message never leaves the server (lib/http.ts
 * SANITIZED_CODES), so it is not looked at.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** Stands for a value that is only known when the sentence is sent. */
export const VALUE = "{}";

/**
 * `unseen`: sent to the app, which never shows it. `diagnostic`: begins with a small letter, as our notes on what went
 * wrong inside do; the text alone does not tell whether a person reads it, so the baseline names those nobody does.
 */
export type Audience = "person" | "staff" | "unseen" | "technical" | "diagnostic";

export interface FailureSentence {
  /** `{}` stands for a value. One text for each wording, where a part is one of a few words or sentences. */
  text: string;
  audience: Audience;
  /** Where the text is written, as "routes/trips.ts:120". */
  origins: string[];
}

export interface FailureSentences {
  sentences: FailureSentence[];
  files: number;
  /** Places that write a failure answer. */
  senders: number;
  /** Those whose text for a person could not be followed to the end, as "routes/trips.ts:120". */
  untraced: string[];
}

/** Folders that answer nobody. */
const SKIPPED_FOLDERS = new Set(["test", "__tests__", "migrations", "scripts", "i18n"]);
/** Answers for the team or for other servers: admin tools, internal and scheduled calls, health checks, webhooks. */
const STAFF_PATH = /(^|\/)(admin|internal|debug|ops|webhooks?)(\/|$)/;
const STAFF_FILE = new RegExp([
  "(^|/)(admin\\w*|trust-admin|airportCuration|requireAdmin|health|telegraphDiagnostics|callsWebhook|mediaGenerationWebhook|layoverEvents|creatorEconomy)\\.ts$",
  "(^|/)masterRanking/", "(^|/)creators/",
  // What Finance reads and settles by hand; the refunds and payments people ask for are in the other files there.
  "bookingPayments/(refundReconciliation|payoutReconciliation|payouts|disputeReconciliation|duplicateResolution|failedRefunds|confirmedTransfers)\\.ts$",
].join("|"));
/**
 * Routes whose refusals the app never shows: it sends these in the background, or says what went wrong in its own
 * words from the code (services/media/captions.ts and its neighbours in the app read no `message`).
 */
const UNSEEN_FILE = /(^|\/)(mediaCaptions|mediaCaptionTranslation|mediaDubbing\w*|mediaGeneration|mediaImageUnderstanding|mediaVisualIndex|mediaAnalyticsBatch|keyPackages|rankEvents|discoveryDwell|discoveryTrailOpen|intelOutcomes|intelReadModels|payments|sensing(?:Ingest|Session|Revocation)|wallTelemetry|mapTelemetry)\.ts$/;
/** Refusals of a server that lacks its keys: nobody can use that server at all. */
const UNCONFIGURED = "server_not_configured";

/**
 * Not written for a person: it names a field, a format, a table or a rule of the code (`entity_type`, UUID, ISO 3166,
 * "one of: a, b", §9). The app builds valid requests, so these show a mistake in a client, not in what somebody typed.
 */
const TECHNICAL = new RegExp([
  "^[\"'`(\\[]", "^\\{\\}[:/.]", "§",
  "\\b[A-Za-z0-9]+_[A-Za-z0-9_]+\\b", "\\bX-[A-Z]", "Idempotency-Key", "If-Match",
  "\\b(?:UUIDs?|uuids?|ISO|IANA|JSON|MIME|WGS84|NULL|null|E2EE|KeyPackages?|WebVTT|YYYY|HH:MM|Wikidata|OSM)\\b",
  "\\b(?:GET|PUT|POST|PATCH|DELETE)\\b", "\\b(?:payload|boolean|integer|array|bearer token|Bearer|Authorization header|internal secret|ciphertext|plaintext)\\b",
  "one of:? \\{\\}", "one of: ", "\\bmigration \\d", "\\(\\d{4}\\b", "\\bschema\\b", "\\b[Ss]ervice client\\b", "\\b[Tt]rip [Kk]ernel\\b", "\\bprojection refused\\b", "^(?:IMAGE|VIDEO|SYSTEM)\\b",
].join("|"));
/** `placeId`, `TripPulseProjection`: a word like this is technical when the code has something of that name. PayPal is not. */
const INNER_CAPITAL = /\b[A-Za-z]+[a-z0-9][A-Z]\w*/g;
/** "city is required", "lat and lng must be numbers": a rule about fields of a request, by their names. */
const FIELD_RULE = /^([a-z]\w*)(?:\.\w+|\[\])*(?:(?:, | and | or |\/| ?\+ ?)[a-z][\w.]*)*(?: \([^)]*\))? (?:is|are|must|has to|have to|cannot|needs?|required|invalid|out of|names?|query)\b/;

const SK = ts.SyntaxKind;
/** Fields of a failure body that hold a sentence for a person (src/i18n/errors/failureAnswers.ts translates these). */
const HUMAN_FIELDS = ["message", "error", "detail"];
/** More ways of saying one sentence than this are treated as a value. */
const MOST_VARIANTS = 24;

/** One walk back from a sender. `staff`: the way there went through a call that only answers the team. */
interface Walk {
  found: { text: string; at: ts.Node; staff: boolean }[];
  lost: () => void;
  staff: boolean;
  seen: Set<ts.Node>;
  seenForStaff: Set<ts.Node>;
}
const newWalk = (lost: () => void, staff = false): Walk => ({ found: [], lost, staff, seen: new Set(), seenForStaff: new Set() });

/** Every .ts file of the server that can take part in an answer. */
function sourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIPPED_FOLDERS.has(entry.name)) walk(full); }
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts")) files.push(full);
    }
  };
  walk(root);
  return files.sort();
}

/** The server's own modules only: without the packages the program is built in seconds, and none of them writes our sentences. */
function createOwnProgram(files: string[]): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strictNullChecks: true, noEmit: true, skipLibCheck: true, types: [], lib: ["lib.es2022.d.ts"],
  };
  const host = ts.createCompilerHost(options, true);
  const known = new Map<string, boolean>();
  const isFile = (file: string) => {
    let answer = known.get(file);
    if (answer === undefined) known.set(file, answer = existsSync(file) && statSync(file).isFile());
    return answer;
  };
  host.resolveModuleNameLiterals = (names, importer) => names.map(({ text }) => {
    if (!text.startsWith(".")) return { resolvedModule: undefined };
    const base = path.resolve(path.dirname(importer), text);
    const found = [base.replace(/\.js$/, ".ts"), `${base}.ts`, path.join(base, "index.ts"), base].find((file) => file.endsWith(".ts") && isFile(file));
    return { resolvedModule: found ? { resolvedFileName: found, extension: ts.Extension.Ts, isExternalLibraryImport: false } : undefined };
  });
  return ts.createProgram({ rootNames: files, options, host });
}

/** What stands inside casts, parentheses, `await`, `String.raw` and `Object.freeze(…)`. */
function unwrap(node: ts.Node): ts.Node {
  let e = node;
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) || ts.isAwaitExpression(e)) e = e.expression;
    else if (ts.isTaggedTemplateExpression(e) && e.tag.getText() === "String.raw") e = e.template;
    else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "freeze" && e.arguments[0]) e = e.arguments[0];
    else return e;
  }
}

const STATUS_NAME = /^(http)?status(Code)?$/i;
/** Does `status` say this, whichever way a condition in it goes? */
function isStatus(status: ts.Node | undefined, wanted: RegExp): boolean {
  const e = status && unwrap(status);
  return !!e && (ts.isNumericLiteral(e) ? wanted.test(e.text) : ts.isConditionalExpression(e) && isStatus(e.whenTrue, wanted) && isStatus(e.whenFalse, wanted));
}
const SUCCESS = /^[123]\d\d$/;
/** Of an error thrown with such a status the person never reads the words: the global handler writes a general sentence. */
const OUR_FAULT = /^5\d\d$/;

/** The names under which the global error handler looks for the status of an error. */
const ERROR_STATUS = /^status(Code)?$/;
/** Checks and builders of zod whose first text is a value, not the message. */
const TAKES_A_TEXT = new Set(["literal", "startsWith", "endsWith", "includes", "default", "catch", "describe", "brand", "discriminatedUnion"]);
/** Words that are names somewhere in the code and still begin an ordinary sentence. */
const NOT_A_FIELD = new Set(["a", "an", "the", "this", "that", "these", "those", "your", "you", "its", "no", "not", "only", "one", "some", "it", "there"]);

const isText = (e: ts.Node): e is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
const isFunction = (e: ts.Node): e is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(e) || ts.isFunctionExpression(e);

export function extractFailureSentences(root: string): FailureSentences {
  const files = sourceFiles(root);
  const program = createOwnProgram(files);
  const checker = program.getTypeChecker();
  const own = files.map((file) => program.getSourceFile(file)!).filter(Boolean);
  const relative = (node: ts.Node) => path.relative(root, node.getSourceFile().fileName).split(path.sep).join("/");
  const place = (node: ts.Node) => `${relative(node)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

  // ── What stands where, by name: a symbol is only resolved for a candidate, never for the whole tree ──
  const callsByName = new Map<string, ts.CallExpression[]>();
  const newsByName = new Map<string, ts.NewExpression[]>();
  const assignmentsByName = new Map<string, ts.BinaryExpression[]>();
  /** `table.key = value` and `table[key] = value`, by the name of the table. */
  const fillingsByName = new Map<string, { table: ts.Identifier; key: string | null; value: ts.Expression }[]>();
  const literalsByKey = new Map<string, ts.ObjectLiteralElementLike[]>();
  const subclassesByName = new Map<string, ts.ClassDeclaration[]>();
  /** Every name the code uses. */
  const names = new Set<string>();
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  const calls: ts.CallExpression[] = [];
  const classes: ts.ClassDeclaration[] = [];
  const nameOfCallee = (e: ts.Expression) => (ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) ? e.name : null);
  const baseName = (c: ts.ClassDeclaration): string | null => { const base = c.heritageClauses?.find((h) => h.token === SK.ExtendsKeyword)?.types[0]?.expression; return base && ts.isIdentifier(base) ? base.text : null; };
  const constructorOf = (c: ts.ClassDeclaration): ts.ConstructorDeclaration | undefined => c.members.find(ts.isConstructorDeclaration);
  const superCallsOf = (c: ts.ClassDeclaration): ts.CallExpression[] => {
    const found: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => { if (ts.isCallExpression(node) && node.expression.kind === SK.SuperKeyword) found.push(node); ts.forEachChild(node, visit); };
    const body = constructorOf(c)?.body;
    if (body) visit(body);
    return found;
  };
  for (const file of own) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) { calls.push(node); const name = nameOfCallee(node.expression); if (name) push(callsByName, name.text, node); }
      else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) push(newsByName, node.expression.text, node);
      else if (ts.isBinaryExpression(node) && node.operatorToken.kind === SK.EqualsToken) {
        const to = node.left;
        if (ts.isIdentifier(to)) push(assignmentsByName, to.text, node);
        else if ((ts.isPropertyAccessExpression(to) || ts.isElementAccessExpression(to)) && ts.isIdentifier(to.expression)) push(fillingsByName, to.expression.text, { table: to.expression, key: ts.isPropertyAccessExpression(to) ? to.name.text : isText(to.argumentExpression) ? to.argumentExpression.text : null, value: node.right });
      } else if (ts.isObjectLiteralExpression(node)) for (const p of node.properties) { if (p.name && ts.isIdentifier(p.name)) push(literalsByKey, p.name.text, p); }
      else if (ts.isClassDeclaration(node)) { classes.push(node); const base = baseName(node); if (base) push(subclassesByName, base, node); }
      else if (ts.isIdentifier(node)) names.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };
  const typeOf = (node: ts.Node): ts.Type | undefined => { try { return checker.getTypeAtLocation(node); } catch { return undefined; } };
  const partsOf = (type: ts.Type | undefined): ts.Type[] => (!type ? [] : type.isUnion() ? type.types : [type]);

  const callsTo = (fn: ts.SignatureDeclaration): ts.CallExpression[] => {
    let named: ts.Node | undefined = fn.name;
    if (!named) { let up: ts.Node = fn.parent; while (ts.isParenthesizedExpression(up) || ts.isAsExpression(up)) up = up.parent; if ((ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up)) && ts.isIdentifier(up.name)) named = up.name; }
    if (!named || !ts.isIdentifier(named)) return [];
    const target = symbolOf(named);
    return (callsByName.get(named.text) ?? []).filter((call) => symbolOf(nameOfCallee(call.expression)!) === target);
  };

  /** The object literals that fill a declared field, for a type written as an interface. */
  const contextual = new Map<ts.Node, ts.Type[]>();
  const writersOf = (declaration: ts.Declaration, name: string): ts.ObjectLiteralElementLike[] => (literalsByKey.get(name) ?? []).filter((property) => {
    const literal = property.parent as ts.ObjectLiteralExpression;
    let types = contextual.get(literal);
    if (!types) { try { types = partsOf(checker.getContextualType(literal)); } catch { types = []; } contextual.set(literal, types); }
    return types.some((type) => type.getProperty(name)?.declarations?.includes(declaration));
  });

  const functionOf = (symbol: ts.Symbol | undefined): ts.FunctionLikeDeclaration | null => {
    for (const d of symbol?.declarations ?? []) {
      if (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d)) return d;
      if ((ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer) { const value = unwrap(d.initializer); if (isFunction(value)) return value; }
    }
    return null;
  };
  /** Every place that runs the constructor of a class: `new`, and the classes that build on it. */
  const constructed = (name: string): (ts.NewExpression | ts.CallExpression)[] => [
    ...(newsByName.get(name) ?? []),
    ...(subclassesByName.get(name) ?? []).flatMap((sub) => (constructorOf(sub) ? superCallsOf(sub) : constructed(sub.name?.text ?? ""))),
  ];
  /** What the callers hand to a parameter. Not what they hand over beside a status of success: `outcome(202, { message })`. */
  const argumentsFor = (parameter: ts.ParameterDeclaration): { given: ts.Expression; call: ts.Node }[] => {
    const fn = parameter.parent as ts.SignatureDeclaration;
    const index = fn.parameters.indexOf(parameter);
    const status = fn.parameters.findIndex((p) => STATUS_NAME.test(p.name.getText()));
    const isClass = ts.isConstructorDeclaration(fn);
    const callers = isClass ? constructed(fn.parent.name?.text ?? "") : callsTo(fn);
    return callers.flatMap((call) => {
      const given = call.arguments?.[index], beside = call.arguments?.[status];
      return given && !isStatus(beside, SUCCESS) && !(isClass && isStatus(beside, OUR_FAULT)) ? [{ given, call }] : [];
    });
  };
  /** The functions a call can run: the one with that name or, when the name is a parameter, those the callers hand in. */
  const functionsCalled = (callee: ts.Node, seen = new Set<ts.Node>()): ts.FunctionLikeDeclaration[] => {
    const e = unwrap(callee);
    if (isFunction(e)) return [e];
    const name = nameOfCallee(e as ts.Expression);
    if (!name || seen.has(name)) return [];
    seen.add(name);
    const symbol = symbolOf(name);
    const fn = functionOf(symbol);
    return fn ? [fn] : (symbol?.declarations ?? []).filter(ts.isParameter).flatMap(argumentsFor).flatMap(({ given }) => functionsCalled(given, seen));
  };
  const returnsOf = (fn: ts.FunctionLikeDeclaration): ts.Expression[] => {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body as ts.Expression];
    const found: ts.Expression[] = [];
    const visit = (node: ts.Node): void => { if (ts.isFunctionLike(node)) return; if (ts.isReturnStatement(node) && node.expression) found.push(node.expression); ts.forEachChild(node, visit); };
    ts.forEachChild(fn.body, visit);
    return found;
  };
  /** What is put into a table after it was made: `said.full = "Sentence"`. */
  const fillings = (table: ts.Identifier) => { const target = symbolOf(table); return (fillingsByName.get(table.text) ?? []).filter((f) => symbolOf(f.table) === target); };
  /** The values of a lookup table: `{ code: "Sentence" }` or `new Map([["code", "Sentence"]])`. */
  const tableValues = (table: ts.Node): ts.Expression[] | null => {
    let source = unwrap(table);
    let filled: ts.Expression[] = [];
    if (ts.isIdentifier(source)) {
      filled = fillings(source).map(({ value }) => value);
      const d = symbolOf(source)?.declarations?.find(ts.isVariableDeclaration);
      if (!d?.initializer) return filled.length ? filled : null;
      source = unwrap(d.initializer);
    }
    if (ts.isObjectLiteralExpression(source)) return [...source.properties.filter(ts.isPropertyAssignment).map((p) => p.initializer), ...filled];
    const rows = ts.isNewExpression(source) && source.arguments?.[0] ? unwrap(source.arguments[0]) : null;
    if (!rows || !ts.isArrayLiteralExpression(rows)) return null;
    return rows.elements.flatMap((row) => { const pair = unwrap(row); return ts.isArrayLiteralExpression(pair) && pair.elements[1] ? [pair.elements[1]] : []; });
  };

  /** Everything `node` can be, as texts. `lost` is called for what cannot be followed. */
  function trace(node: ts.Node | undefined, walk: Walk): void {
    if (!node) return;
    const e = unwrap(node);
    if (!isNew(e, walk)) return;
    const go = (next: ts.Node | undefined) => trace(next, walk);
    const { lost, staff } = walk;
    if (isText(e)) { walk.found.push({ text: e.text, at: e, staff }); return; }
    if (ts.isTemplateExpression(e) || (ts.isBinaryExpression(e) && e.operatorToken.kind === SK.PlusToken)) { for (const text of variants(pieces(e))) walk.found.push({ text, at: e, staff }); return; }
    if (ts.isConditionalExpression(e)) { go(e.whenTrue); go(e.whenFalse); return; }
    if (ts.isBinaryExpression(e)) {
      const kind = e.operatorToken.kind;
      if (kind === SK.QuestionQuestionToken || kind === SK.BarBarToken) { go(e.left); go(e.right); } else if (kind === SK.AmpersandAmpersandToken || kind === SK.CommaToken) go(e.right);
      return;
    }
    if (e.kind === SK.NullKeyword || e.kind === SK.FalseKeyword || (ts.isIdentifier(e) && e.text === "undefined") || ts.isNumericLiteral(e)) return;
    if (ts.isIdentifier(e)) {
      const symbol = symbolOf(e);
      if (!symbol?.declarations?.length) { lost(); return; }
      for (const d of symbol.declarations) traceDeclaration(d, walk);
      return;
    }
    if (ts.isPropertyAccessExpression(e)) { traceField(e.expression, e.name.text, walk); return; }
    if (ts.isElementAccessExpression(e)) { const values = tableValues(e.expression); if (values) values.forEach(go); else lost(); return; }
    if (ts.isArrayLiteralExpression(e)) { e.elements.forEach(go); return; }
    if (ts.isCallExpression(e)) {
      const callee = unwrap(e.expression);
      const run = functionsCalled(callee);
      if (run.length) { run.flatMap(returnsOf).forEach(go); return; }
      if (ts.isIdentifier(callee) && callee.text === "String") { go(e.arguments[0]); return; }
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const replaced = /^replace(All)?$/.test(method) && textReplaced(e);
        if (replaced) { const by = e.arguments[1] && unwrap(e.arguments[1]); for (const text of wordings(callee.expression)) walk.found.push({ text: text.replace(replaced, by && isText(by) ? by.text : VALUE), at: e, staff }); return; }
        if (method === "get") { const values = tableValues(callee.expression); if (values) { values.forEach(go); return; } }
        // One reason alone is a sentence too: `issues.map((i) => i.message).join("; ")`.
        if (["trim", "slice", "join", "filter"].includes(method)) { go(callee.expression); return; }
        const each = e.arguments[0] && unwrap(e.arguments[0]);
        if (method === "map" && each && isFunction(each)) { returnsOf(each).forEach(go); return; }
      }
    }
    lost();
  }

  /** What `text.replace("{name}", name)` takes out. Null when only the running code knows. */
  function textReplaced(call: ts.CallExpression): string | RegExp | null {
    const taken = call.arguments[0] && unwrap(call.arguments[0]);
    if (taken && isText(taken)) return taken.text;
    const written = taken && ts.isRegularExpressionLiteral(taken) ? /^\/(.*)\/(\w*)$/s.exec(taken.text) : null;
    return written && new RegExp(written[1]!, written[2]!);
  }

  function isNew(node: ts.Node, walk: Walk): boolean {
    const seen = walk.staff ? walk.seenForStaff : walk.seen;
    return !seen.has(node) && !!seen.add(node);
  }
  /** On to one caller of a helper: what only the team's routes hand to it is theirs. */
  const from = (call: ts.Node, walk: Walk): Walk => (walk.staff || !answersStaff(call) ? walk : { ...walk, staff: true });

  function traceDeclaration(d: ts.Declaration, walk: Walk): void {
    if (!isNew(d, walk)) return;
    const { lost } = walk;
    const go = (next: ts.Node | undefined) => trace(next, walk);
    if (ts.isVariableDeclaration(d)) {
      go(d.initializer);
      if (ts.isIdentifier(d.name)) {
        const name = d.name;
        const target = symbolOf(name);
        const later = (assignmentsByName.get(name.text) ?? []).filter((a) => symbolOf(a.left) === target);
        later.forEach((a) => go(a.right));
        if (!d.initializer && !later.length) lost();
      }
    } else if (ts.isParameter(d)) {
      go(d.initializer);
      const fn = d.parent as ts.SignatureDeclaration;
      if (fn.name?.getText() === "sendError") return; // its callers are looked at one by one: the code decides whether the message is sent
      const handed = argumentsFor(d);
      if (!handed.length) lost();
      for (const { given, call } of handed) trace(given, from(call, walk));
    } else if (ts.isBindingElement(d)) {
      go(d.initializer);
      const field = (d.propertyName ?? d.name).getText();
      const owner = d.parent.parent;
      const given = boundTo(d);
      if (given.length) given.forEach(go);
      else if (ts.isVariableDeclaration(owner) && owner.initializer && ts.isObjectBindingPattern(d.parent)) traceField(owner.initializer, field, walk);
      else if (ts.isParameter(owner)) {
        const fn = owner.parent as ts.SignatureDeclaration;
        for (const call of callsTo(fn)) { const given = call.arguments[fn.parameters.indexOf(owner)]; if (given) traceField(given, field, from(call, walk)); }
      } else lost();
    } else if (ts.isPropertyAssignment(d)) go(d.initializer);
    else if (ts.isShorthandPropertyAssignment(d)) for (const v of checker.getShorthandAssignmentValueSymbol(d)?.declarations ?? []) traceDeclaration(v, walk);
    else if (ts.isPropertySignature(d) || ts.isPropertyDeclaration(d)) {
      const writers = writersOf(d, d.name.getText());
      if (ts.isPropertyDeclaration(d)) go(d.initializer);
      if (!writers.length) lost();
      for (const w of writers) traceDeclaration(w, walk);
    }
  }

  /** The items of an array that is written out, also of one handed to Promise.all. */
  function itemsOf(node: ts.Node): readonly ts.Expression[] | null {
    const e = unwrap(node);
    if (ts.isArrayLiteralExpression(e)) return e.elements;
    return ts.isCallExpression(e) && /^Promise\.all(Settled)?$/.test(e.expression.getText()) && e.arguments[0] ? itemsOf(e.arguments[0]) : null;
  }
  /** What a destructured name stands for: `const [seat, { gate }] = await Promise.all([read(), open()])`. Empty when only its type is known. */
  function boundTo(d: ts.BindingElement): ts.Node[] {
    const pattern = d.parent, owner = pattern.parent;
    const from: ts.Node[] = ts.isBindingElement(owner) ? boundTo(owner)
      : ts.isParameter(owner) ? argumentsFor(owner).map(({ given }) => given) : ts.isVariableDeclaration(owner) && owner.initializer ? [owner.initializer]
        : ts.isVariableDeclaration(owner) && ts.isForOfStatement(owner.parent.parent) ? [...(itemsOf(owner.parent.parent.expression) ?? [])] : []; // for (const [key, what] of [["leg_id", "leg"], …])
    if (ts.isArrayBindingPattern(pattern)) return from.flatMap((node) => itemsOf(node)?.[pattern.elements.indexOf(d)] ?? []);
    const field = (d.propertyName ?? d.name).getText();
    return from.flatMap((node) => literalsOf(node)).flatMap((literal) => literal.properties.filter((p) => p.name?.getText() === field)).flatMap((p) => (ts.isPropertyAssignment(p) ? [p.initializer] : ts.isShorthandPropertyAssignment(p) ? [p.name] : []));
  }

  /** The errors a block can throw, itself or through our functions that it calls; not those caught on the way. */
  function thrownIn(block: ts.Node, seen = new Set<ts.Node>()): ts.Expression[] {
    const found: ts.Expression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isTryStatement(node) && node.catchClause) { visit(node.catchClause.block); if (node.finallyBlock) visit(node.finallyBlock); return; }
      if (ts.isThrowStatement(node) && node.expression) found.push(node.expression);
      if (ts.isCallExpression(node)) for (const fn of functionsCalled(node.expression)) if (fn.body && !seen.has(fn)) { seen.add(fn); found.push(...thrownIn(fn.body, seen)); }
      ts.forEachChild(node, visit);
    };
    visit(block);
    return found;
  }
  /** The words of one error: `new Error("…")`, one of our classes, either inside `Object.assign(…, { status })`, or what a helper returns. */
  function traceError(error: ts.Node, walk: Walk): void {
    const e = unwrap(error);
    if (ts.isCallExpression(e)) {
      if (e.expression.getText() === "Object.assign" && e.arguments[0]) { traceError(e.arguments[0], walk); return; }
      const made = functionsCalled(e.expression).flatMap(returnsOf);
      if (made.length) { made.forEach((one) => traceError(one, walk)); return; }
    }
    if (!ts.isNewExpression(e) || !ts.isIdentifier(e.expression)) { walk.lost(); return; }
    const errorClass = symbolOf(e.expression)?.declarations?.find(ts.isClassDeclaration);
    if (errorClass) traceErrorClass(errorClass, walk); else trace(e.arguments?.[0], walk);
  }

  function traceField(owner: ts.Node, name: string, walk: Walk): void {
    let known = false;
    const holder = unwrap(owner);
    if (ts.isIdentifier(holder)) for (const { key, value } of fillings(holder)) if (key === name) { known = true; trace(value, walk); }
    // Object literals written out, as well as their types: two literals of the same shape are one type to the compiler.
    for (const literal of literalsOf(owner)) for (const p of literal.properties) {
      if (p.name && ts.isIdentifier(p.name) && p.name.text === name) { known = true; traceDeclaration(p, walk); }
    }
    for (const part of partsOf(typeOf(owner))) {
      const declarations = part.getProperty(name)?.declarations ?? [];
      const ours = declarations.filter((d) => !d.getSourceFile().isDeclarationFile);
      const errorClass = name === "message" ? part.symbol?.declarations?.find(ts.isClassDeclaration) : undefined;
      if (ours.length) { known = true; for (const d of ours) traceDeclaration(d, walk); }
      else if (errorClass) { known = true; traceErrorClass(errorClass, walk); }
    }
    if (known) return;
    // `(result as any).message`: look at the value before the cast.
    if (holder !== owner && partsOf(typeOf(holder)).some((part) => part.getProperty(name))) { traceField(holder, name, walk); return; }
    // `catch (err) { sendError(res, code, err.message) }`: whatever the try block can throw.
    const caught = name === "message" && ts.isIdentifier(holder) ? symbolOf(holder)?.declarations?.map((d) => d.parent).find(ts.isCatchClause) : undefined;
    const thrown = caught ? thrownIn(caught.parent.tryBlock) : [];
    if (thrown.length) { for (const error of thrown) traceError(error, walk); return; }
    walk.lost();
  }

  /** What an own error class says: the text its constructor hands to Error, for every place that creates one. */
  function traceErrorClass(errorClass: ts.ClassDeclaration, walk: Walk): void {
    if (!isNew(errorClass, walk)) return;
    const base = classNamed(baseName(errorClass));
    // Which argument of the class below is the message: the one that it hands on to Error itself.
    const message = base && constructorOf(base) ? messageArgument(base) : 0;
    if (!constructorOf(errorClass)) { for (const made of constructed(errorClass.name?.text ?? "")) trace(made.arguments?.[message], from(made, walk)); return; }
    for (const call of superCallsOf(errorClass)) trace(call.arguments[message], walk);
  }
  const classNamed = (name: string | null) => (name === null ? undefined : classes.find((c) => c.name?.text === name));
  function messageArgument(errorClass: ts.ClassDeclaration): number {
    const handed = superCallsOf(errorClass)[0]?.arguments[0];
    const parameters: readonly ts.ParameterDeclaration[] = constructorOf(errorClass)?.parameters ?? [];
    return handed && ts.isIdentifier(handed) ? Math.max(0, parameters.findIndex((p) => p.name.getText() === handed.text)) : 0;
  }

  // ── Sentences with values in them ──
  function pieces(e: ts.Node): (string | ts.Expression)[] {
    const x = unwrap(e);
    if (isText(x)) return [x.text];
    if (ts.isTemplateExpression(x)) return [x.head.text, ...x.templateSpans.flatMap((span) => [span.expression, span.literal.text])];
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === SK.PlusToken) return [...pieces(x.left), ...pieces(x.right)];
    return [x as ts.Expression];
  }
  /** A piece that is one of a few English words or sentences is written out; anything else is a value. */
  function variants(parts: (string | ts.Expression)[]): string[] {
    let texts = [""];
    for (const part of parts) {
      const options = typeof part === "string" ? [part] : wordings(part);
      texts = options.length * texts.length <= MOST_VARIANTS ? texts.flatMap((start) => options.map((end) => start + end)) : texts.map((start) => start + VALUE);
    }
    return [...new Set(texts.map((text) => text.replaceAll(VALUE + VALUE, VALUE)))]; // `${carrier}${number}`: nothing tells two values side by side apart
  }
  /** Texts being followed right now: one that is built from itself (`text += more`) is a value. */
  const open = new Set<ts.Node>();
  function wordings(expression: ts.Expression): string[] {
    const e = unwrap(expression);
    const joins = ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "join";
    if (joins || open.has(e)) return [VALUE];
    let complete = true;
    const walk = newWalk(() => { complete = false; });
    open.add(e);
    trace(e, walk);
    open.delete(e);
    const texts = [...new Set(walk.found.map((f) => f.text))];
    return complete && texts.some((t) => /[A-Za-z]/.test(t)) && texts.length <= MOST_VARIANTS ? texts : [VALUE];
  }

  // ── The places that write a failure answer ──
  const all = new Map<string, { origins: Set<string>; person: boolean; unseen: boolean }>();
  let senders = 0;
  const untraced = new Set<string>();
  /** The route a node stands in. `asksForAdmin`: its handler lets nobody but the team in. */
  const routeOf = (node: ts.Node): { path: string; asksForAdmin: boolean } | null => {
    for (let up: ts.Node | undefined = node; up; up = up.parent) {
      if (!ts.isCallExpression(up) || !ts.isPropertyAccessExpression(up.expression) || !["get", "post", "put", "patch", "delete", "use", "all"].includes(up.expression.name.text)) continue;
      const first = up.arguments[0] && unwrap(up.arguments[0]);
      const written = first && ts.isArrayLiteralExpression(first) ? first.elements[0] : first && isText(first) && first.text.startsWith("/") ? first : undefined;
      if (written && isText(written)) return { path: written.text, asksForAdmin: callsAdminGate(up) };
    }
    return null;
  };
  const adminRoutes = new Map<ts.Node, boolean>();
  function callsAdminGate(route: ts.CallExpression): boolean {
    let answer = adminRoutes.get(route);
    if (answer === undefined) adminRoutes.set(route, answer = /(?:= await |, )requireAdmin\b/.test(route.getText()));
    return answer;
  }
  function answersStaff(node: ts.Node): boolean {
    const route = routeOf(node);
    return STAFF_FILE.test(relative(node)) || (route !== null && STAFF_PATH.test(route.path)) || !!route?.asksForAdmin;
  }
  /** Is the function this stands in called for the team only? Follows its callers up to the routes. */
  const reachedByStaffOnly = new Map<ts.Node, boolean>();
  function onlyForStaff(node: ts.Node): boolean {
    if (answersStaff(node)) return true;
    if (routeOf(node) !== null) return false;
    let fn: ts.Node | undefined = node.parent;
    while (fn && !((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || isFunction(fn)) && callsTo(fn).length)) fn = fn.parent;
    if (!fn) return false;
    const known = reachedByStaffOnly.get(fn);
    if (known !== undefined) return known;
    reachedByStaffOnly.set(fn, true); // a function that calls itself does not count as another caller
    const answer = callsTo(fn as ts.FunctionLikeDeclaration).every(onlyForStaff);
    reachedByStaffOnly.set(fn, answer);
    return answer;
  }
  const record = (value: ts.Node | undefined, sentAt: ts.Node, code: string | null, follow = trace): void => {
    if (!value) return;
    senders += 1;
    let lost = false;
    const walk = newWalk(() => { lost = true; }, code === UNCONFIGURED || answersStaff(sentAt));
    follow(value, walk);
    if (lost && !walk.staff && !UNSEEN_FILE.test(relative(sentAt)) && !onlyForStaff(sentAt)) untraced.add(place(sentAt));
    for (const { text, at, staff } of walk.found) {
      const sentence = text.replace(/\s+/g, " ").trim();
      if (!/\s/.test(sentence) || !/[A-Za-z]{2}/.test(sentence)) continue; // a code, not a sentence
      const known = all.get(sentence) ?? { origins: new Set<string>(), person: false, unseen: false };
      known.origins.add(place(at));
      const forStaff = staff || onlyForStaff(at);
      known.person ||= !forStaff && !UNSEEN_FILE.test(relative(sentAt));
      known.unseen ||= !forStaff;
      all.set(sentence, known);
    }
  };

  /** The object literals a value can be. */
  function literalsOf(node: ts.Node, seen = new Set<ts.Node>()): ts.ObjectLiteralExpression[] {
    const e = unwrap(node);
    if (seen.has(e)) return [];
    seen.add(e);
    const more = (next: ts.Node | undefined) => (next ? literalsOf(next, seen) : []);
    if (ts.isPropertyAssignment(e)) return more(e.initializer);
    if (ts.isObjectLiteralExpression(e)) return [e, ...e.properties.filter(ts.isSpreadAssignment).flatMap((p) => more(p.expression))];
    if (ts.isConditionalExpression(e)) return [...more(e.whenTrue), ...more(e.whenFalse)];
    if (ts.isBinaryExpression(e)) return [...more(e.left), ...more(e.right)];
    const held = (symbol: ts.Symbol | undefined) => (symbol?.declarations ?? []).flatMap((d) => (ts.isVariableDeclaration(d) ? more(d.initializer)
      : ts.isParameter(d) ? argumentsFor(d).flatMap(({ given }) => more(given)) : ts.isBindingElement(d) ? boundTo(d).flatMap(more) : []));
    if (ts.isIdentifier(e)) return held(symbolOf(e));
    if (ts.isElementAccessExpression(e)) return (tableValues(e.expression) ?? []).flatMap(more);
    if (ts.isCallExpression(e) && e.expression.getText() === "Object.assign") return e.arguments.flatMap(more);
    if (ts.isCallExpression(e)) return functionsCalled(e.expression).flatMap(returnsOf).flatMap(more);
    if (ts.isPropertyAccessExpression(e)) {
      const name = e.name.text;
      const written = more(e.expression).flatMap((literal) => literal.properties.filter((p) => p.name?.getText() === name).flatMap((p) => (ts.isShorthandPropertyAssignment(p) ? held(checker.getShorthandAssignmentValueSymbol(p)) : more(p))));
      return written.length ? written : partsOf(typeOf(e.expression)).flatMap((part) => part.getProperty(name)?.declarations ?? [])
        .flatMap((d) => (ts.isPropertyAssignment(d) ? [d] : ts.isPropertySignature(d) ? writersOf(d, name).filter(ts.isPropertyAssignment) : []))
        .flatMap((d) => more(d.initializer));
    }
    return [];
  }
  /** The status an answer is sent with: set in the same chain of calls, by the variable it starts from (`const answer = res.status(409)`), or in a line before it. */
  function statusSent(receiver: ts.Expression, sentAt: ts.Node): ts.Expression | undefined {
    const e = unwrap(receiver);
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) return e.expression.name.text === "status" ? e.arguments[0] : statusSent(e.expression.expression, sentAt);
    const made = ts.isIdentifier(e) ? symbolOf(e)?.declarations?.find(ts.isVariableDeclaration)?.initializer : undefined;
    return (made && statusSent(made, sentAt)) ?? statusBefore(e.getText(), sentAt);
  }
  function statusBefore(response: string, sentAt: ts.Node): ts.Expression | undefined {
    for (let at = sentAt; at.parent && !ts.isFunctionLike(at); at = at.parent) {
      if (!ts.isBlock(at.parent) && !ts.isCaseOrDefaultClause(at.parent)) continue;
      const lines = at.parent.statements;
      for (const line of lines.slice(0, lines.indexOf(at as ts.Statement)).reverse()) {
        const e = ts.isExpressionStatement(line) ? line.expression : undefined;
        if (e && ts.isCallExpression(e) && e.expression.getText() === `${response}.status`) return e.arguments[0];
        if (e && ts.isBinaryExpression(e) && e.left.getText() === `${response}.statusCode`) return e.right;
      }
    }
    return undefined;
  }
  /** A text, or something that holds one: the message of a check, not a schema or a number. */
  const isWords = (e: ts.Node): boolean => isText(e) || ts.isTemplateExpression(e) || partsOf(typeOf(e)).some((part) => !!(part.flags & ts.TypeFlags.StringLike));
  /** `isTechnical`: see TECHNICAL. */
  const isTechnical = (text: string): boolean => {
    const field = FIELD_RULE.exec(text)?.[1];
    return TECHNICAL.test(text) || (text.match(INNER_CAPITAL) ?? []).some((word) => names.has(word)) || (!!field && names.has(field) && !NOT_A_FIELD.has(field));
  };
  const saysNotOk = (body: ts.ObjectLiteralExpression) => body.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === "ok" && p.initializer.kind === SK.FalseKeyword);
  const zodRoot = (node: ts.Expression): boolean => {
    let e: ts.Node = node;
    while (ts.isCallExpression(e) || ts.isPropertyAccessExpression(e)) e = e.expression;
    if (!ts.isIdentifier(e)) return false;
    if (e.text === "z") return true;
    const made = symbolOf(e)?.declarations?.find(ts.isVariableDeclaration)?.initializer;
    return !!made && ts.isCallExpression(unwrap(made)) && zodRoot(unwrap(made) as ts.Expression);
  };

  for (const call of calls) {
    const callee = call.expression;
    if (ts.isIdentifier(callee) && callee.text === "sendError") {
      const code = call.arguments[1] && isText(call.arguments[1]) ? call.arguments[1].text : null;
      const shown = code !== "db_error" || /exposeDetail:\s*true/.test(call.arguments[3]?.getText() ?? "");
      if (shown) record(call.arguments[2], call, code);
    } else if (ts.isIdentifier(callee) && callee.text === "refusalInLanguage") { // i18n/errors/failureAnswers.ts: refused with status 200
      record(call.arguments[1], call, null);
    } else if (ts.isIdentifier(callee) && callee.text === "rateLimit" && call.arguments[0]) { // express-rate-limit sends this body itself
      for (const options of literalsOf(call.arguments[0])) for (const body of literalsOf(options.properties.find((p) => p.name?.getText() === "message") ?? options)) {
        for (const p of body.properties) if (ts.isPropertyAssignment(p) && p.name.getText() === "message") record(p.initializer, p, null);
      }
    } else if (ts.isPropertyAccessExpression(callee) && ["json", "send"].includes(callee.name.text) && call.arguments[0]) {
      const status = statusSent(callee.expression, call);
      const failed = !!status && !isStatus(status, SUCCESS);
      for (const body of literalsOf(call.arguments[0])) {
        if (!failed && !saysNotOk(body)) continue;
        for (const p of body.properties) {
          const field = p.name?.getText() ?? "";
          if (!HUMAN_FIELDS.includes(field)) continue;
          if (ts.isPropertyAssignment(p)) record(p.initializer, p, null); else if (ts.isShorthandPropertyAssignment(p)) record(p.name, p, null);
        }
      }
    } else if (callee.getText() === "Object.assign" && call.arguments[1] && ts.isNewExpression(unwrap(call.arguments[0]!))) { // thrown, as below
      const status = call.arguments.slice(1).flatMap((given) => literalsOf(given)).flatMap((literal) => [...literal.properties]).find((p) => ERROR_STATUS.test(p.name?.getText() ?? ""));
      const says = status && ts.isPropertyAssignment(status) ? status.initializer : undefined;
      if (status && !isStatus(says, SUCCESS) && !isStatus(says, OUR_FAULT)) record(call.arguments[0], call, null, traceError);
    } else if (ts.isPropertyAccessExpression(callee) && call.arguments.length && zodRoot(callee)) {
      const check = callee.name.text;
      const custom = (node: ts.Node): void => { if (ts.isPropertyAssignment(node) && ["message", "required_error", "invalid_type_error"].includes(node.name.getText())) record(node.initializer, call, null); ts.forEachChild(node, custom); };
      call.arguments.forEach((argument, index) => {
        const given = unwrap(argument);
        if (ts.isObjectLiteralExpression(given)) { if (!/object|extend/i.test(check)) custom(given); }
        else if (isFunction(given)) { if (index > 0 || ["superRefine", "transform"].includes(check)) custom(given); }
        else if ((index > 0 || !TAKES_A_TEXT.has(check)) && isWords(given)) record(given, call, null);
      });
    }
  }
  // Thrown, and answered by the global error handler with their own words (lib/errorEnvelope.ts): only a status below 500 is.
  for (const errorClass of classes) {
    const status = [...errorClass.members, ...(constructorOf(errorClass)?.parameters ?? [])].find((m) => ERROR_STATUS.test(m.name?.getText() ?? "")
      && (ts.isPropertyDeclaration(m) || ts.isGetAccessorDeclaration(m) || (ts.isParameter(m) && !!ts.getModifiers(m)?.length)));
    if (!status) continue;
    const says = ts.isGetAccessorDeclaration(status) ? returnsOf(status) : ts.isPropertyDeclaration(status) && status.initializer ? [status.initializer] : [];
    if (says.length && says.every((one) => isStatus(one, OUR_FAULT))) continue;
    const walk = newWalk(() => untraced.add(place(errorClass)));
    traceErrorClass(errorClass, walk);
    for (const { at } of walk.found) record(at, at, null);
  }

  return {
    files: own.length, senders, untraced: [...untraced].sort(),
    sentences: [...all].map(([text, { origins, person, unseen }]): FailureSentence => ({
      text, origins: [...origins].sort(), audience: !unseen ? "staff" : !person ? "unseen" : isTechnical(text) ? "technical" : /^[a-z]/.test(text) ? "diagnostic" : "person",
    })).sort((a, b) => (a.origins[0]! + a.text < b.origins[0]! + b.text ? -1 : 1)),
  };
}
