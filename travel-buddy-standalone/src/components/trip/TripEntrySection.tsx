/**
 * TripEntrySection — entry requirements / visa status for a trip's travelers.
 *
 * Flag-gated: returns null when fetchTripEntryRequirements returns null
 * (feature flag off in prod, unconfigured API, network error, etc.).
 *
 * Caller's own card: full detail with status chip, allowed stay, source link,
 * last-verified date, and disclaimer verbatim.
 * Other travelers: compact row with status chip and passport-selected label.
 * No-passport state: prompt card + PassportPickerSheet.
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  Pressable,
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Linking,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { notDone } from '../../lib/notDone.ts';
import { closeThenNavigate } from '../../lib/deferredNavigate.ts';
import { AlertTriangle, CheckCircle2, ChevronRight, CircleHelp, Globe, Plus } from 'lucide-react-native';
import { color } from '../../theme/tokens.ts';
import { brand, displayText, voice } from '../../theme/brand.ts';
import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx';
import { sheet as sheetKit } from '../ui/formKit.tsx';
import {
  fetchTripEntryRequirements,
  listMyPassports,
  setTripPassport,
  type TripEntryTraveler,
  type TravelerPassport,
} from '../../services/entryRequirements.ts';

// ── Status chip ───────────────────────────────────────────────────────────────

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

/** The words of a status. Only the letters are smaller than the ones above: what they say is the server's. */
const STATUS_WORDS: Record<StatusKey, string> = {
  'VISA-FREE': 'Visa-free', 'VISA ON ARRIVAL': 'Visa on arrival', EVISA: 'eVisa', 'VISA REQUIRED': 'Visa required',
  'ADDITIONAL APPROVAL': 'Additional approval', RESTRICTED: 'Restricted', UNKNOWN: 'Unknown',
};

function StatusMark({ status, size }: { status: StatusKey; size: number }) {
  if (status === 'VISA-FREE') return <CheckCircle2 size={size} strokeWidth={2.1} color={color.success} />;
  if (status === 'UNKNOWN') return <CircleHelp size={size} strokeWidth={2.1} color={brand.secondary} />;
  return <AlertTriangle size={size} strokeWidth={2.1} color={brand.strong} />;
}

function StatusChip({ rawStatus, large }: { rawStatus: string; large?: boolean }) {
  const status = normalizeStatus(rawStatus);
  return (
    <View style={chip.base}>
      <StatusMark status={status} size={large ? 32 : 24} />
      <Text style={large ? chip.large : chip.label}>{STATUS_WORDS[status]}</Text>
    </View>
  );
}

// ── Passport picker sheet ─────────────────────────────────────────────────────

interface PassportPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  onSelect: (passport: TravelerPassport) => void;
}

function PassportPickerSheet({ visible, onClose, onSelect }: PassportPickerSheetProps) {
  const [passports, setPassports] = useState<TravelerPassport[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);
    listMyPassports().then((list) => {
      if (!cancelled) {
        setPassports(list);
        setLoading(false);
      }
    }).catch(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [visible]);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={sheet.scrim} onPress={onClose} />
      <View style={sheet.panel}>
        <Text accessibilityRole="header" style={sheet.title}>Choose a passport</Text>

        {loading ? (
          <View style={sheet.center}>
            <ActivityIndicator color={brand.ink} />
          </View>
        ) : (
          <FlatList
            data={passports}
            keyExtractor={(p) => p.id}
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button" style={({ pressed }) => [sheet.row, pressed && { opacity: 0.75 }]}
                onPress={() => onSelect(item)}
              >
                <View style={{ flex: 1 }}>
                  <Text style={sheet.rowLabel}>{item.label || item.issuingCountry}</Text>
                  <Text style={sheet.rowSub}>{item.issuingCountry}</Text>
                </View>
                {item.isPrimary && (
                  <View style={sheet.primaryBadge}>
                    <Text style={sheet.primaryBadgeText}>Primary</Text>
                  </View>
                )}
              </Pressable>
            )}
            ListEmptyComponent={
              <Text style={sheet.empty}>No passports on file yet.</Text>
            }
          />
        )}

        <Pressable
          accessibilityRole="button" style={sheet.addRow}
          onPress={() => {
            // BUG CC/CD fix: defer navigation until after the sheet close animation.
            closeThenNavigate(onClose, '/profile/edit/passports');
          }}
        >
          <Plus size={21} strokeWidth={2.4} color={brand.paper} />
          <Text style={sheet.addText}>Add passport</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

