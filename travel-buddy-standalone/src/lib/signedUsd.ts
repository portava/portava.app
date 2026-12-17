/** A Buddy's balance can be below zero after a lost dispute, and every screen writes it the same way. */
export const signedUsd = (usd: number) => `${usd < 0 ? '−' : ''}$${Math.abs(usd).toFixed(2)}`;
