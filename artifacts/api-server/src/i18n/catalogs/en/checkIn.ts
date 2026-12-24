/** Joining and checking in at events and meetups, and who is there (routes/events.ts, routes/geofence.ts, lib/circleResponseShaper.ts). */
export const checkIn = {
  waitlisted: "Event is full — you have been added to the waitlist",
  alreadyWaitlisted: "Already on waitlist",
  reported: "Report submitted",
  // Stands for an event whose name the person may not read any more
  closedEvent: "An event that is not open to you",
  // When the exact place is shown
  revealAfterAcceptance: "Exact meetup revealed after acceptance",
  revealByHost: "Exact location will be shared when the host reveals it",
  exactShared: "Exact location shared",
  // The answer to a check-in. The refusals (too early, too far) are in i18n/errors.
  checkedInLate: "You're checked in (late arrival recorded).",
  checkedIn: "You're checked in! 🎉",
  noGeofence: "No geofence configured",
  // Attendance, by status
  not_checked_in: "Not checked in",
  on_the_way: "On the way",
  nearby: "Nearby",
  arrived: "Arrived",
  late: "Arrived (late)",
  no_show: "No-show",
  left: "Left",
  unknown: "Unknown",
  // How fresh somebody's sign of life in a circle is
  notShared: "Not yet shared",
  seenLongAgo: "Last seen a while ago",
  justNow: "Just now",
  minutesAgo: { one: "{count}m ago", other: "{count}m ago" },
  hoursAgo: { one: "{count}h ago", other: "{count}h ago" },
  overADayAgo: "More than a day ago",
} as const;
