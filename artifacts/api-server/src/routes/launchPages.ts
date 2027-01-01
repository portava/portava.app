/**
 * The front page and the addresses of the old landing pages, on a server that
 * carries no pages of its own. They lead to the launch site.
 *
 * A server with `travel-buddy-standalone/static-build` answers every one of
 * these itself: app.ts registers that handler first and it passes nothing on.
 *
 * Only the path goes along. A query can hold somebody's token and stays here.
 */
import { Router } from "express";
import { hasAppleAppIdPrefix } from "./wellKnownShare.js";

const LAUNCH_SITE = "https://comingsoon.rumazi.com";

export const LAUNCH_PAGES = [
  "/", "/index.html", "/photo-credits.html", "/route-credits.html",
  "/st-augustine", "/st-augustine/index.html", "/assets/brand/share.jpg",
];

const router = Router();

router.get(LAUNCH_PAGES, (req, res) => {
  res.set("Cache-Control", "no-store");
  const home = req.path === "/" || req.path === "/index.html";
  // Without an Apple ID prefix a link cannot open the app by itself, so the launch site tries it.
  const tryApp = home && req.hostname === "rumazi.com" && !hasAppleAppIdPrefix()
    && /iPhone|iPad|iPod|Macintosh/i.test(req.get("user-agent") ?? "");
  if (home) res.vary("User-Agent");
  res.redirect(302, LAUNCH_SITE + req.path + (tryApp ? "#open-rumazi" : ""));
});

export default router;
