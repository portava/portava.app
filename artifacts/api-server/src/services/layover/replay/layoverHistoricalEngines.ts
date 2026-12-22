/**
 * layoverHistoricalEngines — the engine sources whose stored decisions may be
 * replayed toward certification, and on what terms. Data plus one rule; no engine
 * is imported and no arithmetic is held here.
 *
 * An entry is identified by the digest of its SOURCE (layoverEngineSource.ts),
 * not by the version it declares: one declared version has carried two rule sets
 * (see `ruleSet`), and an edited tree keeps its version constant.
 *
 *   native   the tree replays stored rows itself (`replayStoredComputations`).
 *   adapter  the tree is older than that; layoverLegacyReplayAdapter compares its
 *            own decision with the stored row. It needs an independent review
 *            before it counts, recorded in `independentReview` by the reviewer,
 *            in a change of its own. Until then its rows block certification.
 *
 * Every entry is on the release branch and had, or could have had, a writer.
 * Engines older than 1fe72289b are absent on purpose: nothing wrote their
 * decisions down before 2026-09-22, so there is no stored row to replay.
 */
export interface HistoricalEngine {
  engineVersion: string;
  feasibilityVersion: string;
  /** `engineSource(…).digest` of the tree. */
  source: string;
  /** The first release commit that carried exactly this source. */
  commit: string;
  replay: "native" | "adapter";
  /**
   * Which rules this source applies, within its version pair. Two numbers under
   * one pair mean the arithmetic changed without a version change, and a stored
   * row does not say which of the two wrote it.
   */
  ruleSet: 1 | 2;
  /** Who reviewed the adapter's equivalence evidence for this source, and where that is recorded. */
  independentReview: { reviewer: string; evidence: string; adapterSha256: string } | null;
}

const codexReview = { adapterSha256: "206aec266de71c0f1eb7b0ebddbfa74b3a4bfbc1497ea610ff7b9661ea19bd0c", reviewer: "Codex", evidence: "docs/architecture/layover-adapter-review-20261222.md" };

const engine = (engineVersion: string, feasibilityVersion: string, replay: HistoricalEngine["replay"], ruleSet: 1 | 2, commit: string, source: string, independentReview: HistoricalEngine["independentReview"] = null): HistoricalEngine =>
  ({ engineVersion, feasibilityVersion, source, commit, replay, ruleSet, independentReview });

