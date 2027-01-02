/**
 * EmergencyHelpSheet
 *
 * A calm bottom sheet with emergency options.
 * IMPORTANT: No action is automatic. Every action requires an explicit tap.
 * The app never auto-dials or auto-contacts anyone.
 *
 * ── THE NUMBER ───────────────────────────────────────────────────────────────
 * It used to dial `tel:112` everywhere. 112 is not the number in Japan, the
 * US, the UK or China. The numbers now come from the country essentials:
 * an explicit `countryCode` (a layover's airport country) wins; otherwise the
 * trip's destination countries (`/api/trips/:tripId/essentials`, which also
 * checks the viewer is on the trip). Each number says what it reaches, and
 * the essentials' confirm-on-arrival disclaimer is shown beside them.
 * UNKNOWN — feature off, country not covered, no trip, read failed, or a
 * number that is not plain digits — shows NO dial button: a wrong emergency
 * number is worse than none, so the sheet says it does not know instead.
 *
 * ── THE OPTIONS ──────────────────────────────────────────────────────────────
 * An option renders only when it has a handler that does what it says. The
 * Trusted Circle, location, host and crew options used to render and do
 * nothing when no callback was passed (every mount); "Share your location"
 * opened bare Maps and shared nothing.
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, Linking, ScrollView, ActivityIndicator, useWindowDimensions,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { X, Phone, PhoneOff, MessageCircle, MapPin, Map as MapIcon, Users, ChevronRight } from 'lucide-react-native';
import { brand, corner, displayText, sizeThatFits, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { EMERGENCY, SafetyButton, safety } from './safetyKit.tsx';
import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';
import { getCountryEssentials, getTripEssentials, type CountryEssentials } from '../../services/countryEssentials.ts';

interface HelpProps {
  onClose: () => void;
  /** The trip whose destination countries supply the emergency numbers. */
  tripId?: string | null;
  /** ISO2 country that wins over the trip's (e.g. a layover's airport country). */
  countryCode?: string | null;
  onMessageTrustedCircle?: () => void;
  onShareLocation?: () => void;
  onContactHost?: () => void;
  onContactTripCrew?: () => void;
}

type ServiceKey = keyof CountryEssentials['emergency'];
const SERVICE_ORDER: ServiceKey[] = ['all', 'police', 'ambulance', 'fire'];
const SERVICE_LABEL: Record<ServiceKey, string> = { all: 'emergency', police: 'police', ambulance: 'ambulance', fire: 'fire' };
/** Only plain short digit strings are dialled — anything else from the data is treated as unknown. */
const DIALLABLE = /^[0-9]{2,6}$/;

export interface DialNumber { number: string; reaches: string[] }
export interface CountryNumbers { country: string; numbers: DialNumber[]; disclaimer: string }

/** The essentials name a country by its code. */
const countryName = (code: string) => COUNTRY_DICTIONARY.find((c) => c.code === code)?.label ?? code;

/** One country's numbers, grouped by the number dialled ("119 — ambulance, fire"). */
export function dialNumbersFor(e: CountryEssentials): DialNumber[] {
  const byNumber = new Map<string, string[]>();
  for (const k of SERVICE_ORDER) {
    const n = e.emergency?.[k];
    if (typeof n !== 'string' || !DIALLABLE.test(n)) continue;
    byNumber.set(n, [...(byNumber.get(n) ?? []), SERVICE_LABEL[k]]);
  }
  return [...byNumber.entries()].map(([number, reaches]) => ({ number, reaches }));
}

type NumbersState = { state: 'loading' } | { state: 'known'; countries: CountryNumbers[] } | { state: 'unknown' };

async function loadNumbers(countryCode: string | null | undefined, tripId: string | null | undefined): Promise<NumbersState> {
  let list: CountryEssentials[] = [];
  if (countryCode) {
    const one = await getCountryEssentials(countryCode);
    list = one ? [one] : [];
  } else if (tripId) {
    const items = await getTripEssentials(tripId);
    list = (items ?? []).map((i) => i.essentials).filter((e): e is CountryEssentials => e !== null);
  }
  const countries = list
    .map((e) => ({ country: e.code, numbers: dialNumbersFor(e), disclaimer: e.disclaimer }))
    .filter((c) => c.numbers.length > 0);
  return countries.length > 0 ? { state: 'known', countries } : { state: 'unknown' };
}

interface HandlerOption {
  id: string;
  icon: typeof Phone;
  label: string;
  sub: string;
  onPress: (() => void) | undefined;
}

export function EmergencyHelpSheet({ visible, ...help }: HelpProps & { visible: boolean }) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={help.onClose}>
      <EmergencyHelp {...help} />
    </Modal>
  );
}

