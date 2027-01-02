import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";

/** Optional loopback fixture for the Expo development client. The fixture has
 * one fixed viewer, two transitions, and no general database or API proxy. */
export async function exerciseDiscoveryDevice({ call, sql, log }) {
  let withdrawn;
  const pages = [];
  let complete, fail;
  const done = new Promise((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const url = new URL(req.url, "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/feed") {
        const cursor = url.searchParams.get("cursor");
        const data = await call(
          "first",
          "/wall?mode=following&limit=12" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        );
        pages.push(data.items.map((p) => p.canonicalObjectId));
        res.end(JSON.stringify(data));
      } else if (
        req.method === "POST" &&
        url.pathname === "/withdraw" &&
        pages.length === 2 &&
        !withdrawn
      ) {
        withdrawn = pages[1][3];
        assert.match(withdrawn, /^d0010000-0000-4000-8000-\d{12}$/);
        sql(
          "update posts set visibility='private' where id='" + withdrawn + "'",
        );
        res.end(JSON.stringify({ withdrawn }));
      } else if (req.method === "POST" && url.pathname === "/result") {
        let text = "";
        for await (const chunk of req) {
          text += chunk;
          if (text.length > 16000) throw Error("Malformed simulator receipt");
        }
        const device = JSON.parse(text);
        assert.ok(!device.error, device.error);
        assert.equal(device.os, "ios");
        assert.equal(device.focusReturned, true);
        assert.ok(pages.length === 4);
        assert.ok(withdrawn && !device.items.includes(withdrawn));
        assert.deepEqual(device.items, pages.slice(2).flat());
        assert.equal(device.items.length, 24);
        assert.ok(device.offsetBefore > 400);
        assert.ok(Math.abs(device.offsetAfter - device.offsetBefore) < 2);
        log(
          "iOS simulator reauthorized two signed Home pages after a native detail return",
          {
            os: device.os,
            removed: withdrawn,
            items: device.items.length,
            offsetBefore: device.offsetBefore,
            offsetAfter: device.offsetAfter,
          },
        );
        res.end('{"ok":true}');
        complete();
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    } catch (error) {
      res.statusCode = 500;
      res.end("{}");
      fail(error);
    }
  });
  server.listen(8161, "127.0.0.1");
  await once(server, "listening");
  log("Local iOS discovery fixture ready", { port: 8161 });
  const timeout = setTimeout(
    () => fail(Error("Local iOS discovery fixture timed out")),
    150000,
  );
  try {
    await done;
  } finally {
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
  }
}
