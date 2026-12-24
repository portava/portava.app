/**
 * profiles.default_language is the language a person's app is in. The app stores it by itself, for the notices the
 * server writes to that person. Nobody chose to show it, so no answer about somebody else carries it.
 *
 * Run: node --import tsx/esm --test src/test/appLanguageStaysPrivate.test.ts
 */
import { after, before, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import followsRouter from "../routes/follows.js";
import messagingRouter from "../routes/messaging.js";
import passportRouter from "../routes/passport.js";
import { crewStore } from "./helpers/crewStore.js";

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ANA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const person = (id: string, handle: string, more = {}) => ({
  id, handle, username: handle, name: "N", account_status: "active", user_account_states: [], is_private: true, passport_visibility: "private",
  created_at: "2026-01-02T10:00:00.000Z", ...more,
});

/** Like the database: of a profile only the columns that a route asks for come back. */
function onlyWhatIsAskedFor(client: any): void {
  const from = client.from;
  client.from = (table: string) => {
    const query = from(table);
    if (table !== "profiles") return query;
    let columns: string[] = [];
    const cut = (row: any) => (row && !columns.includes("*") ? Object.fromEntries(Object.entries(row).filter(([name]) => columns.includes(name))) : row);
    const answer = (full: any) => ({ ...full, data: Array.isArray(full.data) ? full.data.map(cut) : cut(full.data) });
    const { single, maybeSingle, then } = query;
    query.select = (list: string) => { columns = list.split(",").map((name) => name.trim()); return query; };
    query.single = () => single().then(answer);
    query.maybeSingle = () => maybeSingle().then(answer);
    query.then = (yes: any, no: any) => then((full: any) => yes(answer(full)), no);
    return query;
  };
}

let server: http.Server, base = "";
before(async () => {
  const store = crewStore({
    profiles: [person(ME, "me"), person(ANA, "ana", { default_language: "ar" })],
    user_friendships: [{ user_a: ME, user_b: ANA }],
    message_requests: [{ id: "r-1", sender_id: ANA, recipient_id: ME, status: "pending", preview_text: "Hi", created_at: "2026-12-23T10:00:00.000Z" }],
  }, { me: ME, ana: ANA });
  onlyWhatIsAskedFor(store.client);
  _setTestClient(store.client, true); _setTestServiceClient(store.client);
  const app = express();
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", messagingRouter, followsRouter, passportRouter);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));

async function read(path: string, token: string | null) {
  const res = await fetch(`${base}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), text = await res.text();
  assert.equal(res.status, 200, text);
  return { text, body: JSON.parse(text) };
}

it("a message request does not tell the language of the sender's app", async () => {
  const { text, body } = await read("/me/message-requests", "me");
  assert.equal(body.requests[0].sender.handle, "ana");
  assert.doesNotMatch(text, /"ar"/);
});

it("a profile tells it to its owner only, not even to a friend", async () => {
  assert.equal((await read(`/users/${ANA}`, "ana")).body.defaultLanguage, "ar");
  const friend = await read(`/users/${ANA}`, "me");
  assert.equal(friend.body.defaultLanguage, null); // null, not left out: the full view, which a friend gets
  assert.doesNotMatch(friend.text, /"ar"/);
});

it("a passport does not tell it", async () => {
  const { text } = await read("/users/ana/passport", "me");
  assert.match(text, /"username":"ana"/);
  assert.doesNotMatch(text, /"ar"/);
});
