/**
 * Location routes
 *
 * GET  /api/me/location-state              — current saved location state
 * POST /api/me/location-state              — upsert from client GPS or manual city
 * POST /api/location/reverse-geocode       — server-side reverse geocode
 * GET  /api/me/passport-stamps/gps         — GPS-earned stamps list
 * POST /api/me/passport-stamps/gps         — create/upsert GPS stamp
 */
import { Router } from "express"; import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser, sendError } from "../lib/http";
import { affectedRows } from "../lib/affectedRows.js";
import { getServiceClient } from "../lib/supabase.js";
import { readCircleLocations } from "../lib/circleLocationsRead.js";
import { nameVisibilitySet } from "../lib/publicIdentity.js";
import { isKillSwitchEngaged, killSwitchStateUnknown, KILL_SWITCH_UNKNOWN_MESSAGE } from '../lib/featureFlags.js';
import { coarsenPosition, effectiveDiscoveryVisibility } from "../lib/mapTravelers.js";
import { coarsePointFor } from "../lib/proximityBuckets.js";
import {
  activeBinding,
  bindPreciseShare,
  clearPreciseShare,
  precisionForDevice,
  presentedDeviceId,
  verifyDeviceForUser,
} from "../lib/preciseLocationDevice.js";
import { fetchBlockedSet } from "../lib/blocks.js";
import { reverseGeocode } from "../services/geocodingService";
import { checkAndRecordSnapshot, getUserTrustLevel, checkIpCityMismatch } from "../services/location/LocationSafetyService";
import { linkOutcomeSignal } from "../compass/CompassOutcomeEngine.js";
import { invalidateCompassHomeCache } from "./compassHome.js";
import { createStamp } from "../services/passport/PassportStampService.js";
import { recordContributionIfEnabled } from "../services/passport/PassportContributionService.js";
import { createSuggestedMemory } from "../services/passport/PassportMemoryService.js";

const router = Router();

// ── Helpers ──────────────────────────────────────────────────────────────────

function isValidLat(v: unknown): v is number {
  return typeof v === "number" && isFinite(v) && v >= -90 && v <= 90;
}
function isValidLng(v: unknown): v is number {
  return typeof v === "number" && isFinite(v) && v >= -180 && v <= 180;
}
/** A client-stated observation instant: ISO, not in the future beyond clock skew, else null (server time applies). */
const OBSERVED_AT_FUTURE_SKEW_MS = 5 * 60 * 1000;
export function observedAtOf(v: unknown, nowIso: string): string | null {
  if (typeof v !== "string") return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  const now = Date.parse(nowIso);
  if (ms > now + OBSERVED_AT_FUTURE_SKEW_MS) return null;
  return new Date(ms).toISOString();
}

function sanitizeText(v: unknown, maxLen = 128): string | null {
  if (typeof v !== "string") return null;
  return v.trim().slice(0, maxLen) || null;
}

// ── GET /api/me/location-state ───────────────────────────────────────────────
router.get("/me/location-state", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const { data, error } = await sc
    .from("user_location_state")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    req.log.error({ err: error }, "location-state: read failed");
    sendError(res, "db_error", error.message);
    return;
  }

  if (!data) {
    res.status(200).json({ ok: true, locationState: null });
    return;
  }

  // §17.8 / §30A.7 (T235, T400): the ACTIVE PRECISE position is served only to
  // the device that published it. A newly authenticated device presents a
  // different device id (or none at all), so `precisionForDevice` answers
  // `approximate` and this handler returns a grid-snapped point instead of the
  // fix — the share does not transfer, and it does not transfer SILENTLY
  // either: `coordsPrecision` and `coordsPrecisionReason` say so on the wire.
  //
  // The device id is resolved against `devices` with the SERVICE client on
  // purpose. Under RLS a user-scoped read of someone's own device rows can come
  // back EMPTY rather than errored, and "empty" would read as "not your device"
  // for a reason that has nothing to do with the device.
  const deviceSc = getServiceClient();
  const deviceId = presentedDeviceId(req.headers as unknown as Record<string, unknown>);
  const deviceState = deviceSc
    ? await verifyDeviceForUser(deviceSc, user.id, deviceId)
    : "unreadable";
  const decision = precisionForDevice({
    binding: activeBinding(user.id, Date.now()),
    presentedDeviceId: deviceId,
    deviceState,
  });

  let coords: { lat: number; lng: number; accuracyMeters: number | null } | null = null;
  let coarseCellKm: number | null = null;
  if (data.lat != null && data.lng != null) {
    if (decision.precision === "precise") {
      coords = {
        lat: Number(data.lat),
        lng: Number(data.lng),
        accuracyMeters: data.accuracy_meters != null ? Number(data.accuracy_meters) : null,
      };
    } else {
      // The neighbourhood rung, not the person's discovery visibility: this is
      // their OWN state, so the question is precision, not audience.
      const point = coarsePointFor(user.id, Number(data.lat), Number(data.lng), "neighborhood");
      // accuracyMeters is deliberately dropped: it describes the accuracy of a
      // coordinate that is not being returned, and beside a coarse point it
      // reads as a claim of precision the point does not carry.
      coords = point ? { lat: point.lat, lng: point.lng, accuracyMeters: null } : null;
      coarseCellKm = point ? point.cellKm : null;
    }
  }

  res.status(200).json({
    ok: true,
    locationState: {
      permissionStatus: data.permission_status ?? null,
      source: data.source ?? null,
      coords,
      coordsPrecision: coords ? decision.precision : null,
      coordsPrecisionReason: coords ? decision.reason : null,
      coordsCellKm: coarseCellKm,
      place: {
        city: data.city ?? null,
        district: data.district ?? null,
        country: data.country ?? null,
        countryCode: data.country_code ?? null,
        formatted: data.formatted_location ?? null,
      },
      lastKnownAt: data.last_known_at ?? null,
      manualCity: data.manual_city ?? null,
      manualCountry: data.manual_country ?? null,
      manualSelectedAt: data.manual_selected_at ?? null,
      updatedAt: data.updated_at ?? null,
    },
  });
});