// ── Caller's own status card ──────────────────────────────────────────────────

function CallerStatusCard({
  traveler,
  disclaimer,
}: {
  traveler: TripEntryTraveler;
  disclaimer: string;
}) {
  const req = traveler.requirement as Record<string, unknown> | null | undefined;
  // `requirement` is the raw entry_requirements row (snake_case). The card read allowedStayDays / sourceUrl,
  // which the server never sends, so the allowed stay and the official-source link were never shown.
  const allowedStayDays = typeof req?.allowed_stay_days === 'number' ? req.allowed_stay_days : null;
  const sourceUrl = typeof req?.official_source_url === 'string' ? req.official_source_url : null;
  const lastVerified = traveler.lastVerifiedAt
    ? new Date(traveler.lastVerifiedAt).toLocaleDateString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
      })
    : null;

  const unknownReason =
    traveler.unknownReason && normalizeStatus(traveler.status) === 'UNKNOWN'
      ? traveler.unknownReason
      : null;

  return (
    <View style={card.wrap}>
      <View style={card.topRow}>
        <StatusChip rawStatus={traveler.status} large />
        {allowedStayDays != null && (
          <Text style={card.stayText}>
            {allowedStayDays === 1 ? '1 day' : `${allowedStayDays} days`}
          </Text>
        )}
      </View>

      {unknownReason ? (
        <Text style={card.unknownText}>{unknownReason}</Text>
      ) : null}

      {sourceUrl ? (
        <Pressable
          accessibilityRole="link" style={card.sourceRow}
          onPress={() => Linking.openURL(sourceUrl).catch(() => {})}
        >
          <Globe size={20} strokeWidth={2.3} color={brand.ink} />
          <Text style={card.sourceText}>Official source</Text>
          <ChevronRight size={20} strokeWidth={2.3} color={brand.ink} />
        </Pressable>
      ) : null}

      {lastVerified ? (
        <Text style={card.verifiedText}>Last verified {lastVerified}</Text>
      ) : null}

      {disclaimer ? (
        <Text style={card.disclaimer}>{disclaimer}</Text>
      ) : null}
    </View>
  );
}

// ── Other-traveler compact row ────────────────────────────────────────────────

function OtherTravelerRow({ traveler }: { traveler: TripEntryTraveler }) {
  return (
    <View style={row.wrap}>
      <StatusChip rawStatus={traveler.status} />
      <Text style={row.passportLabel}>
        {traveler.passportSelected ? 'Passport selected' : 'No passport selected'}
      </Text>
    </View>
  );
}

// ── Main section ──────────────────────────────────────────────────────────────

interface TripEntrySectionProps {
  tripId: string;
  /** Called once after the first fetch resolves — true when data is available. */
  onLoad?: (hasContent: boolean) => void;
}

