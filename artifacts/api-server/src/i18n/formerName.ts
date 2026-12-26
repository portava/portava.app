/** The names the app had before it was called Rumazi. Rows written then still hold them; nothing new is written with them. */
const FORMER = /\b(?:Portava|PORTAVA|Travel Buddy|TRAVEL BUDDY)\b(?!\.\w)/g;

/** One of our own texts, as a row from before the new name holds it, with the name of today. Never for what a person wrote. */
export const withTodaysName = (ours: string): string => ours.replace(FORMER, (name) => (name === name.toUpperCase() ? "RUMAZI" : "Rumazi"));

/** `pattern` is the source of a regular expression; where it says today's name, it also takes a former one. */
export const orFormerName = (pattern: string): string => pattern
  .replace(/\bRumazi\b/g, "(?:Rumazi|Portava|Travel Buddy)").replace(/\bRUMAZI\b/g, "(?:RUMAZI|PORTAVA|TRAVEL BUDDY)");
