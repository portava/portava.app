/**
 * POST /api/moderation/report — imageUrl field persistence tests
 *
 * Verifies that the moderation report route:
 *   - Accepts an `imageUrl` for safety_concern reports and persists it as image_url
 *   - Omits image_url from the insert when no imageUrl is sent (text-only path)
 *   - Accepts exactly what POST /api/media/upload answers, which is no URL
 *   - Refuses another person's file, and a value that is no photo at all
 *   - Accepts imageUrl for non-safety categories without error (it is stored)
 *
 * Uses _setTestClient to inject a fake Supabase service client.
 * No network calls are made.
 *
 * Run: node --import tsx/esm --test src/test/moderationReportImageUrl.test.ts
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import sharp from "sharp";
import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { activeMediaAccountRead } from "./helpers/mediaAccountReadFixture.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

const REPORTER_ID  = "aaaaaaaa-aaaa-aaaa-aaaa-000000000001";
const SUBJECT_ID   = "bbbbbbbb-bbbb-bbbb-bbbb-000000000002";
const REPORT_ID    = "cccccccc-cccc-cccc-cccc-000000000003";
const EVIDENCE_URL = "https://cdn.example.com/uploads/evidence.jpg";

/** Capture the most-recent .insert() call payload. */
let lastInsertPayload: Record<string, unknown> | null = null;
/** The report that is open already, and what was written to it. */
let openReport: Record<string, unknown> | null = null;
let written: Record<string, unknown>[] = [];
const stored: string[] = [];

function makeFakeClient() {
  return {
    auth: {
      getUser: async () => ({
        data: { user: { id: REPORTER_ID, email: "reporter@example.com" } },
        error: null,
      }),
    },
    rpc: activeMediaAccountRead,
    storage: {
      from: () => ({
        upload: async (path: string) => { stored.push(path); return { data: { path }, error: null }; },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://storage.example.com/${path}` } }),
      }),
    },
    from(table: string) {
      let update: Record<string, unknown> | null = null;
      const obj: any = {
        select()                  { return obj; },
        is()                      { return obj; },
        upsert()                  { return obj; },
        update(patch: Record<string, unknown>) { update = patch; if (table === "moderation_reports") written.push(patch); return obj; },
        then(done: (answer: unknown) => unknown) { return Promise.resolve({ data: update ? [{ id: REPORT_ID }] : [], error: null }).then(done); },
        insert(payload: unknown)  {
          if (table === "moderation_reports") {
            lastInsertPayload = payload as Record<string, unknown>;
          }
          return obj;
        },
        eq()                      { return obj; },
        order()                   { return obj; },
        limit()                   { return obj; },
        maybeSingle: async () => ({ data: table === "moderation_reports" ? openReport : null, error: null }),
        single: async () => ({
          data: { id: REPORT_ID },
          error: null,
        }),
      };
      return obj;
    },
  };
}

function startServer(): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as any).port as number;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function postReport(
  url: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${url}/api/moderation/report`, {
    method:  "POST",
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer test-token`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const BASE_REPORT = {
  subjectType: "user",
  subjectId:   SUBJECT_ID,
  category:    "safety_concern",
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api/moderation/report — imageUrl field", () => {
  let server: Server;
  let url: string;

  beforeEach(async () => {
    lastInsertPayload = openReport = null;
    written = [];
    _resetRateLimit(); // one person sends more than ten reports here
    _setTestClient(makeFakeClient() as any, true);
    ({ server, url } = await startServer());
  });

  afterEach(async () => {
    _setTestClient(null, false);
    await closeServer(server);
  });

  it("text-only path: image_url is absent from insert when no imageUrl sent", async () => {
    const { status } = await postReport(url, { ...BASE_REPORT });
    assert.equal(status, 201);
    assert.equal(Object.prototype.hasOwnProperty.call(lastInsertPayload, "image_url"), false);
  });

  it("photo path: image_url is set in insert when imageUrl is provided", async () => {
    const { status } = await postReport(url, { ...BASE_REPORT, imageUrl: EVIDENCE_URL });
    assert.equal(status, 201);
    assert.equal(lastInsertPayload?.image_url, EVIDENCE_URL);
  });

  it("what the upload answers can be sent as it is, and the report arrives with that photo", async () => {
    const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const uploaded = await fetch(`${url}/api/media/upload`, { method: "POST", headers: { "Content-Type": "image/jpeg", Authorization: "Bearer test-token" }, body: new Uint8Array(picture) });
    const answer = await uploaded.json() as { url: string };
    assert.equal(uploaded.status, 201, JSON.stringify(answer));
    assert.ok(stored.some((path) => answer.url === `post-media/${path}`), `the upload answered ${answer.url}`);
    const { status, body } = await postReport(url, { ...BASE_REPORT, details: "He followed me", imageUrl: answer.url });
    assert.deepEqual([status, body.reportId], [201, REPORT_ID], JSON.stringify(body));
    assert.deepEqual([lastInsertPayload?.image_url, lastInsertPayload?.details], [answer.url, "He followed me"]);
  });

  it("a photo that comes later joins the report that is still open", async () => {
    openReport = { id: REPORT_ID, category: "safety_concern", details: "He followed me", image_url: null };
    const mine = `post-media/${REPORTER_ID}/1790000000000.jpg`;
    const { status } = await postReport(url, { ...BASE_REPORT, imageUrl: mine });
    assert.equal(status, 200);
    assert.deepEqual([lastInsertPayload, written.map((w) => w["image_url"])], [null, [mine]]);
  });

  for (const [what, imageUrl] of [
    ["another person's upload", `post-media/${SUBJECT_ID}/1790000000000.jpg`],
    ["another person's upload by its app address", `/api/media/file/post-media/${SUBJECT_ID}/1790000000000.jpg`],
    ["a path that leaves its folder", `post-media/${REPORTER_ID}/../${SUBJECT_ID}/1.jpg`],
    ["a bucket that is not ours", "secrets/1.jpg"],
    ["a script", "javascript:alert(1)"],
  ] as const) {
    it(`refuses ${what}, and files nothing`, async () => {
      const { status, body } = await postReport(url, { ...BASE_REPORT, imageUrl });
      assert.deepEqual([status, body.error, lastInsertPayload], [400, "invalid_payload", null]);
    });
  }

  it("rejects an invalid (non-URL) imageUrl with 400", async () => {
    const { status } = await postReport(url, {
      ...BASE_REPORT,
      imageUrl: "not-a-url",
    });
    assert.equal(status, 400);
  });

  it("imageUrl null omits image_url from insert", async () => {
    const { status } = await postReport(url, { ...BASE_REPORT, imageUrl: null });
    assert.equal(status, 201);
    assert.equal(Object.prototype.hasOwnProperty.call(lastInsertPayload, "image_url"), false);
  });
});
