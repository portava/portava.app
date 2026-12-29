// Import the app's pure vector engine. esbuild bundles it into the API, with
// no React Native, user-supplied markup or client image uploads involved.
import { cityDesign } from "../../../../../travel-buddy-standalone/src/lib/cityStamps/catalog.ts";
import { cityStampSvg } from "../../../../../travel-buddy-standalone/src/lib/cityStamps/postage.ts";

export function renderStampFront(city, country, style) {
  const design = cityDesign({ kind: "city", city, country });
  return design ? cityStampSvg(design, 640, "share", style) : null;
}
