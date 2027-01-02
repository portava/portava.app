/**
 * A file belongs to the person its path names.
 *
 * One suite for the rule wherever the server acts on a media reference:
 *   - reading: a row of somebody else neither opens a file nor hides it;
 *   - saving: a file whose path names another person is refused, in every
 *     spelling of its address, and everything else is saved as before;
 *   - removing: only the named person's own file goes;
 *   - recording: a media record is made for the caller's own file only, and an
 *     existing record keeps its owner and its moderation status;
 *   - sharing: the public share image shows only a file that belongs to the
 *     event or trip;
 *   - a generated image belongs to the trip, event or place it was made for;
 *   - a photo of a review opens for those who may read the review, by an address that does not name its author.
 *
 * Each rule has its other half here: the uses that must keep working (the
 * caller's own files in every address form, a trip's or event's own generated
 * cover, place images, restored files, posts made for the official account, a trip handed to a new
 * organiser, rows saved before the rule).
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/mediaFileOwnership.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { authorizeMediaAccess, mediaAccessDeadline } from "../lib/mediaAccess.js";
import { recordEntityMedia } from "../lib/mediaAssets.js";
import { appStorageUrlInfo } from "../lib/mediaUrl.js";
import { isOwnStoredFile, namesAnotherPersonsFile } from "../lib/mediaPathOwnership.js";
import { resolveOwnPostMedia } from "../services/memory/memoryFromOwnMedia.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";
import { installMediaDeliveryFixture } from "./helpers/mediaDeliveryFixture.js";

const ME     = "a1000000-0000-4000-a000-000000000001";
const OTHER  = "a1000000-0000-4000-a000-000000000002";
const VIEWER = "a1000000-0000-4000-a000-000000000003";
const ADMIN  = "a1000000-0000-4000-a000-000000000004";
const OFFICIAL = "a1000000-0000-4000-a000-000000000005";
const ORIGIN = "https://files.example.test";
const API_SERVER = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const hour = 3_600_000;
const soon = () => new Date(Date.now() + hour).toISOString();
const past = () => new Date(Date.now() - hour).toISOString();

/** Every spelling of one stored file the product has ever produced. */
const spellings = (bare: string): Record<string, string> => ({
  "bare path": bare,
  "public storage address": `${ORIGIN}/storage/v1/object/public/${bare}`,
  "signed storage address": `${ORIGIN}/storage/v1/object/sign/${bare}?token=t`,
  "image storage address": `${ORIGIN}/storage/v1/render/image/public/${bare}?width=400`,
  "app media address": `https://app.example.test/api/media/file/${bare}`,
});

/** The address of an image the server generated for a trip, event or place (lib/visuals/service.ts). */
const generated = (type: "trip" | "event" | "place", id: string = randomUUID()) => `post-media/generated-visuals/${type}/${id}/${randomUUID()}/hero.webp`;
const PLACE_IMAGE = generated("place");

/** Texts that start like a file of `own` and that the storage request, or a web address, would read as `target`, or as no one clear file. */
const unclear = (own: string, target: string): Record<string, string> => ({
  "a step up": `${own}/../${target}`,
  "an encoded step up": `${own}/%2e%2e/${target}`,
  "a half encoded step up": `${own}/.%2E/${target}`,
  "a step up encoded twice": `${own}/%252e%252e/${target}`,
  "a step up around a tab": `${own}/.\t./${target}`,
  "a step up around a line break": `${own}/.\r\n./${target}`,
  "backslashes": `${own}\\..\\${target}`,
  "an encoded backslash": `${own}%5C..%5C${target}`,
  "an empty folder": `${own}//${target}`,
  "an encoded line break": `${own}/a%0Ab.jpg`,
  "a control character": `${own}/a\u0001b.jpg`,
  "a stray percent sign": `${own}/100%.jpg`,
});

/** Names the app and the server give to files, and names a phone's photo library gives them. */
const NAMES = ["1718000000000.jpg", "my photo (1).jpg", "a+b.jpg", "anh đẹp.heic", "写真.png", "caf\u00e9.jpg", "cafe\u0301.jpg", "l'été & co, 2026.jpg", "a=b;c:d@e!~*$.mov", "1718000000000.feed.jpg",
  "1718000000000.thumb.jpg", "composer-drafts/7d1f2c9e-0000-4000-a000-000000000001.mp4", "telegraph-forwards/7d1f2c9e-0000-4000-a000-000000000001/0"];

/** Images the server made for something else. */
const OF_SOMETHING_ELSE: Record<string, string> = {
  "another trip's generated cover": generated("trip"),
  "another event's generated cover": generated("event"),
  "a place's generated image": PLACE_IMAGE,
  "a dubbed track": "post-media/synthetic-dubbing/a/b.mp3",
  "a caption file": "post-media/manual-captions/a/v1.json",
};

/** Files that name nobody, and images that are not stored here at all. */
const NOBODYS: Record<string, string> = {
  "a cover from before uploads carried an owner": "post-media/covers/old-cover.jpg",
  "a curated https image": "https://images.example.test/photos/old-town.jpg",
};

const savedUrl = process.env.SUPABASE_URL;
let w: OwnedFilesWorld;

