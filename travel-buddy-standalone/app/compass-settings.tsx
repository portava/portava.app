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
import { View, Text, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import {
  MapPin, Compass, Bookmark, Clock,
  Users, Bell, RotateCcw, Building2, type LucideIcon,
} from 'lucide-react-native';
import { space } from '../src/theme/tokens';
import { brand } from '../src/theme/brand';
import { CompassPage, RowsWaiting } from '../src/components/compass/CompassPage';
import { SettingsButton, SettingsDivider, SettingsRow, SettingsSection, SettingsSwitch } from '../src/components/settings/SettingsUI';
import { useCompassSettings } from '../src/hooks/compass/useCompassSettings';
import { SurfaceConsent } from '../src/features/eventMenu/SurfaceConsent';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import { useMediaSurfaceActivity } from '../src/hooks/useMediaSurfaceActivity';
import type { CompassSettings } from '../src/services/compass';

// ── Setting row definition ────────────────────────────────────────────────────

interface SettingDef {
  key:         keyof CompassSettings;
  label:       string;
  description: string;
  Icon:        LucideIcon;
}

const SETTINGS: SettingDef[] = [
  {
    key:         'use_location',
    label:       'Use current location',
    description: 'Compass uses your GPS to surface nearby picks.',
    Icon:        MapPin,
  },
  {
    key:         'use_chosen_city',
    label:       'Use chosen city',
    description: 'Compass ranks picks based on the city you have selected.',
    Icon:        Building2,
  },
  {
    key:         'use_trip_data',
    label:       'Use trip data',
    description: 'Your upcoming and past trips inform which picks are relevant.',
    Icon:        Compass,
  },
  {
    key:         'use_saved_items',
    label:       'Use saved items',
    description: 'Saved places and events help Compass understand your taste.',
    Icon:        Bookmark,
  },
  {
    key:         'use_history',
    label:       'Use event & trip history',
    description: 'Places and events you have visited are excluded from picks.',
    Icon:        Clock,
  },
  {
    key:         'show_buddy_recommendations',
    label:       'Show buddy recommendations',
    description: 'Compass may suggest travel buddies that match your profile.',
    Icon:        Users,
  },
  {
    key:         'show_people_recommendations',
    label:       'Show people recommendations',
    description: 'Compass may suggest travelers to follow.',
    Icon:        Users,
  },
  {
    key:         'allow_smart_notifications',
    label:       'Smart notifications',
    description: 'Compass can send a nudge when a time-sensitive pick appears.',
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
  const { settings, stored, loading, saving, retry, updateSetting, resetPersonalisation, runDecision } =
    useCompassSettings(isVisible);

  const handleToggle = useCallback(
    async (key: keyof CompassSettings, value: boolean) => {
      if (await updateSetting(key, value) === false)
        Alert.alert('Check your settings', 'We could not confirm the change. Review the refreshed settings before trying again.');
    },
    [updateSetting],
  );

  async function handleReset() {
    Alert.alert(
      'Reset personalisation',
      'Clear recent context, learned category weights and ignored items? Your interests, data settings and feedback history will stay as they are.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            const r = await resetPersonalisation();
            if (r === undefined) return;
            if (r) {
              Alert.alert('Done', 'Compass personalisation has been reset.');
            } else {
              Alert.alert('Reset incomplete', 'Some data may already be cleared. Try resetting again.');
            }
          },
        },
      ],
    );
  }

  return (
    <CompassPage
      title="Compass Settings"
      onBack={() => returnToPreviousScreen('/compass-preferences')}
      right={saving ? <ActivityIndicator accessible accessibilityLabel="Saving changes" size="small" color={brand.ink} /> : null}
    >
      <SettingsSection
        title="Data use"
        subtitle="Choose which signals Compass can use to personalise your recommendations. All signals are processed on our servers. Nothing is sold to third parties."
      >
        {loading ? (
          <RowsWaiting label="Loading settings" />
        ) : !settings ? (
          <View style={s.unread}>
            <Text accessibilityLiveRegion="polite" style={s.unreadText}>Settings unavailable.</Text>
            <SettingsButton small tone="ink" label="Retry settings" onPress={retry} disabled={saving} />
          </View>
        ) : (
          SETTINGS.map(({ key, label, description, Icon }, i) => (
            <React.Fragment key={key}>
              {i ? <SettingsDivider /> : null}
              <SettingsRow
                icon={<Icon size={19} strokeWidth={2.2} color={brand.ink} />}
                title={label}
                subtitle={description}
                right={
                  <SettingsSwitch
                    accessibilityLabel={label}
                    accessibilityRole="switch" accessibilityState={{ checked: settings[key] === true, disabled: saving }}
                    value={settings[key] === true}
                    onValueChange={(v) => handleToggle(key, v)}
                    disabled={saving}
                  />
                }
              />
            </React.Fragment>
          ))
        )}
      </SettingsSection>

      {stored === false && settings?.use_history && (
        <SettingsSection>
          <SettingsRow
            title="Confirm history setting"
            subtitle="Save this default before choosing whether to share history with Pulse or Trips."
            disabled={saving}
            onPress={() => handleToggle('use_history', true)}
          />
        </SettingsSection>
      )}
      {!loading && <SurfaceConsent historyEnabled={settings?.use_history === true && stored !== false}
        disabled={saving} runDecision={runDecision} />}

      <SettingsSection title="Personalisation data">
        <SettingsRow
          danger
          icon={<RotateCcw size={19} strokeWidth={2.2} color="#B3261E" />}
          title="Reset personalisation"
          subtitle="Clears recent context, learned category weights and ignored items. Keeps your interests, data settings and feedback history."
          disabled={saving || loading || !settings}
          onPress={handleReset}
          chevron={false}
        />
      </SettingsSection>
    </CompassPage>
  );
}

const s = StyleSheet.create({
  unread: { padding: space.xl, gap: space.lg, alignItems: 'flex-start' },
  unreadText: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
});
