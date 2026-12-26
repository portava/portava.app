/**
 * What the service client really sends to Storage.
 *
 * The client under test is the one every route uses (lib/supabase.ts). Behind it
 * is a local web server that reads an address the way Storage does: one decode
 * of the path it receives. So "the same file" is checked on the request itself,
 * not on the text that the code passed in.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/storageAddressGuard.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _setTestServiceClient, getServiceClient } from "../lib/supabase.js";

const ME = "a1000000-0000-4000-a000-000000000001";
const OTHERS = "a1000000-0000-4000-a000-000000000002/private.jpg";

const UNCLEAR = [`${ME}/../${OTHERS}`, `${ME}/%2e%2e/${OTHERS}`, `${ME}/.%2E/${OTHERS}`, `${ME}/%252e%252e/${OTHERS}`, `${ME}/.\t./${OTHERS}`, `${ME}/.\n./${OTHERS}`, `${ME}/\r../${OTHERS}`,
  `${ME}\\..\\${OTHERS}`, `${ME}//a.jpg`, `/${ME}/a.jpg`, `${ME}/`, `./${ME}/a.jpg`, `${ME}/a.jpg?x=1`, `${ME}/a.jpg#x`, `%61${ME.slice(1)}/a.jpg`, `${ME}/a%2Fb.jpg`, `${ME}/100%.jpg`,
  `${ME}/a.jpg `, `${ME}/a\u0000.jpg`, `${ME}/a\u0085.jpg`, `${ME}/\ud83d.jpg`, ""];
const CLEAR = [`${ME}/1718000000000.jpg`, `${ME}/my photo (1).jpg`, `${ME}/a+b&c=d;e,f:g@h!i~j*k$l'm.jpg`, `${ME}/ảnh đẹp.heic`, `${ME}/写真.png`, `covers/${ME}/cover.webp`, `avatars/${ME}/a.jpg`, `${ME}/post/media.feed.jpg`,
  `${ME}/telegraph-forwards/7d1f2c9e-0000-4000-a000-000000000001/0.thumb.jpg`, "generated-visuals/place/node:123/7d1f2c9e-0000-4000-a000-000000000001/hero.webp", "manual-captions/7d1f2c9e-0000-4000-a000-000000000001/v1-abc.json",
  "_recovered/7d1f2c9e-0000-4000-a000-000000000001/7d1f2c9e-0000-4000-a000-000000000002/original.jpg", "_retained/7d1f2c9e-0000-4000-a000-000000000001/3/original", "synthetic-dubbing/7d1f2c9e-0000-4000-a000-000000000001.wav"];

let server: http.Server;
let origin = "";
/** Every request: its method, the action in its address, the file the address names after one decode, and its body. */
const sent: Array<{ method: string; action: string; file: string; body: any }> = [];
/** What `info` says the name of the file is; null for "no such file". */
let infoName: ((file: string) => string) | null = (file) => file;

