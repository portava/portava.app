// Decide the motion mode before first paint, so nothing jumps.
(function () {
  var d = document.documentElement, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  d.classList.add("js", calm ? "calm" : "motion");
  try { if (!calm && !location.hash && !sessionStorage.getItem("rumazi.intro")) { d.classList.add("intro-on"); sessionStorage.setItem("rumazi.intro", "1"); } } catch (e) {}
  // Only visitors whose first supported language isn't English need the translations (about 140 KB). Written here,
  // while the page is still being read, so it keeps its place in line ahead of language.js and main.js.
  var known = /^(vi|th|ja|ko|zh|es|fr|de|pt|id)$/, tags = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"];
  for (var i = 0; i < tags.length; i++) {
    var base = tags[i].toLowerCase().split("-")[0];
    if (base === "en") break;
    if (known.test(base)) { document.write('<script defer src="translations.js"><\/script>'); break; }
  }
  // If main.js never ran (blocked, failed), show the plain page rather than half-built scenes.
  addEventListener("load", function () { if (!d.dataset.ready) d.classList.remove("js", "motion", "calm", "intro-on"); });
})();
