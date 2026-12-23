/**
 * The payment routes for administrators, asked through the app as it is deployed. Other tests mount the router alone and
 * did not see that the address was rewritten before it got there.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import app from "../app.js";
import { specAliasRewrite } from "../lib/specAliasRewrite.js";
import paymentsRouter from "../routes/rentABuddyPayments.js";

const ID = "5b0f3c1a-0000-4000-8000-000000000001";
const routes = ((paymentsRouter as any).stack as any[]).filter((l) => String(l.route?.path).startsWith("/admin/rent-a-buddy/"))
  .flatMap((l) => Object.keys(l.route.methods).map((m) => [m.toUpperCase(), `/api${l.route.path.replace(/:[A-Za-z]+/g, ID)}`] as const));
const rewritten = (url: string) => { const req = { url } as any; specAliasRewrite(req, {} as any, () => {}); return req.url as string; };

let server: Server, base = "";
before(async () => { server = createServer(app); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
after(() => { server.close(); });

describe("the payment addresses of the administrators", () => {
  it("are the ones this test knows of", () => assert.equal(routes.length, 14, routes.map((r) => r.join(" ")).join("\n")));
  for (const [method, url] of routes) it(`${method} ${url.replaceAll(ID, ":id")} is there, and asks who is calling`, async () => {
    assert.deepEqual([rewritten(url), rewritten(`${url}?a=1`)], [url, `${url}?a=1`], "it would reach another route");
    const r = await fetch(base + url, { method });
    assert.deepEqual([r.status, ((await r.json()) as any).error], [401, "unauthenticated"]);
  });
  for (const action of ["approve", "disable"]) it(`service ${action} reaches the mounted admin guard`, async () => {
    const url = `/api/admin/rent-a-buddy/services/${ID}/${action}`;
    for (const suffix of ["", "?a=1", "/", "/?a=1"]) {
      assert.equal(rewritten(url + suffix), url + suffix);
    }
    for (const suffix of ["-extra", "/history"]) {
      assert.equal(rewritten(url + suffix), `/api/rent-a-buddy/admin/services/${ID}/${action}${suffix}`);
    }
    const response = await fetch(base + url, { method: "POST" });
    assert.deepEqual([response.status, (await response.json() as any).error], [401, "unauthenticated"]);
  });
  it("the other addresses are rewritten as before", () => {
    for (const [from, to] of [["rent-a-buddy/payouts", "payouts"], ["rent-a-buddy/payouts?page=2", "payouts?page=2"], ["rent-a-buddy/bookings", "bookings"], [`rent-a-buddy/bookings/${ID}/resolve-dispute`, `bookings/${ID}/resolve-dispute`],
      ["rent-a-buddy/kill-switch", "kill-switch"], [`buddy-payouts/${ID}/hold`, `payouts/${ID}/hold`]]) assert.equal(rewritten(`/api/admin/${from}`), `/api/rent-a-buddy/admin/${to}`);
  });
});
