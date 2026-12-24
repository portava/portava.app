/** A recorded memory in one sentence (compass/MemoryCompassTools.ts). The assistant is given the English one; a person sees it only when the assistant cannot answer. */
export const memoryClaim = {
  placeAndDate: "Recorded: \"{title}\" — {place}, on {date}.",
  placeOnly: "Recorded: \"{title}\" — {place}. No date is recorded.",
  dateOnly: "Recorded: \"{title}\" — on {date}. No place is recorded.",
  dateHiddenPlace: "Recorded: \"{title}\" — on {date}. Its place is not shared with this user.",
  hiddenPlace: "Recorded: \"{title}\". No date is recorded. Its place is not shared with this user.",
  neither: "Recorded: \"{title}\". Neither a place nor a date is recorded.",
  untitled: "an unnamed Memory",
} as const;
