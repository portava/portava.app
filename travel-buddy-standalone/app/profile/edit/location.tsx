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
import { View, Text, Pressable, Switch, ActivityIndicator, StyleSheet, Alert } from 'react-native';
import { router, useNavigation } from 'expo-router';
import { useReadAfterLeaving } from '../../../src/hooks/useRefreshOnReturn.ts';
import {
  MapPin, Navigation, EyeOff, Users, PauseCircle, PlayCircle, Eye,
} from 'lucide-react-native'; import { ChevronRight } from '../../../src/components/icons/directional';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider, ToggleRow,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t, icon, dot} from '../../../src/theme/tokens';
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
import { ScreenErrorBoundary } from '@/components/ScreenErrorBoundary'; import { tr, labelled } from '../../../src/i18n/index.ts';

// ── Location constants (verbatim from settings/location.tsx) ────────────────

const MODE_INFO: Record<LocationMode, { label: string; description: string }> = {
  off: {
    label: tr('common.off'),
    description: tr('profile.hidesLocationPauseSharingDoesDiscovery'),
  },
  city_only: {
    label: tr('profile.cityOnly'),
    description: tr('profile.onlyCityUsedGreatDiscoveryWithoutSharing'),
  },
  nearby: {
    label: tr('profile.nearby'),
    description: tr('profile.yourNeighborhoodUsedNearbyDiscovery'),
  },
  live_during_activity: {
    label: tr('profile.liveDuringActivity'),
    description: tr('profile.approximateLocationSharedWhilePlans'),
  },
  trusted_circle_live: {
    label: tr('profile.trustedCircle'),
    description: tr('profile.approximateLocationSharedTrustedCircle'),
  },
};

const VISIBILITY_LABELS: Record<LocationVisibility, string> = {
  city_only:    tr('profile.cityOnly'),
  neighborhood: tr('profile.neighborhood'),
  venue_tagged: tr('profile.venueTagged'),
  exact_hidden: tr('profile.exactHidden'),
  no_location:  tr('profile.noLocation'),
};

const VISIBILITY_DESCRIPTIONS: Record<LocationVisibility, string> = {
  city_only:    tr('profile.onlyCityNameShownPosts'),
  neighborhood: tr('profile.neighborhoodLabelShownNoExactAddress'),
  venue_tagged: tr('profile.venueNameShownIfTagged'),
  exact_hidden: tr('profile.locationTypeShownButNoSpecificArea'),
  no_location:  tr('profile.noLocationInfoPosts'),
};

const ORDERED_MODES: LocationMode[] = ['off', 'city_only', 'nearby', 'live_during_activity', 'trusted_circle_live'];
const ORDERED_VISIBILITY: LocationVisibility[] = ['city_only', 'neighborhood', 'venue_tagged', 'exact_hidden', 'no_location'];

// ── Find Your Circle constants (verbatim from settings/find-your-circle.tsx) ─

const CONTEXT_OPTIONS: Array<{ value: ContextSharingDefault; label: string; sub: string }> = [
  { value: 'off', label: tr('common.off'), sub: tr('profile.youWillNotAppearCirclesType') },
  { value: 'status_only', label: tr('profile.statusOnly'), sub: tr('profile.coTravelersSeeStatusEGActive') },
  { value: 'approximate_area', label: tr('profile.approximateArea'), sub: tr('profile.coTravelersSeeNeighbourhoodLabelSet') },
  { value: 'venue_checkin', label: tr('profile.venueCheckIn'), sub: tr('profile.coTravelersSeeVenueNameWhenCheck') },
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
      if (change.outcome === 'refused') Alert.alert(tr('profile.saveFailed'), tr('profile.couldNotSavePreferencesPleaseTryAgain'));
      else if (change.outcome === 'unconfirmed' && change.prefs) Alert.alert(tr('profile.changeNotConfirmed'), tr('profile.theSwitchesShowWhatStoredNowLook'));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }, [prefs]);

  return { prefs, loading, loadError, saving, save, reload: load, sharesInView, unsure };
}

