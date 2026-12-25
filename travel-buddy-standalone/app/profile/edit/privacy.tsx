/**
 * Privacy & Visibility — Edit Profile & Settings hub sub-page.
 *
 * Absorbs app/settings/privacy.tsx (immediate-save toggles/radios via
 * applyPrivacyChange + updatePrivacySettings, optimistic w/ rollback) and the
 * "passport" visibility-preferences block from PassportSettingsSheet.tsx
 * (batched SaveBar: Public Passport via updateMyProfile + PATCH
 * /api/me/passport/visibility-preferences).
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet, Alert } from 'react-native';
import { router } from 'expo-router';
import {
  getPrivacySettings,
  updatePrivacySettings,
  getMyProfile,
  updateMyProfile,
  type PrivacySettings,
} from '../../../src/services/profile';
import { applyPrivacyChange } from '../../../src/services/privacySettingsLogic';
import { freshToken } from '../../../src/services/apiToken';
import { useSession } from '../../../src/context/SessionContext';
import { _clearSnapshot } from '../../../src/hooks/snapshotCacheUtils';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t, icon } from '../../../src/theme/tokens';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider, ToggleRow,
  SaveBar, ChipGrid, useUnsavedGuard, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { TrailOpenHistorySettings } from '../../../src/components/privacy/TrailOpenHistorySettings';
import { ContributorViewOptInToggle } from '../../../src/features/media/components/ContributorViewOptInToggle'; import { errorCopy } from '../../../src/lib/errorCopy'; import { tr, labelled } from '../../../src/i18n/index.ts';

/**
 * The five Passport visibility preferences, saved as one batch. Held as a
 * single nullable object so "we could not read them" is representable — see
 * loadPassport.
 */
interface PassportPrefs {
  passportPublic: boolean;
  defaultStampVis: string;
  defaultMemoryVis: string;
  showCityMap: boolean;
  showPlanStamps: boolean;
}

const VIS_OPTIONS = [
  { key: 'public', label: tr('common.public') },
  { key: 'circle_only', label: tr('profile.circleOnly') },
  { key: 'trip_crew', label: tr('profile.tripCrew2') },
  { key: 'private', label: tr('common.private') },
];

