/**
 * PassportTravelInfoSection — "Before you go" block on the owner's passport.
 *
 * Accepts the already-loaded trips array, filters to upcoming/active trips,
 * and for each trip fetches entry requirements + country essentials in parallel.
 * Renders a ticket per trip showing the visa status, key essentials and, on the
 * stub, the "View trip" row that navigates to the full trip detail.
 *
 * Returns null when:
 *   - no upcoming/active trips
 *   - all API calls return null/empty (feature flag off or API unavailable)
 *
 * SAFETY: the `disclaimer` text from the API is ALWAYS rendered verbatim
 * alongside any emergency numbers — it is a non-negotiable safety notice.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ArrowUpRight, Car, Phone, Plug } from 'lucide-react-native';
import { router } from 'expo-router';
import type { TripRow } from '../../services/trips.ts';
import { fetchTripEntryRequirements } from '../../services/entryRequirements.ts';
import { getTripEssentials, type TripEssentialsItem, type CountryEssentials } from '../../services/countryEssentials.ts';
import { color } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketTear } from '../ui/Ticket.tsx';
import { fromISODate } from '../../lib/dateTime/formatters.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

// ── Inline StatusChip logic (mirrors TripEntrySection) ─────────────────────────

type StatusKey =
  | 'VISA-FREE'
  | 'VISA ON ARRIVAL'
  | 'EVISA'
  | 'VISA REQUIRED'
  | 'ADDITIONAL APPROVAL'
  | 'RESTRICTED'
  | 'UNKNOWN';

function normalizeStatus(raw: string): StatusKey {
  const up = raw.toUpperCase().trim();
  if (up === 'VISA_FREE' || up === 'VISA-FREE' || up === 'VISA FREE') return 'VISA-FREE';
  if (up === 'VISA_ON_ARRIVAL' || up === 'VISA ON ARRIVAL') return 'VISA ON ARRIVAL';
  if (up === 'EVISA' || up === 'E_VISA' || up === 'E-VISA') return 'EVISA';
  if (up === 'VISA_REQUIRED' || up === 'VISA REQUIRED') return 'VISA REQUIRED';
  if (up === 'SPECIAL_AUTHORIZATION' || up === 'ADDITIONAL_APPROVAL' || up === 'ADDITIONAL APPROVAL') return 'ADDITIONAL APPROVAL'; // the server's enum (entryRequirements.ts corridor schema) says special_authorization — it used to fall through to a grey UNKNOWN
  if (up === 'ENTRY_RESTRICTED' || up === 'RESTRICTED') return 'RESTRICTED'; // entry_restricted: a traveller barred from entry was shown UNKNOWN
  return 'UNKNOWN';
}

function chipColors(status: StatusKey): { bg: string; text: string } {
  switch (status) {
    case 'VISA-FREE':
      return { bg: color.success, text: brand.paper };
    case 'VISA ON ARRIVAL':
    case 'EVISA':
      return { bg: '#F2B84B', text: brand.ink };
    case 'VISA REQUIRED':
    case 'ADDITIONAL APPROVAL':
      return { bg: brand.orange, text: brand.ink };
    case 'RESTRICTED':
      return { bg: '#B3261E', text: brand.paper };
    default:
      return { bg: brand.paper, text: brand.ink };
  }
}

function StatusChip({ rawStatus }: { rawStatus: string }) {
  const status = normalizeStatus(rawStatus);
  const { bg, text } = chipColors(status);
  return (
    <View style={[s.chip, { backgroundColor: bg }]}>
      <Text style={[s.chipLabel, { color: text }]}>{status}</Text>
    </View>
  );
}

// ── Trip data shape ────────────────────────────────────────────────────────────

interface TripInfo {
  trip: TripRow;
  entry: Awaited<ReturnType<typeof fetchTripEntryRequirements>>;
  essentials: TripEssentialsItem[] | null;
}

// ── Filter helper ──────────────────────────────────────────────────────────────

function isUpcomingOrActive(trip: TripRow): boolean {
  if (!['planning', 'active'].includes(trip.status)) return false;
  if (!trip.startDate) return true; // undated planning trip — include
  const start = fromISODate(trip.startDate.slice(0, 10)) ?? new Date(trip.startDate);
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000); // yesterday
  return start >= cutoff;
}

/** `driveSide` is the side of the ROAD. "Left-hand drive" would name the side of the wheel, which is the other one. */
const driveWords = (side: string) => (side === 'left' ? 'Drives on the left' : 'Drives on the right');

// ── Trip card ──────────────────────────────────────────────────────────────────

