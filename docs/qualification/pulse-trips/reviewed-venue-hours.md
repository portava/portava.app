# Reviewed hours in Trips/Plan

December 16 · `ed9fe8736` · [Local tests and reproduction](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/reviewed-hours-and-schema/README.md)

The existing admin endpoint `POST /admin/discovery/place/:id/visit-review` accepts the following optional field **alongside** the visit terms. This synthetic example covers one Tokyo night. It describes opening times, independent of any offer to book.

```json
{
  "opening_hours": {
    "zone": "Asia/Tokyo",
    "from": "2026-12-16T18:00:00+09:00",
    "until": "2026-12-17T06:00:00+09:00",
    "windows": [
      { "opensAt": "2026-12-16T20:00:00+09:00", "closesAt": "2026-12-17T01:00:00+09:00" }
    ]
  }
}
```

Use a dated start and exclusive end with explicit offsets matching the venue zone. The [validator](../../../artifacts/api-server/src/domain/trips/services/ReviewedVenueHours.ts) checks up to 64 windows inside the reviewed period. A repeated local hour needs its actual offset. Missing wall times fail validation. Only places accept this field. A confirmed empty list means closed within the period. Outside the period, a missing schedule, a stale review or incomplete coverage leaves hours unknown. The existing open-air exception still applies.

[Migration 4335](../../../artifacts/api-server/src/migrations/4335_trip_reviewed_hours.sql) reuses the existing review terms and 4319's canonical, current, visible place. The service reads up to 128 place IDs at once. A missing new view can use the existing access reader for authorized needs. That reader cannot supply hours. Neither a neighboring venue nor a booking slot establishes opening hours. Queue time and minimum stay must fit. Acceptance rereads the opportunity and uses the trip zone for the tentative activity day. Closure or lost access between display and acceptance produced a conflict with no write.

The local PostgreSQL exercise checked service-only reads, view removal, the original view definition and reapplication. The [rollback](../../../db/rollback/2026-12-16-4335-trip-reviewed-hours-rollback.sql) removes the new view and retains reviewed terms. On the intended target verify 4319, the 4335 checksum, view definitions, grants and schema refresh before testing real reviews. Rehearse withdrawal and rollback with writers coordinated. No deployed reviews were collected.

The v2 comparison covered eight retrieval inputs and 34 menus on Pulse and Trips/Plan. All matched. Opening-hour decisions and trip-local date assignment were checked separately in the application. The comparison did not qualify a live data feed or change what ranking is served.