beforeEach(() => {
  process.env.SUPABASE_URL = ORIGIN;
  w = ownedFilesWorld();
  Object.assign(w.tokens, { me: ME, other: OTHER, viewer: VIEWER, admin: ADMIN });
  w.tables.profiles = [ME, OTHER, VIEWER, ADMIN, OFFICIAL].map((id) => ({
    id, account_status: "active", role: id === ADMIN ? "admin" : "user", is_private: false, passport_visibility: "public",
    avatar_url: null, cover_photo_url: null, user_account_states: [], created_at: "2026-01-01T00:00:00Z",
  }));
  _setTestClient(w.client, true);
});
after(() => {
  if (savedUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = savedUrl;
  _clearTestClient();
});

const flag = (name: string) => { w.tables.feature_flags = [...(w.tables.feature_flags ?? []).filter((f) => f.flag !== name), { flag: name, enabled: true }]; };
/** What public.trip_kernel_execute keeps of a trip: its whole row after a change, and the offer of a handover. */
const tripRowEvent = (trip_id: string, sequence: number, organiser: string, cover_url: string | null) => ({ event_id: randomUUID(), trip_id, sequence, type: sequence === 1 ? "trip.created" : "trip.updated", actor_user_id: organiser,
  payload_json: { family: "trip", payload: {}, result: { id: trip_id, owner_id: organiser, cover_url } } });
const handover = (trip_id: string, from: string, cover: string | null) => [tripRowEvent(trip_id, 1, from, cover),
  { event_id: randomUUID(), trip_id, sequence: 2, type: "trip.organizer_offer", actor_user_id: from, payload_json: { family: "participant", payload: { action: "offer" }, result: {} } }];
const opens = (who: string, bare: string) => authorizeMediaAccess(w.client, who, "post-media", bare.replace(/^post-media\//, ""));

// ═══ The rule itself ════════════════════════════════════════════════════════

describe("whose file a path names", () => {
  it("removing needs the person's own name in the path, and a regular path", () => {
    for (const path of [`${ME}/a.jpg`, `covers/${ME}/a.jpg`, `avatars/${ME}/a.jpg`, `stories/${ME.toUpperCase()}/a.jpg`]) assert.equal(isOwnStoredFile("post-media", path, ME), true, path);
    for (const path of [`${OTHER}/a.jpg`, `covers/${OTHER}/a.jpg`, "covers/a.jpg", `legacy/${ME}/a.jpg`, `${OTHER}/${ME}/a.jpg`, `${ME}/../${OTHER}/a.jpg`, `/${ME}/a.jpg`, `${ME}//a.jpg`, ""]) {
      assert.equal(isOwnStoredFile("post-media", path, ME), false, path);
    }
    assert.equal(isOwnStoredFile("other-bucket", `${ME}/a.jpg`, ME), false);
  });

  it("saving refuses another person's path, and one that is not a clean path in our storage", () => {
    assert.equal(namesAnotherPersonsFile(`post-media/${encodeURIComponent(`${OTHER}/a.jpg`)}`, ME), true, "an encoded path is the same path");
    assert.equal(namesAnotherPersonsFile(`post-media/${ME}/../${OTHER}/a.jpg`, ME), true);
    for (const ref of [null, undefined, "", `post-media/photos/${OTHER}.jpg`, `https://images.example.test/${OTHER}/a.jpg`]) assert.equal(namesAnotherPersonsFile(ref, ME), false, String(ref));
  });
});

describe("a path means the same file to the rule and to whoever uses it", () => {
  it("an unclear path is nobody's own file, and no reference to one can be saved", () => {
    for (const [what, path] of Object.entries(unclear(ME, `${OTHER}/a.jpg`))) {
      assert.equal(isOwnStoredFile("post-media", path, ME), false, what);
      assert.equal(namesAnotherPersonsFile(`post-media/${path}`, ME), true, what);
      assert.equal(appStorageUrlInfo(`post-media/${path}`), null, what);
    }
  });

  it("half a character, and a space at either end, are no file name", () => {
    for (const path of [`${ME}/\ud83d.jpg`, ` ${ME}/a.jpg`, `${ME}/a.jpg `, `${ME}/a.jpg\u00a0`]) assert.equal(isOwnStoredFile("post-media", path, ME), false, JSON.stringify(path));
  });

  it("one encoding is read the same by the rule and by the reader of the file", () => {
    for (const ref of [`post-media/%${OTHER.charCodeAt(0).toString(16)}${OTHER.slice(1)}/a.jpg`, `post-media/${OTHER}%2Fa.jpg`]) {
      assert.deepEqual(appStorageUrlInfo(ref), { bucket: "post-media", path: `${OTHER}/a.jpg` }, ref);
      assert.equal(namesAnotherPersonsFile(ref, ME), true, ref);
    }
  });

  it("a storage address inside a bare path, or without both slashes after its scheme, changes nothing", () => {
    assert.equal(namesAnotherPersonsFile(`post-media/${OTHER}/storage/v1/object/public/post-media/${ME}/a.jpg`, ME), true);
    assert.equal(namesAnotherPersonsFile(`https:/files.example.test/storage/v1/object/sign/post-media/${OTHER}/a.jpg?token=t`, ME), true);
  });

  it("the names that files really have stay the person's own, in every address form", () => {
    for (const name of NAMES) {
      const bare = `post-media/${ME}/${name}`;
      assert.equal(isOwnStoredFile("post-media", `${ME}/${name}`, ME), true, name);
      for (const ref of [bare, encodeURI(bare), `${ORIGIN}/storage/v1/object/public/${encodeURI(bare)}`]) assert.equal(namesAnotherPersonsFile(ref, ME), false, ref);
      assert.equal(namesAnotherPersonsFile(`post-media/${OTHER}/${name}`, ME), true, name);
      assert.deepEqual(appStorageUrlInfo(`${ORIGIN}/storage/v1/object/public/${encodeURI(bare)}`), { bucket: "post-media", path: `${ME}/${name}` }, name);
    }
  });
});

// ═══ Reading ════════════════════════════════════════════════════════════════

describe("reading: a row that already holds an unclear path", () => {
  it("opens for nobody, and gives no link time", async () => {
    for (const [what, path] of Object.entries(unclear(ME, `${OTHER}/a.jpg`))) {
      w.tables.trips = [{ id: randomUUID(), owner_id: ME, cover_url: `post-media/${path}` }];
      for (const who of [ME, OTHER, VIEWER]) assert.equal(await opens(who, path), false, `${what}, ${who}`);
      assert.ok((await mediaAccessDeadline(w.client, ME, "post-media", path) ?? Infinity) <= Date.now(), what);
    }
  });

  it("the person's files with real names open as before", async () => {
    for (const name of NAMES.filter((n) => !n.includes("/"))) assert.equal(await opens(ME, `post-media/${ME}/${name}`), true, name);
  });
});

describe("reading: a photo of one's own post for a Memory", () => {
  const take = (url: string) => {
    const id = randomUUID();
    w.tables.posts = [{ id, author_id: ME, status: "active", post_status: "published", visibility: "public", deleted_at: null, media_urls: [url], media_type: "image" }];
    return resolveOwnPostMedia(w.client, { viewerId: ME, postId: id, mediaIndex: 0 });
  };

  it("the person's own file is taken in every address form, encoded or not, and the stored text is kept", async () => {
    for (const name of NAMES.filter((n) => !n.includes("/"))) for (const bare of new Set([`post-media/${ME}/${name}`, encodeURI(`post-media/${ME}/${name}`)])) {
      for (const [form, url] of Object.entries(spellings(bare))) {
        const taken = await take(url);
        assert.ok(taken.ok, `${form}: ${url}`);
        assert.equal(taken.value.mediaUrl, url);
      }
    }
  });

  it("an unclear address and another person's file are refused in every address form", async () => {
    for (const [what, path] of Object.entries({ ...unclear(ME, `${OTHER}/a.jpg`), "another person's file": `${OTHER}/a.jpg`, "another person's encoded file": `${OTHER}/my%20photo.jpg` })) {
      for (const [form, url] of Object.entries(spellings(`post-media/${path}`))) {
        const taken = await take(url);
        assert.deepEqual(taken.ok ? "taken" : taken.reason, "not_found", `${what}, ${form}`);
      }
    }
  });

  it("an https image from elsewhere is still taken as it is", async () => {
    const url = NOBODYS["a curated https image"]!;
    assert.equal((await take(url)).ok, true);
  });
});

describe("reading: the owner named in the path counts first", () => {
  const record = (bare: string, owner: string) => (w.tables.media_assets ??= []).push({
    id: randomUUID(), storage_bucket: "post-media", storage_path: bare.slice("post-media/".length),
    owner_user_id: owner, moderation_status: "active", deleted_at: null,
  });

  it("a record in another name does not take the file away from the person its path names", async () => {
    const file = `post-media/${OTHER}/mine.jpg`;
    record(file, ME);
    assert.equal(await opens(OTHER, file), true, "the person the path names keeps the file");
    assert.equal(await opens(ME, file), false, "the recorded name does not open it");
  });

  it("a recorded owner counts when the path names nobody", async () => {
    const file = "post-media/legacy/photo.jpg";
    record(file, ME);
    assert.equal(await opens(ME, file), true);
    assert.equal(await opens(VIEWER, file), false);
  });

  it("a restored file still belongs to its recorded owner", async () => {
    const [asset, reservation] = [randomUUID(), randomUUID()];
    const file = `_recovered/${asset}/${reservation}/original.jpg`;
    w.tables.media_assets = [{
      id: asset, storage_bucket: "post-media", storage_path: file, thumbnail_path: null, owner_user_id: ME, version: 3,
      moderation_status: "active", processing_status: "ready", purge_status: "not_requested", deleted_at: null,
    }];
    w.tables.media_asset_lifecycle_events = [{
      id: randomUUID(), media_asset_id: asset, event_type: "restoration_activated",
      details: { reservationId: reservation, bucket: "post-media", destinationPath: file, version: 3, objects: [{ path: file }] },
    }];
    assert.equal(await opens(ME, file), true, "its owner reads it");
    assert.equal(await opens(VIEWER, file), false, "nobody else does");
    w.tables.stories = [{ id: "s", owner_id: ME, media_url: `post-media/${file}`, state: "active", visibility: "public", expires_at: soon() }];
    assert.equal(await opens(VIEWER, file), true, "and the owner's story still publishes it");
  });

  it("a recorded owner does not count for a generated image", async () => {
    const trip = randomUUID(), image = generated("trip", trip);
    record(image, ME);
    w.tables.trips = [{ id: trip, owner_id: OTHER, cover_url: image }];
    w.tables.trip_members = [{ trip_id: trip, user_id: VIEWER, role: "member", status: "accepted" }];
    w.tables.generated_visuals = [{ id: "g", entity_type: "trip", entity_id: trip, owner_user_id: OTHER, status: "ready", hero_path: image.slice("post-media/".length) }];
    assert.equal(await opens(ME, image), false, "the recorded name is on neither side of this trip");
    assert.equal(await opens(VIEWER, image), true, "the trip's crew still sees it");
    assert.equal(await opens(OTHER, image), true, "and so does its organiser");
  });

  it("a post an administrator made for the official account is still served", async () => {
    const file = `post-media/${ADMIN}/news.jpg`, post = randomUUID();
    record(file, ADMIN);
    w.tables.posts = [{ id: post, author_id: OFFICIAL, visibility: "public", status: "active", post_status: "published", media_urls: [file], deleted_at: null }];
    w.tables.post_media = [{ id: "m", post_id: post, user_id: ADMIN, storage_bucket: "post-media", storage_path: `${ADMIN}/news.jpg`, moderation_status: "approved", processing_status: "ready", deleted_at: null }];
    const officialPost = await opens(VIEWER, file);
    w.tables.media_assets = [];
    assert.equal(officialPost, await opens(VIEWER, file), "the record names the same person as the path, so it changes nothing");
    assert.equal(await opens(ADMIN, file), true);
  });
});

describe("reading: a row of another person is no match", () => {
  const file = `post-media/${OTHER}/photo.jpg`;
  const story = (owner: string, over = {}) => ({ id: randomUUID(), owner_id: owner, media_url: file, state: "active", visibility: "public", close_friends_only: false, expires_at: soon(), deleted_at: null, ...over });
  const highlight = (owner: string, over = {}) => ({ id: randomUUID(), owner_id: owner, media_url: file, visibility: "public", expires_at: soon(), deleted_at: null, ...over });
  const trip = (owner: string, crew: string[], over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    (w.tables.trips ??= []).push({ id, owner_id: owner, cover_url: file, created_at: `2026-01-${String(w.tables.trips.length + 1).padStart(2, "0")}`, ...over });
    for (const user_id of [owner, ...crew]) (w.tables.trip_members ??= []).push({ trip_id: id, user_id, role: user_id === owner ? "owner" : "member", status: "accepted" });
    return id;
  };

  it("it does not open the file: story, highlight or trip cover", async () => {
    w.tables.stories = [story(ME)];
    w.tables.highlights = [highlight(ME)];
    trip(ME, [VIEWER]);
    assert.equal(await opens(ME, file), false, "not to the person whose rows they are");
    assert.equal(await opens(VIEWER, file), false, "not to their audience");
    assert.equal(await opens(OTHER, file), true, "the file's owner still has it");
  });

  it("it does not hide what the owner publishes: story", async () => {
    w.tables.stories = [story(ME, { state: "expired" }), story(OTHER)];
    assert.equal(await opens(VIEWER, file), true);
  });

  it("it does not hide what the owner publishes: highlight", async () => {
    w.tables.stories = [story(ME, { state: "deleted" })];
    w.tables.highlights = [highlight(ME, { visibility: "private" }), highlight(OTHER)];
    assert.equal(await opens(VIEWER, file), true);
  });

  it("it does not hide what the owner publishes: trip cover", async () => {
    w.tables.stories = [story(ME)];
    w.tables.highlights = [highlight(ME, { visibility: "private" })];
    for (let i = 0; i < 30; i++) trip(ME, []);
    trip(OTHER, [VIEWER]);
    assert.equal(await opens(VIEWER, file), true, "the owner's crew sees the cover");
    assert.equal(await opens(ADMIN, file), false, "someone on neither trip does not");
  });

  it("it does not hide a place image, which names nobody", async () => {
    const image = PLACE_IMAGE;
    w.tables.generated_visuals = [{ id: "g", entity_type: "place", entity_id: "p", owner_user_id: null, status: "ready", hero_path: image.slice("post-media/".length) }];
    assert.equal(await opens(VIEWER, image), true, "control");
    w.tables.stories = [story(ME, { media_url: image, visibility: "close_friends" })];
    w.tables.highlights = [highlight(ME, { media_url: image, visibility: "private" })];
    trip(ME, [], { cover_url: image });
    assert.equal(await opens(VIEWER, image), true);
  });

  it("the owner's own rules still apply to the owner's rows", async () => {
    w.tables.stories = [story(OTHER, { expires_at: past() })];
    assert.equal(await opens(VIEWER, file), false, "an expired story");
    w.tables.stories = [];
    w.tables.highlights = [highlight(OTHER, { visibility: "private" })];
    assert.equal(await opens(VIEWER, file), false, "a private highlight");
    w.tables.highlights = [highlight(OTHER, { expires_at: past() })];
    assert.equal(await opens(VIEWER, file), false, "an expired highlight");
  });

  it("it does not bring back a story its owner deleted for good", async () => {
    w.tables.stories = [story(OTHER, { state: "deleted", deleted_at: "2020-01-01T00:00:00Z", expires_at: "2020-01-01T00:00:00Z" })];
    assert.equal(await opens(OTHER, file), false, "control");
    w.tables.stories.unshift(story(ME));
    assert.equal(await opens(OTHER, file), false);
  });

  it("a deleted highlight is not served, and does not stand in front of a live one", async () => {
    w.tables.highlights = [highlight(OTHER, { deleted_at: past() })];
    assert.equal(await opens(VIEWER, file), false);
    w.tables.highlights.push(highlight(OTHER));
    assert.equal(await opens(VIEWER, file), true);
  });

  it("the crew of a trip that was handed over keeps the first organiser's cover", async () => {
    const handed = trip(ME, [VIEWER, OTHER]);
    assert.equal(await opens(VIEWER, file), false, "control: a trip that was never the file owner's");
    w.tables.trip_events = handover(handed, OTHER, file);
    assert.equal(await opens(VIEWER, file), true, "the crew");
    assert.equal(await opens(ME, file), true, "the new organiser");
    assert.equal(await opens(ADMIN, file), false, "nobody outside the trip");
    w.tables.trip_events = w.tables.trip_events.filter((e) => e.type === "trip.organizer_offer");
    assert.equal(await opens(VIEWER, file), true, "a trip from before its history kept the cover");
  });

  it("the crew of a trip from before its history kept the cover still sees it after the new organiser edits the trip", async () => {
    const handed = trip(ME, [VIEWER, OTHER]);
    const [, offer] = handover(handed, OTHER, file);
    w.tables.trip_events = [offer!, tripRowEvent(handed, 3, ME, file)];
    for (const who of [VIEWER, ME]) assert.equal(await opens(who, file), true, "a row from after the offer says nothing about the cover before it");
    assert.equal(await opens(ADMIN, file), false, "nobody outside the trip");
  });

  it("the offer does not open another file of the first organiser", async () => {
    const handed = trip(ME, [VIEWER, OTHER]);
    w.tables.trip_events = handover(handed, OTHER, `post-media/${OTHER}/the-cover.jpg`);
    for (const who of [VIEWER, ME]) assert.equal(await opens(who, file), false, "the history shows another cover");
    w.tables.trip_events.push(tripRowEvent(handed, 9, ME, file));
    assert.equal(await opens(VIEWER, file), false, "the new organiser naming the file proves nothing");
    w.tables.trip_events = handover(handed, OTHER, null);
    assert.equal(await opens(VIEWER, file), false, "the trip had no cover");
  });

  it("another kind of event, another person's offer or an unreadable history proves nothing", async () => {
    const id = trip(ME, [VIEWER, OTHER]);
    w.tables.trip_events = [{ trip_id: id, type: "trip.member_left", actor_user_id: OTHER }, { trip_id: id, type: "trip.organizer_offer", actor_user_id: ADMIN },
      { trip_id: randomUUID(), type: "trip.organizer_offer", actor_user_id: OTHER }];
    assert.equal(await opens(VIEWER, file), false);
    w.tables.trip_events = [{ trip_id: id, type: "trip.organizer_offer", actor_user_id: OTHER }];
    w.readErrors.trip_events = { code: "57014", message: "timeout" };
    assert.equal(await opens(VIEWER, file), false);
  });

  it("an old cover that names nobody still opens for the members of the trips that use it", async () => {
    const old = NOBODYS["a cover from before uploads carried an owner"]!;
    trip(ME, [], { cover_url: old });
    trip(OTHER, [VIEWER], { cover_url: old });
    assert.equal(await opens(VIEWER, old), true, "a trip the viewer is not on, listed first, does not hide it");
    assert.equal(await opens(ADMIN, old), false);
  });

  it("an old cover keeps its crew when its media record is in another person's name", async () => {
    for (const old of ["post-media/trips/x.jpg", NOBODYS["a cover from before uploads carried an owner"]!]) {
      Object.assign(w.tables, { trips: [], trip_members: [] });
      trip(OTHER, [VIEWER], { cover_url: old });
      w.tables.media_assets = [{ id: randomUUID(), storage_bucket: "post-media", storage_path: old.slice("post-media/".length), owner_user_id: ME, moderation_status: "active", deleted_at: null }];
      assert.equal(await opens(VIEWER, old), true, "the crew");
      assert.equal(await opens(OTHER, old), true, "the organiser");
      assert.equal(await opens(ADMIN, old), false, "nobody outside the trip");
    }
  });

  it("a restored file opens as a cover for its owner's trip only", async () => {
    const [asset, reservation] = [randomUUID(), randomUUID()];
    const path = `_recovered/${asset}/${reservation}/original.jpg`, restored = `post-media/${path}`;
    w.tables.media_assets = [{
      id: asset, storage_bucket: "post-media", storage_path: path, thumbnail_path: null, owner_user_id: OTHER, version: 3,
      moderation_status: "active", processing_status: "ready", purge_status: "not_requested", deleted_at: null,
    }];
    w.tables.media_asset_lifecycle_events = [{
      id: randomUUID(), media_asset_id: asset, event_type: "restoration_activated",
      details: { reservationId: reservation, bucket: "post-media", destinationPath: path, version: 3, objects: [{ path }] },
    }];
    trip(ME, [VIEWER], { cover_url: restored });
    assert.equal(await opens(VIEWER, restored), false);
    trip(OTHER, [VIEWER], { cover_url: restored });
    assert.equal(await opens(VIEWER, restored), true);
  });

  it("a path with a detour in it is nobody's old cover", async () => {
    for (const detour of [`post-media/./${OTHER}/photo.jpg`, `post-media/covers/.//${OTHER}/photo.jpg`, `post-media/./${generated("trip").slice("post-media/".length)}`]) {
      trip(ME, [], { cover_url: detour });
      assert.equal(await opens(ME, detour), false, detour);
    }
  });
});

describe("reading: a generated image belongs to what it was made for", () => {
  const visual = (type: "trip" | "event", id: string, over = {}) => {
    const image = generated(type, id);
    (w.tables.generated_visuals ??= []).push({ id: randomUUID(), entity_type: type, entity_id: id, owner_user_id: OTHER, status: "ready", hero_path: image.slice("post-media/".length), ...over });
    return image;
  };
  const tripOf = (owner: string, crew: string[], cover_url: string | null = null) => {
    const row = { id: randomUUID(), owner_id: owner, cover_url, created_at: "2026-01-01" };
    (w.tables.trips ??= []).push(row);
    for (const user_id of [owner, ...crew]) (w.tables.trip_members ??= []).push({ trip_id: row.id, user_id, role: user_id === owner ? "owner" : "member", status: "accepted" });
    return row;
  };

  it("another private trip's image does not open on a trip of one's own", async () => {
    const theirs = tripOf(OTHER, [VIEWER]);
    const image = visual("trip", theirs.id);
    theirs.cover_url = image;
    tripOf(ME, [ADMIN], image);
    assert.equal(await opens(ME, image), false, "the person who took it");
    assert.equal(await opens(ADMIN, image), false, "and their crew");
    assert.equal(await opens(VIEWER, image), true, "the crew of the trip it was made for");
    assert.equal(await opens(OTHER, image), true);
  });

  it("another private event's image does not open on a trip of one's own", async () => {
    const event = randomUUID(), image = visual("event", event);
    w.tables.events = [{ id: event, host_id: OTHER, visibility: "invite_only", state: "open" }];
    w.tables.event_rsvps = [{ event_id: event, user_id: VIEWER, status: "going" }];
    tripOf(ME, [ADMIN], image);
    assert.equal(await opens(ME, image), false);
    assert.equal(await opens(ADMIN, image), false);
    assert.equal(await opens(VIEWER, image), true, "a guest of that event");
    assert.equal(await opens(OTHER, image), true, "its host");
  });

  it("an image with no record of what it was made for, and another server-made file, open for nobody", async () => {
    for (const image of [generated("trip"), generated("event"), "post-media/synthetic-dubbing/a/b.mp3"]) {
      tripOf(ME, [VIEWER], image);
      assert.equal(await opens(ME, image), false, image);
      assert.equal(await opens(VIEWER, image), false, image);
    }
  });

  it("a regenerated image stays open to the trip's crew only while it is that trip's cover", async () => {
    const theirs = tripOf(OTHER, [VIEWER]);
    const image = visual("trip", theirs.id, { status: "replaced", owner_user_id: null });
    tripOf(ME, [], image);
    assert.equal(await opens(VIEWER, image), false, "another trip's cover proves nothing");
    theirs.cover_url = image;
    assert.equal(await opens(VIEWER, image), true);
    assert.equal(await opens(ME, image), false);
    w.tables.generated_visuals![0]!.status = "blocked";
    assert.equal(await opens(VIEWER, image), false, "one an administrator disabled stays closed");
  });
});

/**
 * One file can be used more than once: in two posts, sent to two chats, in an old
 * story and a new one. Each use opens it for its own people, in whatever order the
 * rows come. No two are combined, and what is wrong with the file closes it.
 */
describe("reading: every use of a file counts, and each for its own people", () => {
  const path = `${OTHER}/photo.jpg`, file = `post-media/${path}`;
  const TRIP = randomUUID();
  let n = 0;
  const later = () => new Date(Date.now() - hour + ++n * 1000).toISOString();
  const post = (over = {}) => ({ id: randomUUID(), author_id: OTHER, visibility: "public", status: "active", post_status: "published", trip_id: null, deleted_at: null, media_urls: [file], created_at: later(), ...over });
  const row = (post_id: string, over = {}) => ({ id: randomUUID(), post_id, storage_path: path, moderation_status: "approved", processing_status: "ready", deleted_at: null, ...over });
  const message = (thread_id: string, over = {}) => ({ id: randomUUID(), thread_id, sender_id: OTHER, media_url: file, media_thumbnail_url: null, deleted_at: null, created_at: later(), ...over });
  const seat = (thread_id: string, user_id: string, over = {}) => ({ thread_id, user_id, left_at: null, visible_from_at: null, ...over });
  const story = (over = {}) => ({ id: randomUUID(), owner_id: OTHER, media_url: file, state: "active", visibility: "public", close_friends_only: false, expires_at: soon(), deleted_at: null, ...over });
  const highlight = (over = {}) => ({ id: randomUUID(), owner_id: OTHER, media_url: file, visibility: "public", expires_at: soon(), deleted_at: null, archived_at: null, ...over });
  const crew = (user: string) => ({ trip_id: TRIP, user_id: user, role: "member", status: "accepted" });
  /** The same answer whichever of the rows comes first, also for a database that would give them in no order. */
  const eitherWay = async (table: string, rows: any[], who: string, expected: boolean, what: string) => {
    for (const order of [rows, [...rows].reverse()]) {
      const stamps = order.map((r) => r.created_at).sort();
      w.tables[table] = order.map((r, i) => (r.created_at ? { ...r, created_at: stamps[i] } : r));
      assert.equal(await opens(who, file), expected, what);
    }
  };

  it("posts: a private one, a deleted one or one of somebody else does not hide a public one", async () => {
    await eitherWay("posts", [post({ visibility: "private" }), post()], VIEWER, true, "private and public");
    await eitherWay("posts", [post({ deleted_at: past() }), post()], VIEWER, true, "deleted and public");
    await eitherWay("posts", [post({ author_id: ME, visibility: "private" }), post()], VIEWER, true, "somebody else's and public");
  });

  it("posts: two that are not for this person open nothing together", async () => {
    await eitherWay("posts", [post({ visibility: "private" }), post({ deleted_at: past() })], VIEWER, false, "a private one and a deleted public one");
    await eitherWay("posts", [post({ visibility: "private" }), post({ author_id: ME })], VIEWER, false, "a private one and somebody else's public one");
    w.tables.trip_members = [crew(VIEWER)];
    await eitherWay("posts", [post({ visibility: "private" }), post({ visibility: "trip_only", trip_id: TRIP })], VIEWER, true, "control: the crew of the trip");
    assert.equal(await opens(ADMIN, file), false);
  });

  it("posts: one that has a media row is judged by it alone, and does not close another post", async () => {
    const shown = post(), other = post();
    w.tables.media_assets = [{ id: "a", storage_bucket: "post-media", storage_path: path, owner_user_id: OTHER, moderation_status: "active", deleted_at: null }];
    w.tables.media_attachments = [{ id: "x", media_asset_id: "a", entity_type: "post", entity_id: shown.id, visibility_override: "private" }];
    w.tables.post_media = [row(shown.id)];
    w.tables.posts = [shown];
    assert.equal(await opens(VIEWER, file), false, "its photo is set to private");
    await eitherWay("posts", [shown, other], VIEWER, true, "another post shows the same file");
  });

  it("posts: a photo that was taken out of a post does not come back through the post's old list", async () => {
    const edited = post();
    w.tables.posts = [edited];
    assert.equal(await opens(VIEWER, file), true, "control");
    const other = post({ visibility: "private" });
    w.tables.post_media = [row(edited.id, { deleted_at: past() }), row(other.id)];
    await eitherWay("posts", [edited, other], VIEWER, false, "the other post that still has it is private");
    await eitherWay("posts", [edited, { ...other, visibility: "public" }], VIEWER, true, "and shows it when it is not");
  });

  it("chats: the one this person is in counts, wherever else the file was sent", async () => {
    w.tables.message_thread_members = [seat("a", ADMIN), seat("b", VIEWER)];
    await eitherWay("messages", [message("a"), message("b")], VIEWER, true, "in b");
    await eitherWay("messages", [message("a"), message("b")], ME, false, "in neither");
    await eitherWay("messages", [message("b", { sender_id: ME }), message("a")], VIEWER, false, "their chat has it only from somebody whose file it is not");
    await eitherWay("messages", [message("a"), message("b", { deleted_at: past() })], VIEWER, false, "deleted in their chat");
    w.tables.message_thread_members = [seat("a", ADMIN), seat("b", VIEWER, { left_at: past() })];
    await eitherWay("messages", [message("a"), message("b")], VIEWER, false, "left b");
  });

  it("chats: each message keeps the time from which its own chat may be read", async () => {
    flag("telegraph_history_bound_enabled");
    const early = "2026-01-01T00:00:00Z", joined = "2026-02-01T00:00:00Z", after = "2026-03-01T00:00:00Z";
    const at = (thread: string, created_at: string) => ({ ...message(thread), created_at });
    w.tables.message_thread_members = [seat("a", ADMIN), seat("b", VIEWER, { visible_from_at: joined })];
    for (const [rows, expected] of [[[at("a", after), at("b", early)], false], [[at("b", early), at("b", after)], true], [[at("a", early), at("b", after)], true]] as const) {
      for (const order of [rows, [...rows].reverse()]) {
        w.tables.messages = [...order];
        assert.equal(await opens(VIEWER, file), expected, JSON.stringify(order.map((m) => [m.thread_id, m.created_at])));
      }
    }
  });

  it("chats: a place in a circle's chat across a block opens nothing, and an ordinary chat still does", async () => {
    w.tables.message_threads = [{ id: "circle", thread_type: "circle", circle_owner_id: ME }, { id: "b", thread_type: "group", circle_owner_id: null }];
    w.tables.blocks = [{ id: "1", blocker_id: ME, blocked_id: VIEWER }];
    w.tables.message_thread_members = [seat("circle", VIEWER)];
    await eitherWay("messages", [message("circle"), message("a")], VIEWER, false, "across the block");
    w.tables.message_thread_members = [seat("circle", VIEWER), seat("b", VIEWER)];
    await eitherWay("messages", [message("circle"), message("b")], VIEWER, true, "and in an ordinary chat");
  });

  it("stories: an old one does not hide the one that runs, and lends it nobody", async () => {
    const over = [{ state: "expired", expires_at: past() }, { expires_at: past() }, { state: "deleted" }, { state: "saved", expires_at: past() }];
    for (const old of over) {
      await eitherWay("stories", [story(old), story()], VIEWER, true, `${JSON.stringify(old)} and a running one`);
      await eitherWay("stories", [story(old), story({ visibility: "close_friends" })], VIEWER, false, `${JSON.stringify(old)}, public, and a running one for close friends`);
    }
  });

  it("stories: of two that run, the one for this person opens it", async () => {
    await eitherWay("stories", [story({ visibility: "close_friends" }), story()], VIEWER, true, "close friends and public");
    await eitherWay("stories", [story({ hidden_user_ids: [VIEWER] }), story()], VIEWER, true, "hidden from this person and public");
    await eitherWay("stories", [story({ hidden_user_ids: [VIEWER] }), story({ visibility: "close_friends" })], VIEWER, false, "neither");
    w.tables.close_friends = [{ owner_id: OTHER, friend_user_id: VIEWER }];
    await eitherWay("stories", [story({ hidden_user_ids: [VIEWER] }), story({ visibility: "close_friends" })], VIEWER, true, "a close friend");
  });

  it("stories: one that a moderator took down closes the file for every story and highlight", async () => {
    await eitherWay("stories", [story({ state: "removed" }), story()], VIEWER, false, "with a running one");
    w.tables.highlights = [highlight()];
    w.tables.posts = [post({ visibility: "private" })];
    assert.equal(await opens(VIEWER, file), false, "a private post in front of it does not open the way to the highlight");
    w.tables.stories = [];
    assert.equal(await opens(VIEWER, file), true, "control");
  });

  it("different uses: one that is not for this person does not close what another shows", async () => {
    const shows: Record<string, () => void> = {
      "a post": () => { w.tables.posts = [...(w.tables.posts ?? []), post()]; },
      "a chat": () => { w.tables.messages = [...(w.tables.messages ?? []), message("b")]; w.tables.message_thread_members = [seat("a", ADMIN), seat("b", VIEWER)]; },
      "a story": () => { w.tables.stories = [...(w.tables.stories ?? []), story()]; },
      "a highlight": () => { w.tables.highlights = [highlight()]; },
      "a trip's cover": () => { w.tables.trips = [{ id: TRIP, owner_id: OTHER, cover_url: file, created_at: "2026-01-01" }]; w.tables.trip_members = [crew(VIEWER)]; },
    };
    const refuses: Record<string, () => void> = {
      "a private post": () => { w.tables.posts = [post({ visibility: "private" })]; },
      "a private post with a media row": () => { const own = post({ visibility: "private" }); w.tables.posts = [own]; w.tables.post_media = [row(own.id)]; },
      "a chat with others": () => { w.tables.messages = [message("a")]; w.tables.message_thread_members = [seat("a", ADMIN)]; },
      "a story for close friends": () => { w.tables.stories = [story({ visibility: "close_friends" })]; },
    };
    for (const [no, close] of Object.entries(refuses)) for (const [yes, show] of Object.entries(shows)) {
      for (const t of ["posts", "post_media", "messages", "message_thread_members", "stories", "highlights", "trips", "trip_members"]) w.tables[t] = [];
      close();
      assert.equal(await opens(VIEWER, file), false, `control: ${no}`);
      show();
      // A story leaves its file to a highlight or a memory only, and not to a cover (decide(), 3d).
      assert.equal(await opens(VIEWER, file), !(no === "a story for close friends" && yes === "a trip's cover"), `${no}, and ${yes}`);
      assert.equal(await opens(ME, file), ["a post", "a story", "a highlight"].includes(yes), `${no}, and ${yes}: somebody in neither the chat nor the trip`);
    }
  });

  it("a post that was deleted or taken down closes the file, unless another post shows it", async () => {
    const gone: Record<string, any> = { deleted: { deleted_at: past() }, "taken down": { status: "removed" } };
    for (const [what, over] of Object.entries(gone)) for (const withRow of [false, true]) {
      const old = post(over), up = post(), kept = post({ visibility: "private" });
      const rows = (...posts: any[]) => { w.tables.post_media = withRow ? posts.map((x) => row(x.id)) : []; };
      Object.assign(w.tables, { messages: [message("b")], message_thread_members: [seat("b", VIEWER)], stories: [story()], highlights: [highlight()] });
      rows(old, kept);
      await eitherWay("posts", [old, kept], VIEWER, false, `${what}, ${withRow}: neither a chat, a story nor a highlight brings it back`);
      rows(kept);
      w.tables.posts = [kept];
      assert.equal(await opens(VIEWER, file), true, "control: without that post they show it");
      Object.assign(w.tables, { messages: [], stories: [], highlights: [] });
      rows(old, up);
      await eitherWay("posts", [old, up], VIEWER, true, `${what}, ${withRow}: another post shows it`);
    }
  });

  it("the owner keeps a file that one live thing of theirs still uses", async () => {
    const gone = { state: "deleted", deleted_at: "2020-01-01T00:00:00Z", expires_at: "2020-01-01T00:00:00Z" };
    w.tables.stories = [story(gone)];
    assert.equal(await opens(OTHER, file), false, "control: deleted for good");
    w.tables.posts = [post({ visibility: "private" })];
    assert.equal(await opens(OTHER, file), true, "their own private post");
    w.tables.posts = [];
    await eitherWay("stories", [story(gone), story({ state: "expired", expires_at: past() })], OTHER, true, "a story in their archive");
  });

  it("an unreadable legacy post blocks other uses until the post lookup succeeds", async () => {
    const failed = { code: "57014", message: "timeout" };
    w.tables.posts = [post()];
    w.readErrors.posts = failed;
    assert.equal(await opens(VIEWER, file), false, "posts");
    w.tables.stories = [story()];
    assert.equal(await opens(VIEWER, file), false, "a readable story cannot clear an unreadable post");
    w.tables.stories = [];
    w.tables.posts = [post({ status: "removed" })];
    w.tables.highlights = [highlight()];
    assert.equal(await opens(VIEWER, file), false, "a public highlight cannot clear an unreadable legacy post");
    delete w.readErrors.posts;
    assert.equal(await opens(VIEWER, file), false, "the post is still down");
    w.tables.posts = [];
    assert.equal(await opens(VIEWER, file), true, "a successful empty lookup permits the live highlight");
    w.tables.highlights = [];
    Object.assign(w.tables, { posts: [], stories: [], messages: [message("b")], message_thread_members: [seat("b", VIEWER)] });
    assert.equal(await opens(VIEWER, file), true, "control");
    w.readErrors.message_thread_members = failed;
    assert.equal(await opens(VIEWER, file), false, "who is in the chat");
  });
});

describe("how long a link may live", () => {
  const file = `post-media/${OTHER}/photo.jpg`;
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const story = (owner: string, over = {}) => ({ id: randomUUID(), owner_id: owner, media_url: file, state: "active", expires_at: at(10), ...over });
  const until = (bare = file) => mediaAccessDeadline(w.client, VIEWER, "post-media", bare.slice("post-media/".length));

  it("the owner's story sets it, another person's does not", async () => {
    const own = story(OTHER);
    w.tables.stories = [story(ME, { expires_at: at(600) }), own];
    assert.equal(await until(), Date.parse(own.expires_at), "not lengthened");
    w.tables.stories = [story(ME, { expires_at: past() })];
    assert.equal(await until(), null, "not shortened");
  });

  it("the same for the highlight of a saved story, and a deleted highlight does not count", async () => {
    const own = { id: "h2", owner_id: OTHER, media_url: file, expires_at: at(20), deleted_at: null };
    w.tables.stories = [story(OTHER, { state: "saved" })];
    w.tables.highlights = [{ id: "h0", owner_id: ME, media_url: file, expires_at: at(600), deleted_at: null }, { ...own, id: "h1", expires_at: at(600), deleted_at: past() }, own];
    assert.equal(await until(), Date.parse(own.expires_at));
  });

  it("a file whose path names nobody follows its recorded owner's story", async () => {
    const legacy = "post-media/legacy/photo.jpg", own = story(OTHER, { media_url: legacy });
    w.tables.media_assets = [{ id: "a", storage_bucket: "post-media", storage_path: "legacy/photo.jpg", owner_user_id: OTHER }];
    w.tables.stories = [story(ME, { media_url: legacy, expires_at: at(600) }), own];
    assert.equal(await until(legacy), Date.parse(own.expires_at));
    w.readErrors.media_assets = { code: "57014", message: "timeout" };
    assert.ok((await until(legacy))! <= Date.now(), "an unread record gives the shortest link");
  });
});

// ═══ Routes ═════════════════════════════════════════════════════════════════

let server: http.Server;
let base = "";
const logged: string[] = [];

before(async () => {
  process.env.SUPABASE_URL = ORIGIN;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const line = (o: unknown, m?: unknown) => { logged.push(JSON.stringify([o, m])); };
    req.log = { info() {}, debug() {}, warn: line, error: line };
    next();
  });
  for (const name of ["profile", "trips", "trips-expansion", "highlights", "passportStamps", "hiddenGems", "memories", "admin", "events", "og", "collections", "rentABuddy", "rentABuddySpec", "messaging", "telegraphVoice", "telegraphKinds", "discovery", "adminMedia", "roamOutings", "reviews", "mediaFile"]) {
    app.use("/api", (await import(`../routes/${name}.js`)).default);
  }
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); });