// ── OptionSheet ─────────────────────────────────────────────────────────────

interface OptionItem { key: string; label: string; desc: string; selected: boolean; }

function OptionSheet({
  title, options, onSelect, onClose,
}: { title: string; options: OptionItem[]; onSelect: (k: string) => void; onClose: () => void }) {
  return (
    <View style={sx.sheetOverlay} accessibilityViewIsModal>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
      <View style={sx.sheet}>
        <Text style={sx.sheetTitle} accessibilityRole="header">{title}</Text>
        {options.map((opt, i) => (
          <React.Fragment key={opt.key}>
            {i > 0 && <View style={sx.sheetDivider} />}
            <Pressable
              style={sx.sheetRow}
              onPress={() => onSelect(opt.key)}
              accessibilityRole="radio"
              accessibilityLabel={labelled(opt.label, opt.desc)}
              accessibilityState={{ checked: opt.selected }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[sx.sheetOptionLabel, opt.selected && sx.sheetOptionSelected]}>{opt.label}</Text>
                <Text style={sx.sheetOptionDesc}>{opt.desc}</Text>
              </View>
              {opt.selected && <View style={sx.checkDot} />}
            </Pressable>
          </React.Fragment>
        ))}
        <Pressable style={sx.sheetRow} accessibilityRole="button" onPress={onClose}>
          <Text style={sx.sheetOptionLabel}>{tr('common.close')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ── Circle default picker (chip-style radio, re-skinned) ─────────────────────

function DefaultPicker({
  value, onChange, disabled,
}: { value: ContextSharingDefault; onChange: (v: ContextSharingDefault) => void; disabled: boolean }) {
  return (
    <View style={{ gap: space.sm }}>
      {CONTEXT_OPTIONS.map((opt) => {
        const active = value === opt.value;
        return (
          <Pressable
            key={opt.value}
            style={[sx.radioRow, active && sx.radioRowActive]}
            onPress={() => onChange(opt.value)}
            disabled={disabled}
            accessibilityRole="radio"
            accessibilityLabel={labelled(opt.label, opt.sub)}
            accessibilityState={{ checked: active }}
          >
            <View style={[sx.radio, active && sx.radioChecked]} />
            <View style={{ flex: 1 }}>
              <Text style={sx.radioLabel}>{opt.label}</Text>
              <Text style={sx.radioSub}>{opt.sub}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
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
    else Alert.alert(tr('common.error'), tr('profile.couldNotSavePleaseTryAgain'));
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
      else Alert.alert(tr('common.error'), tr('profile.couldNotPauseSharingTryAgain'));
    } else {
      await applyPatch({ isPaused: false });
    }
  }

  const savingIndicator = (locSaving || circleSaving)
    ? <ActivityIndicator size="small" color={PP.ink} />
    : null;

  if (locLoading || circleLoading) {
    return (
      <SettingsScreen title={tr('profile.locationAvailability')} subtitle={tr('profile.locationSharingFindCircle')}>
        <View style={{ paddingVertical: space.xxxl, alignItems: 'center' }}>
          <ActivityIndicator color={PP.ink} />
        </View>
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen
      title={tr('profile.locationAvailability')}
      subtitle={tr('profile.locationSharingFindCircle')}
      right={savingIndicator}
    >
      {/* Location prefs could not be read. Reuses this screen's own absence
          idiom (see the Find Your Circle branch below) rather than showing
          switch positions the server never asserted. */}
      {!prefs && (
        <SettingsSection title={tr('profile.locationSharing')}>
          <View style={{ padding: space.lg, gap: space.md, alignItems: 'center' }}>
            <Text style={sx.errorText}>
              {unsure === 'lost' ? PAUSE_UNKNOWN : locLoadError ? tr('profile.failedToLoadSettings') : tr('profile.signManageLocationSharing')}
            </Text>
            {(locLoadError || unsure === 'lost') && (
              <Pressable style={sx.retryBtn} onPress={reloadLocationPrefs}>
                <Text style={sx.retryText}>{tr('common.tryAgain')}</Text>
              </Pressable>
            )}
          </View>
        </SettingsSection>
      )}

      {prefs && (
        <>
          {/* Sharing pause */}
          <SettingsSection title={tr('profile.sharing')}>
            <ToggleRow
              title={tr('profile.pauseSharing')}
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
          <SettingsSection title={tr('profile.locationMode')}>
            <SettingsRow
              icon={<ModeIcon mode={prefs.locationMode} />}
              title={MODE_INFO[prefs.locationMode].label}
              subtitle={MODE_INFO[prefs.locationMode].description}
              onPress={() => setShowModeSheet(true)}
            />
          </SettingsSection>

          {/* Feature visibility overrides */}
          <SettingsSection
            title={tr('profile.featureVisibility')}
            subtitle={tr('profile.overrideDefaultVisibilitySpecificFeatures')}
          >
            <SettingsRow
              title={tr('profile.pulsePosts')}
              subtitle={prefs.pulseVisibility ? VISIBILITY_LABELS[prefs.pulseVisibility] : tr('profile.default', { visibilityLabel: VISIBILITY_LABELS['city_only'] })}
              onPress={() => setShowPulseSheet(true)}
            />
            <SettingsDivider />
            <SettingsRow
              title={tr('profile.discovery')}
              subtitle={prefs.discoveryVisibility ? VISIBILITY_LABELS[prefs.discoveryVisibility] : tr('profile.defaultCityOnly')}
              onPress={() => setShowDiscoverySheet(true)}
            />
          </SettingsSection>

          {/* Safety */}
          <SettingsSection title={tr('profile.safety')}>
            <ToggleRow
              title={tr('profile.safeReturn')}
              subtitle={tr('profile.enableLocationBasedSafetySessionsMeetups')}
              value={prefs.safeReturnEnabled}
              onValueChange={(v) => save({ safeReturnEnabled: v })}
            />
            <SettingsDivider />
            <ToggleRow
              title={tr('profile.privacyBlurNearStays')}
              subtitle={tr('profile.autoCapPostsNearAccommodationNeighborhood')}
              value={prefs.hotelBlurEnabled}
              onValueChange={(v) => save({ hotelBlurEnabled: v })}
            />
          </SettingsSection>

          {/* Trusted circle */}
          <SettingsSection title={tr('profile.trustedCircle2')}>
            <ToggleRow
              title={tr('profile.liveShareTrustedCircle')}
              subtitle={tr('profile.shareApproximateLocationTrustedCircle')}
              value={prefs.trustedCircleShare}
              onValueChange={(v) => save({ trustedCircleShare: v })}
            />
            {/* This said "Trusted circle management coming soon", but /circle
                (MyCircleMembersPanel) already invites and removes circle members. */}
            <SettingsDivider />
            <SettingsRow
              icon={<Users size={18} color={PP.ink} />}
              title={tr('profile.manageYourTrustedCircle')}
              subtitle={tr('profile.seeInviteRemovePeopleCircle')}
              onPress={() => router.push('/circle' as any)}
            />
          </SettingsSection>

          <Text style={sx.note}>
            {tr('profile.yourExactGpsCoordinatesNeverSharedPublicly')
}
          </Text>
        </>
      )}

      {/* Find Your Circle */}
      {!live ? (
        <SettingsSection title={tr('profile.findYourCircle')}>
          <View style={{ padding: space.lg }}>
            <Text style={sx.errorText}>{tr('profile.signManageFindCircle')}</Text>
          </View>
        </SettingsSection>
      ) : circleLoadError || !settings ? (
        <SettingsSection title={tr('profile.findYourCircle')}>
          <View style={{ padding: space.lg, gap: space.md, alignItems: 'center' }}>
            <Text style={sx.errorText}>{tr('profile.failedToLoadSettings')}</Text>
            <Pressable style={sx.retryBtn} onPress={() => { void loadCircle(); }}>
              <Text style={sx.retryText}>{tr('common.tryAgain')}</Text>
            </Pressable>
          </View>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection title={tr('profile.findYourCircle')}>
            <ToggleRow
              title={tr('profile.findYourCircle')}
              subtitle={
                settings.globalEnabled
                  ? (settings.isPaused
                    ? tr('profile.pausedNoOneCanSeeRightNow')
                    : tr('profile.onCoTravelersTripsEventsCanSee'))
                  : tr('profile.offNoOneCanSeeStatusAny')
              }
              value={settings.globalEnabled}
              onValueChange={handleGlobalToggle}
              disabled={circleSaving || pendingEnable}
            />
          </SettingsSection>

          {settings.globalEnabled && (
            <>
              {settings.isPaused && (
                <View style={sx.pauseBanner}>
                  <PauseCircle size={16} color={PP.gold} />
                  <Text style={sx.pauseBannerText}>
                    {tr('profile.allSharingPausedNoCoTravelerCan')}
                  </Text>
                </View>
              )}

              <SettingsSection title={tr('profile.sharingPause')}>
                <SettingsRow
                  icon={settings.isPaused
                    ? <PlayCircle size={18} color={PP.gold} />
                    : <PauseCircle size={18} color={PP.inkMuted} />}
                  title={settings.isPaused ? tr('profile.resumeSharing') : tr('profile.pauseAllSharing')}
                  subtitle={settings.isPaused
                    ? tr('profile.becomeVisibleAgainAllCircles')
                    : tr('profile.instantlyHideYourselfFromAllCircles')}
                  right={
                    <Switch
                      accessibilityState={{ checked: settings.isPaused, disabled: circleSaving }}
                      accessibilityLabel={tr('profile.pauseSharingAllCircles')}
                      value={settings.isPaused}
                      onValueChange={handlePauseToggle}
                      trackColor={{ true: PP.gold, false: PP.paperShadow }}
                      thumbColor="#FFFFFF"
                      disabled={circleSaving}
                    />
                  }
                />
              </SettingsSection>

              <SettingsSection
                title={tr('profile.tripSharingDefault')}
                subtitle={tr('profile.defaultLevelDetailSharedTripCircles')}
              >
                <View style={{ padding: space.md }}>
                  <DefaultPicker
                    value={settings.tripSharingDefault}
                    onChange={(v) => applyPatch({ tripSharingDefault: v })}
                    disabled={circleSaving}
                  />
                </View>
              </SettingsSection>

              <SettingsSection
                title={tr('profile.eventSharingDefault')}
                subtitle={tr('profile.defaultLevelDetailSharedEventCircles')}
              >
                <View style={{ padding: space.md }}>
                  <DefaultPicker
                    value={settings.eventSharingDefault}
                    onChange={(v) => applyPatch({ eventSharingDefault: v })}
                    disabled={circleSaving}
                  />
                </View>
              </SettingsSection>
            </>
          )}
        </>
      )}

      <MapPrivacySection />
      {/* Who Can See Me — screen stays */}
      <SettingsSection title={tr('profile.visibility')}>
        <SettingsRow
          icon={<Users size={18} color={PP.ink} />}
          title={tr('profile.whoCanSeeMe')}
          subtitle={tr('profile.seeWhoEachTripEventCanView')}
          onPress={() => router.push('/profile/edit/who-can-see-me' as any)}
        />
      </SettingsSection>

      <Text style={sx.note}>
        {tr('profile.yourCircleOnlyIncludesPeopleAlready')
}
      </Text>

      {/* Sheets */}
      {showModeSheet && (
        <OptionSheet
          title={tr('profile.locationMode')}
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

      {showPulseSheet && (
        <OptionSheet
          title={tr('profile.pulseVisibility')}
          options={[
            { key: '__inherit__', label: tr('profile.defaultFollowMode'), desc: tr('profile.useLocationModeDefault'), selected: !prefs?.pulseVisibility },
            ...ORDERED_VISIBILITY.map((v) => ({
              key: v,
              label: VISIBILITY_LABELS[v],
              desc: VISIBILITY_DESCRIPTIONS[v],
              selected: prefs?.pulseVisibility === v,
            })),
          ]}
          onSelect={(k) => {
            save({ pulseVisibility: k === '__inherit__' ? null : (k as LocationVisibility) });
            setShowPulseSheet(false);
          }}
          onClose={() => setShowPulseSheet(false)}
        />
      )}

      {showDiscoverySheet && (
        <OptionSheet
          title={tr('profile.discoveryVisibility')}
          options={[
            { key: '__inherit__', label: tr('profile.defaultChoice'), desc: tr('profile.cityOnlyForDiscovery'), selected: !prefs?.discoveryVisibility },
            ...ORDERED_VISIBILITY.slice(0, 3).map((v) => ({
              key: v,
              label: VISIBILITY_LABELS[v],
              desc: VISIBILITY_DESCRIPTIONS[v],
              selected: prefs?.discoveryVisibility === v,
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
  const c = mode === 'off' ? PP.inkMuted : PP.ink;
  if (mode === 'off') return <EyeOff size={18} color={c} />;
  if (mode === 'city_only') return <MapPin size={18} color={c} />;
  if (mode === 'trusted_circle_live') return <Users size={18} color={c} />;
  if (mode === 'live_during_activity' || mode === 'nearby') return <Navigation size={18} color={c} />;
  return <Eye size={18} color={c} />;
}

const sx = StyleSheet.create({
  note: {
    ...t.small, color: PP.inkMuted, fontSize: 11, lineHeight: 15,
    textAlign: 'center', paddingHorizontal: space.md,
  },
  errorText: { ...t.body, color: PP.inkMuted, textAlign: 'center' },
  invisibleNotice: { ...t.small, color: PP.ink, paddingHorizontal: space.lg, paddingBottom: space.md },
  retryBtn: {
    paddingHorizontal: space.xl, paddingVertical: space.sm,
    backgroundColor: PP.ink, borderRadius: radius.pill,
  },
  retryText: { ...t.bodyStrong, color: PP.paper, fontSize: 14 },

  pauseBanner: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: PP.goldLight, borderRadius: radius.md,
    borderWidth: 1, borderColor: PP.gold + '40',
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  pauseBannerText: { ...t.small, color: PP.gold, flex: 1, lineHeight: 17 },

  radioRow: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.md,
    backgroundColor: '#FFFDF7', borderWidth: 1, borderColor: PP.borderLight,
    borderRadius: radius.md, padding: space.md,
  },
  radioRowActive: { borderColor: PP.ink, backgroundColor: PP.paperDeep },
  radio: {
    width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, borderWidth: 2,
    borderColor: PP.border, marginTop: 2, flexShrink: 0,
  },
  radioChecked: { borderColor: PP.ink, backgroundColor: PP.ink },
  radioLabel: { ...t.bodyStrong, color: PP.ink, fontSize: 14 },
  radioSub: { ...t.small, color: PP.inkMuted, marginTop: 1, lineHeight: 17 },

  sheetOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: PP.paper,
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
    paddingTop: space.lg, paddingBottom: space.xxxl, paddingHorizontal: space.lg,
  },
  sheetTitle: { ...t.bodyStrong, color: PP.ink, fontSize: 15, fontWeight: '700', marginBottom: space.md },
  sheetDivider: { height: StyleSheet.hairlineWidth, backgroundColor: PP.borderLight },
  sheetRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md, gap: space.md },
  sheetOptionLabel: { ...t.body, color: PP.ink, fontSize: 14, fontWeight: '600' },
  sheetOptionSelected: { color: PP.inkLight },
  sheetOptionDesc: { ...t.small, color: PP.inkMuted, fontSize: 12, lineHeight: 16 },
  checkDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: PP.inkLight },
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
