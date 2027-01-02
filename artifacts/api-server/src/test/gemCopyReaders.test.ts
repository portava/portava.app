/**
 * Every place where the server reads what people copied from a gem: the items of a plan, a trip's saved places, the
 * stops of a route and a person's own saved places. Such a copy holds the name and the point of a gem ("My circle", or
 * closed since), and only the columns of its row tell that it is one. The trip map once left `source_id` out of its
 * select, and its check never ran. So this file reads the selects in the source: a reader that gets a name, a place or
 * an id selects what the decision needs and asks for the decision, or it is named below with the reason why not.
 *
 * What it cannot see: that the rows it read are the rows it judged. hiddenGemCircle.test.ts asks the routes that.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { scanSelectEmbeds, sourceOf, listFiles, API_ROOT, SRC } from "./helpers/selectEmbedScan.js";
import { closedGemCopies, mayCopyGem, openSavedCopies } from "../services/hiddenGems/gemPlanItems.js";
import { gemItemClosedTo, ownerOnlyAccess } from "../domain/trips/policies/privateAnchorAccess.js";

interface Judge { ask: RegExp; needs: string[] }
const TABLES: Record<string, { tells: string[]; judges: Judge[] }> = {
  trip_plan_items: {
    tells: ["title", "source_id", "place_id", "location_name", "lat", "lng", "notes", "description", "city", "country"],
    judges: [
      // by the item's id, against the set planItemAccessFor or closedGemPlanItems read for the plan; the last two are helpers of their file that do so
      { ask: /\b(withholdPrivatePlanItems|withholdDecidedPlanItems|canSeePlanItemLocation|planItemVisibility|planPatchAnswer|visibleTo|gemIdsShownInTrip)\(/, needs: ["id", "creator_id", "location_is_private", "privacy_scope"] },
      { ask: /\bmayCopyGem\b/, needs: ["id", "source_id"] },
      { ask: /\bclosedGemPlanItems\(/, needs: ["id"] },
      // by the row itself
      { ask: /\bclosedGemCopies\([^,]+, null,/, needs: ["id", "source_id", "source_type"] },
      { ask: /\bclosedGemCopies\([^,]+, (?!null)/, needs: ["id", "source_id", "source_type", "creator_id"] },
    ],
  },
  trip_saved_places: { tells: ["place_id", "place_name", "lat", "lng", "notes"], judges: [{ ask: /\breadCrewPlaces\(/, needs: ["place_id", "user_id"] }] },
  route_stops: {
    tells: ["title", "source_id", "structured_location", "notes"],
    judges: [{ ask: /\b(closedGemStops|withheldPlanItemStopIds)\(/, needs: ["id", "source_type", "source_id"] }],
  },
  wishlist_places: { tells: ["place_id", "place_data"], judges: [{ ask: /\bopenSavedCopies(<\w+>)?\(/, needs: ["place_id", "place_data"] }] },
};

/** Not judged where they are read: `file table columns`, with `in function` where the file reads the same columns twice, and why that shows nobody a closed gem. A changed select must be judged again. */
const NAMED: Record<string, string> = {
  "src/domain/trips/contracts/tripViewerProjections.ts trip_plan_items id, title, trip_id, creator_id, created_at, location_is_private, privacy_scope": "the search; searchCandidates.ts drops every row its access withholds",
  "src/routes/plan.ts trip_plan_items PLAN": "the one read of a plan; GET /plan and the timeline judge what it gives (hiddenGemCircle.test.ts)",
  "src/server/trips/planItemAudience.ts trip_plan_items * in audienceOnlyPatch": "the caller's own item; PATCH answers with it through planPatchAnswer (hiddenGemCircle.test.ts)", "src/server/trips/layoverPlanRow.ts trip_plan_items * in storedRow": "does the row follow a layover: only compared; what PATCH answers of it goes through planPatchAnswer",
  "src/routes/telegraphChat.ts trip_plan_items id, title, trip_id": "source_type telegraph and the caller's own: the words of a chat's suggestion", "src/routes/airport.ts trip_plan_items privacy_scope, notes, lock_type, sort_order": "the traveller's own row, whose source is their layover and no gem; written back to that row, never answered",
  "src/server/trips/planItemTimes.ts trip_plan_items id, source_type, source_id, category, day_date, starts_at, ends_at": "the source tells how its hours are written; nothing of it is answered", "src/domain/trips/commands/layoverOverlap.ts trip_plan_items id, source_type, source_id, category, day_date, starts_at, ends_at": "the plan that is being moved: the source tells how its hours are written; nothing of it is answered",
  "src/routes/trips.ts trip_plan_items id, sort_order, day_date, starts_at, ends_at, source_type, source_id, updated_at": "the source tells how its hours are written; the answer is the ids the caller sent, with their places in the order",
  "src/domain/trips/services/tripReadiness.ts trip_plan_items id, category, status, source_type, source_id, day_date, starts_at, ends_at, privacy_scope": "the source tells how its hours are written; the days and the kinds of plans are counted, and no row is answered",
  "src/services/intel/PresenceVerifier.ts trip_plan_items id, trip_id, category, source_type, source_id, day_date, starts_at, ends_at, created_at, creator_id, added_by": "the caller's own stops at the place they stand at; the answer is a yes or a no",
  "src/routes/tripReservations.ts trip_plan_items starts_at, ends_at, category, notes": "the item made from this reservation, whose source is the reservation and no gem; only compared, never answered",
  "src/routes/tripReservations.ts trip_plan_items id, version, starts_at, ends_at, category, notes": "the item made from this reservation, whose source is the reservation and no gem; for who may confirm it", "src/routes/tripReservations.ts trip_plan_items * in confirmedAsReviewed": "the same item for the same person, as the first answer to this review gave it",
  "src/domain/trips/services/ReviewedVenueHours.ts trip_saved_places id, place_id, place_name, place_type": "the venue of a proposal, whose title the crew reads already; ideas come from readCrewPlaces without a viewer",
  "src/services/hiddenGems/gemPlanItems.ts trip_saved_places id, place_id": "the judge itself: which place an accepted opportunity was made from",
  "src/lib/discoveryCandidates/retrievals.ts trip_saved_places place_id, saved_at": "the viewer's own ids, looked up in the catalog of places, where a gem is not",
  "src/services/memory/memoryQualityMetrics.ts trip_saved_places user_id, place_id, saved_at": "a number",
  "src/services/wall/LiveForYouService.ts trip_saved_places trip_id, place_id, lat, lng": "only ids that equal a public place of the Wall; the point is compared, not sent",
  "src/lib/routeHopSignal.ts route_stops id, route_plan_id, structured_location, updated_at": "a point becomes a zone, counted over people who agreed",
  "src/routes/mapProjectionTemporal.ts route_stops id, route_plan_id, structured_location, planned_arrival_time, planned_departure_time": "a point becomes a zone, counted over people who agreed",
  "src/routes/wishlist.ts wishlist_places place_id": "is there another save of an id the caller sent",
  "src/services/discovery/DiscoveryWishlistSave.ts wishlist_places place_id": "is there a save of an id the caller sent",
  "src/lib/mapSuggestions.ts wishlist_places place_id": "the viewer's own ids; only compared with pins this viewer may see already, so that what they saved is not hidden from them",
  "src/lib/mapSuggestions.ts trip_saved_places place_id": "the viewer's own ids; only compared with pins this viewer may see already, so that what they saved is not hidden from them",
};
/** Selects the scan cannot read, in a file that names one of the tables. */
const UNRESOLVED: Record<string, string> = {
  "src/lib/personalDataExport.ts": "a person's own export: what it says of a closed gem is the owner's decision",
};

