/** What Telegraph says about a conversation: its safety mode, what its members share, the recap of a finished plan and where a saved memory came from (routes/telegraphCoordination.ts, telegraphSharedContext.ts, telegraphMemory.ts). */
export const conversation = {
  // Why the safety bar shows what it shows (services/telegraph/safetyMode.ts)
  headsUpExpired: "A heads-up was raised more than {min} minutes ago and nothing has been raised since, so the conversation is back to normal.",
  headsUpOpen: "Somebody in this conversation raised a heads-up that has not been cleared.",
  helpOpen: "Somebody in this conversation asked for help and no ALL CLEAR has been posted. This mode does not expire with time; it is cleared by a person saying so.",
  allClear: "The last safety signal in this conversation was an ALL CLEAR.",
  noSignal: "No safety signal has been raised in this conversation.",
  // What the members share: "3 shared plans · 1 past trip" (services/telegraph/sharedContext.ts)
  sharedPlans: { one: "{count} shared plan", other: "{count} shared plans" },
  pastTrips: { one: "{count} past trip", other: "{count} past trips" },
  pastItems: { one: "{count} past item", other: "{count} past items" },
  savedByBoth: "Saved by both — {what}",
  saved_post: "post",
  saved_event: "event",
  saved_trip: "trip",
  saved_memory: "memory",
  saved_highlight: "highlight",
  saved_place: "place",
  saved_profile: "profile",
  saved_hashtag: "hashtag",
  saved_gem: "gem",
  you: "You",
  // Names for a plan or a ride that has none
  plan: "Plan",
  sharedRide: "Shared ride",
  // The recap of a finished plan: "4 places · 6 people", and what can be picked from it (memoryNotes.ts, recapCuration.ts)
  places: { one: "{count} place", other: "{count} places" },
  people: { one: "{count} person", other: "{count} people" },
  photos: { one: "{count} photo", other: "{count} photos" },
  videos: { one: "{count} video", other: "{count} videos" },
  photo: "Photo",
  video: "Video",
  album: "Photo / video album",
  sharedPlace: "Shared place",
  // Where a saved memory came from (services/telegraph/memorySource.ts)
  savedMedia: "Saved media from Telegraph",
  savedMessage: "Saved message from Telegraph",
  savedItem: "Saved item from Telegraph",
} as const;