export function TripEntrySection({ tripId, onLoad }: TripEntrySectionProps) {
  const [entryData, setEntryData] = useState<{
    destinationCountry: string | null;
    disclaimer: string;
    travelers: TripEntryTraveler[];
  } | null | undefined>(undefined); // undefined = not yet loaded
  const [pickerOpen, setPickerOpen] = useState(false);
  const [settingPassport, setSettingPassport] = useState(false);
  const reportedRef = React.useRef(false);
  // onLoad lives in a ref, so the fetch depends on tripId only. BeforeYouGoSection passes it inline, and with
  // it in `load`'s deps every re-render of the trip screen re-fetched the entry requirements.
  const onLoadRef = React.useRef(onLoad);
  onLoadRef.current = onLoad;

  const load = useCallback(async () => {
    const data = await fetchTripEntryRequirements(tripId);
    setEntryData(data); // null = feature off; object = have data
    if (!reportedRef.current) {
      reportedRef.current = true;
      onLoadRef.current?.(data !== null && data !== undefined);
    }
  }, [tripId]);

  useEffect(() => {
    load();
  }, [load]);

  const handlePassportSelect = useCallback(async (passport: TravelerPassport) => {
    setPickerOpen(false);
    setSettingPassport(true);
    const ok = await setTripPassport(tripId, passport.id);
    setSettingPassport(false);
    if (!ok) notDone('choose this passport');
    load();
  }, [tripId, load]);

  // Not yet loaded — render nothing (avoids a flash)
  if (entryData === undefined) return null;
  // Feature flag off or API unavailable
  if (entryData === null) return null;

  const selfTraveler = entryData.travelers.find((t) => t.self);
  const others = entryData.travelers.filter((t) => !t.self);
  const noPassport = selfTraveler && !selfTraveler.passportSelected;

  return (
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.headerText}>Entry &amp; visas</Text>

      {/* No passport on file → prompt */}
      {noPassport ? (
        <View style={s.promptCard}>
          <Text style={s.promptTitle}>Which passport will you be traveling with?</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Choose passport"
            accessibilityState={{ busy: Boolean(settingPassport) }}
            style={({ pressed }) => [s.promptBtn, settingPassport && { opacity: 0.6 }, pressed && { opacity: 0.85, transform: [{ scale: 0.975 }] }]}
            onPress={() => setPickerOpen(true)}
            disabled={settingPassport}
          >
            {settingPassport ? (
              <ActivityIndicator size="small" color={brand.paper} />
            ) : (
              <Text style={s.promptBtnText}>Choose passport</Text>
            )}
          </Pressable>
        </View>
      ) : selfTraveler ? (
        <CallerStatusCard
          traveler={selfTraveler}
          disclaimer={entryData.disclaimer}
        />
      ) : null}

      {/* Other travelers */}
      {others.length > 0 ? (
        <View style={s.othersWrap}>
          <Text style={s.othersLabel}>Other travelers. They are shown without names, because this says something about their passport.</Text>
          {others.map((t, i) => (
            <OtherTravelerRow key={t.userId ?? i} traveler={t} />
          ))}
        </View>
      ) : null}

      <PassportPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={handlePassportSelect}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  section: { paddingHorizontal: SIDE, marginTop: 32, gap: 12 },
  headerText: { ...voice.section, color: brand.ink },
  promptCard: { ...tripCard.wrap, marginHorizontal: 0, marginTop: 0, paddingVertical: 20, paddingHorizontal: 20, gap: 16 },
  promptTitle: { ...voice.card, color: brand.ink },
  promptBtn: { minHeight: 52, borderRadius: 26, paddingHorizontal: 24, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  promptBtnText: { ...voice.button, color: brand.paper },
  othersWrap: { marginTop: 8 },
  othersLabel: { ...tripCard.detail, marginTop: 0, marginBottom: 6 },
});

const chip = StyleSheet.create({
  base: { flexDirection: 'row', alignItems: 'center', gap: 12, flexShrink: 1 },
  label: { ...tripCard.title, flexShrink: 1 },
  large: { ...displayText(32), color: brand.ink, flexShrink: 1 },
});

const card = StyleSheet.create({
  wrap: { ...tripCard.wrap, marginHorizontal: 0, marginTop: 0, paddingVertical: 20, paddingHorizontal: 20, gap: 12 },
  topRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 14, rowGap: 4 },
  stayText: { ...voice.card, color: brand.ink },
  unknownText: tripCard.body,
  sourceRow: { ...tripCard.button, alignSelf: 'stretch', minHeight: 50, borderRadius: 25 },
  sourceText: { ...tripCard.buttonText, flex: 1 },
  verifiedText: { ...tripCard.detail, marginTop: 0 },
  disclaimer: { ...tripCard.detail, marginTop: 0, paddingTop: 12, borderTopWidth: 1, borderTopColor: brand.line },
});

const row = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 2, minHeight: 56, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: brand.line },
  passportLabel: { ...tripCard.detail, marginTop: 0 },
});

const sheet = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  panel: { ...sheetKit.body, paddingBottom: 32, maxHeight: '70%' },
  title: { ...sheetKit.title, flex: undefined, paddingHorizontal: 20, marginBottom: 8 },
  center: { padding: 28, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 68, marginHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: brand.line },
  rowLabel: tripCard.title,
  rowSub: tripCard.detail,
  primaryBadge: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14, backgroundColor: brand.tint },
  primaryBadgeText: { fontSize: 14, lineHeight: 18, color: brand.ink, fontWeight: '700' },
  empty: { ...tripCard.body, paddingHorizontal: 20, paddingVertical: 24 },
  addRow: { ...sheetKit.main, marginHorizontal: 20, marginTop: 18, backgroundColor: brand.ink },
  addText: { ...voice.button, color: brand.paper, flexShrink: 1 },
});
