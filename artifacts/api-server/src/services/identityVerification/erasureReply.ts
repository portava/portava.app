/** A vendor answered 2xx, and the answer does not say which copy it is about and
 * that this copy is being erased. That proves neither an erasure nor a refusal, so
 * it counts as no answer: it is never sent again, and a person has to look.
 *
 * It carries no HTTP status on purpose. A status would let the journal read it. */
export const erasureUnconfirmed = (vendor: string): Error =>
  new Error(`${vendor} answered without confirming the erasure of this copy`);
