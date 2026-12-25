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
  const svg = Buffer.concat(parts), text = svg.toString("utf8"); /* the other fonts only where a text needs them; Japanese has shapes of its own for the characters it shares with Chinese, wanted where its font is named before that one */ for (const name of ["PortavaPreview-Regular", "PortavaPreview-Bold", "PortavaPreviewArabic-Regular", "PortavaPreviewArabic-Bold", ...(/\p{Script=Hangul}/u.test(text) ? ["PortavaPreviewKorean-Regular"] : []), ...(/\p{Script=Thai}/u.test(text) ? ["PortavaPreviewThai-Regular", "PortavaPreviewThai-Bold"] : []), ...(/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) || (/\p{Script=Han}/u.test(text) && /Portava Preview Japanese(?!, Portava Preview Korean)/.test(text)) ? ["PortavaPreviewJapanese-Regular"] : []), ...(/\p{Script=Han}/u.test(text) ? ["PortavaPreviewChinese-Regular"] : [])]) {
    if (!existsSync(path.join(fonts, `${name}.ttf`))) throw new Error("a font is missing"); /* sharp itself says nothing and draws empty boxes */ await sharp({ text: { text: ".", fontfile: path.join(fonts, `${name}.ttf`) } }).png().toBuffer();
  }
  process.stdout.write(await sharp(svg).png().toBuffer());
} catch {
  process.exitCode = 1;
}
