/**
 * Compass Settings Screen
 *
 * Data-use toggles for the Compass AI engine. Controls which signals
 * Compass is allowed to use when personalising recommendations.
 *
 * Accessible from: ForYouTab → Compass Picks header gear icon.
 *                  Settings → Compass Preferences → Compass Settings
 *
 * Show a pending change until the current session confirms it.
 */
import React, { useCallback } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Switch,
  ActivityIndicator, Alert,
} from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  MapPin, Compass, Bookmark, Clock,
  Users, Bell, RotateCcw, Building2,
} from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional';
import { color, space, radius, type as t } from '../src/theme/tokens';
import { useCompassSettings } from '../src/hooks/compass/useCompassSettings';
import { SurfaceConsent } from '../src/features/eventMenu/SurfaceConsent';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { useMediaSurfaceActivity } from '../src/hooks/useMediaSurfaceActivity';
import type { CompassSettings } from '../src/services/compass'; import { tr } from '../src/i18n/index.ts';

// ── Setting row definition ────────────────────────────────────────────────────

interface SettingDef {
  key:         keyof CompassSettings;
  label:       string;
  description: string;
  Icon:        React.ComponentType<{ size: number; color: string }>;
}

const SETTINGS: SettingDef[] = [
  {
    key:         'use_location',
    label:       tr('compass.useCurrentLocation'),
    description: tr('compass.compassUsesGpsSurfaceNearbyPicks'),
    Icon:        MapPin,
  },
  {
    key:         'use_chosen_city',
    label:       tr('compass.useChosenCity'),
    description: tr('compass.compassRanksPicksBasedCityHaveSelected'),
    Icon:        Building2,
  },
  {
    key:         'use_trip_data',
    label:       tr('compass.useTripData'),
    description: tr('compass.yourUpcomingPastTripsInformWhichPicks'),
    Icon:        Compass,
  },
  {
    key:         'use_saved_items',
    label:       tr('compass.useSavedItems'),
    description: tr('compass.savedPlacesEventsHelpCompassUnderstand'),
    Icon:        Bookmark,
  },
  {
    key:         'use_history',
    label:       tr('compass.useEventTripHistory'),
    description: tr('compass.placesEventsHaveVisitedExcludedFrom'),
    Icon:        Clock,
  },
  {
    key:         'show_buddy_recommendations',
    label:       tr('compass.showBuddyRecommendations'),
    description: tr('compass.compassMaySuggestTravelBuddiesMatch'),
    Icon:        Users,
  },
  {
    key:         'show_people_recommendations',
    label:       tr('compass.showPeopleRecommendations'),
    description: tr('compass.compassMaySuggestTravellersFollow'),
    Icon:        Users,
  },
  {
    key:         'allow_smart_notifications',
    label:       tr('compass.smartNotifications'),
    description: tr('compass.compassCanSendNudgeWhenTimeSensitive'),
    Icon:        Bell,
  },
];

// ── Screen ────────────────────────────────────────────────────────────────────