/** The same without a sheet of its own, for a sheet that is open already: iOS shows no second one beside it. */
export function EmergencyHelp({ onClose, tripId, countryCode, onMessageTrustedCircle, onShareLocation, onContactHost, onContactTripCrew }: HelpProps) {
  const [numbers, setNumbers] = useState<NumbersState>({ state: 'loading' });
  // Beside its telephone. A number of five digits must never break in the middle, also with large text.
  const { width, fontScale } = useWindowDimensions(), room = Math.min(width, 560) - 136;

  useEffect(() => {
    let live = true;
    setNumbers({ state: 'loading' });
    loadNumbers(countryCode, tripId)
      .then((r) => { if (live) setNumbers(r); })
      .catch(() => { if (live) setNumbers({ state: 'unknown' }); });
    return () => { live = false; };
  }, [countryCode, tripId]);

  const options: HandlerOption[] = [
    { id: 'message_tc', icon: MessageCircle, label: 'Message Trusted Circle', sub: 'Opens your messages.', onPress: onMessageTrustedCircle },
    { id: 'share_location', icon: MapPin, label: 'Share your location', sub: 'Shares your approximate area with a Safe Return contact.', onPress: onShareLocation },
    { id: 'open_maps', icon: MapIcon, label: 'Open Maps', sub: 'Opens Google Maps.', onPress: () => { Linking.openURL('https://maps.google.com').catch(() => {}); } },
    { id: 'contact_host', icon: Users, label: 'Contact trip host', sub: 'Message your trip host.', onPress: onContactHost },
    { id: 'contact_crew', icon: Users, label: 'Contact trip crew', sub: 'Reach out to your fellow travelers.', onPress: onContactTripCrew },
  ];
  const usable = options.filter((o) => typeof o.onPress === 'function');

  return (
    <View style={styles.overlay}>
      <View style={styles.sheet}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>Emergency Help</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close Emergency Help" onPress={onClose} hitSlop={12} style={({ pressed }) => [styles.close, pressed && safety.pressed]}>
            <X size={22} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
        </View>

        <Text style={styles.sub}>
          You're in control. Nothing happens automatically: every action below requires your tap.
        </Text>

        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
          {numbers.state === 'loading' && (
            <View style={[safety.panel, styles.looking]} testID="emergency-number-loading">
              <ActivityIndicator color={brand.ink} />
              <Text style={[safety.strong, styles.words]}>Looking up the local emergency number…</Text>
            </View>
          )}

          {numbers.state === 'unknown' && (
            <View style={[safety.panel, styles.unknown]} testID="emergency-number-unknown">
              <PhoneOff size={30} strokeWidth={2.2} color={brand.ink} />
              <Text style={styles.unknownTitle}>We don't have the emergency number for where you are</Text>
              <Text style={safety.strong}>Ask local staff, or use your phone's Emergency SOS.</Text>
            </View>
          )}

          {numbers.state === 'known' && numbers.countries.map((c) => (
            <View key={c.country} style={styles.country} testID={`emergency-numbers-${c.country}`}>
              {/* Always named, also when it is the only one: a number for the trip's country dials nothing useful elsewhere. */}
              <Text accessibilityRole="header" style={safety.title}>{countryName(c.country)}</Text>
              {c.numbers.map((n) => (
                <Pressable
                  key={n.number}
                  style={({ pressed }) => [styles.call, pressed && safety.pressed]}
                  onPress={() => { Linking.openURL(`tel:${n.number}`).catch(() => {}); }}
                  accessibilityRole="button"
                >
                  <Phone size={34} strokeWidth={2.3} color={brand.paper} />
                  <View style={styles.words}>
                    <Text style={styles.reaches}><Text style={[styles.number, displayText(sizeThatFits(`Call ${n.number}`, room, fontScale, 42, 22))]}>{`Call ${n.number}`}</Text>{`\n${n.reaches.join(', ')}`}</Text>
                    <Text style={styles.dialer}>Opens your dialer: you make the call.</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ))}
          {numbers.state === 'known' && (
            <Text style={safety.quiet}>{numbers.countries[0]!.disclaimer}</Text>
          )}

          {usable.map((opt) => {
            const Icon = opt.icon;
            return (
              <Pressable
                key={opt.id}
                style={({ pressed }) => [styles.option, pressed && safety.pressed]}
                onPress={opt.onPress}
                accessibilityRole="button"
              >
                <Icon size={25} strokeWidth={2.2} color={brand.ink} />
                <View style={styles.words}>
                  <Text style={safety.title}>{opt.label}</Text>
                  <Text style={safety.quiet}>{opt.sub}</Text>
                </View>
                <ChevronRight size={22} strokeWidth={2.3} color={brand.ink} />
              </Pressable>
            );
          })}
        </ScrollView>

        <SafetyButton tone="ink" label="I'm okay, close" onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,20,22,0.7)', justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%', maxWidth: 560, maxHeight: '92%', backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card,
    paddingHorizontal: 20, paddingTop: 20, paddingBottom: 34,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingBottom: 14 },
  title: { ...displayText(34), flex: 1, color: brand.ink },
  close: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  sub: { ...StyleSheet.flatten(safety.body), fontSize: 16, lineHeight: 22, paddingBottom: 16 },
  content: { gap: 12, paddingBottom: 16 },
  words: { flex: 1, gap: 2 },
  looking: { flexDirection: 'row', alignItems: 'center' },
  unknown: { backgroundColor: brand.tint },
  unknownTitle: { ...voice.section, color: brand.ink },
  country: { gap: 10 },
  call: { flexDirection: 'row', alignItems: 'center', gap: 18, minHeight: 112, borderRadius: corner.card, paddingHorizontal: 22, paddingVertical: 18, backgroundColor: EMERGENCY },
  reaches: { fontSize: 19, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  number: { color: brand.paper },
  dialer: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: brand.paper },
  option: { flexDirection: 'row', alignItems: 'center', gap: 15, minHeight: 76, borderRadius: corner.ticket, paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
});
