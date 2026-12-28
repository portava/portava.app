import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractSchemaReferences } from "../scripts/lib/schemaReferenceExtract.js";

let root = "";
let nextFixture = 0;
before(() => { root = mkdtempSync(join(tmpdir(), "schema-reference-bounded-")); });
after(() => { rmSync(root, { recursive: true, force: true }); });

function extract(source: string, modules: Record<string, string> = {}) {
  const dir = join(root, String(nextFixture++));
  for (const [name, text] of Object.entries({ "main.ts": source, ...modules })) {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return extractSchemaReferences(dir, [join(dir, "main.ts")]);
}

describe("bounded schema shapes without executing application modules", () => {
  it("reads named relative const projections, aliases and nested imports", () => {
    const { sites, skipped } = extract(`
      import { COLUMNS as imported } from './columns.js';
      sc.from('items' as never).select(imported);
      sc.from(('items' satisfies string)).select(\`id, \${imported}\`);
    `, {
      "columns.ts": `import { DETAIL } from './detail.js'; export const COLUMNS = 'name, ' + DETAIL; throw new Error('must not execute');`,
      "detail.ts": `export const DETAIL = 'description';`,
    });
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => [s.table, s.columns, s.unresolved]), [
      ["items", ["name", "description"], false],
      ["items", ["id", "name", "description"], false],
    ]);
  });

  it("does not replace a shadowing parameter or an unrelated handler variable with an import or another row", () => {
    const { sites, skipped } = extract(`
      import { COLUMNS } from './columns.js';
      function first() { const row = { belongs_to_first: 1 }; }
      function second(row: { expected: string }, COLUMNS: string) {
        sc.from('items').insert(row);
        sc.from('items').update({ visible: true, ...row });
        sc.from('items').select(COLUMNS);
      }
      function third() { sc.from('items').update(row); }
    `, { "columns.ts": `export const COLUMNS = 'known';` });
    assert.equal(skipped.length, 3);
    assert.deepEqual(sites.map(s => [s.columns, s.unresolved]), [[["visible"], true]]);
  });

  it("resolves the correct lexical initializer in sibling and nested blocks", () => {
    const { sites, skipped } = extract(`
      const row = { outer: 1 };
      function first() { const row = { first: 1 }; sc.from('items').insert(row); }
      function second() { sc.from('items').insert(row); { const row = { nested: 1 }; sc.from('items').insert(row); } }
    `);
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => s.columns), [["first"], ["outer"], ["nested"]]);
  });

  it("unions awaited fixed-return builders and nullable object spreads", () => {
    const { sites, skipped } = extract(`
      import { held } from './rows.js';
      async function previous() { if (missing) return null; return { privacy_scope: 'private' }; }
      const location = changed ? { lat: lat, lng: lng } : null;
      sc.from('items').insert({ id, ...location, ...(include && { reason }), ...await previous(), ...held(at) });
    `, {
      "rows.ts": `function waiting(at: unknown) { return at ? { pending: true } : { eligible_at: 'later' }; }
        export function held(at: unknown) { return { ...waiting(at), visibility: 'private' }; }`,
    });
    assert.deepEqual(skipped, []);
    assert.deepEqual([...sites[0].columns].sort(), ["eligible_at", "id", "lat", "lng", "pending", "privacy_scope", "reason", "visibility"]);
    assert.equal(sites[0].unresolved, false);
  });

  it("keeps unknown spreads, computed keys, callback parameters and package imports unresolved", () => {
    const { sites, skipped } = extract(`
      import { fromPackage } from 'a-package';
      import { fromInput } from './rows.js';
      const known = { id };
      sc.from('items').insert({ ...known, ...fromPackage(input) });
      sc.from('items').update({ ...fromInput(input), visible: true });
      sc.from('items').update({ id, [request.key]: value });
      sc.from('items').insert({ id, ...(request.row || {}) });
      accept((row: { allowed: string }) => sc.from('items').insert({ id, ...row }));
    `, { "rows.ts": `export function fromInput(input: object) { return { ...input, known: true }; }` });
    assert.deepEqual(skipped, []);
    assert.equal(sites.length, 5);
    assert.ok(sites.every(s => s.unresolved));
    assert.deepEqual(sites[1].columns, ["known", "visible"]);
  });

  it("collects fixed assignment/Object.assign keys instead of claiming only an object's initializer", () => {
    const { sites, skipped } = extract(`
      let row = { id };
      if (a) row = { ...row, title };
      if (b) row.visibility = 'private';
      Object.assign(row, { reason, updated_at: now });
      sc.from('items').insert(row);
    `);
    assert.deepEqual(skipped, []);
    assert.deepEqual([...sites[0].columns].sort(), ["id", "reason", "title", "updated_at", "visibility"]);
    assert.equal(sites[0].unresolved, false);
  });

  it("retains uncertainty when a builder is replaced or receives arbitrary assigned columns", () => {
    const { sites, skipped } = extract(`
      const row = { id }; Object.assign(row, request.payload);
      const other = { id }; other[request.key] = value;
      sc.from('items').insert(row); sc.from('items').insert(other);
      function builder() { return { known: 1 }; }
      builder = request.builder;
      sc.from('items').insert(builder());
    `);
    assert.equal(sites.length, 2);
    assert.ok(sites.every(s => s.unresolved));
    assert.equal(skipped.length, 1);
  });

  it("unions row-array append shapes and fixed whitelist loop keys", () => {
    const { sites, skipped } = extract(`
      const rows = [];
      rows.push({ id, name }); rows.unshift({ id, archived_at: null });
      const additional = [{ id, reason }]; rows.push(...additional);
      sc.from('items').insert(rows);
      const fields = ['title', 'description'];
      const mapping = { startsAt: 'starts_at', endsAt: 'ends_at' };
      const dimensions = ['A', 'B'] as const;
      const patch = { updated_at: now };
      for (const key of fields) patch[key] = request[key];
      for (const [camel, column] of Object.entries(mapping)) patch[column] = request[camel];
      for (const dimension of dimensions) patch[\`consent_\${dimension.toLowerCase()}\`] = value;
      sc.from('items').update(patch);
    `);
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => [...s.columns].sort()), [
      ["archived_at", "id", "name", "reason"],
      ["consent_a", "consent_b", "description", "ends_at", "starts_at", "title", "updated_at"],
    ]);
    assert.ok(sites.every(s => !s.unresolved));
  });

  it("keeps arbitrary array items and mutated/runtime property-key sources unresolved", () => {
    const { sites, skipped } = extract(`
      const rows = []; rows.push(request.row); sc.from('items').insert(rows);
      const fixed = ['title']; fixed.push(request.column);
      const a = { id }; for (const key of fixed) a[key] = value; sc.from('items').update(a);
      const b = { id }; for (const key of request.fields) b[key] = value; sc.from('items').update(b);
      const mapping = { title: 'title' }; mapping.extra = request.column;
      const c = { id }; for (const [camel, column] of Object.entries(mapping)) c[column] = value;
      sc.from('items').update(c);
      const d = { id }; for (let key of ['title']) { key = request.column; d[key] = value; }
      sc.from('items').update(d);
      function handler(Object) { const e = { id }; Object.assign(e, { title }); sc.from('items').update(e); }
      function helper(prefix: string) { return prefix + ', known'; }
      sc.from('items').select(helper(request.columns));
    `);
    assert.equal(sites.length, 6);
    assert.ok(sites.every(s => s.unresolved));
    assert.deepEqual(skipped.map(s => s.reason), ["select list not statically resolvable"]);
  });

  it("keeps each finite projection alternative intact through concatenation, joins and async helpers", () => {
    const { sites, skipped } = extract(`
      const fields = ['id', 'title'];
      async function extra() { return supported ? ', canonical_location_id' : ''; }
      sc.from('items').select((owner ? fields.join(',') : 'id') + await extra());
      sc.from('items').select('id, ' + (mode ? 'short' : 'long') + '_name');
    `);
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => s.columns), [["id", "title", "canonical_location_id"], ["id", "short_name", "long_name"]]);
    assert.ok(sites.every(s => !s.unresolved));
  });

  it("does not bless mutable/imported runtime projections or lose an entirely unknown interpolation", () => {
    const { sites, skipped } = extract(`
      import { COLUMNS } from './columns.js';
      const fields = ['id']; fields.push(request.column);
      let projection = 'id'; projection = request.columns;
      sc.from('items').select(fields.join(','));
      sc.from('items').select(projection);
      sc.from('items').select(COLUMNS);
      sc.from('items').select(\`\${request.columns}\`);
      sc.from(request.table as 'items').select('id');
    `, { "columns.ts": `export const COLUMNS = chooseAtRuntime();` });
    assert.equal(skipped.length, 4);
    assert.deepEqual(sites.map(s => [s.columns, s.unresolved]), [[[], true]]);
    assert.ok(skipped.some(s => s.reason === "dynamic table name"));
  });

  it("reads bounded returned-property and member-builder shapes, including absent object spreads", () => {
    const { sites, skipped } = extract(`
      import { stamp } from './stamp.js';
      const value = await stamp(input);
      sc.from('items').insert({ id, ...value.column, ...value.spec(input) });
      async function links() { if (failed) return { ok: false }; return { ok: true, patch: { parent_id: null } }; }
      const result = await links();
      sc.from('items').update({ id, ...result.patch });
    `, {
      'stamp.ts': `const EMPTY = Object.freeze({});
        async function base() { return enabled ? { column: { snapshot_id: id } } : { column: EMPTY }; }
        function spec() { return { status: 'ready' }; }
        export async function stamp(input) { return { ...await base(), spec: () => enabled ? spec() : {} }; }`,
    });
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => [s.columns, s.unresolved]), [
      [["id", "snapshot_id", "status"], false], [["id", "parent_id"], false],
    ]);
  });

  it("does not narrow unknown/mutated member builders or later property overrides", () => {
    const { sites, skipped } = extract(`
      const overridden = { row: { known: true }, ...request.payload };
      const mutated = { row: { known: true } }; mutated.row = request.row;
      const unknown = { spec: (row) => row };
      sc.from('items').insert({ id, ...overridden.row });
      sc.from('items').insert({ id, ...mutated.row });
      sc.from('items').insert({ id, ...unknown.spec(request.row) });
      const safe = { ...request.payload, row: { known: true } };
      sc.from('items').insert({ id, ...safe.row });
      function handler(Object) { sc.from('items').insert({ id, ...Object.freeze({ known: true }) }); }
    `);
    assert.deepEqual(skipped, []);
    assert.deepEqual(sites.map(s => s.unresolved), [true, true, true, false, true]);
    assert.deepEqual(sites[3].columns, ["id", "known"]);
  });

  it("stops cyclic imports and cyclic payload aliases without treating them as checked rows", () => {
    const { sites, skipped } = extract(`
      import { COLUMNS } from './a.js';
      const a = b, b = a;
      sc.from('items').select(COLUMNS);
      sc.from('items').insert({ id, ...a });
    `, { "a.ts": `import { COLUMNS as B } from './b.js'; export const COLUMNS = B;`, "b.ts": `import { COLUMNS as A } from './a.js'; export const COLUMNS = A;` });
    assert.equal(skipped.length, 1);
    assert.deepEqual(sites.map(s => [s.columns, s.unresolved]), [[["id"], true]]);
  });
});

