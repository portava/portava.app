/**
 * `?ids=` on a list of recommendations: which of the cards on a screen may stay (the phone's useCardRecheck asks it every
 * few seconds, for at most 40 cards). A route that takes it applies the rules of its list, answers `{ still: ids }` and
 * records no exposure, and answers 503 when a rule could not be read: the phone keeps the cards then.
 */
import { z } from "zod";

export const recheckedIds = z.string().max(2_000).transform((ids) => [...new Set(ids.split(","))]).pipe(z.array(z.string().uuid()).max(40));