async function call(method: string, path: string, body?: unknown, token = "me"): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": `save-${randomUUID()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
/** Work a route starts after it has answered. */
const settle = () => new Promise((done) => setTimeout(done, 60));
const refused = (r: { status: number; body: any }, what: string) => {
  assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.error, "invalid_payload", what);
  assert.ok(!JSON.stringify(r.body).includes(OTHER), "the answer names no one");
};

describe("saving: a file whose path names another person is refused", () => {
  const theirs = `post-media/${OTHER}/photo.jpg`;
  const mine = `post-media/${ME}/photo.jpg`;
  const ownPaths = [mine, `post-media/memories/${ME}/photo.jpg`, `post-media/stories/${ME}/photo.jpg`, `post-media/covers/${ME}/photo.jpg`];
  const tripRow = (over = {}) => ({ id: randomUUID(), owner_id: ME, title: "Lisbon", destination_city: "Lisbon", status: "planning", start_date: null, end_date: null, cover_url: null, visibility: "private", ...over });

  /** `uploadsOnly`: it takes nothing from outside our storage. */
  interface Door { name: string; send(ref: string): Promise<{ status: number; body: any }>; stored(): unknown; untouched(): void; uploadsOnly?: true }
  const doors: Door[] = [
    {
      name: "POST /trips",
      send: (coverUrl) => call("POST", "/trips", { title: "Lisbon", destinationCity: "Lisbon", coverUrl }),
      stored: () => w.tables.trips?.at(-1)?.cover_url,
      untouched: () => assert.equal(w.tables.trips?.length ?? 0, 0),
    },
    ...["", "/settings"].map((suffix) => ({
      name: `PATCH /trips/:tripId${suffix}`,
      send: (coverUrl: string) => {
        w.tables.trips = [tripRow()];
        return call("PATCH", `/trips/${w.tables.trips[0]!.id}${suffix}`, { coverUrl });
      },
      stored: () => w.tables.trips![0]!.cover_url,
      untouched: () => assert.equal(w.tables.trips![0]!.cover_url, null),
    })),
    {
      name: "POST /highlights",
      send: (mediaUrl) => call("POST", "/highlights", { mediaUrl, mediaType: "image/jpeg" }),
      stored: () => w.tables.highlights?.at(-1)?.media_url,
      untouched: () => assert.equal(w.tables.highlights?.length ?? 0, 0),
    },
    {
      name: "POST /me/passport/memories",
      send: (photoUrl) => { flag("passport_memories_enabled"); return call("POST", "/me/passport/memories", { title: "Harbour", photoUrl }); },
      stored: () => w.tables.passport_memories?.at(-1)?.photo_url,
      untouched: () => assert.equal(w.tables.passport_memories?.length ?? 0, 0),
    },
    {
      name: "PATCH /me/passport/memories/:id",
      send: (photoUrl) => {
        flag("passport_memories_enabled");
        w.tables.passport_memories = [{ id: "m1", user_id: ME, status: "active", title: "Harbour", photo_url: null }];
        return call("PATCH", "/me/passport/memories/m1", { photoUrl });
      },
      stored: () => w.tables.passport_memories![0]!.photo_url,
      untouched: () => assert.equal(w.tables.passport_memories![0]!.photo_url, null),
    },
    {
      name: "POST /hidden-gems",
      send: (imageUrl) => { flag("hidden_gems_enabled"); return call("POST", "/hidden-gems", { name: "Quiet bar", city: "Lisbon", country: "Portugal", category: "food", description: "A small bar on a quiet street.", imageUrl }); },
      stored: () => w.tables.hidden_gems?.at(-1)?.image_url,
      untouched: () => assert.equal(w.tables.hidden_gems?.length ?? 0, 0),
    },
    {
      name: "PATCH /me/profile (cover)",
      send: (coverUrl) => call("PATCH", "/me/profile", { coverUrl }),
      stored: () => w.tables.profiles![0]!.cover_photo_url,
      untouched: () => assert.equal(w.tables.profiles![0]!.cover_photo_url, null),
    },
    {
      name: "POST /events",
      send: (coverUrl) => { flag("events_enabled"); return call("POST", "/events", { title: "Picnic", coverUrl, coverMediaType: "image" }); },
      stored: () => w.tables.events?.at(-1)?.cover_url,
      untouched: () => assert.equal((w.tables.events?.length ?? 0) + (w.tables.event_media?.length ?? 0), 0),
    },
    {
      name: "POST /events/drafts/:draftId/publish",
      send: (coverUrl) => {
        flag("events_enabled");
        const draft = randomUUID();
        w.tables.event_drafts = [{ id: draft, host_id: ME, data: { title: "Picnic", startsAt: soon(), locationName: `Park ${draft}`, coverUrl, coverMediaType: "image" } }];
        return call("POST", `/events/drafts/${draft}/publish`, {});
      },
      stored: () => w.tables.events?.at(-1)?.cover_url,
      untouched: () => assert.equal((w.tables.events?.length ?? 0) + (w.tables.event_media?.length ?? 0), 0),
    },
    {
      name: "PATCH /events/:id",
      send: (coverUrl) => { w.tables.events = [eventRow()]; return call("PATCH", `/events/${w.tables.events[0]!.id}`, { coverUrl }); },
      stored: () => w.tables.events![0]!.cover_url,
      untouched: () => assert.equal(w.tables.events![0]!.cover_url, null),
    },
    {
      name: "POST /users/me/collections",
      send: (coverUrl) => call("POST", "/users/me/collections", { name: "Beaches", coverUrl }),
      stored: () => w.tables.collections?.at(-1)?.cover_url,
      untouched: () => assert.equal(w.tables.collections?.length ?? 0, 0),
    },
    {
      name: "PATCH /users/me/collections/:id",
      send: (coverUrl) => { w.tables.collections = [{ id: randomUUID(), owner_id: ME, name: "Beaches", cover_url: null, position: 1, is_default: false }]; return call("PATCH", `/users/me/collections/${w.tables.collections[0]!.id}`, { coverUrl }); },
      stored: () => w.tables.collections![0]!.cover_url,
      untouched: () => assert.equal(w.tables.collections![0]!.cover_url, null),
    },
    ...(["coverPhotoUrl", "galleryUrls", "introVideoUrl"] as const).map((field) => ({
      name: `PATCH /rent-a-buddy/me/profile (${field})`,
      send: (ref: string) => { buddyOn(); w.tables.rent_buddy_profiles = [buddyRow()]; return call("PATCH", "/rent-a-buddy/me/profile", { [field]: field === "galleryUrls" ? [ref] : ref }); },
      stored: () => buddyStored(field),
      untouched: () => assert.ok(!buddyStored(field)),
    })),
    {
      name: "POST /rent-a-buddy/apply (photos)",
      send: (ref) => { buddyOn(); w.tables.rent_buddy_profiles = []; return call("POST", "/rent-a-buddy/apply", { city: "Lisbon", country: "Portugal", photos: [ref] }); },
      stored: () => buddyStored("galleryUrls"),
      untouched: () => assert.equal(w.tables.rent_buddy_profiles!.length + (w.tables.rent_buddy_applications?.length ?? 0), 0),
    },
    {
      name: "POST /events/drafts",
      send: (coverUrl) => call("POST", "/events/drafts", { title: "Picnic", coverUrl }),
      stored: () => w.tables.event_drafts?.at(-1)?.data.coverUrl,
      untouched: () => assert.equal(w.tables.event_drafts?.length ?? 0, 0),
    },
    {
      name: "PATCH /events/drafts/:draftId",
      send: (coverUrl) => { w.tables.event_drafts = [draftRow({ title: "Picnic" })]; return call("PATCH", `/events/drafts/${w.tables.event_drafts[0]!.id}`, { title: "Dinner", coverUrl }); },
      stored: () => w.tables.event_drafts![0]!.data.coverUrl,
      untouched: () => assert.deepEqual(w.tables.event_drafts![0]!.data, { title: "Picnic" }),
    },
    {
      name: "POST /events/:id/posts", uploadsOnly: true,
      send: (ref) => { w.tables.events = [eventRow()]; return call("POST", `/events/${w.tables.events[0]!.id}/posts`, { body: "See you there", mediaUrls: [mine, ref] }); },
      stored: () => w.tables.event_posts?.at(-1)?.media_urls[1],
      untouched: () => assert.equal(w.tables.event_posts?.length ?? 0, 0),
    },
    {
      name: "POST /events/:id/media", uploadsOnly: true,
      send: (mediaUrl) => { w.tables.events = [eventRow()]; return call("POST", `/events/${w.tables.events[0]!.id}/media`, { mediaUrl }); },
      stored: () => w.tables.event_media?.at(-1)?.media_url,
      untouched: () => assert.equal(w.tables.event_media?.length ?? 0, 0),
    },
    {
      name: "POST /discovery/community (photos)",
      send: (ref) => call("POST", "/discovery/community", { city: "Lisbon", name: `Quiet bar ${randomUUID()}`, place_type: "hidden_gem", lat: 38.7, lng: -9.1, photos: [mine, ref] }),
      stored: () => w.tables.discovery_places?.at(-1)?.photos[1],
      untouched: () => assert.equal(w.tables.discovery_places?.length ?? 0, 0),
    },
  ];
  const draftRow = (data: Record<string, unknown>) => ({ id: randomUUID(), host_id: ME, data, last_saved_at: past() });
  const eventRow = (over = {}) => ({ id: randomUUID(), host_id: ME, title: "Picnic", state: "open", visibility: "public", cover_url: null, starts_at: soon(), ...over });
  const buddyOn = () => { flag("rent_buddy_enabled"); w.tables.rent_buddy_city_rollouts = [{ id: "c", city: "Lisbon", status: "public_mvp" }]; };
  const buddyRow = (over = {}) => ({ id: randomUUID(), user_id: ME, cover_photo_url: null, gallery_urls: [], intro_video_url: null, ...over });
  const buddyStored = (field: string) => {
    const row = w.tables.rent_buddy_profiles![0];
    return field === "galleryUrls" ? row?.gallery_urls?.[0] : field === "introVideoUrl" ? row?.intro_video_url : row?.cover_photo_url;
  };

  for (const door of doors) {
    describe(door.name, () => {
      for (const form of Object.keys(spellings(theirs))) {
        it(`refuses another person's file given as a ${form}`, async () => {
          refused(await door.send(spellings(theirs)[form]!), form);
          await settle();
          door.untouched();
        });
      }
      it("refuses an unclear path, whoever it starts with", async () => {
        for (const own of [ME, OTHER]) for (const [what, path] of Object.entries(unclear(own, `${OTHER}/photo.jpg`))) {
          for (const ref of [`post-media/${path}`, `https://app.example.test/api/media/file/post-media/${path}`]) refused(await door.send(ref), `${what}: ${JSON.stringify(ref)}`);
        }
        await settle();
        door.untouched();
      });
      it("saves the caller's own file under the names that files really have", async () => {
        for (const name of NAMES) {
          const ref = `post-media/${ME}/${name}`, r = await door.send(ref);
          assert.ok(r.status === 200 || r.status === 201, `${ref}: ${r.status} ${JSON.stringify(r.body)}`);
          assert.equal(door.stored(), ref);
        }
      });
      it("refuses the other folders that carry an owner too", async () => {
        for (const folder of ["stories", "memories", "avatars", "covers"]) {
          refused(await door.send(`post-media/${folder}/${OTHER}/photo.jpg`), folder);
          refused(await door.send(`profile-media/${folder}/${OTHER}/photo.jpg`), `profile-media ${folder}`);
        }
        door.untouched();
      });
      it("saves the caller's own file in every address form and folder", async () => {
        for (const ref of [...Object.values(spellings(mine)), ...ownPaths]) {
          const r = await door.send(ref);
          if (door.uploadsOnly && r.status === 400) { assert.match(ref, /\?|app\.example/); assert.match(r.body.message, /app media URLs? /); continue; } // it takes the address that the upload answers, bare or public
          assert.ok(r.status === 200 || r.status === 201, `${ref}: ${r.status} ${JSON.stringify(r.body)}`);
          assert.equal(door.stored(), ref);
        }
      });
      it("refuses an image the server made for something else, in every address form", async () => {
        for (const [what, bare] of Object.entries(OF_SOMETHING_ELSE)) {
          for (const [form, ref] of Object.entries(spellings(bare))) refused(await door.send(ref), `${what}, ${form}`);
        }
        await settle();
        door.untouched();
      });
      it("saves old covers and curated images as before", async () => {
        for (const [what, ref] of Object.entries(NOBODYS)) {
          const r = await door.send(ref);
          if (door.uploadsOnly && !ref.startsWith("post-media/")) { refused(r, what); continue; }
          assert.ok(r.status === 200 || r.status === 201, `${what}: ${r.status} ${JSON.stringify(r.body)}`);
          assert.equal(door.stored(), ref);
        }
      });
    });
  }

  it("a highlight's thumbnail follows the same rule", async () => {
    refused(await call("POST", "/highlights", { mediaUrl: mine, mediaType: "image/jpeg", mediaThumbnailUrl: theirs }), "thumbnail");
    assert.equal((w.tables.highlights ?? []).length, 0);
  });

  it("a memory item is refused in the app media address too", async () => {
    w.tables.memories = [{ id: "b1000000-0000-4000-a000-000000000001", owner_id: ME, state: "active", updated_at: past(), visibility: "private" }];
    for (const [form, ref] of Object.entries(spellings(theirs))) {
      refused(await call("POST", `/memories/${w.tables.memories[0]!.id}/items`, { mediaUrl: ref }), form);
    }
    assert.equal((w.tables.memory_items ?? []).length, 0);
  });

  it("a trip whose stored cover names another person stays editable, and keeps that cover", async () => {
    for (const suffix of ["", "/settings"]) {
      // The edit screen sends the cover back as it was shown: bare, or as an app address.
      for (const sentBack of [theirs, `https://app.example.test/api/media/file/${theirs}`]) {
        w.tables.trips = [tripRow({ cover_url: theirs })];
        const path = `/trips/${w.tables.trips[0]!.id}${suffix}`;
        const r = await call("PATCH", path, { title: "Porto", coverUrl: sentBack });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(w.tables.trips[0]!.title, "Porto");
        refused(await call("PATCH", path, { coverUrl: `post-media/${OTHER}/another.jpg` }), "a different file of the same person");
      }
      const id = w.tables.trips![0]!.id;
      assert.equal((await call("PATCH", `/trips/${id}${suffix}`, { title: "Faro" })).status, 200, "without the cover field");
      assert.equal((await call("PATCH", `/trips/${id}${suffix}`, { coverUrl: mine })).status, 200, "and it can be replaced");
      assert.equal(w.tables.trips![0]!.cover_url, mine);
    }
  });

  it("a trip that already stores an unclear cover stays editable: the same text comes back and is kept", async () => {
    const odd = `${ORIGIN}/storage/v1/object/public/post-media/${ME}/100%.jpg`;
    w.tables.trips = [tripRow({ cover_url: odd })];
    const path = `/trips/${w.tables.trips[0]!.id}`;
    assert.equal((await call("PATCH", path, { title: "Porto", coverUrl: odd })).status, 200);
    assert.deepEqual([w.tables.trips[0]!.title, w.tables.trips[0]!.cover_url], ["Porto", odd]);
    for (const ref of [odd.replace("100%", "99%"), `post-media/${ME}/100%.jpg`]) refused(await call("PATCH", path, { coverUrl: ref }), "a new claim, or the short form, which no save route takes");
    assert.equal((await call("PATCH", path, { title: "Faro" })).status, 200, "leaving the cover out always works");
  });

  it("a trip or an event takes the image that was generated for it, in every address form", async () => {
    flag("events_enabled");
    const trip = tripRow(), event = eventRow();
    Object.assign(w.tables, { trips: [trip], events: [event] });
    for (const [type, row, paths] of [["trip", trip, [`/trips/${trip.id}`, `/trips/${trip.id}/settings`]], ["event", event, [`/events/${event.id}`]]] as const) {
      for (const path of paths) for (const ref of Object.values(spellings(generated(type, row.id)))) {
        const r = await call("PATCH", path, { coverUrl: ref });
        assert.equal(r.status, 200, `${path} ${ref}: ${JSON.stringify(r.body)}`);
        assert.equal(row.cover_url, ref);
      }
      refused(await call("PATCH", paths[0]!, { coverUrl: generated(type) }), "one of another");
      refused(await call("PATCH", paths[0]!, { coverUrl: generated(type === "trip" ? "event" : "trip", row.id) }), "the same id under another kind");
    }
  });

  it("an event whose stored cover names another person stays editable, for its host and its co-host", async () => {
    w.tables.event_roles = [];
    for (const token of ["me", "other"]) {
      const row = eventRow({ cover_url: token === "me" ? theirs : mine });
      w.tables.events = [row];
      w.tables.event_roles = [{ event_id: row.id, user_id: OTHER, role: "co_host" }];
      const kept = token === "me" ? theirs : mine;
      for (const sentBack of Object.values(spellings(kept))) {
        const r = await call("PATCH", `/events/${row.id}`, { title: "Dinner", coverUrl: sentBack }, token);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(row.title, "Dinner");
      }
      const another = await call("PATCH", `/events/${row.id}`, { coverUrl: `post-media/${token === "me" ? OTHER : ME}/another.jpg` }, token);
      assert.equal(another.status, 400, "a different file of the same person");
    }
  });

  it("a draft of an event keeps the cover that it holds already, and takes no other one that is not the host's; a cover is a text or nothing", async () => {
    const row = draftRow({ title: "Picnic", coverUrl: theirs }), path = `/events/drafts/${row.id}`;
    w.tables.event_drafts = [row];
    for (const sentBack of Object.values(spellings(theirs))) {
      assert.equal((await call("PATCH", path, { title: "Dinner", coverUrl: sentBack })).status, 200, sentBack);
      assert.deepEqual(row.data, { title: "Dinner", coverUrl: sentBack });
    }
    const kept = row.data;
    refused(await call("PATCH", path, { coverUrl: `post-media/${OTHER}/another.jpg` }), "a different file of the same person");
    for (const coverUrl of [[theirs], { url: theirs }, 7]) for (const [method, to] of [["PATCH", path], ["POST", "/events/drafts"]] as const) refused(await call(method, to, { coverUrl }), JSON.stringify(coverUrl));
    assert.deepEqual([row.data, w.tables.event_drafts.length], [kept, 1]);
    for (const data of [{ title: "Brunch", coverUrl: null }, { title: "Lunch" }, { coverUrl: "" }]) {
      assert.equal((await call("PATCH", path, data)).status, 200);
      assert.deepEqual(row.data, data);
    }
    refused(await call("PATCH", path, { coverUrl: theirs }), "it is not there any more");
  });

  it("what is posted at an event, and its photos, may be the image that was generated for it", async () => {
    const row = eventRow(), other = eventRow();
    w.tables.events = [row, other];
    for (const [path, body] of [["posts", (ref: string) => ({ body: "See you there", mediaUrls: [ref] })], ["media", (mediaUrl: string) => ({ mediaUrl })]] as const) {
      assert.equal((await call("POST", `/events/${row.id}/${path}`, body(generated("event", row.id)))).status, 201, path);
      refused(await call("POST", `/events/${other.id}/${path}`, body(generated("event", row.id))), `${path} of another event`);
    }
  });

  it("a collection and a Buddy profile that name another person's file already stay editable", async () => {
    const id = randomUUID();
    w.tables.collections = [{ id, owner_id: ME, name: "Beaches", cover_url: theirs, position: 1, is_default: false }];
    assert.equal((await call("PATCH", `/users/me/collections/${id}`, { name: "Sand", coverUrl: theirs })).status, 200);
    assert.equal(w.tables.collections[0]!.name, "Sand");
    buddyOn();
    w.tables.rent_buddy_profiles = [buddyRow({ cover_photo_url: theirs, gallery_urls: [`post-media/${OTHER}/two.jpg`] })];
    const send = (body: object) => call("PATCH", "/rent-a-buddy/me/profile", body);
    assert.equal((await send({ tagline: "Hi", coverPhotoUrl: theirs, galleryUrls: [mine, `post-media/${OTHER}/two.jpg`] })).status, 200);
    assert.equal(w.tables.rent_buddy_profiles[0]!.tagline, "Hi");
    refused(await send({ galleryUrls: [mine, `post-media/${OTHER}/three.jpg`] }), "one new foreign file among others");
    w.readErrors.rent_buddy_profiles = { code: "57014", message: "timeout" };
    assert.equal((await send({ coverPhotoUrl: theirs })).status, 503, "an unread profile is not a refusal");
  });

  it("a memory item is refused for an image the server made for something else", async () => {
    w.tables.memories = [{ id: "b1000000-0000-4000-a000-000000000001", owner_id: ME, state: "active", updated_at: past(), visibility: "private" }];
    for (const [what, ref] of Object.entries(OF_SOMETHING_ELSE)) {
      refused(await call("POST", `/memories/${w.tables.memories[0]!.id}/items`, { mediaUrl: spellings(ref)["app media address"] }), what);
    }
  });

  it("chat: a photo, a voice note, an album and a GIF are the sender's own files", async () => {
    const thread = randomUUID();
    w.tables.message_threads = [{ id: thread, status: "active", is_e2ee: false }];
    w.tables.message_thread_members = [ME, VIEWER, ADMIN].map((user_id) => ({ thread_id: thread, user_id, left_at: null }));
    const photo = { mediaUrl: mine, mediaType: "image" };
    const voice = (url: string) => ({ payload: { url, durationSeconds: 3, mimeType: "audio/mp4", sizeBytes: 900, waveform: [1, 2, 3] } });
    const album = (url: string, thumbnailUrl: string | null = null) => ({ kind: "MEDIA_ALBUM", payload: { assets: [{ url: mine, mediaType: "image" }, { url, mediaType: "image", thumbnailUrl }] } });
    const doors: Record<string, (ref: string) => Promise<{ status: number; body: any }>> = {
      "photo": (mediaUrl) => call("POST", `/threads/${thread}/media`, { ...photo, mediaUrl }),
      "thumbnail": (thumbnailUrl) => call("POST", `/threads/${thread}/media`, { ...photo, thumbnailUrl }),
      "voice": (url) => call("POST", `/threads/${thread}/voice`, voice(url)),
      "album": (url) => call("POST", `/threads/${thread}/typed-messages`, album(url)),
      "album thumbnail": (url) => call("POST", `/threads/${thread}/typed-messages`, album(mine, url)),
      "GIF": (url) => call("POST", `/threads/${thread}/typed-messages`, { kind: "GIF", payload: { url } }),
    };
    const encoded = `post-media/${encodeURIComponent(`${OTHER}/photo.jpg`)}`;
    for (const [name, send] of Object.entries(doors)) {
      for (const ref of [theirs, encoded, ...Object.values(OF_SOMETHING_ELSE)]) refused(await send(ref), `${name} ${ref}`);
      assert.equal((w.tables.messages ?? []).length, 0, name);
    }
    for (const [name, send] of Object.entries(doors)) {
      const r = await send(mine);
      assert.equal(r.status, 201, `${name}: ${JSON.stringify(r.body)}`);
    }
    const outsider = await call("POST", `/threads/${thread}/typed-messages`, album(theirs), "other");
    assert.equal(outsider.status, 403, "someone who is not in the thread learns nothing about the file");
  });

  it("a passport memory whose stored photo names another person stays editable", async () => {
    flag("passport_memories_enabled");
    w.tables.passport_memories = [{ id: "m1", user_id: ME, status: "active", title: "Harbour", photo_url: theirs }];
    assert.equal((await call("PATCH", "/me/passport/memories/m1", { title: "Pier", photoUrl: theirs })).status, 200);
    assert.equal(w.tables.passport_memories[0]!.title, "Pier");
    refused(await call("PATCH", "/me/passport/memories/m1", { photoUrl: `post-media/${OTHER}/another.jpg` }), "a different file");
    w.readErrors.passport_memories = { code: "57014", message: "timeout" };
    assert.equal((await call("PATCH", "/me/passport/memories/m1", { photoUrl: theirs })).status, 503, "an unread memory is not a refusal");
  });
});

