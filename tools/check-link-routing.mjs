// Checks the link routing of the static site in render.yaml (service rumazi-tour-preview).
//   node tools/check-link-routing.mjs                      the rules against the files of the site
//   node tools/check-link-routing.mjs https://rumazi.com   the same links on a deployed site
// It only reads. It uses made-up ids, so it opens nobody's page.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const API = "https://rumazi-production-api.onrender.com";
const ID = "00000000-0000-4000-8000-000000000001";
const TOKEN = "0123456789abcdef0123456789abcdef";
const ASSOCIATION = ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"];
const LINKS = [
  "/u/portava", `/u/portava?stamp=${ID}`, "/passport/portava", `/passport/event/${TOKEN}`,
  ...["posts", "trips", "trip", "place", "memory", "stamp", "gems", "buddy", "shared-moments", "plan"].map((s) => `/${s}/${ID}`),
  `/event/${ID}?share=${TOKEN}`, `/invite/${TOKEN}`,
];
const OWN = ["/", "/index.html", "/st-augustine/", "/photo-credits.html", "/robots.txt", "/sitemap.xml", "/site.webmanifest"];

const root = new URL("..", import.meta.url);
const service = readFileSync(new URL("render.yaml", root), "utf8").split(/\n  - type: /).find((s) => s.includes("name: rumazi-tour-preview")) ?? "";
const rules = [...service.matchAll(/- type: (redirect|rewrite)\n\s+source: (\S+)\n\s+destination: (\S+)/g)]
  .map(([, type, source, destination]) => ({ type, source, destination }));

/** Render's order: a file of the site, then the first rule that matches, then 404. */
export function route(path) {
  const file = fileURLToPath(new URL(`public-tour${path.endsWith("/") ? `${path}index.html` : path}`, root));
  if (existsSync(file)) return { type: "file" };
  for (const rule of rules) {
    const [head, tail] = rule.source.split("*");
    if (tail === undefined ? path === rule.source : path.startsWith(head)) {
      return { type: rule.type, to: rule.destination.replace("*", path.slice(head.length)) };
    }
  }
  return { type: "404" };
}

const problems = [];
const expect = (ok, text) => { if (!ok) problems.push(text); };

const site = process.argv[2]?.replace(/\/$/, "");
if (!site) {
  expect(rules.length > 0, "render.yaml has no rules for rumazi-tour-preview");
  for (const path of ASSOCIATION) expect(route(path).type === "rewrite" && route(path).to === API + path, `${path} is not served in place`);
  for (const link of LINKS) {
    const path = link.split("?")[0];
    expect(route(path).type === "redirect" && route(path).to === API + path, `${path} does not lead to the API`);
  }
  for (const path of OWN) expect(route(path).type === "file", `${path} is no longer this site's own page`);
  for (const path of ["/nothing-here", "/u", "/api/healthz", "/username"]) expect(route(path).type === "404", `${path} is routed`);
} else {
  const get = (url, redirect = "manual") => fetch(url, { redirect, signal: AbortSignal.timeout(20_000) });
  await Promise.all([
    ...ASSOCIATION.map(async (path) => {
      const res = await get(site + path);
      const json = await res.json().catch(() => null);
      expect(res.status === 200, `${path} answers ${res.status}${json?.error ? ` (${json.error})` : ""}`);
      expect((res.headers.get("content-type") ?? "").startsWith("application/json"), `${path} is not JSON`);
    }),
    ...LINKS.map(async (link) => {
      const first = await get(site + link);
      expect(first.status === 301, `${link} answers ${first.status}`);
      expect(first.headers.get("location") === API + link, `${link} leads to ${first.headers.get("location")}`);
      const page = await get(site + link, "follow");
      const html = await page.text();
      expect(page.status === 200 && html.includes("travelbuddy://"), `${link} ends without a button for the app (${page.status})`);
      const query = link.split("?")[1];
      if (query) expect(html.includes(query), `${link} loses its query`);
    }),
    ...OWN.map(async (path) => {
      const res = await get(site + path);
      expect(res.status === 200, `${path} answers ${res.status}`);
      if (path === "/") expect(/<title>/.test(await res.text()) && res.headers.has("content-security-policy"), "the landing page changed");
    }),
  ]);
}
for (const problem of problems) console.error(`✗ ${problem}`);
console.log(problems.length ? `${problems.length} problem(s)` : `ok: ${site ?? "render.yaml"}`);
process.exitCode = problems.length ? 1 : 0;