before(async () => {
  server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const [, action = "", rest = ""] = /^\/storage\/v1\/object\/((?:upload\/sign|sign|info|list)\/)?([^?]*)/.exec(req.url ?? "") ?? [];
    let file = rest; try { file = decodeURIComponent(rest); } catch { /* stays as sent */ }
    let body: any = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    if (req.url === "/rest/v1/rpc/child_safety_closed_files") { res.writeHead(200, { "content-type": "application/json" }); res.end("[]"); return; } if (req.url === "/rest/v1/rpc/child_safety_paths_held") { res.writeHead(200, { "content-type": "application/json" }); res.end("false"); return; } // asked before a file is removed or replaced (heldFilesGuard.test.ts)
    sent.push({ method: req.method!, action, file, body });
    const path = file.slice(file.indexOf("/") + 1);
    const answer = (value: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(req.method === "HEAD" ? undefined : JSON.stringify(value)); };
    if (action === "info/") return infoName ? answer({ id: "1", name: infoName(path) }) : answer({ statusCode: "404", error: "not_found", message: "Object not found" }, 400);
    if (action === "sign/" && body?.paths) return answer(body.paths.map((p: string) => ({ path: p, signedURL: `/object/sign/post-media/x?token=${body.paths.indexOf(p)}`, error: null })));
    if (action === "upload/sign/" && req.method === "POST") return answer({ url: `/object/upload/sign/${rest}?token=t` });
    if (action === "sign/") return answer({ signedURL: `/object/sign/${rest}?token=t` });
    return answer(action === "list/" || req.method === "DELETE" ? [] : { Id: "1", Key: file, path, message: "ok" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { _setTestServiceClient(null); server.closeAllConnections(); server.close(); });

let bucket: any;
let client: NonNullable<ReturnType<typeof getServiceClient>>;
beforeEach(() => {
  sent.length = 0;
  infoName = (file) => file;
  _setTestServiceClient(null);
  // The address after the host goes to the local server exactly as the client wrote it.
  client = getServiceClient(((input: unknown, init?: RequestInit) => { const url = String(input); return fetch(origin + url.slice(url.indexOf("/", 8)), init); }) as typeof fetch)!;
  assert.ok(client, "run with the two variables named at the top of this file");
  bucket = client.storage.from("post-media");
});

const CALLS: Record<string, (path: string) => Promise<{ data: any; error: any }>> = {
  download: (p) => bucket.download(p),
  "download as a stream": (p) => bucket.download(p).asStream(),
  createSignedUrl: (p) => bucket.createSignedUrl(p, 60),
  createSignedUploadUrl: (p) => bucket.createSignedUploadUrl(p),
  upload: (p) => bucket.upload(p, Buffer.from("x"), { contentType: "image/jpeg" }),
  update: (p) => bucket.update(p, Buffer.from("x"), { contentType: "image/jpeg" }),
  uploadToSignedUrl: (p) => bucket.uploadToSignedUrl(p, "t", Buffer.from("x"), { contentType: "image/jpeg" }),
  exists: (p) => bucket.exists(p),
};

describe("a storage path is sent only when it names exactly one file", () => {
  for (const [name, use] of Object.entries(CALLS)) {
    it(`${name}: nothing is sent for an unclear path, and the caller gets an error`, async () => {
      for (const path of UNCLEAR) {
        const r = await use(path);
        assert.ok(r.error, JSON.stringify(path));
        assert.ok(!r.data, JSON.stringify(path));
        assert.deepEqual(sent, [], JSON.stringify(path));
      }
    });
    it(`${name}: a real name reaches that very file`, async () => {
      for (const path of CLEAR) {
        sent.length = 0;
        const r = await use(path);
        assert.equal(r.error, null, path);
        assert.ok(r.data, path);
        assert.deepEqual(sent.map((s) => s.file), [`post-media/${path}`]);
      }
    });
  }

  it("copy and move need both names to be clear", async () => {
    for (const path of UNCLEAR) for (const name of ["copy", "move"]) {
      assert.ok((await bucket[name](path, `${ME}/b.jpg`)).error, JSON.stringify(path));
      assert.ok((await bucket[name](`${ME}/b.jpg`, path)).error, JSON.stringify(path));
    }
    assert.equal(sent.length, 0);
    assert.equal((await bucket.copy(CLEAR[1], CLEAR[2])).error, null);
    assert.deepEqual([sent[0]!.body.sourceKey, sent[0]!.body.destinationKey], [CLEAR[1], CLEAR[2]]);
  });

  it("a list of files is signed without the unclear ones, and each keeps its place", async () => {
    const asked = [CLEAR[0]!, UNCLEAR[0]!, CLEAR[1]!, UNCLEAR[4]!];
    const { data, error } = await bucket.createSignedUrls(asked, 60);
    assert.equal(error, null);
    assert.deepEqual(sent.map((s) => s.body.paths), [[CLEAR[0], CLEAR[1]]]);
    assert.deepEqual(data.map((d: any) => d.path), asked);
    assert.deepEqual(data.map((d: any) => !!d.signedUrl), [true, false, true, false]);
    assert.deepEqual(data.map((d: any) => !!d.error), [false, true, false, true]);
    sent.length = 0;
    const none = await bucket.createSignedUrls([UNCLEAR[0]!], 60);
    assert.deepEqual([none.error, none.data[0].signedUrl, sent.length], [null, null, 0]);
  });

  it("a bucket name that is a path is refused too", async () => {
    for (const name of ["post-media/x", "..", "post-media?", ""]) assert.ok((await client.storage.from(name).download("a.jpg")).error, name);
    assert.deepEqual(sent, []);
  });
});

describe("the calls that erasure needs", () => {
  it("remove and list send a name as it is, outside the web address, so it means only itself", async () => {
    for (const path of UNCLEAR) {
      sent.length = 0;
      assert.equal((await bucket.remove([path, CLEAR[0]])).error, null);
      assert.equal((await bucket.list(path)).error, null);
      assert.deepEqual(sent.map((s) => s.file), ["post-media", "post-media"]);
      assert.deepEqual(sent[0]!.body, { prefixes: [path, CLEAR[0]] });
      assert.equal(sent[1]!.body.prefix, path);
    }
  });

  it("info is believed about a clear name, about a missing file, and not about another file", async () => {
    assert.equal((await bucket.info(CLEAR[1])).data.name, CLEAR[1]);
    const other = await bucket.info(UNCLEAR[0]);
    assert.ok(other.error && !other.data, "the answer was about another file");
    infoName = null;
    const missing = await bucket.info(UNCLEAR[3]);
    assert.equal(missing.data, null);
    assert.equal(missing.error.message, "Object not found");
  });
});

describe("no client reaches files without the rule", () => {
  it("every source file that builds its own client and opens a bucket with it applies the rule", () => {
    const src = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|mjs)$/.test(f) && !/(^|\/)test\/|\.test\.ts$/.test(f));
    const builds = files.filter((f) => /\bcreate(Supabase)?Client(<[^>]*>)?\(/.test(readFileSync(resolve(src, f), "utf8")));
    const opens = builds.filter((f) => /\.storage\s*\)?\s*[?!]?\s*\.from\(/.test(readFileSync(resolve(src, f), "utf8")));
    assert.ok(builds.includes("lib/supabase.ts") && opens.length > 0, "the search finds what it is for");
    for (const f of ["lib/supabase.ts", ...opens]) assert.match(readFileSync(resolve(src, f), "utf8"), /guardStorageAddresses\(create(Supabase)?Client\(/, f);
  });
});