// ═══ Removing ═══════════════════════════════════════════════════════════════

describe("removing: a profile change takes only the profile owner's file", () => {
  const store = (...paths: string[]) => paths.forEach((p) => w.files.add(p));
  const profile = () => w.tables.profiles!.find((p) => p.id === ME)!;

  it("a replaced or cleared cover that names another person is kept, and the log names no one", async () => {
    for (const theirs of [`profile-media/covers/${OTHER}/cover.jpg`, `profile-media/avatars/${OTHER}/a.jpg`, `${ORIGIN}/storage/v1/object/public/profile-media/covers/${OTHER}/cover.jpg`]) {
      for (const next of [null, `profile-media/covers/${ME}/new.jpg`]) {
        const file = theirs.slice(theirs.indexOf("profile-media/"));
        store(file);
        profile().cover_photo_url = theirs;
        logged.length = 0;
        assert.equal((await call("PATCH", "/me/profile", { coverUrl: next })).status, 200);
        await settle();
        assert.ok(w.files.has(file), `${theirs} must stay`);
        assert.equal(profile().cover_photo_url, next, "the profile itself still changes");
        assert.equal(logged.length, 1, "it is logged");
        assert.ok(![ME, OTHER].some((id) => logged[0]!.includes(id)), `no ids in ${logged[0]}`);
      }
    }
  });

  it("the profile owner's own replaced cover and avatar are still removed, in both stored forms", async () => {
    for (const shape of ["", `${ORIGIN}/storage/v1/object/public/`]) {
      const cover = `profile-media/covers/${ME}/old.jpg`, avatar = `profile-media/avatars/${ME}/old.jpg`;
      store(cover, avatar);
      Object.assign(profile(), { cover_photo_url: shape + cover, avatar_url: shape + avatar });
      assert.equal((await call("PATCH", "/me/profile", { coverUrl: null, avatarUrl: `profile-media/avatars/${ME}/new.jpg` })).status, 200);
      await settle();
      assert.ok(!w.files.has(cover) && !w.files.has(avatar), [...w.files].join());
    }
  });

  it("an administrator clearing a profile removes that profile's file and no other", async () => {
    for (const [kind, column] of [["cover", "cover_photo_url"], ["avatar", "avatar_url"]] as const) {
      const own = `profile-media/${kind}s/${ME}/x.jpg`, theirs = `profile-media/${kind}s/${OTHER}/x.jpg`, admins = `profile-media/${kind}s/${ADMIN}/x.jpg`;
      store(own, theirs, admins);
      for (const [ref, stays, outcome] of [[own, false, "object_deleted"], [theirs, true, "object_kept"], [admins, true, "object_kept"]] as const) {
        profile()[column] = ref;
        const r = await call("DELETE", `/admin/users/${ME}/${kind}`, { reason: "test" }, "admin");
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.storage, outcome, ref);
        assert.equal(w.files.has(ref), stays, ref);
        assert.equal(profile()[column], null, "the column is cleared either way");
      }
    }
  });
});