// ── POST /api/me/location-state ──────────────────────────────────────────────
router.post("/me/location-state", async (req, res) => {
  const arrivedMs = Date.now(); const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  // Emergency stop: disable_location_sharing — fail-CLOSED on DB error
  const flagSc = getServiceClient();
  // An ABSENT service client is the same unknown as an unreadable
  // feature_flags, and until this line it was not treated as one: the stop
  // was skipped and the write went through with a 2xx. degraded_unavailable
  // rather than feature_disabled, because nobody engaged a stop.
  if (killSwitchStateUnknown(flagSc)) {
    sendError(res, 'degraded_unavailable', KILL_SWITCH_UNKNOWN_MESSAGE);
    return;
  }
  if (await isKillSwitchEngaged(flagSc!, 'disable_location_sharing')) {
    sendError(res, 'feature_disabled', 'Location sharing is temporarily disabled');
    return;
  }

  const body = req.body ?? {};
  const source = sanitizeText(body.source, 32);
  const permissionStatus = sanitizeText(body.permissionStatus, 32);
  const manualCity = hasBodyKey(body, "manualCity") ? sanitizeText(body.manualCity) : undefined; // presence-based: sanitizeText never answers undefined, so a save WITHOUT this key wrote null and every GPS save erased the traveller's manual city
  const manualCountry = hasBodyKey(body, "manualCountry") ? sanitizeText(body.manualCountry) : undefined;

  // Coords — only accept if both lat+lng are valid
  let lat: number | null = null;
  let lng: number | null = null;
  let accuracyMeters: number | null = null; const clearCoords = hasBodyKey(body, "coords") && body.coords === null; // GPS denied: the client sends coords: null, and the stored fix used to survive it
  if (body.coords) {
    const rawLat = Number(body.coords.lat);
    const rawLng = Number(body.coords.lng);
    if (isValidLat(rawLat) && isValidLng(rawLng)) {
      lat = rawLat;
      lng = rawLng;
      const rawAcc = Number(body.coords.accuracyMeters);
      if (isFinite(rawAcc) && rawAcc >= 0) accuracyMeters = rawAcc;
    }
  }

  // Place
  const placeGiven = hasBodyKey(body, "place"); const place = placeGiven && body.place && typeof body.place === "object" ? body.place : {}; // a save that carries no place leaves the stored one alone (it used to blank it); place: null clears it
  const city = placeGiven ? sanitizeText(place.city) : undefined;
  const district = placeGiven ? sanitizeText(place.district) : undefined;
  const country = placeGiven ? sanitizeText(place.country) : undefined;
  const countryCode = placeGiven ? sanitizeText(place.countryCode, 8) : undefined;
  const formatted = placeGiven ? sanitizeText(place.formatted, 256) : undefined;

  // One clock read for what is stored (arrivedMs above only says when the request reached the server). `now` stamps the location row and `nowMs`
  // opens the precise-share binding's TTL; taking them from two separate reads
  // let the two straddle a tick, so a binding could be stamped a millisecond
  // before or after the row it binds — and the binding's expiry is judged
  // against that stamp. `check:splitClockGuard` exists for exactly this and
  // caught it here; see pushRetryQueue.ts for the pattern.
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const patch: Record<string, unknown> = {
    user_id: user.id,
    updated_at: now,
  };

  if (permissionStatus) patch.permission_status = permissionStatus; if (clearCoords) { patch.lat = null; patch.lng = null; patch.accuracy_meters = null; }
  if (source) patch.source = source;
  // Trips spec §18.3 — presence is "the newest valid observation with
  // expiry/confidence; never simple last-write-wins across stale devices"
  // (census-trips TR351). A client that says WHEN it observed the fix
  // (`coords.observedAt`) gets that instant as `last_known_at`, and a fix
  // older than the one already stored is NOT written over it: a phone that
  // was offline for an hour and replays its last fix on reconnect must not
  // move the traveller back in time. The rest of the patch (permission, a
  // picked city) still applies, not its place. A client that sends no observedAt is
  // the legacy shape: the server's receipt time, exactly as before.
  let staleObservation: { observedAt: string; storedLastKnownAt: string } | null = null; let observedFix: string | null = null;
  if (lat != null) {
    const observedAt = observedFix = observedAtOf(body.coords?.observedAt, now);
    if (observedAt !== null) {
      const { data: current, error: currentErr } = await sc
        .from("user_location_state")
        .select("last_known_at")
        .eq("user_id", user.id)
        .maybeSingle();
      if (currentErr) {
        req.log.error({ err: currentErr }, "location-state: current observation unreadable — refusing the write rather than overwriting blind");
        sendError(res, "db_error", currentErr.message);
        return;
      }
      const stored = typeof current?.last_known_at === "string" ? Date.parse(current.last_known_at) : NaN;
      if (Number.isFinite(stored) && Date.parse(observedAt) < stored) {
        staleObservation = { observedAt, storedLastKnownAt: current!.last_known_at as string };
      }
    }
    if (!staleObservation) {
      patch.lat = lat; patch.lng = lng; patch.accuracy_meters = accuracyMeters; patch.last_known_at = observedAt ?? now;
    }
  }
  if (city !== undefined) patch.city = city;
  if (district !== undefined) patch.district = district;
  if (country !== undefined) patch.country = country;
  if (countryCode !== undefined) patch.country_code = countryCode;
  if (formatted !== undefined) patch.formatted_location = formatted;
  if (manualCity !== undefined) {
    patch.manual_city = manualCity;
    patch.manual_country = manualCountry ?? null;
    if (manualCity) patch.manual_selected_at = new Date(arrivedMs).toISOString(); // when it was picked, not when it is stored: compared with askedAt below
  } else if (lat != null && !staleObservation && source?.startsWith("gps")) { patch.manual_city = null; patch.manual_country = null; } // a written GPS fix replaces a manual city as the client's own state does, even from a client that does not say so: the published web bundle and the installed iPhone build send no manualCity key on a GPS save, and a surviving manual_city is restored first on every relaunch

  // The phone asked for this position before a city was picked on another phone, and the position came later: the city
  // stands. The phone says how long ago it asked, and not when, because its clock can be wrong. The measurement cannot
  // tell: a phone that asks after the pick can be given an older one. An app that does not say it replaces the city.
  const askedAgoMs = lat != null && patch.manual_city === null ? body.coords?.askedAgoMs : null;
  const askedAt = typeof askedAgoMs === "number" && askedAgoMs >= 0 && askedAgoMs <= arrivedMs ? new Date(arrivedMs - askedAgoMs).toISOString() : null;
  // When this position was asked for, or reached the server: location that was switched off after that stays off
  // (stillShared), however long this request has waited since. In the same way a switch-off counts from when the person
  // decided it, or from its arrival, and not from when it is stored: they may have switched it on again before that.
  const told = (agoMs: unknown): agoMs is number => typeof agoMs === "number" && agoMs >= 0 && agoMs <= arrivedMs; const since = (agoMs: unknown) => new Date(arrivedMs - (told(agoMs) ? agoMs : 0)).toISOString();
  const fixAt = lat == null ? null : since(body.coords?.askedAgoMs);
  const offAt = clearCoords ? since(body.switchedOffAgoMs) : null; // whatever the permission is by now: a withdrawal can be sent after it is back
  // It stands beside the position, so that a switch-off or a city that is stored only after it is seen to be the older one. The arrival is not it: a position can be on its way since before the switch-off. Without a time any switch-off counts.
  if (patch.lat != null) patch.position_asked_at = told(body.coords?.askedAgoMs) ? fixAt : null;
  const decidedAt = offAt ?? (lat == null && manualCity ? since(null) : null);
  let saved = await saveLocationPatch(sc, observedFix, staleObservation !== null, askedAt, fixAt, offAt, decidedAt, true);
  // A database without these times (4501) refuses the first statement, so nothing is stored yet.
  if (saved.error?.code === "42703" || saved.error?.code === "PGRST204") {
    delete patch.position_asked_at;
    saved = await saveLocationPatch(sc, observedFix, staleObservation !== null, askedAt, fixAt, null, null, false);
  }
  const { error, overtakenBy, cityKept, withdrawn, outdated, cityStored } = saved;
  if (overtakenBy) staleObservation = { observedAt: observedFix!, storedLastKnownAt: overtakenBy };

  if (error) {
    req.log.error({ err: error }, "location-state: upsert failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // IP–city mismatch: run asynchronously when a city is present — non-blocking. Of a request whose position or switch-off
  // was refused only a picked city can have been stored
  if (city && (cityStored || !(withdrawn || outdated))) {
    const requestIp = req.ip ?? (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim();
    checkIpCityMismatch(sc, user.id, city, requestIp).catch((err) => {
      req.log.warn({ err }, "location-state: IP mismatch check failed (non-fatal)");
    });
  }

  if (withdrawn) {
    if (manualCity !== undefined) invalidateCompassHomeCache(user.id);
    res.status(200).json({ ok: true, observation: "withdrawn_ignored", reasonCode: "LOCATION_WITHDRAWN", detail: "location was switched off after this position was asked for, so it was not stored" });
    return;
  }

  if (outdated) { // the row still holds the position, so its device stays bound
    if (manualCity !== undefined) invalidateCompassHomeCache(user.id);
    res.status(200).json({ ok: true, observation: "outdated_ignored", reasonCode: "LOCATION_ASKED_SINCE", detail: "a position was asked for after this was decided, so that position stays" });
    return;
  }

  // §17.8 / §30A.7 (T235, T400): the binding always names the device that
  // published the fix the row now holds — or nothing at all.
  //
  //   a fix written by a VERIFIED device binds precision to that device;
  //   a fix written by anything else CLEARS the binding.
  //
  // The second half is not tidiness. Without it, phone A binds, phone B then
  // overwrites the row with its own position, and A would keep being served
  // precise coordinates that are now B's. Clearing makes the stored fix coarse
  // for everyone until the device that published it asks for it by name.
  //
  // A stale observation was not written, so it does not re-bind: the row still
  // holds the other device's fix and the other device is still the one that
  // published it.
  let preciseDeviceBound = false;
  let preciseDeviceReason = "no_fix"; if (clearCoords) clearPreciseShare(user.id); // the row now holds no fix, so no device stays bound to one
  if (!staleObservation && lat != null) {
    const bindingDeviceId = presentedDeviceId(req.headers as unknown as Record<string, unknown>);
    const bindingState = flagSc
      ? await verifyDeviceForUser(flagSc, user.id, bindingDeviceId)
      : "unreadable";
    if (bindingState === "registered" && bindingDeviceId) {
      bindPreciseShare(user.id, bindingDeviceId, nowMs);
      preciseDeviceBound = true;
      preciseDeviceReason = "bound_device";
    } else {
      clearPreciseShare(user.id);
      preciseDeviceReason = bindingDeviceId
        ? (bindingState === "unreadable" ? "device_registry_unreadable" : "device_not_registered")
        : "no_device_presented";
    }
  }

  // Compass Home reads currentCity from user_location_state — a city change
  // (onboarding, manual pick, or GPS move) must be visible on the very next
  // Home open, not up to the cache TTL later.
  if (city !== undefined || manualCity !== undefined || country !== undefined) {
    invalidateCompassHomeCache(user.id);
  }

  // Anti-fake GPS: run safety checks asynchronously for GPS fixes — non-blocking
  // A stale observation was not written, so it is not snapshotted either: the
  // anti-fake check reads what the row holds, and the row still holds the newer fix.
  if (!staleObservation && source === "gps" && lat != null && lng != null) {
    checkAndRecordSnapshot(sc, user.id, lat, lng).catch((err) => {
      req.log.warn({ err }, "location-state: safety check failed (non-fatal)");
    });
  }

  if (staleObservation) {
    // 200, not an error: the request was understood and the rest of it was
    // applied. The observation itself was older than the one held, so it was
    // not written, and the client is told with Appendix B's reason.
    res.status(200).json({
      ok: true,
      observation: "stale_ignored",
      reasonCode: "TRIP_PRESENCE_STALE",
      observedAt: staleObservation.observedAt,
      storedLastKnownAt: staleObservation.storedLastKnownAt,
      detail: "an observation older than the stored one is not written over it (§18.3: newest valid observation, never last-write-wins across stale devices)",
    });
    return;
  }
  res.status(200).json({
    ok: true,
    observation: lat != null ? "written" : "no_fix",
    ...(cityKept ? { manualCityKept: true } : {}),
    preciseShare: { deviceBound: preciseDeviceBound, reason: preciseDeviceReason },
  });

  /**
   * Trips §18.3, at the write. The handler's comparison is a separate read, so two
   * fixes sent together could both pass it and the older one land last. A fix that
   * says when it was observed is therefore written only over a row that holds no
   * newer one; when it loses, the rest of the request is still applied.
   *
   * The place goes with the fix it was named from (it is what a Safe Return
   * contact sees), unless the request also carries a city the traveller picked.
   */
  async function saveLocationPatch(
    sc: SupabaseClient, observedAt: string | null, alreadyStale: boolean, askedAt: string | null, fixAt: string | null, offAt: string | null, decidedAt: string | null, offTimeKept: boolean,
  ): Promise<{ error: { message: string; code?: string } | null; overtakenBy?: string; cityKept?: boolean; withdrawn?: boolean; outdated?: boolean; cityStored?: boolean }> {
    // Without the time of the switch-off, that of the last save has to do: it is never earlier.
    const stillShared = offTimeKept ? `location_off_at.is.null,location_off_at.lt.${fixAt}` : `lat.not.is.null,permission_status.is.null,and(permission_status.neq.denied,permission_status.neq.unavailable),updated_at.lt.${fixAt}`;
    const withoutFix = async () => {
      const rest = { ...patch };
      for (const c of FIX_COLUMNS) {
        if (patch.manual_city && !(POSITION_COLUMNS as readonly string[]).includes(c)) continue;
        delete rest[c];
      }
      if (!patch.manual_city) { delete rest.manual_city; delete rest.manual_country; }
      if (fixAt === null) return { error: (await sc.from("user_location_state").upsert(rest, { onConflict: "user_id" })).error };
      const { data, error } = await sc.from("user_location_state").update(rest).eq("user_id", patch.user_id as string).or(stillShared).select("user_id");
      return error || (Array.isArray(data) && data.length > 0) ? { error } : switchedOff();
    };
    // Of a request whose position or switch-off is outdated only a city that the traveller picked still counts.
    const picked = { ...patch };
    for (const c of [...POSITION_COLUMNS, "permission_status"]) delete picked[c];
    // Location was switched off since.
    const switchedOff = async () => {
      if (!patch.manual_city) return { error: null, withdrawn: true };
      return { error: (await sc.from("user_location_state").update(picked).eq("user_id", patch.user_id as string)).error, withdrawn: true, cityStored: true };
    };
    if (alreadyStale) return withoutFix();
    if (fixAt === null) {
      const row = offAt ? { ...patch, location_off_at: offAt } : patch;
      if (decidedAt === null) return { error: (await sc.from("user_location_state").upsert(row, { onConflict: "user_id" })).error };
      // Over a position that was asked for before it, or at a time that nobody knows. Else insert, and once more: the insert loses only to a row that now exists.
      for (const step of ["update", "insert", "update"] as const) {
        const { data, error } = step === "insert"
          ? await sc.from("user_location_state").upsert(row, { onConflict: "user_id", ignoreDuplicates: true }).select("user_id")
          : await sc.from("user_location_state").update(row).eq("user_id", patch.user_id as string).or(`position_asked_at.is.null,position_asked_at.lte.${decidedAt}`).select("user_id");
        if (error) return { error };
        if (Array.isArray(data) && data.length > 0) return { error: null };
      }
      // The later position stays. One from before the switch-off is refused all the same.
      if (!offAt) return { error: null, outdated: true };
      const { error } = await sc.from("user_location_state").update({ location_off_at: offAt }).eq("user_id", patch.user_id as string);
      if (error || manualCity === undefined) return { error, outdated: true };
      // The city was decided apart from the switch-off, so it gets the rule of one that is sent alone: a pick counts from its arrival, and a cleared one always.
      const cityRow = manualCity
        ? sc.from("user_location_state").update(picked).eq("user_id", patch.user_id as string).or(`position_asked_at.is.null,position_asked_at.lte.${since(null)}`)
        : sc.from("user_location_state").update({ manual_city: null, manual_country: null, updated_at: now }).eq("user_id", patch.user_id as string);
      const { data: written, error: cityErr } = await cityRow.select("user_id");
      return { error: cityErr, outdated: true, cityStored: !!manualCity && !!written?.length };
    }

    const besideCity = { ...patch };
    for (const c of ["manual_city", "manual_country", "source", ...PLACE_COLUMNS]) delete besideCity[c];
    const update = (besideAPick: boolean) => {
      // Two updates instead of one with its columns handed in, so that check:write-path-columns can read them.
      let row = (besideAPick ? sc.from("user_location_state").update(besideCity) : sc.from("user_location_state").update(patch)).eq("user_id", patch.user_id as string);
      if (observedAt !== null) row = row.or(`last_known_at.is.null,last_known_at.lte.${observedAt}`);
      row = row.or(stillShared);
      if (askedAt) row = besideAPick ? row.or("manual_city.not.is.null") : row.or(`manual_city.is.null,manual_selected_at.is.null,manual_selected_at.lte.${askedAt}`);
      return row.select("user_id");
    };
    // Update, else beside a city that was picked since, else insert, and all once more: the insert loses only to a row that now exists.
    for (const step of ["update", "beside", "insert", "update", "beside"] as const) {
      if (step === "beside" && !askedAt) continue;
      const { data, error } = step === "insert"
        ? await sc.from("user_location_state").upsert(patch, { onConflict: "user_id", ignoreDuplicates: true }).select("user_id")
        : step === "beside" ? await update(true)
          : await update(false);
      if (error) return { error };
      if (Array.isArray(data) && data.length > 0) return { error: null, cityKept: step === "beside" };
    }
    const { data: held, error: heldErr } = await sc.from("user_location_state").select("*").eq("user_id", patch.user_id as string).maybeSingle();
    const offSince = !held ? null : offTimeKept ? held.location_off_at : held.lat === null && ["denied", "unavailable"].includes(held.permission_status) ? held.updated_at : null;
    if (!heldErr && offSince && Date.parse(offSince) >= Date.parse(fixAt)) return switchedOff();
    if (heldErr || typeof held?.last_known_at !== "string") return { error: heldErr ?? { message: "the location row could not be read back" } };
    return { ...(await withoutFix()), overtakenBy: held.last_known_at };
  }
});

// ── POST /api/location/reverse-geocode ───────────────────────────────────────
router.post("/location/reverse-geocode", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;

  const body = req.body ?? {};
  const lat = Number(body.lat);
  const lng = Number(body.lng);

  if (!isValidLat(lat) || !isValidLng(lng)) {
    sendError(res, "invalid_payload", "lat must be -90..90 and lng must be -180..180");
    return;
  }

  try {
    const place = await reverseGeocode(lat, lng);
    res.status(200).json({ ok: true, place });
  } catch (e) {
    req.log.error({ err: e }, "reverse-geocode: failed");
    res.status(200).json({ ok: true, place: { city: null, district: null, country: null, countryCode: null, formatted: null } });
  }
});

// ── GET /api/me/passport-stamps/gps ─────────────────────────────────────────
router.get("/me/passport-stamps/gps", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const { data, error } = await sc
    .from("passport_stamps_gps")
    .select("id, stamp_type, city, district, country, country_code, source, unlocked_at, related_postcard_id, related_trip_id, metadata")
    .eq("user_id", user.id)
    .order("unlocked_at", { ascending: false });

  if (error) {
    req.log.error({ err: error }, "passport-stamps-gps: read failed");
    sendError(res, "db_error", error.message);
    return;
  }

  res.status(200).json({ ok: true, stamps: data ?? [] });
});

// ── POST /api/me/passport-stamps/gps ────────────────────────────────────────
router.post("/me/passport-stamps/gps", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: sc, user } = auth;

  const body = req.body ?? {};
  const VALID_TYPES = [
    "city_visit", "postcard_created", "hidden_gem_shared",
    "food_spot_shared", "trip_checkin", "highlight_shared",
  ];
  const stampType = sanitizeText(body.stampType, 64);
  if (!stampType || !VALID_TYPES.includes(stampType)) {
    sendError(res, "invalid_payload", `stampType must be one of: ${VALID_TYPES.join(", ")}`);
    return;
  }

  const city = sanitizeText(body.city);
  const district = sanitizeText(body.district);
  const country = sanitizeText(body.country);
  const countryCode = sanitizeText(body.countryCode, 8);
  const source = sanitizeText(body.source, 32) ?? "gps";
  const relatedPostcardId = typeof body.relatedPostcardId === "string" ? body.relatedPostcardId : null;
  const relatedTripId = typeof body.relatedTripId === "string" ? body.relatedTripId : null;

  let lat: number | null = null;
  let lng: number | null = null;
  if (body.lat != null && body.lng != null) {
    const rLat = Number(body.lat);
    const rLng = Number(body.lng);
    if (isValidLat(rLat) && isValidLng(rLng)) { lat = rLat; lng = rLng; }
  }

  // Phase 6: trust-level gating.
  // Consult location_trust_events via getUserTrustLevel to decide stamp trust.
  // A single high-confidence event → suspicious → pending_review.
  // Two+ medium events → review → pending_review.
  // No recent events → trusted → gps_verified.
  let trustLevel: "gps_verified" | "manual" | "pending_review" = "manual";

  if (source === "gps") {
    const userTrust = await getUserTrustLevel(sc, user.id);
    trustLevel = userTrust === "trusted" ? "gps_verified" : "pending_review";
  }

  // Merge trustLevel into metadata so it is durably persisted with the stamp.
  // The client can read trustLevel from metadata.trust_level to show a verified/
  // pending badge on the Passport without needing a schema migration.
  const stampMetadata = {
    ...(body.metadata && typeof body.metadata === "object" ? body.metadata : {}),
    trust_level: trustLevel,
    trust_checked_at: new Date().toISOString(),
  };

  // Upsert — unique on (user_id, stamp_type, country_code, city)
  const { data: stamp, error } = await sc
    .from("passport_stamps_gps")
    .upsert(
      {
        user_id: user.id,
        stamp_type: stampType,
        city,
        district,
        country,
        country_code: countryCode,
        lat,
        lng,
        source,
        related_postcard_id: relatedPostcardId,
        related_trip_id: relatedTripId,
        metadata: stampMetadata,
      },
      { onConflict: "user_id,stamp_type,country_code,city", ignoreDuplicates: false },
    )
    .select("id, stamp_type, city, country, country_code, unlocked_at, metadata")
    .single();

  if (error) {
    req.log.error({ err: error }, "passport-stamps-gps: upsert failed");
    sendError(res, "db_error", error.message);
    return;
  }

  // Phase 14 — a GPS-verified stamp tied to a recommended trip/postcard is a
  // "stayed" outcome; linkOutcomeSignal no-ops when nothing was recommended.
  if (trustLevel === "gps_verified") {
    void linkOutcomeSignal(
      getServiceClient(), user.id,
      relatedTripId ?? relatedPostcardId, "stayed", "route:gps_stamp",
    );
  }

  // Fire-and-forget: also award a city stamp in the new passport_stamps table
  // (gated by passport_stamps_enabled feature flag; city stamps always GPS-verified)
  if (stampType === "city_visit" && city && trustLevel === "gps_verified") {
    void (async () => {
      try {
        const sc = getServiceClient();
        if (!sc) return;
        const { data: flagRow } = await sc
          .from("feature_flags")
          .select("enabled")
          .eq("flag", "passport_stamps_enabled")
          .maybeSingle();
        if (!(flagRow as any)?.enabled) return;
        const result = await createStamp(sc, {
          userId: user.id,
          stampType: "city",
          country: country ?? null,
          city,
          verificationLevel: "gps",
          sourceType: "gps_pipeline",
        });
        if (result?.isNew) {
          // §20 ledger (TABLE 21): a GPS-verified city visit is a qualified
          // contribution. Carries the city + a category so `cityExpertise`
          // ("Knows Da Nang well") and `topExpertise` have something to derive
          // from — the existing writer defaulted metadata to {} and both were
          // permanently empty. Keyed on the stamp id so a repeat cannot
          // double-credit.
          void recordContributionIfEnabled(sc, {
            userId: user.id,
            eventType: "city_visit_verified",
            sourceType: "gps_pipeline",
            sourceId: result.id,
            verificationLevel: "gps",
            metadata: { city, country: country ?? null, category: "city_visit" },
          });
          const { data: memFlagRow } = await sc
            .from("feature_flags")
            .select("enabled")
            .eq("flag", "passport_memories_enabled")
            .maybeSingle();
          if ((memFlagRow as any)?.enabled) {
            await createSuggestedMemory(sc, {
              userId: user.id,
              title: `${city}${country ? `, ${country}` : ""}`,
              country: country ?? null,
              city,
              district: district ?? null,
              category: "city_visit",
              sourceType: "gps_pipeline",
              verificationLevel: "gps",
              suggestionReason: "You visited a new city",
            } as any);
          }
        }
      } catch {}
    })();
  }

  res.status(201).json({ ok: true, stamp: { ...stamp, trustLevel } });
});