function TripCard({ info }: { info: TripInfo }) {
  const { trip, entry, essentials } = info;

  const selfTraveler = entry?.travelers.find((tr) => tr.self);
  const visaStatus = selfTraveler?.status ?? null;

  const coveredItem = essentials?.find((i) => i.essentials != null);
  const e: CountryEssentials | null = coveredItem?.essentials ?? null;

  const hasEmergency = !!(e && (e.emergency.all || e.emergency.police || e.emergency.ambulance || e.emergency.fire));

  if (!visaStatus && !e) return null;

  return (
    <Pressable
      style={({ pressed }) => [s.card, pressed && s.pressed]}
      onPress={() => router.push(`/trip/${trip.id}` as any)}
      accessibilityLabel={`${trip.title}, view trip details`} accessibilityValue={spokenValue([trip.destinationCity, visaStatus && `Entry: ${normalizeStatus(visaStatus).toLowerCase()}`, entry?.disclaimer, e?.driveSide && (driveWords(e.driveSide)), e?.plugTypes.length ? `Plug type ${e.plugTypes.slice(0, 2).join(', ')}` : null, (e?.emergency.all || e?.emergency.police) && `Emergency number ${e.emergency.all ?? e.emergency.police}`, hasEmergency && e!.disclaimer].filter(Boolean).join(', '))}
      accessibilityRole="button"
    >
      <View style={s.body}>
        {/* Destination + visa chip */}
        {visaStatus ? <StatusChip rawStatus={visaStatus} /> : null}
        <View>
          <Text style={s.cardTitle} numberOfLines={2}>{trip.title}</Text>
          {trip.destinationCity ? (
            <Text style={s.cardSub} numberOfLines={2}>{trip.destinationCity}</Text>
          ) : null}
        </View>

        {/* Entry disclaimer — always shown when entry data is present */}
        {entry?.disclaimer ? (
          <Text style={s.disclaimer}>{entry.disclaimer}</Text>
        ) : null}

        {/* Key essentials preview */}
        {e ? (
          <View style={s.essentialsRow}>
            {e.driveSide ? (
              <View style={s.essItem}>
                <Car size={20} strokeWidth={2.1} color={brand.orange} />
                <Text style={s.essText}>
                  {driveWords(e.driveSide)}
                </Text>
              </View>
            ) : null}
            {e.plugTypes.length > 0 ? (
              <View style={s.essItem}>
                <Plug size={20} strokeWidth={2.1} color={brand.orange} />
                <Text style={s.essText}>
                  {`Type ${e.plugTypes.slice(0, 2).join(', ')}`}
                </Text>
              </View>
            ) : null}
            {(e.emergency.all || e.emergency.police) ? (
              <View style={s.essItem}>
                <Phone size={20} strokeWidth={2.1} color={brand.orange} />
                <Text style={s.essText}>
                  {e.emergency.all ?? e.emergency.police}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {/* ALWAYS render disclaimer alongside emergency numbers — safety requirement */}
        {hasEmergency ? (
          <Text style={s.disclaimer} accessibilityRole="text">
            {e!.disclaimer}
          </Text>
        ) : null}
      </View>

      <TicketTear ground={brand.paper} line={brand.onInk} />
      <View style={s.viewRow}>
        <Text style={s.viewLabel}>View trip</Text>
        <ArrowUpRight size={22} strokeWidth={2.2} color={brand.paper} />
      </View>
    </Pressable>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

interface Props {
  trips: TripRow[];
}

export function PassportTravelInfoSection({ trips }: Props) {
  'use no memo'; const [infos, setInfos] = useState<TripInfo[] | null>(null);

  const tripKey = trips
    .filter(isUpcomingOrActive)
    .map((tr) => tr.id)
    .join(',');

  useEffect(() => {
    const upcoming = trips.filter(isUpcomingOrActive);
    if (upcoming.length === 0) {
      setInfos([]);
      return;
    }
    let cancelled = false;
    Promise.all(
      upcoming.map(async (trip): Promise<TripInfo> => {
        const [entry, essentials] = await Promise.all([
          fetchTripEntryRequirements(trip.id),
          getTripEssentials(trip.id),
        ]);
        return { trip, entry, essentials };
      }),
    ).then((results) => {
      if (!cancelled) setInfos(results);
    }).catch(() => {
      if (!cancelled) setInfos([]);
    });
    return () => { cancelled = true; };
  }, [tripKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Still loading or no upcoming trips — render nothing
  if (infos === null || infos.length === 0) return null;

  // Only surface trips that have at least some displayable data
  const cards = infos.filter((info) => {
    const selfTraveler = info.entry?.travelers.find((tr) => tr.self);
    const hasCovered = info.essentials?.some((i) => i.essentials != null) ?? false;
    return !!(selfTraveler?.status) || hasCovered;
  });

  if (cards.length === 0) return null;

  return (
    <View style={s.section}>
      <Text style={s.sectionTitle} accessibilityRole="header">Before you go</Text>
      {cards.map((info) => (
        <TripCard key={info.trip.id} info={info} />
      ))}
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  section: { marginHorizontal: 16, marginTop: 28, gap: 12 },
  sectionTitle: { ...voice.card, color: brand.ink, marginHorizontal: 4 },
  card: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
  body: { padding: 20, paddingBottom: 8, gap: 14 },
  cardTitle: { ...voice.section, fontSize: 24, lineHeight: 28, color: brand.paper },
  cardSub: { fontSize: 16, lineHeight: 21, letterSpacing: -0.25, color: brand.onInk, marginTop: 2 },
  chip: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 6, alignSelf: 'flex-start' },
  chipLabel: { fontSize: 13, lineHeight: 17, fontWeight: '800', letterSpacing: -0.1 },
  disclaimer: { fontSize: 13, lineHeight: 18, letterSpacing: -0.1, color: brand.onInk },
  essentialsRow: { gap: 10 },
  essItem: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  essText: { ...voice.button, color: brand.paper, flexShrink: 1 },
  viewRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 18, paddingTop: 2 },
  viewLabel: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.paper },
});
