/** The former imported-projection exceptions are gone: every public buddy
 * select now has to resolve at its actual route, without copying the list. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { extractSchemaReferences } from "../scripts/lib/schemaReferenceExtract.js";

const API = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FILES = ["src/lib/buddyMapRead.ts", "src/routes/rentABuddy.ts", "src/routes/rentABuddyMarketplace.ts"];

describe("public buddy projections resolve across their named import", () => {
  test("checks every direct and embedded use at the actual caller", () => {
    const result = extractSchemaReferences(API, FILES.map(file => join(API, file)));
    let direct = 0, embedded = 0;
    const base = result.sites.find(site => site.file === FILES[0] && site.table === "rent_buddy_profiles" && site.method === "select");
    assert.ok(base && !base.unresolved && base.columns.includes("display_name"));
    for (const field of ["admin_status", "risk_hold", "id_verification_ref", "legal_name", "exact_address", "home_address", "phone_number"]) {
      assert.ok(!base.columns.includes(field), `private field ${field} is outside the public projection`);
    }
    for (const file of FILES) {
      const sf = ts.createSourceFile(join(API, file), readFileSync(join(API, file), "utf8"), ts.ScriptTarget.Latest, true);
      const usesConstant = (node: ts.Node): boolean => ts.isIdentifier(node) && node.text === "BUDDY_PUBLIC_COLUMNS"
        || ts.forEachChild(node, usesConstant) === true;
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === "select" && node.arguments[0] && usesConstant(node.arguments[0])) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const site = result.sites.find(site => site.file === file && site.line === line && site.method === "select");
          assert.ok(site && !site.unresolved, `${file}:${line} must resolve without an exception`);
          assert.ok(!result.skipped.some(site => site.file === file && site.line === line && site.method === "select"));
          if (ts.isIdentifier(node.arguments[0])) {
            direct++;
            assert.deepEqual(site.columns, base.columns);
          } else embedded++;
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    assert.ok(direct >= 8, "the definition reader and seven route reads are checked");
    assert.ok(embedded >= 2, "nested profile projections are resolved too");
  });

  test("does not retain the obsolete unresolved exceptions", () => {
    const guard = readFileSync(join(API, "src/scripts/checkWritePathColumns.ts"), "utf8");
    for (const file of FILES.slice(1)) assert.ok(!guard.includes(`${file}|select|select list not statically resolvable`));
  });
});