// ── POST /api/location/exit-geofence ─────────────────────────────────────────
/**
 * Called by the mobile client when GPS confirms the user has exited a post's
 * geofence and the confirmation window has elapsed.
 *
 * Sets exited_geofence_at on the post and computes publish_eligible_at =
 * now + GEOFENCE_CONFIRMATION_WINDOW_MINUTES (default 8 minutes).
 * Moves the post to pending_delay status so the background worker picks it
 * up on its next tick.
 * Appends an exit_detected event to delayed_post_location_events.
 */
const GEOFENCE_CONFIRMATION_MINUTES =
  parseInt(process.env.GEOFENCE_CONFIRMATION_MINUTES ?? "8", 10) || 8;

router.post("/location/exit-geofence", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const { postId, lat, lng } = req.body ?? {};
  if (!postId || typeof postId !== "string") {
    sendError(res, "invalid_payload", "postId is required");
    return;
  }
  if (typeof lat !== "number" || typeof lng !== "number") {
    sendError(res, "invalid_payload", "lat and lng must be numbers");
    return;
  }

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured", "Service client not ready"); return; }

  // Load the post and verify ownership
  const { data: post, error: loadErr } = await sc
    .from("posts")
    .select("id, author_id, post_status, geofence_radius_meters")
    .eq("id", postId)
    .eq("status", "active")
    .maybeSingle();

  if (loadErr) { sendError(res, "db_error", loadErr.message); return; }
  if (!post) { sendError(res, "not_found", "Post not found"); return; }
  if ((post as any).author_id !== user.id) {
    sendError(res, "forbidden", "Not the author");
    return;
  }
  if ((post as any).post_status !== "pending_location_exit") {
    sendError(res, "invalid_payload", `Post is not pending_location_exit (current: ${(post as any).post_status})`);
    return;
  }

  const now = new Date();
  const eligibleAt = new Date(now.getTime() + GEOFENCE_CONFIRMATION_MINUTES * 60 * 1_000).toISOString();
  const exitedAt = now.toISOString();

  // `.select("id")` so a zero-row UPDATE is distinguishable from a real one.
  //
  // PostgREST answers both with 204, so `if (updateErr)` alone could not tell
  // "the post moved to pending_delay" from "nothing matched". The post is the
  // author's own delayed-publish state — it holds back a post made AT a
  // location until the author has left it — and a zero-row update leaves it
  // stuck in `pending_location_exit` forever while this endpoint reports a
  // `publishEligibleAt` the worker will never honour. The status was read and
  // asserted a few lines above, so zero rows here means a concurrent change:
  // real, rare, and not something to report as done.
  const { data: updated, error: updateErr } = await sc
    .from("posts")
    .update({
      exited_geofence_at: exitedAt,
      publish_eligible_at: eligibleAt,
      post_status: "pending_delay", // worker picks it up on next tick
    })
    .eq("id", postId)
    .eq("post_status", "pending_location_exit")
    .select("id");

  if (updateErr) {
    req.log.error({ err: updateErr, postId }, "exit-geofence: post update failed");
    sendError(res, "db_error", updateErr.message);
    return;
  }
  if (affectedRows(updated) === 0) {
    req.log.warn({ postId }, "exit-geofence: no post row matched — status changed concurrently, nothing was scheduled");
    sendError(res, "conflict", "This post is no longer awaiting a geofence exit");
    return;
  }

  // Append exit_detected event (non-fatal, but ISSUED).
  //
  // This was a bare `void sc.from(…).insert({…})`. PostgrestBuilder is a
  // THENABLE, not a promise — it calls `_fetch` inside `then()` — so that
  // statement built a request object and discarded it, and no exit_detected row
  // was ever written. The `.then(…)` below is what sends it. Failures are logged
  // and never fail the response: the geofence exit is already recorded on the
  // post itself, and this row is the trail, not the state.
  void sc
    .from("delayed_post_location_events")
    .insert({
      post_id: postId,
      user_id: user.id,
      event_type: "exit_detected",
      lat,
      lng,
      metadata: { confirmation_window_minutes: GEOFENCE_CONFIRMATION_MINUTES },
    })
    .then(
      (r: { error?: unknown } | null | undefined) => {
        if (r?.error) {
          req.log?.warn?.(
            { err: r.error, postId },
            "exit_detected event write failed (non-fatal)",
          );
        }
      },
      (err: unknown) => {
        req.log?.warn?.({ err, postId }, "exit_detected event write threw (non-fatal)");
      },
    );

  res.status(200).json({ ok: true, publishEligibleAt: eligibleAt });
});

