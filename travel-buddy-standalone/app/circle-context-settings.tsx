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
  View, Text, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { PauseCircle } from 'lucide-react-native';
import { brand } from '../src/theme/brand.ts';
import { PanelMessage, RadioMark, SettingsButton, SettingsNote, SettingsRow, SettingsScreen, SettingsSection, SettingsSwitch } from '../src/components/settings/SettingsUI.tsx';
import {
  getCircleContextSettings,
  patchCircleContextSettings,
  pauseCircleContext,
  resumeCircleContext,
  type CircleContextSettings,
  type VisibilityMode,
} from '../src/services/circle';
import { useSession } from '../src/context/SessionContext';

const VISIBILITY_OPTIONS: Array<{ value: VisibilityMode | 'off'; label: string; sub: string }> = [
  {
    value: 'off',
    label: 'Off for this context',
    sub: 'You will not appear in this trip or event\'s circle',
  },
  {
    value: 'status_only',
    label: 'Status only',
    sub: 'Co-travelers see your status (e.g. Active, Arrived), no location',
  },
  {
    value: 'approximate_area',
    label: 'Approximate area',
    sub: 'Co-travelers see a neighborhood or district label you set',
  },
  {
    value: 'venue_checkin',
    label: 'Venue check-in',
    sub: 'Co-travelers see your venue name when you actively check in',
  },
];

type EffectiveMode = VisibilityMode | 'off' | 'default';

export default function CircleContextSettingsScreen() {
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
      showAlert('There was a problem', 'Could not update pause. Try again.');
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
      showAlert('Not available', 'Precise live mode is not available in this version.');
    } else {
      showAlert('There was a problem', 'Could not save. Please try again.');
    }
  }

  const current = effectiveMode();
  const title = contextLabel || (contextType === 'trip' ? 'Trip' : 'Event');

  function goBack() {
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
  }

  return (
    <SettingsScreen title="Circle sharing" subtitle={title} onBack={goBack} backLabel="Back"
      right={saving ? <ActivityIndicator size="small" color={brand.ink} /> : null}>
      {loading ? (
        <View style={s.wait}>
          <ActivityIndicator color={brand.ink} />
        </View>
      ) : loadError || !settings ? (
        <PanelMessage onRetry={live && loadError ? load : undefined}>
          {live ? 'Failed to load settings.' : 'Sign in to manage Circle settings.'}
        </PanelMessage>
      ) : (
        <>
          {settings.paused && (
            <SettingsNote icon={PauseCircle} tone="on">
              Sharing is paused for this {contextType}.
              {settings.pausedUntil
                ? ` Until ${new Date(settings.pausedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
                : ''}
            </SettingsNote>
          )}

          <SettingsSection
            title="Sharing level"
            subtitle={`Override your global default for this ${contextType} only.${current === 'default' ? ' Currently using your global default.' : ''}`}
          >
            {VISIBILITY_OPTIONS.map((opt) => (
              <SettingsRow
                accessibilityState={{ selected: Boolean(current === opt.value) }}
                key={opt.value}
                title={opt.label}
                subtitle={opt.sub}
                right={<RadioMark on={current === opt.value} />}
                onPress={() => { void handleModeSelect(opt.value as VisibilityMode | 'off'); }}
                disabled={saving}
              />
            ))}
          </SettingsSection>
          {current === 'default' ? (
            <Text style={s.default}>Using global default: no override set</Text>
          ) : (
            <SettingsButton label="Reset to global default" onPress={() => { void handleResetToDefault(); }} disabled={saving} />
          )}

          <SettingsSection>
            <SettingsRow
              title="Pause sharing" /* one name in both states: a switch that is on beside "Resume sharing" read as if sharing were on */
              subtitle={settings.paused
                ? 'You are hidden from this circle. Turn off to be visible again.'
                : 'Temporarily hide yourself from this circle without turning it off'}
              right={(
                <SettingsSwitch
                  accessibilityState={{ checked: settings.paused, disabled: saving }}
                  accessibilityLabel="Pause sharing in this circle"
                  value={settings.paused}
                  onValueChange={handlePauseToggle}
                  disabled={saving}
                />
              )}
            />
          </SettingsSection>

          <Text style={s.foot}>
            This override applies to this {contextType} only.
            Your global default is used for all other circles.
            Your exact GPS coordinates are never shared.
          </Text>
        </>
      )}
    </SettingsScreen>
  );
}

const s = StyleSheet.create({
  wait: { paddingVertical: 60, alignItems: 'center' },
  default: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  foot: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 24 },
});
