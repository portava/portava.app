import { currentAccountKey } from './observedOwnerSnapshot.ts';

/**
 * For a button of a native question. The question can still be on the screen
 * after somebody else has signed in on this phone; what it was about to send is
 * then not theirs. The account is taken when the question is asked, and an
 * answer from another one, or after signing out, does nothing.
 */
export function forThisAccount<Args extends unknown[], Result>(action: ((...args: Args) => Result) | undefined): (...args: Args) => Result | undefined {
  const account = currentAccountKey();
  return (...args) => (currentAccountKey() === account ? action?.(...args) : undefined);
}