export const HISTORICAL_ENGINES: readonly HistoricalEngine[] = [
  engine("2026.09.14-1", "2026.09.14-1", "adapter", 1, "1fe72289bb73", "d871da5bf4e67ef0ac4568ff2d689bfff28e77cb4d59860e7f1ead1715b9fdc8", codexReview),
  engine("2026.09.14-1", "2026.09.14-1", "adapter", 1, "e0d858f28791", "00f3b83b97f80c7ea78f2f5a66df23b102d60546b6f43d5f527d51dce40eb1c3", codexReview),
  engine("2026.09.14-1", "2026.09.14-1", "adapter", 1, "74890f9065d1", "22b76eab51a74735884463be2ef036d7e66a25380d93cf20027f747613829279", codexReview),
  engine("2026.09.22-1", "2026.09.14-1", "adapter", 1, "9018c19667ac", "1cef6917785731c55f89fb40b9fe9c86b3ad8937c4f090c7c4bc0f49e5b08f72", codexReview),
  engine("2026.09.22-1", "2026.09.14-1", "adapter", 1, "234e942b00ec", "74a3addb95277872db51da152024c6ae97329e36bf3829103da8ab4f620dd4ec", codexReview),
  engine("2026.09.22-1", "2026.10.04-1", "adapter", 1, "d0e96a6dd590", "0508f7382c4fbe9f5882dfeefc5392d66c14cb446d0eeba3b12bc35c6b68c822", codexReview),
  engine("2026.09.22-1", "2026.10.06-1", "adapter", 1, "f1e9aaa5f239", "80655daac6bf06efc1ed09720f40a9b8277bd1f258a0775fc2eef375d574b3f8", codexReview),
  engine("2026.09.22-1", "2026.10.06-1", "adapter", 1, "6070aeeb54a8", "783668d04a3229c940d930602d6aea3b5405d037609d8ca28e32b92f188c9607", codexReview),
  engine("2026.09.22-1", "2026.10.06-1", "adapter", 1, "2de186f820bb", "6462a8381275191e7c488027b860638cd510f6c6e7d1cd025cb632d84a3a2928", codexReview),
  engine("2026.09.22-1", "2026.10.06-1", "adapter", 2, "72a5b11a2609", "ea4974ebfa1a8b63e1535fbd8a44ab3ee35e5b9849674a174946e6166481b91a", codexReview),
  engine("2026.09.22-1", "2026.10.06-1", "adapter", 2, "f5cd81ef380b", "925b66062dd0af9676e62f3196a714dbf53068ae13ee78ea3de151226a4feb1c", codexReview),
  engine("2026.09.22-1", "2026.10.06-1", "native", 2, "aeae2749964e", "120b866749d078b081df8f39583c633d505ce447839b7a008921b8c70154b5af"),
  engine("2026.09.22-1", "2026.10.06-1", "native", 2, "78028e2d856d", "2eb92372825d964f96f2e54feb8427057ed9a38de9ca551bcd0763e56ee20d71"),
  engine("2026.09.22-1", "2026.10.06-1", "native", 2, "5b2a20fdaaaf", "c1e5936c1ee47116a1c019ce85745e93e9a69afcf6f80427ee2ce5b3ae292536"),
  engine("2026.09.22-1", "2026.10.06-1", "native", 2, "c399d69c2b2c", "e234160770ebbd2513e9aa4ecec08b9d05a8d1d64f1b1f1858cd791244e1fba7"),
  engine("2026.09.22-1", "2026.10.06-1", "native", 2, "e969b2b53686", "d858c829ce91de5d05fecfed4a412d897194ab35650251eceaa4ac36231caa31"),
  engine("2026.10.19-2", "2026.10.19-3", "native", 1, "df88667803f6", "0d52c6bca7ec5f1017eb42bd6e7b2ae4449374afcd613f97cc5e181da2952c0c"),
  engine("2026.10.19-2", "2026.10.19-3", "native", 1, "fd9a88d933bb", "20d25f51a970b00a28cffc6639c8e07823bd0a2ac01483841051fbe8ec0f938b"),
  engine("2026.10.19-2", "2026.10.19-3", "native", 1, "e6eba230b74e", "98d726ae06694fa84d8678119ca4c6f51b355580ebe81a185e8181f88ba470a3"),
];

/** Version pairs under which more than one rule set was released. */
export function ruleSetsOf(engineVersion: string, feasibilityVersion: string): number {
  return new Set(HISTORICAL_ENGINES.filter((e) => e.engineVersion === engineVersion && e.feasibilityVersion === feasibilityVersion).map((e) => e.ruleSet)).size;
}

export type Treatment = "native" | "verified_adapter" | "adapter_unreviewed" | "unverified_source";

/** How rows replayed by a tree count. Only the first two are eligible. */
export function treatmentOf(tree: { adapterSha256?: string; source: string | null; replay: "native" | "adapter"; engineVersion: string; feasibilityVersion: string }, register: readonly HistoricalEngine[] = HISTORICAL_ENGINES): Treatment {
  const known = register.find((e) => e.source === tree.source);
  if (!known || known.replay !== tree.replay || known.engineVersion !== tree.engineVersion || known.feasibilityVersion !== tree.feasibilityVersion) return "unverified_source";
  if (known.replay === "native") return "native";
  return known.independentReview && tree.adapterSha256 === known.independentReview.adapterSha256 ? "verified_adapter" : "adapter_unreviewed";
}
