import assert from "node:assert/strict";
import { it } from "node:test";
import sharp from "sharp";
import { photoByteLimit, prepareLandmarkPhoto } from "../lib/rentBuddyLandmarkPhotos.js";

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
