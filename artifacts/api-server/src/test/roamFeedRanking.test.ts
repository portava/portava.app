import assert from "node:assert/strict";
import { test } from "node:test";
import { feedbackValue, rankRoamFeed } from "../services/roam/FeedRanking.js";

const ctx = { viewer: "v", session: "s", trip: "t", city: "A" };
const signals = {
  interest: 1,
  value: 0,
  affinity: 0,
  destination: 0,
  freshness: 0,
  hide: 0,
};
const base = {
  cards: [
    {
      key: "a",
      author: 1,
      topic: 1,
      signals,
      newContributor: false,
      explorePriority: 0,
    },
  ],
  count: 4,
  context: ctx,
  selection: { ...ctx, selectedAt: 1, expiresAt: 3 },
  planningTrial: true,
  explore: false,
  now: 1,
};

test("planning weights require a current selection for this viewer, session, city and trip", () => {
  assert.equal(rankRoamFeed(base).scores.a, 0.4);
  for (const changed of [
    { now: 0 },
    { now: 3 },
    { planningTrial: false },
    { selection: null },
    ...Object.keys(ctx).map((key) => ({ context: { ...ctx, [key]: "other" } })),
  ]) {
    const result = rankRoamFeed({ ...base, ...changed });
    assert.equal(result.planning, false);
    assert.equal(result.scores.a, 0.3);
  }
});

test("the fourth exploration slot observes eligibility and stable tie order", () => {
  const cards = Array.from({ length: 6 }, (_, i) => ({
    ...base.cards[0],
    key: String(i),
    author: i,
    topic: i,
    signals: { ...signals, interest: i >= 3 ? 0.55 : 1 },
    newContributor: i >= 3,
    explorePriority: i === 5 ? 0 : 1,
  }));
  assert.deepEqual(rankRoamFeed({ ...base, cards, explore: true }).selected, [
    "0",
    "1",
    "2",
    "5",
  ]);
  assert.deepEqual(rankRoamFeed({ ...base, cards }).selected, [
    "0",
    "1",
    "2",
    "3",
  ]);
  assert.throws(
    () => rankRoamFeed({ ...base, cards: [cards[0], cards[0]] }),
    /duplicate_candidate_key/,
  );
});

test("feedback smoothing preserves its prior at zero observations and rejects inconsistent counts", () => {
  assert.equal(feedbackValue(0, 0, 0.5), 0.5);
  assert.equal(feedbackValue(3, 4, 0.5), 9 / 16);
  assert.throws(() => feedbackValue(3, 2, 0.5));
  assert.throws(() => feedbackValue(1, 2, NaN));
});


test("a sparse one-page discovery catalog rechecks its first source after scanning the tail", async () => {
  const { discoveryPage } = await import("../services/roam/WatchPage.js");
  const ids = Array.from({ length: 97 }, (_, i) => String(i));
  let reads = 0;
  const result = await discoveryPage(
    {} as never,
    "viewer",
    { surface: "home_following", city: null },
    null,
    12,
    async () => ids,
    async (batch) => {
      reads++;
      return reads === 1 && batch.includes("0") ? [{ id: "0" }] : [];
    },
  );
  assert.deepEqual(result.page, []);
  assert.equal(reads, 4);
});
