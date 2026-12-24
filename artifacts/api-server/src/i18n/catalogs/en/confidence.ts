/** How sure a piece of information is, by source class, and the note under it (lib/liveIntelligence.ts). */
export const confidence = {
  verified_live: "Verified live",
  community_reported: "Community-reported",
  historical: "Historical",
  ai_inference: "AI inference",
  cantVerify: "Live status can't be verified right now — showing the last known information instead.",
  listingUnmatched: "A Foursquare listing fetched just now; not matched to a Portava place, so it is not verified live.",
  listingMatched: "Matched to a live Foursquare record (same name, within 150 m of this place).",
  ticketListing: "A Ticketmaster listing fetched just now; not a Portava event, so it is not verified live.",
  // Columns of a comparison the server puts together itself
  columnCategory: "Category",
  columnCity: "City",
  columnRating: "Rating",
} as const;