// ── GET /api/me/circle-locations ─────────────────────────────────────────────
router.get("/me/circle-locations", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  // The whole privacy decision — kill switch, circle membership, location
  // preferences, per-user privacy settings, block filtering and coarsening —
  // lives in lib/circleLocationsRead.ts, because the map projection (§19) has
  // to make the SAME decision. Two implementations of "who may see whose
  // position" is the defect this extraction exists to prevent; this endpoint
  // and the gateway now share one.
  const result = await readCircleLocations(sc, user.id);
  if (!result.ok) {
    req.log.error({ stage: result.stage }, "circle-locations read failed");
    sendError(res, "db_error", result.message);
    return;
  }
  res.status(200).json({ ok: true, locations: result.locations });
});

export default router;

// ── POST /me/location-state: which keys the body actually carries ─────────────
// Declared at the tail so no cited line above moves. An ABSENT key leaves the
// stored column alone; a PRESENT one (null included) is written.
function hasBodyKey(body: unknown, key: string): boolean {
  return body !== null && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, key);
}

/** What an overtaken fix may not write: its coordinates, and the place that was named from them. */
const PLACE_COLUMNS = ["city", "district", "country", "country_code", "formatted_location"] as const; const POSITION_COLUMNS = ["lat", "lng", "accuracy_meters", "last_known_at", "position_asked_at"] as const; const FIX_COLUMNS = [...POSITION_COLUMNS, ...PLACE_COLUMNS] as const;