describe("the live checker unresolved ledger, without credentials or a database", () => {
  it("matches the remaining dynamic sites exactly; improvements remove exceptions and no new hole is absorbed", () => {
    const api = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
    const result = extractSchemaReferences(api, ["routes", "services", "domain", "server"].map(dir => join(api, "src", dir))
      .concat(join(api, "src/lib/inputAssistance/searchCandidates.ts")));
    const source = readFileSync(join(api, "src/scripts/checkWritePathColumns.ts"), "utf8");
    const start = source.indexOf("const UNRESOLVED_ALLOWLIST");
    const ledger = source.slice(start, source.indexOf("\n]);", start));
    const allowed = new Map([...ledger.matchAll(/\[\s*"([^"]+)"\s*,\s*(\d+)\s*\]/g)].map(match => [match[1], Number(match[2])]));
    const actual = new Map<string, number>();
    for (const site of [...result.skipped, ...result.sites.filter(site => site.unresolved).map(site => ({ ...site, reason: "payload partially resolvable" }))]) {
      const key = `${site.file}|${site.method}|${site.reason}`;
      actual.set(key, (actual.get(key) ?? 0) + 1);
    }
    assert.ok(allowed.size > 0, "the current ledger must be read, not an empty fallback");
    assert.deepEqual([...actual].sort(), [...allowed].sort(), "repair new unknowns or remove proven-obsolete entries; do not raise the ledger");
  });
});