// ═══ Recording ══════════════════════════════════════════════════════════════

describe("readers and removers ask again, right before they use a path from a row", () => {
  // A plain file store that takes every path, so only the code under test can refuse one.
  const used: string[] = [];
  const store = { from: () => {
    const use = (p: string | string[]) => { used.push(...[p].flat()); return Promise.resolve({ data: { signedUrl: "https://unused.invalid/x" }, error: { message: "no such file" } }); };
    return { download: use, createSignedUrl: use, remove: (p: string[]) => use(p).then(() => ({ data: [], error: null })) };
  } };
  const odd = Object.entries(unclear(ME, `${OTHER}/private.mp4`));
  const clear = `${ME}/my video (1).mp4`;
  beforeEach(() => { used.length = 0; Object.defineProperty(w.client, "storage", { configurable: true, value: store }); });
  /** `use` gets a path from a row. */
  const check = async (use: (path: string) => Promise<unknown>, clearPath = clear) => {
    for (const [what, path] of odd) { await use(path); assert.deepEqual(used, [], what); }
    await use(clearPath);
    assert.deepEqual(used, [clearPath], "control: a clear path is used");
  };

  it("the media worker, and it does not try an unclear one again", async () => {
    const { processStoredMediaAsset } = await import("../lib/media/mediaProcessingWorker.js");
    const ask = (storage_path: string) => processStoredMediaAsset(w.client, { media_type: "video", storage_bucket: "post-media", storage_path } as any);
    await check(ask);
    const answer = await ask(odd[0]![1]);
    assert.ok(!answer.ok && answer.permanent);
  });

  it("image understanding", async () => {
    const { readImageUnderstandingStorageBytes } = await import("../lib/media/vendors/imageUnderstandingPixels.js");
    await check((path) => assert.rejects(readImageUnderstandingStorageBytes({ sc: w.client, origin: "https://x.supabase.co", path, mime: "image/jpeg", signal: new AbortController().signal, beforeRead: async () => {} })));
  });

  it("video versions", async () => {
    const { canonicalSource } = await import("../lib/media/adaptive/canonical.js");
    const ask = (storage_path: string) => {
      const id = randomUUID();
      w.tables.media_assets = [{ id, version: 1, owner_user_id: ME, storage_bucket: "post-media", storage_path, size_bytes: 10, media_type: "video", processing_status: "ready", moderation_status: "active", deleted_at: null, purge_status: "not_requested" }];
      return canonicalSource(w.client, id);
    };
    for (const [what, path] of odd) assert.equal(await ask(path), null, what);
    assert.equal((await ask(clear))?.path, clear);
  });

  it("group outing files", async () => {
    for (const name of ["external_places_enabled", "live_places_enabled", "place_days_enabled", "shared_moments_enabled"]) flag(name);
    await check(async (path) => {
      Object.defineProperty(w.client, "rpc", { configurable: true, value: async () => ({ data: { bucket: "post-media", path }, error: null }) });
      assert.equal((await call("GET", `/roam/outings/${randomUUID()}/group-media/${randomUUID()}`)).status, 404);
    });
  });

  it("the administrator's size repair", async () => {
    await check(async (path) => { // post_media holds the bucket in front of the path
      w.tables.post_media = [{ id: randomUUID(), storage_path: `post-media/${path}`, storage_bucket: "post-media", media_type: "video", mime_type: "video/mp4", processing_status: "ready", width: null, height: null, file_size_bytes: null }];
      assert.equal((await call("POST", "/admin/media/backfill-dimensions", {}, "admin")).status, 200);
    }, `${ME}/video.mp4`);
  });

  it("removing a replaced avatar or cover, whose path the caller sends", async () => {
    for (const [route, folder] of [["avatar", "avatars"], ["cover", "covers"]] as const) {
      for (const [what, path] of Object.entries(unclear(`${folder}/${ME}`, `../${folder}/${OTHER}/a.jpg`))) { refused(await call("DELETE", `/me/${route}/file`, { path }), what); assert.deepEqual(used, [], what); }
      assert.equal((await call("DELETE", `/me/${route}/file`, { path: `${folder}/${ME}/my photo.jpg` })).status, 204);
      assert.deepEqual(used.splice(0), [`${folder}/${ME}/my photo.jpg`]);
    }
  });

  it("discarded drafts", async () => {
    const { cleanComposerUpload } = await import("../routes/composerUploads.js");
    const { cleanupCancelledComposerUploads } = await import("../services/media/CancelledComposerUploadCleanup.js");
    const row = (path: string) => { w.tables.composer_upload_intents = [{ id: "op", owner_id: ME, storage_paths: [path], state: "cancelled", cleanup_pending: true, updated_at: past() }]; };
    for (const clean of [() => cleanComposerUpload(w.client, ME, "op"), () => cleanupCancelledComposerUploads(w.client, new Date().toISOString(), 10)]) { await check((path) => { row(path); return clean(); }); used.length = 0; }
    w.tables.composer_upload_intents = [];
    await check((path) => cleanComposerUpload(w.client, ME, "op", [path]));
  });

  it("chat copies that were never sent", async () => {
    const { sweepForwardMedia } = await import("../services/telegraph/forwardAttachments.js");
    const sweep = (path: string) => sweepForwardMedia({ ...w, from: () => w.client.from("telegraph_forward_media_jobs"), storage: store, rpc: async () => ({ data: [{ id: "j", forwarder_id: ME, storage_paths: [path] }], error: null }) });
    for (const [what, path] of Object.entries(unclear(`${ME}/telegraph-forwards/j`, `${OTHER}/a.jpg`))) { await assert.rejects(sweep(path), /invalid_forward_cleanup_path/, what); assert.deepEqual(used, [], what); }
    await sweep(`${ME}/telegraph-forwards/j/0`);
    assert.deepEqual(used, [`${ME}/telegraph-forwards/j/0`]);
  });
});

