import { it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// docs/qualification/roam/coordinator-recovery.md names the order in which the Roam and Trail protections come off.
const root = new URL("../../../../", import.meta.url);
const section = readFileSync(new URL("docs/qualification/roam/coordinator-recovery.md", root), "utf8").split("\n## Present rollback order\n")[1]?.split("\n## ")[0] ?? "";
const order = [...section.matchAll(/^\| \d+ \| \[(\d{4})\]/gm)].map(m => Number(m[1]));

it("the page follows every order that a rollback file demands, and names each file that has to come off first", () => {
  assert.equal(order.at(-1), 4333);
  const dir = new URL("db/rollback/", root);
  const demands = readdirSync(dir).filter(f => f.endsWith(".sql")).flatMap(f =>
    [...readFileSync(new URL(f, dir), "utf8").matchAll(/Roll back (\d{4}) before (\d{4})/g)].map(m => [Number(m[1]), Number(m[2])] as const));
  const among = demands.filter(([, later]) => order.includes(later));
  assert.ok(among.length >= 13, String(among.length));
  for (const [first, later] of among) assert.ok(order.includes(first) && order.indexOf(first) < order.indexOf(later), `${first} before ${later}`);
});

it("the page names every step of the order that the database test takes back", () => {
  const guards = readFileSync(new URL("./db/rollbackOrderGuards.db.test.ts", import.meta.url), "utf8");
  const listed = (name: string) => guards.match(new RegExp(`^const ${name} = \\[([\\d, ]+)\\]`, "m"))![1]!.split(",").map(Number);
  const chain = listed("DISPATCH").filter(n => n >= 4333).sort((a, b) => b - a);
  // 4346 is taken back in a case of its own there and is not part of the whole order. The page says so.
  assert.ok(listed("ALONE").includes(4346) && !chain.includes(4346));
  assert.match(section, /^\| \d+ \| \[4346\].*on its own/m);
  assert.deepEqual(order.filter(n => n !== 4346), chain);
});

it("whoever takes the optional step after 4440 also reads which script undoes it", () => {
  assert.match(section, /^\| \d+ \| \[4440\].*2026-12-27-4440-return-to-previous-server\.sql/m);
  const again = section.split("\n").find(line => line.includes("To install again"));
  assert.match(again ?? "", /2026-12-27-4440-rows-back-after-previous-server\.sql\) first.*ascending order/);
});
