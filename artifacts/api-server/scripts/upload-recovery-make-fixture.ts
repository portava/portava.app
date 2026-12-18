/**
 * Lab-only: build the identifiable multipart postcard fixture for the upload
 * recovery harness (travel-buddy-standalone/modules/portava-background-upload/
 * tests/recovery). Synthetic noise from a fixed seed, encoded as a baseline
 * JPEG with an identifying COM segment, sized to need four 4 MiB parts under
 * the 15 MB image ceiling. Writes <out>/postcard-fixture.jpg and manifest.json
 * (whole-file and per-part sha256). No real media, no network.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { RESUMABLE_CHUNK_BYTES } from "../src/lib/postcardMediaTransport.ts";
import { MEDIA_SIZE_LIMITS } from "../src/lib/mediaPipeline.ts";

const out = process.argv[2];
if (!out) throw new Error("usage: upload-recovery-make-fixture.ts <out-dir>");
mkdirSync(out, { recursive: true });

const FIXTURE_ID = "RUMAZI-ANDROID-UPLOAD-LAB/postcard-fixture/v1";
const width = 2400, height = 1800;
// xorshift32 with a fixed seed: the pixels are reproducible byte for byte.
let s = 0x2c1b3c6d;
const raw = Buffer.alloc(width * height * 3);
for (let i = 0; i < raw.length; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; raw[i] = s & 0xff; }
const encoded = await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 97, chromaSubsampling: "4:4:4", mozjpeg: false }).toBuffer();
// Insert a COM (0xFFFE) segment right after SOI so the bytes carry their own identity.
const comment = Buffer.from(FIXTURE_ID, "latin1");
const com = Buffer.concat([Buffer.from([0xff, 0xfe, (comment.length + 2) >> 8, (comment.length + 2) & 0xff]), comment]);
const bytes = Buffer.concat([encoded.subarray(0, 2), com, encoded.subarray(2)]);
if (bytes.length > MEDIA_SIZE_LIMITS.image) throw new Error(`fixture ${bytes.length} exceeds the image ceiling ${MEDIA_SIZE_LIMITS.image}`);
const partCount = Math.ceil(bytes.length / RESUMABLE_CHUNK_BYTES);
if (partCount < 3) throw new Error(`fixture needs at least 3 parts, got ${partCount}`);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const parts = Array.from({ length: partCount }, (_, index) => {
  const start = index * RESUMABLE_CHUNK_BYTES;
  const end = Math.min(bytes.length, start + RESUMABLE_CHUNK_BYTES);
  return { index, start, end, size: end - start, sha256: sha(bytes.subarray(start, end)) };
});
writeFileSync(join(out, "postcard-fixture.jpg"), bytes);
const manifest = {
  fixtureId: FIXTURE_ID, mimeType: "image/jpeg", width, height, size: bytes.length, sha256: sha(bytes),
  chunkBytes: RESUMABLE_CHUNK_BYTES, partCount, parts,
  tools: { node: process.version, sharp: sharp.versions },
};
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(JSON.stringify({ size: manifest.size, sha256: manifest.sha256, partCount }));
