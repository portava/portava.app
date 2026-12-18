#!/bin/sh
# Rebuilds patches/*.patch from an edited copy in work/build/patched. Not needed to use them.
set -e
cd "$(dirname "$0")/.."
mk() { out="patches/$1"; shift; : > "$out"; for f in "$@"; do
  diff -u --label "a/$f" --label "b/$f" "../snapshot/$f" "build/patched/$f" >> "$out" || [ $? -eq 1 ]; done; }
A=artifacts/api-server/src; S=travel-buddy-standalone
mk 0001-telegraph-reply-size-not-text.patch $A/routes/telegraph.ts
mk 0002-push-ticket-without-device-token.patch $A/lib/push.ts
mk 0003-place-search-length-not-query.patch $A/routes/places.ts $A/lib/foursquarePlaces.ts $A/routes/discoverySearch.ts
mk 0004-map-geocode-log-outcome-only.patch $S/app/map/index.tsx
mk 0005-service-failure-known-texts-only.patch $S/src/lib/serviceErrorLog.ts $S/src/services/serviceFailure.ts
mk 0006-logger-redact-database-details.patch $A/lib/logger.ts
mk 0007-media-analytics-one-account-per-batch.patch $S/src/hooks/useMediaAnalytics.ts
mk 0008-mock-sms-without-destination.patch $A/services/phoneVerification/smsProvider.ts
mk 0009-geotag-cap-log-without-venue.patch $A/routes/posts.ts