interface Site { key: string; at: string; table: string; columns: string[]; text: string }
const rel = (file: string) => path.join(API_ROOT, file);
const columnsOf = (list: string) => list.split(",").map((c) => c.trim()).filter(Boolean);

/** The whole declaration or route a select stands in, and whether it gives back a row that was just inserted. */
function around(file: string, line: number): { text: string; inserted: boolean; name: string } {
  const sf = sourceOf(rel(file))!;
  let found: ts.Node | null = null;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "select"
      && [node.expression.name, node].some((n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 === line)) found = node;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  assert.ok(found, `${file}:${line}: no select there`);
  let top: ts.Node = found;
  while (top.parent && !ts.isSourceFile(top.parent)) top = top.parent;
  // comments out: a name in a comment judges nothing
  const text = ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Unspecified, top, sf);
  return { text, name: ts.isFunctionDeclaration(top) ? top.name?.text ?? "" : "", inserted: /\.\s*insert\s*\(/.test(((found as ts.CallExpression).expression as ts.PropertyAccessExpression).expression.getText(sf)) };
}

function readers(): Site[] {
  const out: Site[] = [];
  for (const site of scanSelectEmbeds().selectSites) {
    if (!(site.table in TABLES)) continue;
    const { text, inserted, name } = around(site.file, site.line);
    if (inserted) continue; // the caller's own words, a moment ago
    for (const list of site.variants) {
      const columns = columnsOf(list);
      const plan = site.file === "src/routes/plan.ts" && columns.includes("sort_order") && columns.includes("lock_type");
      const key = `${site.file} ${site.table} ${plan ? "PLAN" : columns.join(", ")}`;
      out.push({ key: `${key} in ${name}` in NAMED ? `${key} in ${name}` : key, at: `${site.file}:${site.line}`, table: site.table, columns, text });
    }
  }
  return out;
}

