/** Draws one SVG from stdin as a PNG on stdout, with the fonts that come along. Started by previewPicture.ts. */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
// Beside the built server (build.mjs copies them), else in the source tree.
const fonts = [path.join(here, "preview-fonts"), path.resolve(here, "../../assets/preview-fonts")].find((dir) => existsSync(dir));

try {
  if (!fonts) throw new Error("the fonts are missing");
  const parts: Buffer[] = [];
  for await (const part of process.stdin) parts.push(Buffer.from(part));
  // Drawing a text with a font file makes the font known to everything that is drawn after it, SVG included.
  for (const name of ["PortavaPreview-Regular", "PortavaPreview-Bold", "PortavaPreviewArabic-Regular", "PortavaPreviewArabic-Bold"]) {
    await sharp({ text: { text: ".", fontfile: path.join(fonts, `${name}.ttf`) } }).png().toBuffer();
  }
  process.stdout.write(await sharp(Buffer.concat(parts)).png().toBuffer());
} catch {
  process.exitCode = 1;
}
