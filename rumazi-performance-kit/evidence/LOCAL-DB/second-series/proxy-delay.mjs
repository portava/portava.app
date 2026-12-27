// Local stand-in for the Supabase edge, for the W146 benchmark only.
//   /auth/v1/*  -> a stub GoTrue that names the viewer in the X-Fixture-Viewer header
//   /rest/v1/*  -> PostgREST on 127.0.0.1:$PGRST_PORT, prefix removed
// Listens on 127.0.0.1 only. Holds no data and no credentials.
import http from "node:http";
const PORT = Number(process.env.PROXY_PORT ?? 4000), PGRST = Number(process.env.PGRST_PORT ?? 3999);
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
const DELAY = Number(process.env.PROXY_DELAY_MS ?? 10); // every /rest/v1 answer is held this long
let rest = 0, auth = 0;
http.createServer((req, res) => {
  const url = req.url ?? "/";
  if (url.startsWith("/auth/v1/")) {
    auth += 1;
    const id = String(req.headers["x-fixture-viewer"] ?? "");
    if (!id) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ code: 401, msg: "no fixture viewer named" })); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id, aud: "authenticated", role: "authenticated", email: `${id}@fixture.invalid`, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" }));
    return;
  }
  if (url === "/__counts") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ rest, auth })); return; }
  if (!url.startsWith("/rest/v1")) { res.writeHead(404); res.end(); return; }
  rest += 1;
  const up = http.request({ host: "127.0.0.1", port: PGRST, agent, method: req.method, path: url.slice("/rest/v1".length) || "/", headers: { ...req.headers, host: `127.0.0.1:${PGRST}` } }, (r) => {
    setTimeout(() => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); }, DELAY);
  });
  up.on("error", (e) => { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ message: String(e) })); });
  req.pipe(up);
}).listen(PORT, "127.0.0.1", () => console.log(`proxy ready on 127.0.0.1:${PORT} -> postgrest :${PGRST}`));
