import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { createClient } from "@supabase/supabase-js";
import { photoBucket, photoByteLimit, prepareLandmarkPhoto, ensurePrivatePhotoBucket } from "../lib/rentBuddyLandmarkPhotos.js";

it("converts a metadata-bearing photo to a bounded JPEG and drops location metadata", async () => {
  const input = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#486880" } })
    .jpeg().withMetadata({ exif: { IFD0: { Artist: "PRIVATE CAMERA OWNER" } } }).toBuffer();
  assert.ok((await sharp(input).metadata()).exif);
  const output = await prepareLandmarkPhoto(input);
  const metadata = await sharp(output).metadata();
  assert.equal(metadata.format, "jpeg");
  assert.equal(metadata.width, 860);
  assert.ok(metadata.height! <= 660);
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.xmp, undefined);
  assert.ok(output.length <= photoByteLimit);
});

it("rejects malformed input and a declared pixel count above the decode budget", async () => {
  await assert.rejects(prepareLandmarkPhoto(Buffer.from("unrecognized")));
  // A valid PNG header containing a 9,000 x 9,000 image, without allocating pixels.
  const input = await sharp({ create: { width: 10, height: 10, channels: 3, background: "white" } }).png().toBuffer();
  const large = Buffer.from(input);
  large.writeUInt32BE(9000, 16); large.writeUInt32BE(9000, 20);
  const { crc32 } = await import("node:zlib");
  large.writeUInt32BE(crc32(large.subarray(12, 29)), 29);
  await assert.rejects(prepareLandmarkPhoto(large), /pixel limit/i);
});

it("keeps attached photos, expires removed photos, and refuses another host's or claimed photo", async () => {
  const db = new PGlite();
  const owner = randomUUID(), profile = randomUUID(), pkg = randomUUID();
  const attached = randomUUID(), pending = randomUUID(), other = randomUUID();
  const attach = (photoId: string) => db.query(
    "UPDATE rent_buddy_package_itineraries SET stops=$2::jsonb WHERE package_id=$1",
    [pkg, JSON.stringify([{ photoId }])],
  );
  const retained = async (id: string) => (await db.query<{ kept: boolean }>(
    "SELECT expires_at IS NULL AS kept FROM rent_buddy_landmark_photos WHERE id=$1", [id],
  )).rows[0].kept;
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE UNIQUE INDEX bucket_name ON storage.buckets(name);
      INSERT INTO storage.buckets VALUES('rent-buddy-landmarks','rent-buddy-landmarks',true,NULL,NULL),('post-media','post-media',true,NULL,NULL);
      CREATE TABLE storage.objects (bucket_id text);
      CREATE TABLE rent_buddy_profiles (id uuid PRIMARY KEY, user_id uuid);
      CREATE TABLE rent_buddy_packages (id uuid PRIMARY KEY, buddy_id uuid REFERENCES rent_buddy_profiles(id));`);
    for (const file of ["4023_rent_buddy_package_itineraries", "4024_rent_buddy_landmark_photos"]) {
      await db.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), "utf8"));
    }
    const settings = await db.query("SELECT id,public,file_size_limit,allowed_mime_types FROM storage.buckets ORDER BY id");
    assert.deepEqual(settings.rows, [
      { id: 'post-media', public: true, file_size_limit: null, allowed_mime_types: null },
      { id: photoBucket, public: false, file_size_limit: photoByteLimit, allowed_mime_types: ['image/jpeg'] },
    ]);
    await assert.rejects(db.query("UPDATE storage.buckets SET public=true WHERE id=$1", [photoBucket]), /rent_buddy_landmark_bucket_private/);
    await db.query("INSERT INTO rent_buddy_profiles VALUES($1,$2)", [profile, owner]);
    await db.query("INSERT INTO rent_buddy_packages VALUES($1,$2)", [pkg, profile]);
    await db.query("INSERT INTO rent_buddy_package_itineraries(package_id, stops) VALUES($1,'[]')", [pkg]);
    for (const [id, user] of [[attached, owner], [pending, owner], [other, randomUUID()]]) {
      await db.query("INSERT INTO rent_buddy_landmark_photos(id,owner_id,package_id,ready) VALUES($1,$2,$3,true)", [id, user, pkg]);
    }
    assert.equal(await retained(pending), false);
    await attach(attached);
    assert.equal(await retained(attached), true);
    await assert.rejects(attach(other), /Invalid itinerary photo/);
    assert.equal(await retained(attached), true);
    await attach(pending);
    assert.equal(await retained(attached), false);
    assert.equal(await retained(pending), true);
    await db.query("UPDATE rent_buddy_landmark_photos SET removing=true WHERE id=$1", [attached]);
    await assert.rejects(attach(attached), /Invalid itinerary photo/);
    await db.query("DELETE FROM rent_buddy_packages WHERE id=$1", [pkg]);
    const due = await db.query<{ due: boolean }>("SELECT expires_at <= now() AS due FROM rent_buddy_landmark_photos WHERE id=$1", [pending]);
    assert.equal(due.rows[0].due, true);
  } finally { await db.close(); }
});

it("creates an absent private JPEG bucket and verifies concurrent creation or an existing bucket before upload", async () => {
  const settings = { id: photoBucket, name: photoBucket, public: false, file_size_limit: photoByteLimit, allowed_mime_types: ["image/jpeg"] };
  let bucket: typeof settings | null = null;
  let competing = false;
  let posts = 0;
  const storage = createClient("http://storage-fixture.local", "test-only", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const req = new Request(input, init);
      if (req.method === "POST") {
        posts++;
        assert.deepEqual(await req.json(), settings);
        bucket = { ...settings };
        if (competing) return Response.json({ statusCode: "409", message: "Bucket already exists" }, { status: 409 });
        return Response.json({ name: photoBucket });
      }
      assert.equal(req.method, "GET");
      return bucket ? Response.json(bucket) : Response.json({ statusCode: "404", message: "Bucket not found" }, { status: 404 });
    } },
  }).storage;
  assert.equal(await ensurePrivatePhotoBucket(storage), true);
  assert.equal(await ensurePrivatePhotoBucket(storage), true);
  assert.equal(posts, 1);
  bucket = null; competing = true;
  assert.equal(await ensurePrivatePhotoBucket(storage), true);
  assert.equal(posts, 2);
  bucket = { ...settings, public: true };
  assert.equal(await ensurePrivatePhotoBucket(storage), false);
  bucket = { ...settings, allowed_mime_types: ["video/mp4"] };
  assert.equal(await ensurePrivatePhotoBucket(storage), false);
  assert.equal(posts, 2);
});
