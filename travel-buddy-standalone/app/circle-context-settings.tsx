/**
 * Per-context Circle settings screen.
 *
 * Route params: contextType ('trip' | 'event'), contextId (UUID), contextLabel (string)
 *
 * Reached by:
 *   router.push({ pathname: '/circle-context-settings', params: { contextType, contextId, contextLabel } })
 *
 * Allows the user to set a per-trip or per-event visibility override and
 * pause/resume sharing for that specific context.
 */
import React, { useState, useEffect, useCallback } from 'react'; import { showAlert } from '../src/lib/showAlert.ts';
import {
  View, Text, ScrollView, Pressable, Switch, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { PauseCircle } from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space, radius, type as t, icon } from '../src/theme/tokens';
import {
  getCircleContextSettings,
  patchCircleContextSettings,
  pauseCircleContext,
  resumeCircleContext,
  type CircleContextSettings,
  type VisibilityMode,
} from '../src/services/circle';
import { useSession } from '../src/context/SessionContext'; import { formatTime, tr } from '../src/i18n/index.ts';

const VISIBILITY_OPTIONS: Array<{ value: VisibilityMode | 'off'; label: string; sub: string }> = [
  {
    value: 'off',
    label: tr('circle.offForThisContext'),
    sub: tr('circle.youWillNotAppearTripEventsCircle'),
  },
  {
    value: 'status_only',
    label: tr('circle.statusOnly'),
    sub: tr('circle.coTravelersSeeStatusEGActive'),
  },
  {
    value: 'approximate_area',
    label: tr('circle.approximateArea'),
    sub: tr('circle.coTravelersSeeNeighbourhoodDistrict'),
  },
  {
    value: 'venue_checkin',
    label: tr('circle.venueCheckIn'),
    sub: tr('circle.coTravelersSeeVenueNameWhenActively'),
  },
];

type EffectiveMode = VisibilityMode | 'off' | 'default';