describe("recording: a media record is made for the caller's own file", () => {
  const ask = (publicUrl: string) => ({ ownerUserId: ME, publicUrl, entityType: "memory" as const, entityId: randomUUID(), isCover: true });
  beforeEach(() => flag("media_canonical_enabled"));
  const assets = () => w.tables.media_assets ?? [];
  const existing = (bare: string, owner: string) => {
    const row = { id: randomUUID(), owner_user_id: owner, storage_bucket: "post-media", storage_path: bare.slice("post-media/".length), moderation_status: "flagged", version: 1 };
    (w.tables.media_assets ??= []).push(row);
    return row;
  };

  it("another person's file gets no record and no link, whether or not a record exists", async () => {
    const theirs = `post-media/${OTHER}/p.jpg`;
    assert.deepEqual(await recordEntityMedia(w.client, ask(theirs)), { assetId: null, attachmentId: null });
    assert.equal(assets().length, 0);
    existing(theirs, ME);
    assert.deepEqual(await recordEntityMedia(w.client, ask(theirs)), { assetId: null, attachmentId: null }, "a record in the caller's name does not change whose file it is");
    assert.equal((w.tables.media_attachments ?? []).length, 0);
  });

  it("a file that names nobody gets no new record, but its owner's existing record is still linked", async () => {
    const file = "post-media/_recovered/a/b/original.jpg";
    assert.equal((await recordEntityMedia(w.client, ask(file))).assetId, null);
    assert.equal(assets().length, 0);
    const row = existing(file, ME);
    assert.equal((await recordEntityMedia(w.client, ask(file))).assetId, row.id);
  });

  it("the caller's own file is recorded and linked", async () => {
    const r = await recordEntityMedia(w.client, ask(`post-media/${ME}/p.jpg`));
    assert.ok(r.assetId && r.attachmentId, JSON.stringify(r));
    assert.equal(assets()[0]!.owner_user_id, ME);
  });

  it("a record made in the meantime keeps its owner and its moderation status", async () => {
    const file = `post-media/${ME}/p.jpg`;
    w.beforeWrite = (table) => { if (table === "media_assets" && assets().length === 0) existing(file, OTHER); };
    const r = await recordEntityMedia(w.client, ask(file));
    assert.equal(assets().length, 1);
    assert.equal(assets()[0]!.owner_user_id, OTHER, "the owner is not replaced");
    assert.equal(assets()[0]!.moderation_status, "flagged");
    assert.deepEqual(r, { assetId: null, attachmentId: null });
  });
});

