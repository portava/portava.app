/**
 * A stored code as words: "local_secret" is "Local secret", "restaurant" is "Restaurant".
 * Words that already are words ("Live music") stay as they are.
 */
export const codeWords = (code: string | null | undefined): string => {
  const words = (code ?? '').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