export default function CircleContextSettingsScreen() {
  const insets = useSafeAreaInsets();
  const { contextType, contextId, contextLabel } = useLocalSearchParams<{
    contextType: string;
    contextId: string;
    contextLabel?: string;
  }>();
  const { isAuthed, configured } = useSession();
  const live = configured && isAuthed;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [settings, setSettings] = useState<CircleContextSettings | null>(null);

  const isValidContext = contextType === 'trip' || contextType === 'event';

  const load = useCallback(async () => {
    if (!live || !isValidContext || !contextId) { setLoading(false); return; }
    setLoading(true);
    setLoadError(false);
    const res = await getCircleContextSettings(
      contextType as 'trip' | 'event',
      contextId,
    );
    setLoading(false);
    if (res.ok) {
      setSettings(res.data);
    } else {
      setLoadError(true);
    }
  }, [live, isValidContext, contextType, contextId]);

  useEffect(() => { load(); }, [load]);

  function effectiveMode(): EffectiveMode {
    if (!settings) return 'default';
    if (!settings.enabled) return 'off';
    return settings.visibilityModeOverride ?? 'default';
  }

  async function handleModeSelect(value: VisibilityMode | 'off') {
    if (!settings || !isValidContext || !contextId) return;
    if (value === 'off') {
      await applyPatch({ enabled: false, visibilityModeOverride: null });
    } else {
      await applyPatch({ enabled: true, visibilityModeOverride: value });
    }
  }

  async function handleResetToDefault() {
    if (!isValidContext || !contextId) return;
    await applyPatch({ enabled: true, visibilityModeOverride: null });
  }

  async function handlePauseToggle() {
    if (!settings || !isValidContext || !contextId) return;
    setSaving(true);
    const res = settings.paused
      ? await resumeCircleContext(contextType as 'trip' | 'event', contextId)
      : await pauseCircleContext(contextType as 'trip' | 'event', contextId);
    setSaving(false);
    if (res.ok) {
      setSettings((prev) => prev ? { ...prev, paused: res.data.paused } : prev);
    } else {
      showAlert(tr('common.error'), tr('circle.couldNotUpdatePauseTryAgain'));
    }
  }

  async function applyPatch(patch: Parameters<typeof patchCircleContextSettings>[2]) {
    if (!isValidContext || !contextId) return;
    setSaving(true);
    const res = await patchCircleContextSettings(
      contextType as 'trip' | 'event',
      contextId,
      patch,
    );
    setSaving(false);
    if (res.ok) {
      setSettings(res.data);
    } else if (res.status === 403 && res.error === 'not_supported') {
      // Backend doesn't support precise mode in this version — see the
      // disabled option UI; this alert stays as a backstop only.
      showAlert(tr('circle.notAvailable'), tr('circle.preciseLiveModeNotAvailableVersion'));
    } else {
      showAlert(tr('common.error'), tr('circle.couldNotSavePleaseTryAgain'));
    }
  }

  const current = effectiveMode();
  const onTrip = contextType === 'trip'; const title = contextLabel || (contextType === 'trip' ? tr('circle.trip') : tr('circle.event'));

  const pageHeader = (
    <View style={s.header}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')}
        onPress={() => {
          if (router.canGoBack()) {
            router.back();
          } else {
            // Reached directly (e.g. deep link) with no stack to pop —
            // fall back to the trip/event's Circle view instead of a no-op.
            router.replace({
              pathname: '/circle-presence',
              params: { contextType, contextId, contextLabel },
            } as any);
          }
        }}
        style={s.backBtn}
      >
        <ArrowLeft size={22} color={color.ink} />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={s.headerTitle}>{tr('circle.circleSharing')}</Text>
        <Text style={s.headerSub} numberOfLines={1}>{title}</Text>
      </View>
      {saving && <ActivityIndicator size="small" color={color.deep} />}
    </View>
  );

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {loading ? (
        <View style={{ flex: 1 }}>
          {pageHeader}
          <View style={s.center}>
            <ActivityIndicator color={color.deep} />
          </View>
        </View>
      ) : loadError || !settings ? (
        <View style={{ flex: 1 }}>
          {pageHeader}
          <View style={s.center}>
            <Text style={s.errorText}>
              {live ? tr('circle.failedToLoadSettings') : tr('circle.signManageCircleSettings')}
            </Text>
            {live && loadError && (
              <Pressable style={s.retryBtn} onPress={load}>
                <Text style={s.retryText}>{tr('common.tryAgain')}</Text>
              </Pressable>
            )}
          </View>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + space.xxxl }}>
          {pageHeader}

          {settings.paused && (
            <View style={s.pauseBanner}>
              <PauseCircle size={16} color={color.warn} />
              <Text style={s.pauseBannerText}>
                {settings.pausedUntil ? tr(onTrip ? 'circle.sharingPausedUntilTrip' : 'circle.sharingPausedUntilEvent', { time: formatTime(settings.pausedUntil, { hour: '2-digit', minute: '2-digit' }) }) : tr(onTrip ? 'circle.sharingIsPausedTrip' : 'circle.sharingIsPausedEvent')


}
              </Text>
            </View>
          )}

          <View style={s.section}>
            <Text style={s.sectionLabel}>{tr('circle.sharingLevel')}</Text>
            <Text style={s.sectionSub}>
              {current === 'default' ? tr(onTrip ? 'circle.overrideDefaultInUseTrip' : 'circle.overrideDefaultInUseEvent') : tr(onTrip ? 'circle.overrideDefaultTrip' : 'circle.overrideDefaultEvent')
}
            </Text>

            {current === 'default' && (
              <View style={s.defaultNotice}>
                <Text style={s.defaultNoticeText}>{tr('circle.usingGlobalDefaultNoOverrideSet')}</Text>
              </View>
            )}

            {VISIBILITY_OPTIONS.map((opt) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(current === opt.value) }}
                key={opt.value}
                style={[s.radioRow, current === opt.value && s.radioRowActive]}
                onPress={() => handleModeSelect(opt.value as VisibilityMode | 'off')}
                disabled={saving}
              >
                <View style={[s.radio, current === opt.value && s.radioChecked]} />
                <View style={{ flex: 1 }}>
                  <Text style={s.radioLabel}>{opt.label}</Text>
                  <Text style={s.radioSub}>{opt.sub}</Text>
                </View>
              </Pressable>
            ))}

            {current !== 'default' && (
              <Pressable style={s.resetLink} onPress={handleResetToDefault} disabled={saving}>
                <Text style={s.resetLinkText}>{tr('circle.resetToGlobalDefault')}</Text>
              </Pressable>
            )}
          </View>

          <View style={s.section}>
            <Text style={s.sectionLabel}>{tr('circle.pauseSharing')}</Text>
            <View style={s.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={s.toggleLabel}>
                  {settings.paused ? tr('circle.resumeSharing') : tr('circle.pauseSharing2')}
                </Text>
                <Text style={s.toggleSub}>
                  {settings.paused
                    ? tr('circle.tapBecomeVisibleAgainCircle')
                    : tr('circle.temporarilyHideYourselfFromCircleWithout')}
                </Text>
              </View>
              <Switch
                accessibilityState={{ checked: settings.paused, disabled: saving }}
                accessibilityLabel={tr('circle.pauseSharingCircle')}
                value={settings.paused}
                onValueChange={handlePauseToggle}
                trackColor={{ true: color.warn }}
                thumbColor={color.onInk}
                disabled={saving}
              />
            </View>
          </View>

          <View style={s.footerNote}>
            <Text style={s.footerText}>
              {tr(onTrip ? 'circle.overrideAppliesOnlyTrip' : 'circle.overrideAppliesOnlyEvent')

}
            </Text>
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    gap: space.md,
  },
  backBtn: {
    padding: space.xs,
    marginStart: -space.xs,
  },
  headerTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 16,
  },
  headerSub: {
    ...t.small,
    color: color.mute,
    marginTop: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    padding: space.xl,
  },
  errorText: {
    ...t.body,
    color: color.mute,
    textAlign: 'center',
  },
  retryBtn: {
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    backgroundColor: color.deep,
    borderRadius: radius.md,
  },
  retryText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 14,
  },
  pauseBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: '#FEF3E2',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: '#F5D89A',
  },
  pauseBannerText: {
    ...t.small,
    color: color.warn,
    flex: 1,
    lineHeight: 17,
  },
  section: {
    marginTop: space.xl,
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    color: color.faint,
  },
  sectionSub: {
    ...t.small,
    color: color.mute,
    lineHeight: 17,
    marginBottom: space.xs,
  },
  defaultNotice: {
    backgroundColor: '#EAF2F4',
    borderRadius: radius.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  defaultNoticeText: {
    ...t.small,
    color: color.deep,
    fontWeight: '600',
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
    borderRadius: radius.md,
    padding: space.md,
  },
  radioRowActive: {
    borderColor: color.deep,
    backgroundColor: '#EAF2F4',
  },
  radio: {
    width: icon.s18, height: icon.s18,
    borderRadius: icon.s18 / 2,
    borderWidth: 2,
    borderColor: color.haze,
    marginTop: 2,
    flexShrink: 0,
  },
  radioChecked: {
    borderColor: color.deep,
    backgroundColor: color.deep,
  },
  radioLabel: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  radioSub: {
    ...t.small,
    color: color.mute,
    marginTop: 1,
    lineHeight: 17,
  },
  resetLink: {
    alignSelf: 'flex-start',
    paddingVertical: space.xs,
  },
  resetLinkText: {
    ...t.small,
    color: color.deep,
    fontWeight: '600',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.md,
  },
  toggleLabel: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 14,
  },
  toggleSub: {
    ...t.small,
    color: color.mute,
    marginTop: 2,
    lineHeight: 17,
  },
  footerNote: {
    marginHorizontal: space.xl,
    marginTop: space.xl,
    paddingVertical: space.md,
    borderTopWidth: 1,
    borderTopColor: color.haze,
  },
  footerText: {
    ...t.small,
    color: color.faint,
    lineHeight: 17,
    textAlign: 'center',
  },
});