/** What is wrong with this reader, or null. */
function fault(site: Pick<Site, "table" | "columns" | "text">): string | null {
  const { tells, judges } = TABLES[site.table]!;
  const has = (c: string) => site.columns.includes("*") || site.columns.some((x) => x === c || x.split(":").pop() === c);
  if (!tells.some(has)) return null;
  const asked = judges.filter((j) => j.ask.test(site.text));
  if (!asked.length) return "gets a name, a place or an id, and does not ask whether it is the copy of a closed gem";
  const missing = [...new Set(asked.flatMap((j) => j.needs))].filter((c) => !has(c));
  return missing.length ? `asks, but does not select ${missing.join(", ")}` : null;
}

describe("the readers of copies", () => {
  const all = readers();

  it("are found", () => {
    for (const table of Object.keys(TABLES)) assert.ok(all.some((s) => s.table === table), table);
    assert.ok(all.length > 70, String(all.length));
  });

  it("select what the decision needs and ask for it, or are named with a reason", () => {
    const wrong = all.filter((s) => !(s.key in NAMED)).map((s) => ({ at: s.at, fault: fault(s) })).filter((s) => s.fault);
    assert.deepEqual(wrong.map((s) => `${s.at} ${s.fault}`), []);
  });

  it("no name on the list is out of date", () => {
    const needed = new Set(all.filter((s) => fault(s)).map((s) => s.key));
    assert.deepEqual(Object.keys(NAMED).filter((key) => !needed.has(key)), []);
  });

  it("no select of these tables is hidden from the scan: none embedded, none it cannot read", () => {
    const names = new RegExp(`\\b(${Object.keys(TABLES).join("|")})\\b`);
    const scan = scanSelectEmbeds();
    const embedded = scan.selectSites.filter((s) => s.variants.some((v) => names.test(v))).map((s) => `${s.file}:${s.line}`);
    assert.deepEqual(embedded, []);
    const unread = scan.unresolved.filter((s) => (s.table ? s.table in TABLES : names.test(fs.readFileSync(rel(s.file), "utf8")))).map((s) => s.file);
    assert.deepEqual([...new Set(unread)].sort(), Object.keys(UNRESOLVED));
  });

  it("CONTROL: the select that let the trip map through is refused, and so is a reader that does not ask", () => {
    const map = all.find((s) => s.at.includes("tripMapProjection.ts") && s.table === "trip_plan_items")!;
    assert.equal(fault(map), null);
    assert.match(fault({ ...map, columns: map.columns.filter((c) => c !== "source_id") })!, /source_id/);
    assert.match(fault({ ...map, text: "read()" })!, /does not ask/);
    assert.ok(listFiles(SRC).length > 0);
  });
});

/**
 * withholdPrivatePlanItems gives "Private plan" also for what could not be decided. Only a file on this list may call it, and
 * the same declaration asks gemsUndecided first, or the reason says why nobody is told anything. Everybody else calls
 * withholdDecidedPlanItems, which gives null then.
 */
