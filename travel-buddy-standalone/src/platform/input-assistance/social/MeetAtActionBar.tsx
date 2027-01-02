/**
 * Global Input Intelligence — §54 action candidates above the Telegraph
 * composer (flow GII-F10, census G133 / G362).
 *
 *   type "meet at …" → [Share meeting point] [Share Trip stop] [Share current Place]
 *   → eligibility → tap → the §6.2 LOCATION compose sheet opens PRE-FILLED;
 *   the sender still presses Send. Nothing is sent from this bar.
 *   census G303: "Share Event: …" (`share_entity`) hands the event to the
 *   screen's `onShareObject`, which asks the sender to confirm before the §5
 *   share route sends it.
 *
 * Renders nothing while the draft is not a "meet at" phrase (nothing was asked
 * for). Once asked: a spinner while loading; an error with Retry when the
 * request failed; an ineligible candidate is shown disabled WITH its reason;
 * a partial answer says a source could not be read.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CalendarDays, MapPin, Navigation, Route as RouteIcon } from 'lucide-react-native';
import { icon as iconToken } from '../../../theme/tokens.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../../../features/telegraph/theme/telegraphTheme.ts';
import { pressedLook, say } from '../../../features/telegraph/ui/look.ts';
import { useMeetAtActions } from './useMeetAtActions.ts';
import type { MeetAtCandidate, MeetAtShare, MeetAtSharedObject, TelegraphLocationDraft } from './telegraphMeetAt.ts';
import { expoDeviceLocator, type DeviceLocator, type LocationPermission } from './deviceLocator.ts';

export interface MeetAtActionBarProps {
  draft: string; /** True only for a chat known not to be encrypted: the phrase goes to the server while it is typed. */ allowed: boolean;
  /** Open the LOCATION compose sheet, pre-filled when a draft is given. */
  onPick: (draft: TelegraphLocationDraft | null, share: MeetAtShare) => void;
  /** Injected in tests; defaults to expo-location + the server reverse geocoder. */
  locator?: DeviceLocator;
  /**
   * census G303 — share a Portava object (an event) into the thread. The screen
   * confirms and sends through the §5 share route. Absent: object candidates
   * are not shown (no chip without a target).
   */
  onShareObject?: (object: MeetAtSharedObject, label: string) => void;
}

const ICONS: Record<MeetAtShare, typeof MapPin> = { meeting_point: MapPin, trip_stop: RouteIcon, current_place: Navigation, event: CalendarDays };

export function MeetAtActionBar({ draft, allowed, onPick, locator = expoDeviceLocator, onShareObject }: MeetAtActionBarProps) {
  const { palette, styles } = useTelegraphTheme(makeStyles);
  const { state, retry } = useMeetAtActions(allowed ? draft : '');
  const [permission, setPermission] = useState<LocationPermission | 'unknown'>('unknown');
  const [locating, setLocating] = useState(false);
  const [hereError, setHereError] = useState<string | null>(null);

  const needsDevice = state.phase === 'ready' && state.candidates.some((c) => c.requires === 'device_location');
  useEffect(() => {
    if (!needsDevice) return;
    let live = true;
    locator.permission().then((p) => { if (live) setPermission(p); }, () => { if (live) setPermission('unknown'); });
    return () => { live = false; };
  }, [needsDevice, locator]);

  const candidates = useMemo<MeetAtCandidate[]>(() => {
    if (state.phase !== 'ready') return [];
    return state.candidates.filter((c) => !c.object || !!onShareObject).map((c) =>
      c.requires === 'device_location' && permission === 'denied'
        ? { ...c, eligible: false, ineligibleReason: 'Location access is off for Rumazi.' }
        : c,
    );
  }, [state, permission, onShareObject]);

  if (state.phase === 'idle') return null;

  const pick = async (c: MeetAtCandidate) => {
    if (!c.eligible) return;
    setHereError(null);
    if (c.object) {
      onShareObject?.(c.object, c.label);
      return;
    }
    if (c.requires !== 'device_location') {
      onPick(c.draft, c.share);
      return;
    }
    setLocating(true);
    try {
      const granted = permission === 'granted' || (await locator.request());
      if (!granted) {
        setPermission('denied');
        setHereError('Location access is off for Rumazi.');
        return;
      }
      const label = await locator.currentLabel();
      if (!label) {
        setHereError('Couldn’t work out where you are. Try again, or share a meeting point instead.');
        return;
      }
      onPick({ label, placeId: null, precision: 'area' }, 'current_place');
    } catch {
      setHereError('Couldn’t read your location. Try again.');
    } finally {
      setLocating(false);
    }
  };

  const ineligible = candidates.filter((c) => !c.eligible && c.ineligibleReason);

  return (
    <View style={styles.wrap} testID="meet-at-bar">
      {state.phase === 'loading' ? (
        <View style={styles.row} testID="meet-at-loading">
          <ActivityIndicator size="small" color={palette.recvText} />
          <Text style={styles.hint}>Finding places to meet…</Text>
        </View>
      ) : null}
      {state.phase === 'error' ? (
        <Pressable onPress={retry} accessibilityRole="button" style={styles.row} testID="meet-at-error">
          <Text style={styles.bad}>{state.message} </Text>
          <Text style={styles.link}>Retry</Text>
        </Pressable>
      ) : null}
      {state.phase === 'ready' ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
            {candidates.map((c) => {
              const Icon = ICONS[c.share];
              const busy = locating && c.requires === 'device_location';
              return (
                <Pressable
                  key={c.id}
                  onPress={() => pick(c)}
                  disabled={!c.eligible || busy}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !c.eligible || busy, busy }}
                  accessibilityLabel={c.label}
                  accessibilityHint={c.eligible ? undefined : c.ineligibleReason ?? undefined}
                  style={({ pressed }) => [styles.chip, pressed && pressedLook]}
                  testID={`meet-at-${c.id}`}
                >
                  {busy ? <ActivityIndicator size="small" color={palette.recvText} /> : <Icon size={iconToken.s18} strokeWidth={2.3} color={c.eligible ? palette.recvText : palette.mute} />}
                  <Text style={[styles.chipText, !c.eligible && styles.chipTextOff]} numberOfLines={1}>{c.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {ineligible.map((c) => (
            <Text key={`why-${c.id}`} style={styles.hint} testID={`meet-at-why-${c.share}`}>{c.ineligibleReason}</Text>
          ))}
          {state.partial ? (
            <Text style={styles.hint} testID="meet-at-partial">Some suggestions couldn’t be loaded.</Text>
          ) : null}
          {hereError ? <Text style={styles.bad} accessibilityRole="alert" testID="meet-at-here-error">{hereError}</Text> : null}
        </>
      ) : null}
    </View>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: { paddingHorizontal: 12, paddingTop: 8, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  chips: { gap: 8, paddingVertical: 4 },
  chip: { minHeight: 44, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, backgroundColor: p.soft, maxWidth: 280 },
  chipText: { ...say.button, color: p.recvText, flexShrink: 1 },
  chipTextOff: { color: p.mute, fontWeight: '600' },
  hint: { ...say.body, fontSize: 14, lineHeight: 19, color: p.mute },
  bad: { ...say.body, fontSize: 14, lineHeight: 19, fontWeight: '600', color: p.recvText, flexShrink: 1 },
  link: { ...say.button, color: p.recvText, textDecorationLine: 'underline' },
});