describe("the media record backfill inserts and changes nothing", () => {
  it("records own files, skips files that name another person or nobody, and leaves existing records as they are", async () => {
    flag("media_canonical_enabled");
    const asset = (path: string, owner: string, status: string) => ({ id: randomUUID(), storage_bucket: "post-media", storage_path: path, owner_user_id: owner, uploader_user_id: owner, moderation_status: status, processing_status: "ready", size_bytes: 10 });
    w.tables.media_assets = [asset(`${ME}/held.jpg`, ME, "flagged"), asset(`${OTHER}/theirs.jpg`, OTHER, "rejected"), asset("legacy/old.jpg", OTHER, "active")];
    const before = structuredClone(w.tables.media_assets);
    const cover = (id: string, owner_id: string, path: string) => ({ id, owner_id, cover_url: `post-media/${path}` });
    w.tables.trips = [
      cover("t-own", ME, `${ME}/new.jpg`), cover("t-held", ME, `${ME}/held.jpg`), cover("t-foreign-recorded", ME, `${OTHER}/theirs.jpg`),
      cover("t-foreign", ME, `${OTHER}/unrecorded.jpg`), cover("t-old-recorded", ME, "legacy/old.jpg"), cover("t-old", ME, "covers/old-cover.jpg"),
      cover("t-generated", ME, generated("trip").slice("post-media/".length)),
    ];
    const at = await w.listen();
    try {
      const out = await new Promise<{ code: number | null; text: string }>((done) => {
        const child = spawn(process.execPath, ["--import", "tsx/esm", "src/scripts/backfill-media-assets.ts"], {
          cwd: API_SERVER, env: { ...process.env, SUPABASE_URL: at.url, SUPABASE_SERVICE_ROLE_KEY: "dummy" },
        });
        let text = "";
        child.stdout.on("data", (c) => (text += c)); child.stderr.on("data", (c) => (text += c));
        child.once("exit", (code) => done({ code, text }));
      });
      assert.equal(out.code, 0, out.text);
      assert.match(out.text, /errors: 0/, out.text);
      assert.match(out.text, /notOwn: 2\b/, out.text);
      assert.match(out.text, /namesNobody: 3\b/, out.text);
    } finally { await at.close(); }
    assert.deepEqual(w.tables.media_assets.slice(0, 3), before, "no existing record changed in any field");
    assert.deepEqual(w.tables.media_assets.slice(3).map((a) => [a.storage_path, a.owner_user_id]), [[`${ME}/new.jpg`, ME]], "a path that names nobody is not recorded to the first row that mentions it");
    assert.deepEqual((w.tables.media_attachments ?? []).map((a) => a.entity_id), ["t-own", "t-held"], "links only to the same person's records");
  });
});

// ═══ Sharing ════════════════════════════════════════════════════════════════