export default function CompassSettingsScreen() {
  const session = usePrivateSurfaceKey();
  const activity = useMediaSurfaceActivity(() => {});
  return activity.active
    ? <CompassSettingsContent key={session + '/' + activity.epoch} isVisible={activity.isCurrent} />
    : null;
}
function CompassSettingsContent({ isVisible }: { isVisible: () => boolean }) {
  const insets = useSafeAreaInsets();
  const { settings, stored, loading, saving, retry, updateSetting, resetPersonalisation, runDecision } =
    useCompassSettings(isVisible);

  const handleToggle = useCallback(
    async (key: keyof CompassSettings, value: boolean) => {
      if (await updateSetting(key, value) === false)
        Alert.alert(tr('compass.checkYourSettings'), tr('compass.weCouldNotConfirmChangeReviewRefreshed'));
    },
    [updateSetting],
  );

  async function handleReset() {
    Alert.alert(
      tr('compass.resetPersonalisation'),
      tr('compass.clearRecentContextLearnedCategoryWeights'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.reset'),
          style: 'destructive',
          onPress: async () => {
            const r = await resetPersonalisation();
            if (r === undefined) return;
            if (r) {
              Alert.alert(tr('common.done'), tr('compass.compassPersonalisationHasBeenReset'));
            } else {
              Alert.alert(tr('compass.resetIncomplete'), tr('compass.someDataMayAlreadyClearedTryResetting'));
            }
          },
        },
      ],
    );
  }

  return (
    <View style={[s.safe, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable
          style={s.backBtn}
          onPress={() => router.back()}
          hitSlop={8}
          accessibilityLabel={tr('common.back')}
        >
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('compass.compassSettings')}</Text>
        {saving && <ActivityIndicator accessibilityLabel={tr('compass.savingChanges2')} size="small" color={color.signal} style={s.spinner} />}
      </View>

      <ScrollView
        contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 32 }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.sectionLabel}>{tr('compass.dataUse')}</Text>
        <Text style={s.sectionDesc}>
          {tr('compass.chooseWhichSignalsCompassCanUsePersonalise')
}
        </Text>

        <View style={s.card}>
          {loading ? (
            <View style={s.loadingRow}>
              <ActivityIndicator size="small" color={color.signal} />
              <Text style={s.loadingText}>{tr('compass.loadingSettings')}</Text>
            </View>
          ) : !settings ? (
            <View style={s.loadingRow}>
              <Text accessibilityLiveRegion="polite" style={s.loadingText}>{tr('compass.settingsUnavailable')}</Text>
              <Pressable accessibilityRole="button" onPress={retry} disabled={saving} style={s.resetRow}>
                <Text style={s.rowLabel}>{tr('compass.retrySettings')}</Text>
              </Pressable>
            </View>
          ) : (
            SETTINGS.map(({ key, label, description, Icon }, i) => (
              <View
                key={key}
                style={[s.row, i < SETTINGS.length - 1 && s.rowBorder]}
              >
                <View style={s.rowIcon}>
                  <Icon size={16} color={color.signal} />
                </View>
                <View style={s.rowText}>
                  <Text style={s.rowLabel}>{label}</Text>
                  <Text style={s.rowDesc}>{description}</Text>
                </View>
                <Switch
                  accessibilityLabel={label}
                  accessibilityRole="switch"
                  value={settings[key] === true}
                  onValueChange={(v) => handleToggle(key, v)}
                  trackColor={{ false: color.haze, true: color.signal + 'AA' }}
                  thumbColor={color.paper}
                  disabled={saving}
                />
              </View>
            ))
          )}
        </View>

        {stored === false && settings?.use_history && (
          <Pressable accessibilityRole="button" disabled={saving} style={s.resetRow}
            onPress={() => handleToggle('use_history', true)}>
            <View style={s.rowText}>
              <Text style={s.rowLabel}>{tr('compass.confirmHistorySetting')}</Text>
              <Text style={s.rowDesc}>{tr('compass.saveDefaultBeforeChoosingWhetherShare')}</Text>
            </View>
          </Pressable>
        )}
        {!loading && <SurfaceConsent historyEnabled={settings?.use_history === true && stored !== false}
          disabled={saving} runDecision={runDecision} />}
        <Text style={s.sectionLabel}>{tr('compass.personalisationData')}</Text>

        <View style={s.card}>
          <Pressable accessibilityRole="button" disabled={saving || loading || !settings} style={s.resetRow} onPress={handleReset}>
            <View style={s.rowIcon}>
              <RotateCcw size={16} color={color.warn} />
            </View>
            <View style={s.rowText}>
              <Text style={[s.rowLabel, { color: color.warn }]}>{tr('compass.resetPersonalisation')}</Text>
              <Text style={s.rowDesc}>
                {tr('compass.clearsRecentContextLearnedCategoryWeights')
}
              </Text>
            </View>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  backBtn: {
    padding: 4,
  },
  headerTitle: {
    ...t.bodyStrong,
    color: color.ink,
    flex: 1,
    fontSize: 16,
  },
  spinner: {
    marginStart: space.sm,
  },
  content: {
    paddingTop: space.xl,
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  sectionLabel: {
    ...t.stamp,
    color: color.mute,
    fontSize: 11,
    fontWeight: '700' as const,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.5,
    marginBottom: space.xs,
    marginTop: space.lg,
  },
  sectionDesc: {
    ...t.small,
    color: color.mute,
    fontSize: 12,
    lineHeight: 16,
    marginBottom: space.sm,
  },
  card: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    overflow: 'hidden',
  },
  loadingRow: {
    flexDirection: 'row', flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
    padding: space.lg,
  },
  loadingText: {
    ...t.body,
    color: color.mute,
    fontSize: 13, flexShrink: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: 14,
    paddingHorizontal: space.md,
  },
  rowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.haze,
  },
  rowIcon: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    backgroundColor: color.signal + '10',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowLabel: {
    ...t.body,
    color: color.ink,
    fontSize: 14,
  },
  rowDesc: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
    lineHeight: 14,
  },
  resetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
  },
});
