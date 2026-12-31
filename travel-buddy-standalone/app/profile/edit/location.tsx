/**
 * Location & Availability — Edit Profile & Settings sub-page.
 *
 * Absorbs the legacy app/settings/location.tsx (location mode, per-feature
 * visibility overrides, Safe Return, hotel/stay blur, trusted circle) AND
 * app/settings/find-your-circle.tsx (global toggle + consent sheet + per-type
 * defaults + pause). Both source screens save immediately (per-toggle), so we
 * preserve that behavior — there is no batched SaveBar here.
 */
import { MapPrivacySection } from '../../../src/components/map/MapPrivacySection.tsx';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, Pressable, ScrollView, ActivityIndicator, StyleSheet, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useNavigation } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import {
  MapPin, Navigation, EyeOff, Users, PauseCircle, Eye, ShieldCheck,
} from 'lucide-react-native';
import {
  PanelMessage, RadioMark, SettingsButton, SettingsNote, SettingsScreen, SettingsSection, SettingsRow, SettingsDivider, SettingsSwitch, ToggleRow,
} from '../../../src/components/settings/SettingsUI';
import { Modal } from '../../../src/components/ui/Modal.tsx';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { space } from '../../../src/theme/tokens';
import {
  getMyLocationPrivacy,
  type CrewShareInView,
  type LocationMode,
  type LocationVisibility,
  type LocationPrivacy,
} from '../../../src/services/map';
import {
  getCircleSettings,
  patchCircleSettings,
  pauseAllCircleSharing,
  type CircleSettings,
  type ContextSharingDefault,
} from '../../../src/services/circle';
import { FindYourCircleConsentSheet } from '../../../src/components/FindYourCircleConsentSheet';
import { engagesInvisibleMode, INVISIBLE_MODE_NOTICE, INVISIBLE_MODE_SAVING, PAUSE_SHARING_SUBTITLE, PAUSE_UNKNOWN } from '../../../src/features/telegraph/presence/invisibleMode'; import { changeLocationPrivacy } from '../../../src/services/changeLocationPrivacy.ts';
import { useSession } from '../../../src/context/SessionContext'; import { CrewSharesInView } from '../../../src/features/trips/crew/CrewSharesInView';
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary';
import { discoveryDefault, discoveryLine, pulseDefault, pulseLine, VISIBILITY_LABELS } from '../../../src/lib/locationModeWords.ts'; import { errorCopy } from '../../../src/lib/errorCopy.ts';

// ── Location constants (verbatim from settings/location.tsx) ────────────────

const MODE_INFO: Record<LocationMode, { label: string; description: string }> = {
  off: {
    label: 'Off',
    description: 'Hides your location as Pause sharing does. Discovery and Pulse show destination content only.',
  },
  city_only: {
    label: 'City only',
    description: 'Only your city is used. Great for discovery without sharing your neighborhood.',
  },
  nearby: {
    label: 'Nearby',
    description: 'Your neighborhood is used for nearby discovery and pulse. No exact location.',
  },
  live_during_activity: {
    label: 'Live during activity',
    description: "Your approximate location is shown only while a trip, event or meetup you joined is running. Otherwise only your city. A meetup that isn't part of a trip doesn't count.",
  },
  trusted_circle_live: {
    label: 'Trusted circle',
    description: "Only your trusted circle can see your approximate location, and only while sharing with them is on. Other travelers don't see you on the map.",
  },
};

const VISIBILITY_DESCRIPTIONS: Record<LocationVisibility, string> = {
  city_only:    'Only city name is shown on posts.',
  neighborhood: 'Neighborhood label shown (no exact address).',
  venue_tagged: 'Venue name shown if tagged.',
  exact_hidden: 'Location type shown but no specific area.',
  no_location:  'No location info on posts.',
};

const ORDERED_MODES: LocationMode[] = ['off', 'city_only', 'nearby', 'live_during_activity', 'trusted_circle_live'];
const ORDERED_VISIBILITY: LocationVisibility[] = ['city_only', 'neighborhood', 'venue_tagged', 'exact_hidden', 'no_location'];

// ── Find Your Circle constants (verbatim from settings/find-your-circle.tsx) ─

