import { z } from "zod";

const unit = z.number().finite().min(0).max(1);
const signals = z
  .object({
    interest: unit,
    value: unit,
    affinity: unit,
    destination: unit,
    freshness: unit,
    hide: unit,
  })
  .strict();

const context = z
  .object({
    viewer: z.string(),
    session: z.string(),
    city: z.string().nullable(),
    trip: z.string().nullable(),
  })
  .strict();

/** The caller owns visibility checks and groups occurrences before constructing this input. */
export const feedInput = z
  .object({
    cards: z.array(
      z
        .object({
          key: z.string().min(1),
          author: z.number().int(),
          topic: z.number().int(),
          signals,
          newContributor: z.boolean(),
          explorePriority: z.number().finite(),
        })
        .strict(),
    ),
    count: z.number().int().nonnegative(),
    context,
    now: z.number().int(),
    planningTrial: z.boolean(),
    explore: z.boolean(),
    selection: context
      .extend({ selectedAt: z.number().int(), expiresAt: z.number().int() })
      .nullable(),
  })
  .strict();

type Signals = z.infer<typeof signals>;
type Input = z.infer<typeof feedInput>;
type Card = Input["cards"][number];

export function feedbackValue(
  positive: number,
  responses: number,
  prior: number,
  strength = 12,
): number {
  if (
    !Number.isSafeInteger(positive) ||
    !Number.isSafeInteger(responses) ||
    positive < 0 ||
    responses < positive ||
    !Number.isFinite(strength) ||
    strength <= 0
  )
    throw new Error("invalid_feedback");
  return (positive + strength * unit.parse(prior)) / (responses + strength);
}

function currentPlanning(input: Input): boolean {
  const selection = input.selection;
  const c = input.context;
  return (
    input.planningTrial &&
    selection !== null &&
    Boolean(c.session) &&
    selection.viewer === c.viewer &&
    selection.session === c.session &&
    selection.city === c.city &&
    selection.trip === c.trip &&
    selection.selectedAt <= input.now &&
    input.now < selection.expiresAt
  );
}

function score(s: Signals, planning: boolean): number {
  const weights = planning
    ? [0.4, 0.25, 0.08, 0.18, 0.09, -0.15]
    : [0.3, 0.25, 0.2, 0.15, 0.1, -0.15];
  const values = [
    s.interest,
    s.value,
    s.affinity,
    s.destination,
    s.freshness,
    s.hide,
  ];
  // The reference uses Python's compensated sum for its six floating-point terms.
  let sum = 0,
    correction = 0;
  for (const [i, weight] of weights.entries()) {
    const term = weight * values[i]!;
    const next = sum + term;
    correction +=
      Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
    sum = next;
  }
  return sum + correction;
}

export function rankRoamFeed(raw: unknown) {
  const input = feedInput.parse(raw);
  const planning = currentPlanning(input);
  const scores = new Map<string, number>();
  const remaining = new Map<string, Card>();
  for (const card of input.cards) {
    if (remaining.has(card.key)) throw new Error("duplicate_candidate_key");
    remaining.set(card.key, card);
    scores.set(card.key, score(card.signals, planning));
  }
  const selected: string[] = [];
  const topics = new Set<number>();
  const authors = new Map<number, number>();
  while (remaining.size && selected.length < input.count) {
    const pool = [...remaining.values()];
    const explore =
      input.explore && selected.length === 3
        ? pool.filter(
            (card) => card.newContributor && card.signals.interest >= 0.55,
          )
        : [];
    const candidates = explore.length ? explore : pool;
    const priority = (card: Card) =>
      explore.length
        ? -card.explorePriority
        : scores.get(card.key)! -
          (topics.has(card.topic) ? 0.08 : 0) -
          0.035 * (authors.get(card.author) ?? 0);
    let best = candidates[0]!;
    let bestPriority = priority(best);
    for (const card of candidates.slice(1)) {
      const candidatePriority = priority(card);
      // UTF-8 byte order preserves Unicode scalar order, including astral characters.
      if (
        candidatePriority > bestPriority ||
        (candidatePriority === bestPriority &&
          Buffer.compare(Buffer.from(card.key), Buffer.from(best.key)) < 0)
      ) {
        best = card;
        bestPriority = candidatePriority;
      }
    }
    selected.push(best.key);
    topics.add(best.topic);
    authors.set(best.author, (authors.get(best.author) ?? 0) + 1);
    remaining.delete(best.key);
  }
  return { planning, selected, scores: Object.fromEntries(scores) };
}