const UNDECIDED_FORM: Record<string, string | null> = {
  "src/domain/trips/policies/privateAnchorAccess.ts": null,
  "src/lib/inputAssistance/searchCandidates.ts": null,
  "src/routes/safeReturn.ts": null,
  "src/routes/dailyBrief.ts": "only the time of the last change, which tells whether a stored brief is out of date",
};
/** The projections that say in `accessStatus` that a plan is partly unread. Whoever builds one reads it. */
const SAYS_UNREAD = /\b(buildTripCompassPlanProjection|buildTripCompassDayPlanProjection|buildTripCompassRangeProjection)\(/;

describe("the readers of a plan that could not be decided", () => {
  const files = listFiles(SRC).filter((f) => f.endsWith(".ts") && !/\/(test|migrations|scripts)\//.test(f));
  /** The declarations and routes of a file, without comments. */
  const parts = (file: string): string[] => {
    const sf = sourceOf(file)!;
    const printer = ts.createPrinter({ removeComments: true });
    return sf.statements.map((s) => printer.printNode(ts.EmitHint.Unspecified, s, sf));
  };
  const relative = (file: string) => path.relative(API_ROOT, file);

  it("the form that hides an undecided item is called only where the list says why", () => {
    const callers = files.filter((f) => /\bwithholdPrivatePlanItems\b/.test(fs.readFileSync(f, "utf8")))
      .map((f) => ({ file: relative(f), calls: parts(f).filter((p) => !/^(import|export (\{|function withholdPrivatePlanItems))/.test(p) && /\bwithholdPrivatePlanItems\b/.test(p)) }))
      .filter((c) => c.calls.length);
    assert.deepEqual(callers.map((c) => c.file).sort(), Object.keys(UNDECIDED_FORM).sort());
    for (const { file, calls } of callers) if (UNDECIDED_FORM[file] === null) for (const call of calls) assert.match(call, /\bgemsUndecided\(/, file);
  });

  it("whoever builds a projection that can be partly unread looks at accessStatus", () => {
    const builders = files.flatMap((f) => (SAYS_UNREAD.test(fs.readFileSync(f, "utf8")) ? parts(f).filter((p) => SAYS_UNREAD.test(p) && !/^export (async )?function buildTrip/.test(p)).map((p) => ({ file: relative(f), p })) : []));
    assert.ok(builders.length >= 4, String(builders.length));
    assert.deepEqual(builders.filter(({ p }) => !/\baccessStatus\b/.test(p)).map(({ file }) => file), []);
  });
});

describe("a row that was read without a column the decision needs", () => {
  const GEM = "10000000-0000-4000-a000-000000000100";
  /** Every read is answered, and no gem is found: what is closed here is closed for the missing column. */
  const gone: any = { from: () => { const q: any = new Proxy({}, { get: (_t, k) => (k === "then" ? (ok: any) => ok({ data: [], error: null }) : () => q) }); return q; } };

  it("may be a gem's copy, and is closed and reported as not known", async () => {
    assert.deepEqual([mayCopyGem({}), mayCopyGem({ source_id: null }), mayCopyGem({ source_id: "node/1" }), mayCopyGem({ source_id: GEM })], [true, false, false, true]);
    const { closed, unread } = await closedGemCopies(gone, GEM, [{ id: "a", source_type: "place" }, { id: "b", source_id: null, source_type: "manual" }]);
    assert.deepEqual([[...closed], unread], [["a"], true]);
    assert.equal((await closedGemCopies(gone, GEM, [{ source_id: GEM, source_type: "place" } as any])).unread, true, "without an id nobody can say which one is closed");
    assert.deepEqual(await openSavedCopies(gone, GEM, [{ place_data: {} } as any]), { rows: [], unread: true });
  });

  it("one whose gem is gone is closed when its type was not selected, and to everybody when its adder was not", async () => {
    const ask = async (row: object) => [...(await closedGemCopies(gone, "me", [{ id: "a", source_id: GEM, ...row }])).closed];
    assert.deepEqual([await ask({ source_type: "place" }), await ask({}), await ask({ source_type: "hidden_gem" }), await ask({ source_type: "hidden_gem", creator_id: "me" })], [[], ["a"], ["a"], []]);
  });

  it("the submitter's own second item of a gem that is gone is closed to everybody but the person who added it", async () => {
    const copy = [{ id: "a", source_id: GEM, source_type: "hidden_gem_by_submitter", creator_id: "submitter" }];
    const ask = async (viewer: string | null) => [...(await closedGemCopies(gone, viewer, copy)).closed];
    assert.deepEqual([await ask("me"), await ask(null), await ask("submitter")], [["a"], ["a"], []]);
  });

  it("an item of a plan whose gems are not known is closed, unless it was selected that it comes from nothing", () => {
    const access = { ...ownerOnlyAccess("me"), closedGemItems: null };
    assert.deepEqual([{ id: "a" }, { id: "a", source_id: null }, { id: "a", source_id: GEM }].map((row) => gemItemClosedTo(access, row)), [true, false, true]);
  });
});