const CONTEXT_OPTIONS: Array<{ value: ContextSharingDefault; label: string; sub: string }> = [
  { value: 'off', label: 'Off', sub: 'You will not appear in circles for this type' },
  { value: 'status_only', label: 'Status only', sub: 'Co-travelers see your status (e.g. Active), no location' },
  { value: 'approximate_area', label: 'Approximate area', sub: 'Co-travelers see a neighborhood label you set' },
  { value: 'venue_checkin', label: 'Venue check-in', sub: 'Co-travelers see your venue name when you check in' },
];

// ── Location prefs hook (verbatim save semantics from settings/location.tsx) ─

/** 'hiding': on its way to the server, which has not confirmed it. 'lost': nobody could find out what is stored. */
type Unsure = 'no' | 'hiding' | 'lost';
function useLocationPrefs() {
  const [prefs, setPrefs] = useState<LocationPrivacy | null>(null);
  const [loading, setLoading] = useState(true);
  // True when the read came back unreadable. Distinct from `prefs === null`
  // before the first load resolves: this is "we asked and could not find out",
  // and the screen must say so rather than show fabricated switch positions.
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false); const [unsure, setUnsure] = useState<Unsure>('no');
  const saveLock = useRef(false); const [sharesInView, setSharesInView] = useState<CrewShareInView[] | null>([]); // by the last change; null: not known
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    const p = await getMyLocationPrivacy();
    if (p) { setPrefs(p); setUnsure('no'); }
    else { setPrefs(null); setLoadError(true); }
    setLoading(false);
  }, []);

  useEffect(() => {
    let alive = true;
    getMyLocationPrivacy().then((p) => {
      if (!alive) return;
      if (p) setPrefs(p);
      else { setPrefs(null); setLoadError(true); }
      setLoading(false);
    });
    return () => { alive = false; };
  }, []); useReadAgainOnFocus((p) => { if (!saveLock.current) { setPrefs(p); setLoadError(false); setUnsure('no'); } });

  const save = useCallback(async (patch: Partial<LocationPrivacy>) => {
    if (!prefs) return;
    if (saveLock.current) return;
    saveLock.current = true;
    const next = { ...prefs, ...patch }; setPrefs(next);
    if (!engagesInvisibleMode(prefs) && engagesInvisibleMode(next)) setUnsure('hiding');
    setSaving(true);
    try {
      const change = await changeLocationPrivacy(prefs, patch); setPrefs(change.prefs); setUnsure(change.prefs ? 'no' : 'lost');
      if (change.shares !== undefined) setSharesInView(change.shares);
      if (change.outcome === 'refused') Alert.alert('Save failed', errorCopy(change.message, 'Could not save preferences. Please try again.'));
      else if (change.outcome === 'unconfirmed' && change.prefs) Alert.alert('Change not confirmed', 'The switches show what is stored now. Look again in a moment, or try again.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }, [prefs]);

  return { prefs, loading, loadError, saving, save, reload: load, sharesInView, unsure };
}

// ── OptionSheet ─────────────────────────────────────────────────────────────

interface OptionItem { key: string; label: string; desc: string; selected: boolean; }

/** In a window of its own. Drawn as the last thing on this long page it opened far below the row that was pressed. */
function OptionSheet({
  title, options, onSelect, onClose,
}: { title: string; options: OptionItem[]; onSelect: (k: string) => void; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={sx.sheetOverlay} accessibilityViewIsModal>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View style={sx.sheet}>
          <ScrollView contentContainerStyle={[sx.sheetBody, { paddingBottom: Math.max(insets.bottom, space.lg) + space.sm }]}>
            <Text style={sx.sheetTitle} accessibilityRole="header">{title}</Text>
            <View style={sx.sheetPanel}>
              {options.map((opt, i) => (
                <React.Fragment key={opt.key}>
                  {i > 0 && <SettingsDivider />}
                  <ChoiceRow label={opt.label} detail={opt.desc} chosen={opt.selected} onPress={() => onSelect(opt.key)} />
                </React.Fragment>
              ))}
            </View>
            <SettingsButton label="Close" onPress={onClose} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** One of several to choose from: read out as "name: what it does". */
function ChoiceRow({ label, detail, chosen, onPress, disabled }: {
  label: string; detail: string; chosen: boolean; onPress: () => void; disabled?: boolean;
}) {
  return (
    <SettingsRow
      title={label}
      subtitle={detail}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityLabel={`${label}: ${detail}`}
      accessibilityState={{ checked: chosen }}
      right={<RadioMark on={chosen} />}
    />
  );
}

// ── Circle default picker ────────────────────────────────────────────────────

function DefaultPicker({
  value, onChange, disabled,
}: { value: ContextSharingDefault; onChange: (v: ContextSharingDefault) => void; disabled: boolean }) {
  return (
    <>
      {CONTEXT_OPTIONS.map((opt, i) => (
        <React.Fragment key={opt.value}>
          {i > 0 && <SettingsDivider />}
          <ChoiceRow label={opt.label} detail={opt.sub} chosen={value === opt.value} onPress={() => onChange(opt.value)} disabled={disabled} />
        </React.Fragment>
      ))}
    </>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────

export default function LocationAvailabilityScreen() {
  return (
    <ScreenErrorBoundary>
      <LocationAvailabilityScreenInner />
    </ScreenErrorBoundary>
  );
}

function LocationAvailabilityScreenInner() {
  const {
    prefs, loading: locLoading, loadError: locLoadError, saving: locSaving, save,
    reload: reloadLocationPrefs, sharesInView, unsure,
  } = useLocationPrefs();

  // Find Your Circle state (verbatim wiring from settings/find-your-circle.tsx)
  const { isAuthed, configured } = useSession();
  const live = configured && isAuthed;
  const [circleLoading, setCircleLoading] = useState(true);
  const [circleSaving, setCircleSaving] = useState(false);
  const [circleLoadError, setCircleLoadError] = useState(false);
  const [settings, setSettings] = useState<CircleSettings | null>(null);
  const [consentSheetVisible, setConsentSheetVisible] = useState(false);
  const [pendingEnable, setPendingEnable] = useState(false);

  const loadCircle = useCallback(async (silent = false) => {
    if (!live) { setCircleLoading(false); return; }
    if (!silent) setCircleLoading(true);
    setCircleLoadError(false);
    const res = await getCircleSettings();
    setCircleLoading(false);
    if (res.ok) setSettings(res.data);
    else setCircleLoadError(true);
  }, [live]);

  useEffect(() => { loadCircle(); }, [loadCircle]);
  useReadAfterLeaving(useCallback(() => { void loadCircle(true); }, [loadCircle])); // "Pause all" is on another page

  const [showModeSheet, setShowModeSheet] = useState(false);
  const [showPulseSheet, setShowPulseSheet] = useState(false);
  const [showDiscoverySheet, setShowDiscoverySheet] = useState(false);

  async function applyPatch(patch: Parameters<typeof patchCircleSettings>[0]) {
    setCircleSaving(true);
    const res = await patchCircleSettings(patch);
    setCircleSaving(false);
    if (res.ok) setSettings(res.data);
    else if (res.status === 409) loadCircle();
    else Alert.alert('There was a problem', 'Could not save. Please try again.');
  }

  async function handleGlobalToggle(value: boolean) {
    if (!settings) return;
    if (value) {
      if (!settings.consentedAt) {
        setPendingEnable(true);
        setConsentSheetVisible(true);
        return;
      }
      await applyPatch({ globalEnabled: true });
    } else {
      await applyPatch({ globalEnabled: false });
    }
  }

  async function handleConsentAccept(consentVersion: string) {
    setConsentSheetVisible(false);
    setPendingEnable(false);
    await applyPatch({ globalEnabled: true, consentVersion });
  }

  function handleConsentDismiss() {
    setConsentSheetVisible(false);
    setPendingEnable(false);
  }

  async function handlePauseToggle(value: boolean) {
    if (!settings) return;
    if (value) {
      setCircleSaving(true);
      const res = await pauseAllCircleSharing();
      setCircleSaving(false);
      if (res.ok) setSettings(res.data);
      else Alert.alert('There was a problem', 'Could not pause sharing. Try again.');
    } else {
      await applyPatch({ isPaused: false });
    }
  }

  const savingIndicator = (locSaving || circleSaving)
    ? <ActivityIndicator size="small" color={brand.ink} />
    : null;

  if (locLoading || circleLoading) {
    return (
      <SettingsScreen title="Location & Availability" subtitle="Location sharing, Find Your Circle">
        <View style={sx.loading}>
          <ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" />
        </View>
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen
      title="Location & Availability"
      subtitle="Location sharing, Find Your Circle"
      right={savingIndicator}
    >
      {/* Location prefs could not be read. Reuses this screen's own absence
          idiom (see the Find Your Circle branch below) rather than showing
          switch positions the server never asserted. */}
      {!prefs && (
        <SettingsSection title="Location Sharing">
          <PanelMessage onRetry={locLoadError || unsure === 'lost' ? reloadLocationPrefs : undefined}>
            {unsure === 'lost' ? PAUSE_UNKNOWN : locLoadError ? 'Failed to load settings.' : 'Sign in to manage location sharing.'}
          </PanelMessage>
        </SettingsSection>
      )}

      {prefs && (
        <>
          {/* Sharing pause */}
          <SettingsSection title="Sharing">
            <ToggleRow
              title="Pause sharing"
              subtitle={PAUSE_SHARING_SUBTITLE}
              value={prefs.sharingPaused}
              onValueChange={(v) => save({ sharingPaused: v })}
              switchTestID="location-pause-sharing-switch"
            />
            {/* Lead ruling P-T1: invisible mode hides availability from everyone, crew included — say so while it is on. */}
            {engagesInvisibleMode(prefs) && (
              <Text style={sx.invisibleNotice} testID={unsure === 'hiding' ? 'location-invisible-mode-saving' : 'location-invisible-mode-notice'} accessibilityRole="text">
                {unsure === 'hiding' ? INVISIBLE_MODE_SAVING : INVISIBLE_MODE_NOTICE}
              </Text>
            )}
            <CrewSharesInView shares={sharesInView} />
          </SettingsSection>

          {/* Location mode */}
          <SettingsSection title="Location Mode">
            <SettingsRow
              icon={<ModeIcon mode={prefs.locationMode} />}
              title={MODE_INFO[prefs.locationMode].label}
              subtitle={MODE_INFO[prefs.locationMode].description}
              onPress={() => setShowModeSheet(true)}
            />
            {prefs.locationMode === 'trusted_circle_live' && (
              <>
                {/* The mode alone shows the circle nothing: that is this switch, the same as under Trusted Circle below. */}
                <SettingsDivider />
                <ToggleRow
                  title="Share with your trusted circle"
                  subtitle={engagesInvisibleMode(prefs) ? "You're hidden now, so your circle sees nothing."
                    : prefs.trustedCircleShare ? 'On. Your circle sees your approximate location.'
                    : "Off. Your circle doesn't see your location until you switch this on."}
                  value={prefs.trustedCircleShare}
                  onValueChange={(v) => save({ trustedCircleShare: v })}
                  switchTestID="location-mode-circle-switch"
                />
              </>
            )}
          </SettingsSection>

          {/* Feature visibility overrides */}
          <SettingsSection
            title="Feature Visibility"
            subtitle="Override default visibility for specific features"
          >
            <SettingsRow
              title="Pulse posts"
              subtitle={pulseLine(prefs.locationMode, prefs.sharingPaused, prefs.pulseVisibility)}
              onPress={() => setShowPulseSheet(true)}
            />
            <SettingsDivider />
            <SettingsRow
              title="Discovery"
              subtitle={discoveryLine(prefs.locationMode, prefs.discoveryVisibility)}
              onPress={() => setShowDiscoverySheet(true)}
            />
          </SettingsSection>

          {/* Safety */}
          <SettingsSection title="Safety">
            <ToggleRow
              title="Safe Return"
              subtitle="Enable location-based safety sessions for meetups"
              value={prefs.safeReturnEnabled}
              onValueChange={(v) => save({ safeReturnEnabled: v })}
            />
            <SettingsDivider />
            <ToggleRow
              title="Privacy blur near stays"
              subtitle="Auto-cap posts near your accommodation to neighborhood only"
              value={prefs.hotelBlurEnabled}
              onValueChange={(v) => save({ hotelBlurEnabled: v })}
            />
          </SettingsSection>

          {/* Trusted circle */}
          <SettingsSection title="Trusted Circle">
            <ToggleRow
              title="Live share with trusted circle"
              subtitle="Share your approximate location with your trusted circle members"
              value={prefs.trustedCircleShare}
              onValueChange={(v) => save({ trustedCircleShare: v })}
            />
            {/* This said "Trusted circle management coming soon", but /circle
                (MyCircleMembersPanel) already invites and removes circle members. */}
            <SettingsDivider />
            <SettingsRow
              icon={<Users size={20} color={brand.ink} strokeWidth={2.2} />}
              title="Manage your trusted circle"
              subtitle="See, invite, or remove the people in your circle"
              onPress={() => router.push('/circle' as any)}
            />
          </SettingsSection>

          <SettingsNote icon={ShieldCheck}>
            Your exact GPS coordinates are never shared publicly. A place you add to a post can be
            shown by its name.
          </SettingsNote>
        </>
      )}

      {/* Find Your Circle */}
      {!live ? (
        <SettingsSection title="Find Your Circle">
          <PanelMessage>Sign in to manage Find Your Circle.</PanelMessage>
        </SettingsSection>
      ) : circleLoadError || !settings ? (
        <SettingsSection title="Find Your Circle">
          <PanelMessage onRetry={() => { void loadCircle(); }}>Failed to load settings.</PanelMessage>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection title="Find Your Circle">
            <ToggleRow
              title="Find Your Circle"
              subtitle={
                settings.globalEnabled
                  ? (settings.isPaused
                    ? 'Paused. No one can see you right now'
                    : 'On. Co-travelers in your trips and events can see you')
                  : 'Off. No one can see your status in any circle'
              }
              value={settings.globalEnabled}
              onValueChange={handleGlobalToggle}
              disabled={circleSaving || pendingEnable}
            />
          </SettingsSection>

          {settings.globalEnabled && (
            <>
              {settings.isPaused && (
                <SettingsNote tone="on" icon={PauseCircle}>
                  All sharing paused. No co-traveler can see you right now.
                </SettingsNote>
              )}

              <SettingsSection title="Sharing Pause">
                <SettingsRow
                  icon={<PauseCircle size={20} color={brand.ink} strokeWidth={2.2} />}
                  // One name in both states: "Resume sharing" beside a switch that is on read as if sharing were on.
                  title="Pause all sharing"
                  subtitle={settings.isPaused
                    ? 'On. Switch it off to become visible again in all your circles'
                    : 'Instantly hide yourself from all circles'}
                  right={
                    <SettingsSwitch
                      accessibilityState={{ checked: settings.isPaused, disabled: circleSaving }}
                      accessibilityLabel="Pause sharing in all circles"
                      value={settings.isPaused}
                      onValueChange={handlePauseToggle}
                      disabled={circleSaving}
                    />
                  }
                />
              </SettingsSection>

              <SettingsSection
                title="Trip Sharing Default"
                subtitle="Default level of detail shared in trip circles. Can be overridden per trip."
              >
                <DefaultPicker
                  value={settings.tripSharingDefault}
                  onChange={(v) => applyPatch({ tripSharingDefault: v })}
                  disabled={circleSaving}
                />
              </SettingsSection>

              <SettingsSection
                title="Event Sharing Default"
                subtitle="Default level of detail shared in event circles. Can be overridden per event."
              >
                <DefaultPicker
                  value={settings.eventSharingDefault}
                  onChange={(v) => applyPatch({ eventSharingDefault: v })}
                  disabled={circleSaving}
                />
              </SettingsSection>
            </>
          )}
        </>
      )}

      <MapPrivacySection />
      {/* Who Can See Me — screen stays */}
      <SettingsSection title="Visibility">
        <SettingsRow
          icon={<Users size={20} color={brand.ink} strokeWidth={2.2} />}
          title="Who Can See Me"
          subtitle="See who in each trip and event can view your status"
          onPress={() => router.push('/profile/edit/who-can-see-me' as any)}
        />
      </SettingsSection>

      <SettingsNote icon={ShieldCheck}>
        Your Circle only includes people already in the same trip or event as you.
        Followers and other users cannot see your status. Your exact GPS coordinates are never shared.
      </SettingsNote>

      {/* Sheets */}
      {showModeSheet && (
        <OptionSheet
          title="Location Mode"
          options={ORDERED_MODES.map((m) => ({
            key: m,
            label: MODE_INFO[m].label,
            desc: MODE_INFO[m].description,
            selected: prefs?.locationMode === m,
          }))}
          onSelect={(k) => { save({ locationMode: k as LocationMode }); setShowModeSheet(false); }}
          onClose={() => setShowModeSheet(false)}
        />
      )}

      {showPulseSheet && prefs && (
        <OptionSheet
          title="Pulse Visibility"
          options={[
            { key: '__inherit__', label: 'Default', desc: pulseDefault(prefs.locationMode, prefs.sharingPaused), selected: !prefs.pulseVisibility },
            ...ORDERED_VISIBILITY.map((v) => ({
              key: v,
              label: VISIBILITY_LABELS[v],
              desc: VISIBILITY_DESCRIPTIONS[v],
              selected: prefs.pulseVisibility === v,
            })),
          ]}
          onSelect={(k) => {
            save({ pulseVisibility: k === '__inherit__' ? null : (k as LocationVisibility) });
            setShowPulseSheet(false);
          }}
          onClose={() => setShowPulseSheet(false)}
        />
      )}

      {showDiscoverySheet && prefs && (
        <OptionSheet
          title="Discovery Visibility"
          options={[
            { key: '__inherit__', label: 'Default (follow mode)', desc: discoveryDefault(prefs.locationMode), selected: !prefs.discoveryVisibility },
            ...ORDERED_VISIBILITY.slice(0, 3).map((v) => ({
              key: v,
              label: VISIBILITY_LABELS[v],
              desc: VISIBILITY_DESCRIPTIONS[v],
              selected: prefs.discoveryVisibility === v,
            })),
          ]}
          onSelect={(k) => {
            save({ discoveryVisibility: k === '__inherit__' ? null : (k as LocationVisibility) });
            setShowDiscoverySheet(false);
          }}
          onClose={() => setShowDiscoverySheet(false)}
        />
      )}

      {settings && (
        <FindYourCircleConsentSheet
          visible={consentSheetVisible}
          consentVersion={settings.currentConsentVersion}
          onAccept={handleConsentAccept}
          onDismiss={handleConsentDismiss}
        />
      )}
    </SettingsScreen>
  );
}

function ModeIcon({ mode }: { mode: LocationMode }) {
  const c = mode === 'off' ? brand.secondary : brand.ink;
  if (mode === 'off') return <EyeOff size={20} color={c} strokeWidth={2.2} />;
  if (mode === 'city_only') return <MapPin size={20} color={c} strokeWidth={2.2} />;
  if (mode === 'trusted_circle_live') return <Users size={20} color={c} strokeWidth={2.2} />;
  if (mode === 'live_during_activity' || mode === 'nearby') return <Navigation size={20} color={c} strokeWidth={2.2} />;
  return <Eye size={20} color={c} strokeWidth={2.2} />;
}

const sx = StyleSheet.create({
  loading: { paddingVertical: 80, alignItems: 'center' },
  invisibleNotice: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: brand.ink, paddingHorizontal: space.lg, paddingBottom: space.lg },

  sheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%', maxWidth: 560, maxHeight: '88%', backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, overflow: 'hidden',
  },
  sheetBody: { paddingHorizontal: space.xl, paddingTop: space.xl, gap: space.lg },
  sheetTitle: { ...voice.section, color: brand.ink },
  sheetPanel: { backgroundColor: brand.soft, borderRadius: corner.tile, overflow: 'hidden' },
});

/** Compass Preferences changes the same setting. When this screen comes back, it shows what is stored now. */
function useReadAgainOnFocus(show: (prefs: LocationPrivacy) => void) {
  const navigation = useNavigation(), latest = useRef(show);
  useEffect(() => { latest.current = show; });
  useEffect(() => {
    let first = true;
    return navigation.addListener('focus', () => {
      if (first) { first = false; return; }
      void getMyLocationPrivacy().then((p) => { if (p) latest.current(p); });
    });
  }, [navigation]);
}
