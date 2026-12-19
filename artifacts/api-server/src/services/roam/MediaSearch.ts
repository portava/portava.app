import { z } from "zod";
const unit = z.number().finite().min(0).max(1);
const key = z.string().trim().min(1).max(200);
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const revision = z.string().datetime({ offset: true });
const contract = z
  .object({
    exactPlace: id.nullable(),
    currentFacet: z.boolean(),
    needsDirect: z.boolean(),
    factKey: key.nullable(),
  })
  .strict();
const card = z
  .object({
    asset: id,
    post: id,
    assetRevision: revision,
    sourceRevision: revision,
    semantic: unit,
    moment: unit,
    evidence: unit,
    reliability: unit.nullable(),
    confirmedPlace: id.nullable(),
    superseded: z.boolean(),
    fact: z.object({ key, value: key }).nullable(),
    review: z
      .object({
        asset: id,
        assetRevision: revision,
        queryKey: key,
        source: z.enum(["reviewed_scene", "reviewed_chapter"]),
        start: z.number().finite(),
        end: z.number().finite(),
        alignment: unit,
        reliability: unit,
      })
      .nullable(),
  })
  .strict();
export const mediaScope = z.object({ city: key, query: key }).strict();
export const mediaSlate = mediaScope
  .extend({
    viewer: id,
    startsAt: revision,
    expiresAt: revision,
    contract,
    cards: z.array(card).max(250),
  })
  .strict();
type Row = z.infer<typeof card> & { title: string };
type Result = { asset: string; post: string; title: string; score: number };
export function rankMediaSearch(
  query: string,
  terms: z.infer<typeof contract> | undefined,
  cards: Row[],
) {
  const direct: Result[] = [],
    related: Result[] = [];
  if (!terms) return { direct, related };
  const observed = new Set<string>();
  const scoped =
    terms.currentFacet && terms.needsDirect && terms.factKey !== null;
  const rows = cards
    .map((c) => {
      let m = c.moment,
        r = c.reliability ?? 0;
      const adjusted = (m: number, r: number) => m * (0.55 + 0.45 * r);
      const proof = c.review;
      if (
        proof &&
        proof.asset === c.asset &&
        proof.assetRevision === c.assetRevision &&
        proof.queryKey === query &&
        proof.start >= 0 &&
        proof.end > proof.start &&
        proof.reliability >= 0.35
      ) {
        const better = adjusted(proof.alignment, proof.reliability);
        if (better >= 0.48 && (r < 0.35 || better > adjusted(m, r))) {
          m = proof.alignment;
          r = proof.reliability;
        }
      }
      const current =
        !(terms.currentFacet && c.superseded) &&
        (!terms.exactPlace ||
          terms.exactPlace === c.confirmedPlace ||
          (!terms.needsDirect && !c.confirmedPlace));
      const matches = scoped && c.fact?.key === terms.factKey;
      if (matches && current && c.fact) observed.add(c.fact.value);
      return {
        ok:
          current &&
          (!terms.needsDirect || (r >= 0.35 && adjusted(m, r) >= 0.48)) &&
          (!scoped || matches),
        result: {
          asset: c.asset,
          post: c.post,
          title: c.title,
          score:
            0.45 * c.semantic +
            0.35 * (terms.needsDirect ? adjusted(m, r) : m) +
            0.2 * c.evidence,
        },
      };
    })
    .sort(
      (a, b) =>
        b.result.score - a.result.score ||
        a.result.asset.localeCompare(b.result.asset),
    );
  for (const row of rows)
    (row.ok && observed.size <= 1 ? direct : related).push(row.result);
  return { direct, related };
}
