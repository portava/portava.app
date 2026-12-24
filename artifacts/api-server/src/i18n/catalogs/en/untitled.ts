/** What stands where something has no title of its own: in a saved collection (routes/collections.ts), on the Wall (services/wall), and as the title of a memory made from a layover (services/memory/layoverMemory.ts). A title that somebody typed is never looked up here. */
export const untitled = {
  post: "Post",
  trip: "Trip",
  event: "Event",
  memory: "Memory",
  highlight: "Highlight",
  place: "Place",
  traveler: "Traveler",
  // The collection everybody has from the start
  savedCollection: "Saved",
  layover: "Layover",
  layoverIn: "Layover in {city}",
  layoverAt: "Layover at {airport}",
} as const;