describe("sharing: the public share image shows only a file of the event or trip itself", () => {
  const normalCard = async () => Buffer.from(await (await fetch(`${base}/og/event/${randomUUID()}/image.png`)).arrayBuffer());
  /** Asks without signing in. `cover` says whether a photo was shown; `read` is what was taken from storage. */
  const share = async (type: "event" | "trip", id: string) => {
    w.downloads.length = 0;
    const r = await fetch(`${base}/og/${type}/${id}/image.png`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    const shown = !Buffer.from(await r.arrayBuffer()).equals(await normalCard());
    return { shown, read: [...w.downloads] };
  };
  const event = (cover_url: string, over = {}) => { const row = { id: randomUUID(), host_id: OTHER, title: "Picnic", visibility: "public", state: "open", cover_url, ...over }; w.tables.events = [row]; return row; };
  const trip = (cover_url: string, over = {}) => { const row = { id: randomUUID(), owner_id: OTHER, title: "Lisbon", visibility: "public", cover_url, ...over }; w.tables.trips = [row]; return row; };
  const hidden = { shown: false, read: [] };
  const ownersFile = `post-media/${OTHER}/cover.jpg`;
  const strangers = `post-media/${VIEWER}/private.jpg`;

  it("the host's and the trip owner's own file is shown, in every address form", async () => {
    w.files.add(ownersFile);
    for (const ref of Object.values(spellings(ownersFile))) {
      assert.deepEqual(await share("event", event(ref).id), { shown: true, read: [ownersFile] }, ref);
      assert.deepEqual(await share("trip", trip(ref).id), { shown: true, read: [ownersFile] }, ref);
    }
  });

  it("another person's file named by the row is not read, in any address form", async () => {
    const encoded = `post-media/${encodeURIComponent(`${VIEWER}/private.jpg`)}`;
    const avatar = `profile-media/avatars/${VIEWER}/a.jpg`;
    for (const file of [strangers, avatar]) w.files.add(file);
    for (const ref of [...Object.values(spellings(strangers)), encoded, avatar, `post-media/${OTHER}/../${VIEWER}/private.jpg`, `post-media/./${VIEWER}/private.jpg`]) {
      assert.deepEqual(await share("event", event(ref).id), hidden, ref);
      assert.deepEqual(await share("trip", trip(ref).id), hidden, ref);
    }
  });

  it("an unclear address is not read, and a photo with a real name is", async () => {
    w.files.add(strangers);
    for (const [what, path] of Object.entries(unclear(OTHER, `${VIEWER}/private.jpg`))) {
      for (const ref of [`post-media/${path}`, `${ORIGIN}/storage/v1/object/public/post-media/${path}`, `https://app.example.test/api/media/file/post-media/${path}`]) {
        assert.deepEqual(await share("event", event(ref).id), hidden, `${what}: ${JSON.stringify(ref)}`);
        assert.deepEqual(await share("trip", trip(ref).id), hidden, `${what}: ${JSON.stringify(ref)}`);
      }
    }
    for (const name of ["my photo (1).jpg", "a+b.jpg", "写真.png"]) {
      w.files.add(`post-media/${OTHER}/${name}`);
      assert.deepEqual(await share("trip", trip(`post-media/${OTHER}/${name}`).id), { shown: true, read: [`post-media/${OTHER}/${name}`] }, name);
    }
  });

  it("the image generated for this event or trip is shown, another one's is not", async () => {
    const [e, t] = [event(""), trip("")];
    for (const [type, row] of [["event", e], ["trip", t]] as const) {
      const own = generated(type, row.id);
      w.files.add(own);
      for (const ref of Object.values(spellings(own))) { row.cover_url = ref; assert.deepEqual(await share(type, row.id), { shown: true, read: [own] }, ref); }
      for (const ref of [generated(type), generated("place"), "post-media/manual-captions/a/v1.json"]) {
        w.files.add(ref);
        row.cover_url = ref;
        assert.deepEqual(await share(type, row.id), hidden, ref);
      }
    }
  });

  it("an old cover that names nobody gives the normal card: nothing says whose it is", async () => {
    const old = NOBODYS["a cover from before uploads carried an owner"]!;
    w.files.add(old);
    assert.deepEqual(await share("event", event(old).id), hidden);
    assert.deepEqual(await share("trip", trip(old).id), hidden);
  });

  it("a trip that was handed over keeps the first organiser's cover", async () => {
    w.files.add(strangers);
    const row = trip(strangers);
    const offer = (over = {}, cover = strangers) => { const [created, made] = handover(row.id, VIEWER, cover); w.tables.trip_events = [created!, { ...made, ...over }]; };
    for (const other of [{ trip_id: randomUUID() }, { type: "trip.member_left" }, { actor_user_id: ME }]) { offer(other); assert.deepEqual(await share("trip", row.id), hidden, JSON.stringify(other)); }
    offer();
    assert.deepEqual(await share("trip", row.id), { shown: true, read: [strangers] });
    offer({}, `post-media/${VIEWER}/the-cover.jpg`);
    assert.deepEqual(await share("trip", row.id), hidden, "another file than the cover the trip had");
    offer();
    w.readErrors.trip_events = { code: "57014", message: "timeout" };
    assert.deepEqual(await share("trip", row.id), hidden, "an unread history proves nothing");
  });

  it("a co-host's own upload is shown once they set it themselves, and the role alone proves nothing", async () => {
    const theirs = `post-media/${VIEWER}/cover.jpg`;
    w.files.add(theirs);
    const row = event(theirs);
    w.tables.event_roles = [{ event_id: row.id, user_id: VIEWER, role: "co_host" }];
    assert.deepEqual(await share("event", row.id), hidden, "a host can make anyone a co-host without asking");
    // The host sending the stored cover back is not the co-host's doing.
    assert.equal((await call("PATCH", `/events/${row.id}`, { coverUrl: theirs }, "other")).status, 200);
    assert.deepEqual(await share("event", row.id), hidden);
    assert.equal((await call("PATCH", `/events/${row.id}`, { coverUrl: theirs }, "viewer")).status, 200);
    assert.deepEqual(await share("event", row.id), { shown: true, read: [theirs] });
    // Only that entry says so: another act of the same person, the same act of another person, or another event's entry does not.
    const entries = w.tables.event_activity_log!;
    const proof = entries.find((e) => e.action === "cohost_cover_set" && e.actor_id === VIEWER && e.event_id === row.id);
    assert.ok(proof, "the entry the route wrote");
    for (const wrong of [{ action: "cohost_added" }, { actor_id: OTHER }, { actor_id: ME }, { event_id: randomUUID() }]) {
      w.tables.event_activity_log = [{ ...proof, ...wrong }];
      assert.deepEqual(await share("event", row.id), hidden, JSON.stringify(wrong));
    }
    w.tables.event_activity_log = [proof];
    assert.deepEqual(await share("event", row.id), { shown: true, read: [theirs] });
    w.tables.event_roles = [];
    assert.equal((await share("event", row.id)).shown, true, "it stays when they are no longer a co-host");
    const another = event(theirs);
    assert.deepEqual(await share("event", another.id), hidden, "and says nothing about another event");
  });

  it("a restored file is shown for its recorded owner only", async () => {
    const [asset, reservation] = [randomUUID(), randomUUID()];
    const path = `_recovered/${asset}/${reservation}/original.jpg`, restored = `post-media/${path}`;
    w.files.add(restored);
    w.tables.media_assets = [{ id: asset, storage_bucket: "post-media", storage_path: path, thumbnail_path: null, owner_user_id: OTHER, version: 3, moderation_status: "active", processing_status: "ready", purge_status: "not_requested", deleted_at: null }];
    w.tables.media_asset_lifecycle_events = [{ id: randomUUID(), media_asset_id: asset, event_type: "restoration_activated", details: { reservationId: reservation, bucket: "post-media", destinationPath: path, version: 3, objects: [{ path }] } }];
    assert.deepEqual(await share("trip", trip(restored).id), { shown: true, read: [restored] });
    assert.deepEqual(await share("trip", trip(restored, { owner_id: ME }).id), hidden);
  });
});

// ═══ The photos of a review ═════════════════════════════════════════════════

describe("reading: the photos of a review", () => {
  const TRIP = randomUUID(), PLACE = randomUUID(), REVIEW = randomUUID();
  const PHOTO = `post-media/${OTHER}/1790000000001.jpg`, SECOND = `post-media/${OTHER}/1790000000002.jpg`;
  let read: string[] = [];
  let restore: () => void;
  before(() => { restore = installMediaDeliveryFixture((file) => { read.push(`${file.bucket}/${file.path}${file.options ? ` at ${file.options.transform.width}` : ""}`); }); });
  after(() => restore());

  /** One review by OTHER, with these photos. */
  function review(row: Record<string, unknown> = {}) {
    read = [];
    w.tables.reviews = [{
      id: REVIEW, reviewer_id: OTHER, entity_type: "trip", entity_id: TRIP, rating: 5, body: "Lovely", tags: [], photos: [PHOTO, SECOND],
      visibility: "public", state: "published", created_at: "2026-12-24T00:00:00Z", ...row,
    }];
    w.tables.trips = [{ id: TRIP, owner_id: ME, visibility: "public", status: "planning" }]; // its page is open to the reader, and so are its reviews
    w.tables.places = [{ id: PLACE, moderation_status: "visible", merged_into_place_id: null }];
  }
  const LISTS = { trip: `/trips/${TRIP}/reviews`, place: `/places/${PLACE}/reviews`, profile: `/users/${ME}/reviews` };
  const photosIn = async (path: string, token = "viewer") => { const r = await call("GET", path, undefined, token); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.reviews.map((x: any) => x.photos); };
  const at = (n: number, who = VIEWER) => `/api/media/file/review-photos/${REVIEW}/${n}?viewer=${who}`;
  async function load(address: string, token = "viewer"): Promise<number> {
    const r = await fetch(base.replace(/\/api$/, "") + address, { headers: { authorization: `Bearer ${token}` } });
    const text = await r.text();
    if (r.status === 200) assert.equal(text, "media-fixture-bytes");
    assert.ok(!(text + JSON.stringify([...r.headers])).includes(OTHER), "the answer does not name the author");
    return r.status;
  }

  for (const [list, about] of [["trip", {}], ["place", { entity_type: "place", entity_id: PLACE }], ["profile", {}]] as const) {
    it(`everybody who reads the ${list} list gets them, and they open, in the size that is asked for`, async () => {
      review(about);
      const [photos] = await photosIn(LISTS[list]);
      assert.deepEqual(photos, [at(0), at(1)]);
      assert.deepEqual([await load(photos[0]), await load(`${photos[1]}&width=320`), read], [200, 200, [PHOTO, `${SECOND} at 320`]]);
    });
  }

  it("an anonymous review has them too, and nothing in the list or the address tells who wrote it", async () => {
    for (const [list, about] of [["trip", {}], ["place", { entity_type: "place", entity_id: PLACE }]] as const) {
      review({ visibility: "anonymous", ...about });
      const { body } = await call("GET", LISTS[list], undefined, "viewer");
      assert.deepEqual([body.reviews[0].anonymous, body.reviews[0].photos], [true, [at(0), at(1)]]);
      assert.ok(!JSON.stringify(body).includes(OTHER), JSON.stringify(body));
      assert.equal(await load(at(0)), 200);
    }
  });

  it("the file's own address stays closed to a reader, who could otherwise try whose it is", async () => {
    review({ visibility: "anonymous" });
    assert.deepEqual([await load(at(0)), await opens(VIEWER, PHOTO)], [200, false]);
    assert.equal(await load(`/api/media/file/${PHOTO.replace(OTHER, encodeURIComponent(OTHER))}?viewer=${VIEWER}`), 403);
    const signed = await call("POST", "/media/sign", { urls: [PHOTO] }, "viewer");
    assert.deepEqual(signed.body.signed, { [PHOTO]: null });
    assert.deepEqual(read, [PHOTO], "read once, for the review");
  });

  it("somebody who is not signed in reads the review without them", async () => {
    review({ entity_type: "place", entity_id: PLACE });
    const r = await fetch(`${base}${LISTS.place}`);
    const body: any = await r.json();
    assert.deepEqual([r.status, body.reviews[0].body, body.reviews[0].photos], [200, "Lovely", []]);
    assert.equal(await load(at(0), "nobody"), 401);
  });

  it("an address opens only for the person it was given to", async () => {
    review();
    assert.deepEqual([await load(at(0), "me"), await load(at(0, ME), "me")], [403, 200]);
  });

  it("only what the author uploaded is offered or opened", async () => {
    review({ photos: ["https://tracker.example.com/1.jpg", `post-media/${ME}/1.jpg`, `post-media/${OTHER}/../${ME}/1.jpg`, `profile-media/avatars/${OTHER}/1.jpg`, "javascript:alert(1)", null, PHOTO] });
    assert.deepEqual(await photosIn(LISTS.trip), [[at(6)]]);
    for (const n of [0, 1, 2, 3, 4, 5, 7]) assert.equal(await load(at(n)), 404, String(n));
    assert.deepEqual(read, []);
  });

  it("they close with the review: hidden, removed, or of a kind that no list shows", async () => {
    for (const row of [{ state: "hidden" }, { state: "removed" }, { entity_type: "rent_buddy_booking" }]) {
      review(row);
      assert.deepEqual([await load(at(0)), read], [404, []], JSON.stringify(row));
    }
    w.tables.reviews = [];
    assert.equal(await load(at(0)), 404);
  });

  it("they close with the place: withheld, or a hidden place that is not the reader's to see", async () => {
    review({ entity_type: "place", entity_id: PLACE });
    w.tables.places![0]!.moderation_status = "withheld";
    assert.deepEqual([await load(at(0)), read], [404, []]);
    review({ entity_type: "place", entity_id: PLACE });
    w.tables.places = [];
    w.tables.hidden_gems = [{ id: PLACE, submitted_by: ME, visibility: "private", moderation_status: "approved", status: "active", canonical_place_id: null }];
    assert.deepEqual([await load(at(0)), read], [404, []]);
    assert.equal(await load(at(0, ME), "me"), 200, "the person whose place it is");
  });

  it("they close for a block in either direction, and with the author's account", async () => {
    for (const block of [{ blocker_id: VIEWER, blocked_id: OTHER }, { blocker_id: OTHER, blocked_id: VIEWER }]) {
      review();
      w.tables.blocks = [block];
      assert.deepEqual([await photosIn(LISTS.trip), await load(at(0)), read], [[], 403, []], JSON.stringify(block));
    }
    w.tables.blocks = [];
    w.tables.profiles!.find((p) => p.id === OTHER)!.account_status = "deactivated";
    assert.deepEqual([await load(at(0)), read], [404, []]);
  });

  it("they stay closed to a reader whose own account may not see files", async () => {
    review();
    w.withoutMedia.add(VIEWER);
    assert.deepEqual([await load(at(0)), await load(at(0, ME), "me"), read], [403, 200, [PHOTO]]);
  });

  it("they close when the file was taken down", async () => {
    review();
    w.tables.media_assets = [{ id: randomUUID(), storage_bucket: "post-media", storage_path: PHOTO.slice("post-media/".length), owner_user_id: OTHER, moderation_status: "rejected", deleted_at: null }];
    assert.deepEqual([await load(at(0)), await load(at(1)), read], [403, 200, [SECOND]]);
  });

  it("they stay closed while the file is still being prepared: it may hold what the camera wrote into it", async () => {
    const postcard = (processing_status: string) => [{ id: randomUUID(), post_id: randomUUID(), storage_path: PHOTO.slice("post-media/".length), moderation_status: "approved", processing_status, deleted_at: null }];
    for (const [status, answer] of [["processing", 403], ["failed", 403], ["ready", 200]] as const) {
      review();
      w.tables.post_media = postcard(status);
      assert.deepEqual([await load(at(0)), read], [answer, answer === 200 ? [PHOTO] : []], status);
    }
  });

  it("what cannot be read closes them too, and is said to be temporary", async () => {
    for (const table of ["reviews", `profiles ${OTHER}`]) {
      review();
      w.readErrors[table] = { code: "57014", message: "timeout" };
      assert.deepEqual([await load(at(0)), read], [503, []], table);
      delete w.readErrors[table];
    }
    review({ entity_type: "place", entity_id: PLACE });
    w.readErrors.places = { code: "57014", message: "timeout" };
    assert.deepEqual([await load(at(0)), read], [503, []], "places");
    delete w.readErrors.places;
    review();
    w.readErrors.blocks = { code: "57014", message: "timeout" };
    assert.deepEqual([await load(at(0)), read], [403, []], "blocks");
  });

  it("the author gets the stored photos to edit, as before they were sent", async () => {
    review({ photos: [PHOTO, "https://tracker.example.com/1.jpg", SECOND] });
    const mine = await call("GET", `/reviews/my-review?entityType=trip&entityId=${TRIP}`, undefined, "other");
    assert.deepEqual(mine.body.photos, [PHOTO, SECOND]);
    assert.equal(await opens(OTHER, PHOTO), true);
  });
});
