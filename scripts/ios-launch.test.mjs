import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const read = file => readFileSync(new URL("../public-tour/" + file, import.meta.url), "utf8");
const source = read("open-rumazi.js");
const href = read("index.html").match(/href="([^"]+)" data-open-rumazi hidden/)[1];

function visit({ua = "iPhone", hash = "#open-rumazi", type = "navigate", platform = "iPhone",
                touch = 5, hidden = false, frame = false, blocked = false} = {}) {
  const window = {};
  window.top = frame ? {} : window;
  const opened = [], replacements = [], button = {href, hidden:true}, join = {hidden:false};
  runInNewContext(source, {
    window, URLSearchParams,
    location: {hash, pathname:"/", search:"", assign(url) {
      opened.push(url);
      if (blocked) throw Error("Requires a tap");
    }},
    history: {replaceState: (_, __, url) => replacements.push(url)},
    navigator: {userAgent:ua, platform, maxTouchPoints:touch},
    performance: {getEntriesByType: () => [{type}]},
    document: {visibilityState: hidden ? "hidden" : "visible",
      querySelector: sel => sel === "[data-open-rumazi]" ? button : join},
  });
  assert.deepEqual(replacements, hash === "#open-rumazi" ? ["/"] : []);
  assert.equal(button.hidden, !join.hidden);
  return {opened, show: !button.hidden};
}

test("iPhone and iPad get one attempt with a fallback even if navigation throws", () => {
  assert.equal(href, "travelbuddy:///");
  for (const opts of [{}, {blocked:true}, {ua:"Macintosh", platform:"MacIntel", touch:5}]) {
    assert.deepEqual(visit(opts), {opened:[href], show:true});
  }
});

test("direct visits, restored pages and unrelated fragments leave the decision to the visitor", () => {
  for (const opts of [{type:"reload"}, {type:"back_forward"}, {hidden:true}, {frame:true},
    {hash:""}, {hash:"#top"}, {hash:"#open-rumazi?url=https://outside.test"}]) {
    assert.deepEqual(visit(opts), {opened:[], show:true});
  }
});

test("desktop and Android keep the waitlist shortcut", () => {
  for (const opts of [{ua:"Macintosh", platform:"MacIntel", touch:0}, {ua:"Android"}]) {
    assert.deepEqual(visit(opts), {opened:[], show:false});
  }
});