export default function PrivacyVisibilityScreen() {
  const { isAuthed, configured, userId } = useSession();
  const live = configured && isAuthed;

  // ── Immediate-save privacy settings (from settings/privacy.tsx) ──
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [privacy, setPrivacy] = useState<PrivacySettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const saveLock = useRef(false);

  const loadSettings = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    getPrivacySettings()
      .then((res) => {
        if (res.ok && res.data) {
          setPrivacy(res.data);
        } else {
          setLoadError(true);
        }
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!live) { setLoading(false); return; }
    loadSettings();
  }, [live, loadSettings]);

  const handleChange = useCallback(
    <K extends keyof PrivacySettings>(key: K, value: PrivacySettings[K]) => {
      if (saveLock.current) return;
      saveLock.current = true;
      void applyPrivacyChange(privacy, key, value, {
        setPrivacy,
        setSaving,
        onError: (msg) => Alert.alert(tr('common.error'), msg),
      }, updatePrivacySettings).finally(() => {
        saveLock.current = false;
      });
    },
    [privacy],
  );

  // ── Batched passport visibility-preferences block ──
  //
  // All five values are saved TOGETHER by savePassport (updateMyProfile +
  // a PATCH carrying every preference). So a value we failed to read is not
  // merely mis-displayed — flipping any one switch writes the fabricated
  // values for the other four back to the server, destroying the real ones.
  // `null` therefore means "we could not find out", and the block refuses to
  // render editable controls (and refuses to save) until a read succeeds.
  const apiBase = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  const [passport, setPassport] = useState<PassportPrefs | null>(null);
  const [passportLoading, setPassportLoading] = useState(true);
  const [passportLoadError, setPassportLoadError] = useState(false);
  const [passportDirty, setPassportDirty] = useState(false);
  const [passportSave, setPassportSave] = useState<SaveState>('idle');
  const [passportError, setPassportError] = useState<string | null>(null);
  // baseline snapshot for dirty comparison; null until a read succeeds.
  const baseline = useRef<PassportPrefs | null>(null);

  const loadPassport = useCallback(async () => {
    setPassportLoading(true);
    setPassportLoadError(false);
    try {
      const profRes = await getMyProfile();
      if (!profRes.ok || !profRes.data) {
        // Public-Passport state unknown — do not guess "public".
        setPassport(null);
        baseline.current = null;
        setPassportLoadError(true);
        return;
      }
      const pPublic = profRes.data.passportVisibility !== 'private';

      // Token via the shared refresh-first helper every other service uses
      // (src/services/apiToken.ts), replacing an inline copy of the same
      // refreshSession/getSession dance.
      const token = await freshToken();
      if (!token) {
        setPassport(null);
        baseline.current = null;
        setPassportLoadError(true);
        return;
      }
      const res = await fetch(`${apiBase}/api/me/passport/visibility-preferences`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setPassport(null);
        baseline.current = null;
        setPassportLoadError(true);
        return;
      }
      const json = await res.json();
      const next: PassportPrefs = {
        passportPublic: pPublic,
        // Field-level defaults are for keys the server omitted from a
        // SUCCESSFUL response — never for a response we never got.
        defaultStampVis: json.defaultStampVisibility ?? 'public',
        defaultMemoryVis: json.defaultMemoryVisibility ?? 'private',
        showCityMap: json.showCityMap ?? true,
        showPlanStamps: json.showPlanStamps ?? true,
      };
      setPassport(next);
      baseline.current = next;
      setPassportDirty(false);
    } catch {
      // A throw is also "we could not find out" — say so instead of
      // presenting the maximally-permissive defaults as the user's settings.
      setPassport(null);
      baseline.current = null;
      setPassportLoadError(true);
    } finally {
      setPassportLoading(false);
    }
  }, [apiBase]);

  useEffect(() => {
    if (!live) { setPassportLoading(false); return; }
    loadPassport();
  }, [live, loadPassport]);

  // Apply one passport-field edit and recompute dirty. A no-op while the
  // values are unknown — there is nothing truthful to edit.
  const markPassport = useCallback((next: Partial<PassportPrefs>) => {
    if (!passport) return;
    const merged = { ...passport, ...next };
    const b = baseline.current;
    const dirty = !b
      || merged.passportPublic !== b.passportPublic
      || merged.defaultStampVis !== b.defaultStampVis
      || merged.defaultMemoryVis !== b.defaultMemoryVis
      || merged.showCityMap !== b.showCityMap
      || merged.showPlanStamps !== b.showPlanStamps;
    setPassport(merged);
    setPassportDirty(dirty);
    if (passportSave !== 'idle') setPassportSave('idle');
  }, [passport, passportSave]);

  const savePassport = useCallback(async () => {
    // Refuse to persist values we never successfully read — a save here would
    // overwrite the user's real preferences with this screen's defaults.
    if (!passport) return;
    const { passportPublic, defaultStampVis, defaultMemoryVis, showCityMap, showPlanStamps } = passport;
    setPassportSave('saving');
    setPassportError(null);
    try {
      // Public Passport → passportVisibility via updateMyProfile
      const profRes = await updateMyProfile({
        passportVisibility: passportPublic ? 'public' : 'private',
      });
      if (!profRes.ok) {
        setPassportSave('error');
        setPassportError(errorCopy(profRes.message, tr('profile.saveFailed')));
        return;
      }
      // Visibility prefs → PATCH
      const token = await freshToken();
      if (token) {
        await fetch(`${apiBase}/api/me/passport/visibility-preferences`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            defaultStampVisibility: defaultStampVis,
            defaultMemoryVisibility: defaultMemoryVis,
            showCityMap,
            showPlanStamps,
          }),
        });
      }
      baseline.current = { passportPublic, defaultStampVis, defaultMemoryVis, showCityMap, showPlanStamps };
      setPassportDirty(false);
      setPassportSave('saved');
      setTimeout(() => setPassportSave('idle'), 1500);
      // Invalidate the stale-while-revalidate passport snapshot so the next
      // open re-fetches from the server with the updated privacy settings.
      if (userId) _clearSnapshot(AsyncStorage, 'passport-v2', userId);
    } catch (e) {
      setPassportSave('error');
      setPassportError(errorCopy(e, tr('profile.saveFailed')));
    }
  }, [apiBase, passport, userId]);

  useUnsavedGuard(passportDirty);

  if (loading || passportLoading) {
    return (
      <SettingsScreen title={tr('profile.privacyVisibility')}>
        <View style={st.center}>
          <ActivityIndicator color={PP.inkLight} />
        </View>
      </SettingsScreen>
    );
  }

  if (!live) {
    return (
      <SettingsScreen title={tr('profile.privacyVisibility')}>
        <SettingsSection>
          <SettingsRow title={tr('profile.signManagePrivacySettings')} chevron={false} />
        </SettingsSection>
      </SettingsScreen>
    );
  }

  if (!privacy) {
    return (
      <SettingsScreen title={tr('profile.privacyVisibility')}>
        <TrailOpenHistorySettings />
        <SettingsSection subtitle={loadError ? tr('profile.failedToLoadSettings') : undefined}>
          <SettingsRow
            title={tr('common.tryAgain')}
            onPress={loadSettings}
            chevron={false}
          />
        </SettingsSection>
      </SettingsScreen>
    );
  }

  const profileVisOptions = [
    { value: 'public' as const, label: tr('common.public'), sub: tr('profile.anyoneCanViewProfile') },
    { value: 'followers_only' as const, label: tr('profile.followersOnly'), sub: tr('profile.onlyFollowersCanView') },
    { value: 'private' as const, label: tr('common.private'), sub: tr('profile.onlyYouCanView') },
  ];

  const visibilityToggles: Array<{ key: keyof PrivacySettings; label: string; sub: string }> = [
    { key: 'show_profile_picture_publicly', label: tr('profile.showProfilePhotoEveryone'), sub: tr('profile.whenOffOnlyFollowersFriendsCanSee') },
    { key: 'show_real_name', label: tr('profile.showMyRealName'), sub: tr('profile.showNameOtherTravelersInsteadJustHandle') },
    { key: 'show_stamps', label: tr('profile.showStamps'), sub: tr('profile.othersCanSeeCollectedStamps') },
    { key: 'show_current_city', label: tr('profile.showCurrentCity'), sub: tr('profile.displayCurrentCityProfile') },
    { key: 'show_upcoming_trips', label: tr('profile.showUpcomingTrips'), sub: tr('profile.othersCanSeeTravelPlans') },
    { key: 'show_friends', label: tr('profile.showFriendsList'), sub: tr('profile.othersCanSeeWhoFriends') },
  ];

  const interactionToggles: Array<{ key: keyof PrivacySettings; label: string; sub: string }> = [
    { key: 'allow_friend_requests', label: tr('profile.allowFriendRequests'), sub: tr('profile.peopleCanSendFriendRequests') },
    { key: 'allow_follow', label: tr('profile.allowFollows'), sub: tr('profile.peopleCanFollowYou') },
    { key: 'allow_tagging', label: tr('profile.allowTagging'), sub: tr('profile.othersCanMentionPosts') },
    { key: 'allow_profile_discovery', label: tr('profile.discoverable'), sub: tr('profile.appearSearchSuggestions') },
  ];

  return (
    <SettingsScreen
      title={tr('profile.privacyVisibility')}
      right={saving ? <ActivityIndicator size="small" color={PP.inkLight} /> : undefined}
    >
      {/* Profile visibility */}
      <SettingsSection
        title={tr('profile.whoCanSeeProfile')}
        subtitle={tr('profile.controlsWhoCanOpenViewFullProfile')}
      >
        {profileVisOptions.map((opt, idx) => {
          const checked = privacy.profile_visibility === opt.value;
          return (
            <React.Fragment key={opt.value}>
              {idx > 0 && <SettingsDivider />}
              <SettingsRow
                title={opt.label}
                subtitle={opt.sub}
                onPress={() => handleChange('profile_visibility', opt.value)}
                accessibilityRole="radio"
                accessibilityLabel={labelled(opt.label, opt.sub)}
                accessibilityState={{ checked }}
                right={
                  <View style={[st.radio, checked && st.radioChecked]} />
                }
              />
            </React.Fragment>
          );
        })}
      </SettingsSection>

      {/* Visibility toggles */}
      <SettingsSection
        title={tr('profile.visibility')}
        subtitle={tr('profile.chooseWhichPartsProfileOtherTravelers')}
      >
        {visibilityToggles.map((toggle, idx) => (
          <React.Fragment key={String(toggle.key)}>
            {idx > 0 && <SettingsDivider />}
            <ToggleRow
              title={toggle.label}
              subtitle={toggle.sub}
              value={privacy[toggle.key] as boolean}
              onValueChange={(v) => handleChange(toggle.key, v as any)}
            />
          </React.Fragment>
        ))}
      </SettingsSection>

      {/* Interaction permissions */}
      <SettingsSection
        title={tr('profile.interactions')}
        subtitle={tr('profile.decideHowOtherPeopleCanConnect')}
      >
        {interactionToggles.map((toggle, idx) => (
          <React.Fragment key={String(toggle.key)}>
            {idx > 0 && <SettingsDivider />}
            <ToggleRow
              title={toggle.label}
              subtitle={toggle.sub}
              value={privacy[toggle.key] as boolean}
              onValueChange={(v) => handleChange(toggle.key, v as any)}
            />
          </React.Fragment>
        ))}
      </SettingsSection>

      {/* Who can message you — WP-08 / TEL-F23, decision TM-TEL-D6.
          These radios used to write profile_privacy_settings.allow_messages_from,
          which the server's canMessage (lib/messagingPermissions.ts) never
          reads: choosing "Nobody" here left a person fully reachable. The
          setting that IS enforced lives in user_message_settings, edited on
          the Message settings screen, so this row goes there instead of
          offering a control that could not keep its promise. */}
      <SettingsSection
        title={tr('profile.whoCanMessageYou')}
        subtitle={tr('profile.limitWhosAbleStartTelegraphConversation')}
      >
        <SettingsRow
          title={tr('profile.messageSettings')}
          subtitle={tr('profile.whoCanMessageMessageRequestsReadReceipts')}
          onPress={() => router.push('/settings/messages' as any)}
          testID="privacy-message-settings-link"
        />
      </SettingsSection>

      {/* Lists */}
      <SettingsSection
        title={tr('profile.lists')}
        subtitle={tr('profile.curateSmallerCircleContentOnlyWantFew')}
      >
        <SettingsRow
          title={tr('profile.closeFriends')}
          onPress={() => router.push('/close-friends' as any)}
        />
      </SettingsSection>

      {/* Passport visibility preferences (batched).
          When the read failed we show this screen's own absence idiom
          ("Failed to load settings." + Try again, as used by the immediate-save
          block above) instead of five switches in positions the server never
          asserted — which the batched Save would then write back. */}
      {!passport ? (
        <SettingsSection
          title={tr('profile.passport')}
          subtitle={passportLoadError ? tr('profile.failedToLoadSettings') : undefined}
        >
          <SettingsRow
            title={tr('common.tryAgain')}
            onPress={loadPassport}
            chevron={false}
          />
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            title={tr('profile.passport')}
            subtitle={tr('profile.controlHowPassportStampsMemoriesAppear')}
          >
            <ToggleRow
              title={tr('profile.publicPassport')}
              subtitle={tr('profile.anyoneProfileLinkCanViewPassport')}
              value={passport.passportPublic}
              onValueChange={(v) => markPassport({ passportPublic: v })}
            />
            {!passport.passportPublic && (
              <>
                <SettingsDivider />
                <View style={st.infoBox}>
                  <Text style={st.infoText}>{tr('profile.yourPassportPrivateOnlyCanSee')}</Text>
                </View>
              </>
            )}
          </SettingsSection>

          <SettingsSection
            title={tr('profile.defaultStampVisibility')}
            subtitle={tr('profile.stampsEarnDefaultVisibilityCityStamps')}
          >
            <View style={st.chipWrap}>
              <ChipGrid
                options={VIS_OPTIONS}
                selected={[passport.defaultStampVis]}
                onToggle={(key) => markPassport({ defaultStampVis: key })}
                mode="radio"
              />
            </View>
          </SettingsSection>

          <SettingsSection
            title={tr('profile.defaultMemoryVisibility')}
            subtitle={tr('profile.memoriesAddManuallyDefaultVisibility')}
          >
            <View style={st.chipWrap}>
              <ChipGrid
                options={VIS_OPTIONS}
                selected={[passport.defaultMemoryVis]}
                onToggle={(key) => markPassport({ defaultMemoryVis: key })}
                mode="radio"
              />
            </View>
          </SettingsSection>

          <SettingsSection title={tr('profile.passportDisplay')}>
            <ToggleRow
              title={tr('profile.showCityMap')}
              subtitle={tr('profile.displayWorldMapCitiesYouveVisited')}
              value={passport.showCityMap}
              onValueChange={(v) => markPassport({ showCityMap: v })}
            />
            <SettingsDivider />
            <ToggleRow
              title={tr('profile.showPlanStamps')}
              subtitle={tr('profile.showStampsEarnedFromTripCheckIns')}
              value={passport.showPlanStamps}
              onValueChange={(v) => markPassport({ showPlanStamps: v })}
            />
          </SettingsSection>

          <SaveBar
            state={passportSave}
            error={passportError}
            disabled={!passportDirty}
            onPress={savePassport}
            label={tr('profile.savePassportSettings')}
          />
        </>
      )}

      <Text style={st.footerNote}>
        {tr('profile.yourExactGpsCoordinatesNeverSharedPublicly')}
      </Text>

      {/* Media v2 Phase 10 (§19): opt in/out of being asked to contribute a live
          view. ADDITIVE + flag-gated (media_request_a_view_enabled) — renders
          nothing until the capability is enabled. Off by default, revocable. */}
      <TrailOpenHistorySettings />
      <ContributorViewOptInToggle />
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  center: { paddingVertical: space.xxl, alignItems: 'center', justifyContent: 'center' },
  radio: {
    width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2,
    borderWidth: 2, borderColor: PP.border,
  },
  radioChecked: { borderColor: PP.inkLight, backgroundColor: PP.inkLight },
  chipWrap: { padding: space.lg },
  infoBox: {
    backgroundColor: PP.paperDeep,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  infoText: { ...t.small, color: PP.inkMuted },
  footerNote: {
    ...t.small,
    color: PP.inkMuted,
    fontSize: 11,
    lineHeight: 15,
    textAlign: 'center',
    marginTop: space.md,
  },
});
