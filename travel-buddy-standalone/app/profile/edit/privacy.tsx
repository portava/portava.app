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
  updateMyProfile, accountReadLimit,
  type PrivacySettings, type UpdateProfileInput,
} from '../../../src/services/profile';
import { applyPrivacyChange } from '../../../src/services/privacySettingsLogic';
import { freshToken } from '../../../src/services/apiToken'; import { captureMessagingLogin, type MessagingOwnerRequest } from '../../../src/services/messagingOwnerRequest.ts';
import { useSession } from '../../../src/context/SessionContext';
import { _clearSnapshot } from '../../../src/hooks/snapshotCacheUtils';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Lock, ShieldCheck } from 'lucide-react-native';
import { brand } from '../../../src/theme/brand.ts';
import { space } from '../../../src/theme/tokens';
import {
  RadioMark, SettingsNote, SettingsScreen, SettingsSection, SettingsState, SettingsRow, SettingsDivider, ToggleRow,
  SaveBar, ChipGrid, useUnsavedGuard, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { ErrorState } from '../../../src/components/ui/ErrorState.tsx';
import { TrailOpenHistorySettings } from '../../../src/components/privacy/TrailOpenHistorySettings';
import { ContributorViewOptInToggle } from '../../../src/features/media/components/ContributorViewOptInToggle'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../src/lib/errorCopy';

/**
 * The five Passport visibility preferences, saved as one batch. Held as a
 * single nullable object so "we could not read them" is representable — see
 * loadPassport.
 */
interface PassportPrefs {
  /** As it is stored. The switch knows two of the three: saving another choice must not open a Passport that is kept to followers. */
  visibility: NonNullable<UpdateProfileInput['passportVisibility']>;
  defaultStampVis: string;
  defaultMemoryVis: string;
  showCityMap: boolean;
  showPlanStamps: boolean;
}

const samePrefs = (a: PassportPrefs, b: PassportPrefs) => (Object.keys(a) as (keyof PassportPrefs)[]).every(key => a[key] === b[key]);

/** The server refused these before it stored anything. After any other failure it can have stored the choice, or a part of it. */
const REFUSED = ['invalid_payload', 'unauthenticated', 'forbidden', 'not_found', 'rate_limited', 'conflict', 'config_error'];
/** "Not saved" only where that is known: it was refused, or it never left. */
const failureTitle = (answer: { errorKind?: string; message?: string } | null) =>
  REFUSED.includes(answer?.errorKind ?? '') || (answer?.errorKind === 'network_unreachable' && answer.message !== UNCONFIRMED_CHANGE) ? 'Not saved' : 'Not confirmed';

/** A choice that was made and has not been answered, with the login that made it. */
interface PrivacyChoice {
  key: keyof PrivacySettings;
  value: PrivacySettings[keyof PrivacySettings];
  login: MessagingOwnerRequest | null;
}
const FROM_CLOSED_TO_OPEN: PrivacySettings['profile_visibility'][] = ['private', 'followers_only', 'public'];
/** Choices that were still on their way when the page was left. A page that is opened again reads after them: before, it would show what is about to change. */
let underWay: Promise<void> | null = null;
const PATIENCE_MS = 8000;

const VIS_OPTIONS = [
  { key: 'public', label: 'Public' },
  { key: 'circle_only', label: 'Circle only' },
  { key: 'trip_crew', label: 'Trip crew' },
  { key: 'private', label: 'Private' },
];

export default function PrivacyVisibilityScreen() {
  const { isAuthed, configured, userId } = useSession();
  const live = configured && isAuthed;

  // ── Immediate-save privacy settings (from settings/privacy.tsx) ──
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [privacy, setPrivacy] = useState<PrivacySettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  /** What the server last said, and the choices that wait for their turn. One is sent at a time, so none is dropped or overtaken. */
  const confirmed = useRef<PrivacySettings | null>(null);
  const waiting = useRef<PrivacyChoice[]>([]);
  const sending = useRef(false);
  /** Who could see the profile before a change that failed. The server can store such a change and still fail to take the profile out of search, so the more open of the two is shown until a change is saved whole. */
  const openAtLeast = useRef<PrivacySettings['profile_visibility'] | null>(null);
  /** Counts the reads: only the answer to the last one is shown. */
  const reads = useRef(0);

  /** The given settings, with the choices that still wait on top of them. */
  const showPrivacy = useCallback((settings: PrivacySettings | null) => {
    setPrivacy(settings && waiting.current.reduce<PrivacySettings>((shown, { key, value }) => ({ ...shown, [key]: value }), settings));
  }, []);

  /** Takes over what the server said. */
  const accept = useCallback((said: PrivacySettings) => {
    const floor = openAtLeast.current, more = floor ? FROM_CLOSED_TO_OPEN.indexOf(floor) > FROM_CLOSED_TO_OPEN.indexOf(said.profile_visibility) : false;
    confirmed.current = floor && more ? { ...said, profile_visibility: floor } : said;
    showPrivacy(confirmed.current);
  }, [showPrivacy]);

  const loadSettings = useCallback(() => {
    const read = ++reads.current, isLast = () => read === reads.current;
    setLoading(true);
    setLoadError(false);
    Promise.race([underWay, underWay && new Promise(resolve => setTimeout(resolve, PATIENCE_MS))])
      .then(() => getPrivacySettings())
      .then((res) => {
        if (!isLast()) return;
        if (res.ok && res.data) {
          accept(res.data);
        } else {
          setLoadError(true);
        }
      })
      .catch(() => { if (isLast()) setLoadError(true); })
      .finally(() => { if (isLast()) setLoading(false); });
  }, [accept]);

  useEffect(() => {
    // Another account, or none: nothing of the one before stays on the page.
    reads.current += 1;
    confirmed.current = openAtLeast.current = null;
    waiting.current = [];
    setPrivacy(null);
    if (!live) { setLoading(false); return; }
    loadSettings();
  }, [live, loadSettings, userId]);

  const sendWaiting = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    setSaving(true);
    let unsure = false, ended = false;
    for (let choice = waiting.current.shift(); choice; choice = waiting.current.shift()) {
      const { key, value, login } = choice;
      const stillMine = () => !login || login.isCurrent();
      if (!stillMine()) { ended = true; continue; } // never into the account of someone who signed in meanwhile
      const before = confirmed.current;
      const outcome: { saved: PrivacySettings | null; answer: Awaited<ReturnType<typeof updatePrivacySettings>> | null } = { saved: null, answer: null };
      // Without an answer nobody knows which of the two is stored. The choice stays, still being saved, until the server was asked: going back to the old one would be a guess.
      const unclear = () => outcome.answer?.message === UNCONFIRMED_CHANGE;
      await applyPrivacyChange(before, key, value, {
        setPrivacy: (next) => { if (stillMine() && !(next === before && unclear())) showPrivacy(next); },
        setSaving: () => {},
        onError: (msg) => { if (stillMine()) Alert.alert(failureTitle(outcome.answer), msg); },
      }, async (patch) => {
        const answer = outcome.answer = await updatePrivacySettings(patch).catch((): NonNullable<typeof outcome.answer> => ({ ok: false, data: null }));
        if (answer.ok && before) outcome.saved = { ...before, ...patch, ...answer.data };
        return answer;
      });
      if (!stillMine()) { ended = true; continue; } // nor is the answer for the page of that person
      if (outcome.saved) {
        unsure = false;
        if (key === 'profile_visibility') openAtLeast.current = null;
        accept(outcome.saved);
        continue;
      }
      if (key === 'profile_visibility' && before) openAtLeast.current = before.profile_visibility;
      // Refused, or the answer was lost: only the server knows which of the two is in force now.
      const read = await getPrivacySettings().catch(() => null);
      if (!stillMine()) { ended = true; continue; }
      unsure = !read?.ok || !read.data;
      if (read?.ok && read.data) accept(read.data);
    }
    sending.current = false;
    setSaving(false);
    if (ended) {
      unsure = false;
      if (confirmed.current) loadSettings(); // the same person with a new login: what was sent, and what was not, is asked
    }
    if (unsure) {
      confirmed.current = null;
      setPrivacy(null);
      setLoadError(true);
    }
  }, [accept, loadSettings, showPrivacy]);

  const handleChange = useCallback(
    <K extends keyof PrivacySettings>(key: K, value: PrivacySettings[K]) => {
      if (!confirmed.current) return;
      // A change of mind about a choice that has not left yet takes its place.
      waiting.current = [...waiting.current.filter(choice => choice.key !== key), { key, value, login: captureMessagingLogin() }];
      setPrivacy(shown => shown && { ...shown, [key]: value });
      if (sending.current) return; // its turn comes
      const run: Promise<void> = sendWaiting().finally(() => { if (underWay === run) underWay = null; });
      underWay = run;
    },
    [sendWaiting],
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
  /** What is stored, as far as that is known; null until a read succeeds, and again while a save has no answer. The page draws it, and a save compares with it. */
  const baseline = useRef<PassportPrefs | null>(null);
  const [stored, setStored] = useState<PassportPrefs | null>(null);
  /** How far the Passport was open when it was last known to be: switching it on again opens it that far, and no further. */
  const openAs = useRef<PassportPrefs['visibility']>('public');
  const knowStored = useCallback((next: PassportPrefs | null) => {
    if (next && next.visibility !== 'private') openAs.current = next.visibility;
    baseline.current = next;
    setStored(next);
  }, []);
  /** The choices as they are on the page now, also while a save is under way. */
  const onPage = useRef<PassportPrefs | null>(null);
  /** What a save has sent and the server has not answered. */
  const onItsWay = useRef<PassportPrefs | null>(null);
  /** Counts the accounts and the reads: an answer for the one before is not for this page. */
  const passportTurn = useRef(0);

  /** What the server holds, or null when that could not be found out. A read without an answer ends, like every read of the account. */
  const readPassport = useCallback(async (): Promise<PassportPrefs | null> => {
    try {
      const profRes = await getMyProfile();
      // Public-Passport state unknown: do not guess "public".
      if (!profRes.ok || !profRes.data) return null;
      const visibility = profRes.data.passportVisibility;

      // Token via the shared refresh-first helper every other service uses
      // (src/services/apiToken.ts), replacing an inline copy of the same
      // refreshSession/getSession dance.
      const limit = accountReadLimit(), token = await limit.run(freshToken);
      if (!token) return null;
      const res = await limit.run(() => fetch(`${apiBase}/api/me/passport/visibility-preferences`, {
        headers: { Authorization: `Bearer ${token}` }, signal: limit.signal,
      }));
      if (!res.ok) return null;
      const json = await limit.run(() => res.json());
      return {
        visibility: visibility === 'private' || visibility === 'followers_only' ? visibility : 'public',
        // Field-level defaults are for keys the server omitted from a
        // SUCCESSFUL response — never for a response we never got.
        defaultStampVis: json.defaultStampVisibility ?? 'public',
        defaultMemoryVis: json.defaultMemoryVisibility ?? 'private',
        showCityMap: json.showCityMap ?? true,
        showPlanStamps: json.showPlanStamps ?? true,
      };
    } catch {
      // A throw is also "we could not find out": say so instead of
      // presenting the maximally-permissive defaults as the user's settings.
      return null;
    }
  }, [apiBase]);

  const loadPassport = useCallback(async () => {
    const turn = ++passportTurn.current;
    setPassportLoading(true);
    setPassportLoadError(false);
    const read = await readPassport();
    if (turn !== passportTurn.current) return;
    setPassport(read);
    knowStored(onPage.current = read);
    setPassportDirty(false);
    setPassportLoadError(!read);
    setPassportLoading(false);
  }, [knowStored, readPassport]);

  useEffect(() => {
    // Another account, or none: nothing of the one before stays on the page, and no answer for it comes to it.
    passportTurn.current += 1;
    setPassport(null);
    knowStored(onPage.current = onItsWay.current = null);
    openAs.current = 'public';
    setPassportDirty(false); setPassportSave('idle'); setPassportError(null);
    if (!live) { setPassportLoading(false); return; }
    void loadPassport();
  }, [knowStored, live, loadPassport, userId]);

  /** Whether the page holds a choice that is not stored. A choice that went back while the other is on its way is one: that other may be stored in a moment. */
  const isOpen = useCallback((choices: PassportPrefs) => {
    const known = baseline.current, sent = onItsWay.current;
    return !known || !samePrefs(choices, known) || (!!sent && !samePrefs(choices, sent));
  }, []);

  // Apply one passport-field edit and recompute dirty. A no-op while the
  // values are unknown — there is nothing truthful to edit.
  const markPassport = useCallback((next: Partial<PassportPrefs>) => {
    if (!onPage.current) return;
    const merged = onPage.current = { ...onPage.current, ...next };
    setPassport(merged);
    setPassportDirty(isOpen(merged));
    if (!onItsWay.current) { setPassportSave('idle'); setPassportError(null); }
  }, [isOpen]);

  const savePassport = useCallback(async () => {
    // Refuse to persist values we never successfully read — a save here would
    // overwrite the user's real preferences with this screen's defaults.
    const chosen = onPage.current;
    if (!chosen || onItsWay.current) return;
    const { visibility, defaultStampVis, defaultMemoryVis, showCityMap, showPlanStamps } = chosen;
    const turn = passportTurn.current, login = captureMessagingLogin();
    const stillMine = () => turn === passportTurn.current && (!login || login.isCurrent());
    onItsWay.current = chosen;
    setPassportSave('saving');
    setPassportError(null);
    /** The login ended. If the page still belongs to the same person, it asks what became of this. */
    const gone = () => {
      if (turn !== passportTurn.current) return;
      onItsWay.current = null;
      setPassportSave('idle');
      void loadPassport();
    };
    /** The save is over. Its button works again as long as the page holds something that is not stored. */
    const end = (said: string | null) => {
      onItsWay.current = null;
      const open = !!onPage.current && isOpen(onPage.current);
      setPassportDirty(open);
      setPassportSave(said ? (open ? 'error' : 'idle') : open ? 'idle' : 'saved');
      // Changed again while this was on its way: that is not saved, and the page must say so.
      setPassportError(open ? said ?? 'Your last change is not saved yet.' : null);
      if (!open && !said) setTimeout(() => setPassportSave(state => (state === 'saved' ? 'idle' : state)), 1500);
      // Invalidate the stale-while-revalidate passport snapshot so the next
      // open re-fetches from the server with the updated privacy settings.
      if (userId) _clearSnapshot(AsyncStorage, 'passport-v2', userId);
    };
    /** It has left, and no answer came. The server is asked what it holds, and the page says that, not what is likely. */
    const ask = async () => {
      setPassportError(UNCONFIRMED_CHANGE);
      const holds = await readPassport();
      if (!stillMine()) return gone();
      knowStored(holds);
      end(!holds ? UNCONFIRMED_CHANGE : samePrefs(holds, chosen) ? null : 'Not all of this is saved yet. Try again.');
    };
    // Public Passport → passportVisibility via updateMyProfile
    const profRes = await updateMyProfile({ passportVisibility: visibility }).catch(() => null);
    if (!stillMine()) return gone();
    if (!profRes || profRes.message === UNCONFIRMED_CHANGE) return ask();
    if (!profRes.ok) return end(errorCopy(profRes.message, 'Save failed'));
    // This half is in force now, whatever becomes of the other. Left out, going back to the old choice would look like no change.
    if (baseline.current) knowStored({ ...baseline.current, visibility });
    // Visibility prefs → PATCH
    let sent = false, prefsRes: Response | null = null;
    try {
      const limit = accountReadLimit(), token = await limit.run(freshToken);
      if (!stillMine()) return gone(); // the token may be of someone who signed in meanwhile
      if (token) {
        sent = true;
        prefsRes = await limit.run(() => fetch(`${apiBase}/api/me/passport/visibility-preferences`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            defaultStampVisibility: defaultStampVis,
            defaultMemoryVisibility: defaultMemoryVis,
            showCityMap,
            showPlanStamps,
          }), signal: limit.signal,
        }));
      }
    } catch (e) {
      if (!stillMine()) return gone();
      return sent ? ask() : end(errorCopy(e, 'Save failed'));
    }
    if (!stillMine()) return gone();
    if (prefsRes?.status === 502 || prefsRes?.status === 504) return ask(); // a gateway stopped waiting for the server
    // Refused, or never sent. "Saved" here would tell a person that something is hidden while others still see it.
    if (!prefsRes?.ok) return end('Save failed');
    knowStored(chosen);
    end(null);
  }, [apiBase, isOpen, knowStored, loadPassport, readPassport, userId]);

  useUnsavedGuard(passportDirty);

  // Signed in a moment ago and not asked yet is on its way, not failed.
  if (loading || passportLoading || (live && !privacy && !loadError)) {
    return (
      <SettingsScreen title="Privacy & Visibility">
        <View style={st.center}>
          <ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" />
        </View>
      </SettingsScreen>
    );
  }

  if (!live) {
    return (
      <SettingsScreen title="Privacy & Visibility">
        <SettingsSection>
          <SettingsRow title="Sign in to manage privacy settings." chevron={false} />
        </SettingsSection>
      </SettingsScreen>
    );
  }

  if (!privacy) {
    return (
      <SettingsScreen title="Privacy & Visibility">
        <SettingsState>
          <ErrorState alert message="Failed to load settings." onRetry={() => { void loadSettings(); }} />
        </SettingsState>
        <TrailOpenHistorySettings />
      </SettingsScreen>
    );
  }

  const profileVisOptions = [
    { value: 'public' as const, label: 'Public', sub: 'Anyone can view your profile' },
    { value: 'followers_only' as const, label: 'Followers only', sub: 'Only your followers and friends can view' },
    { value: 'private' as const, label: 'Private', sub: 'Only you and your friends can view' },
  ];

  const visibilityToggles: Array<{ key: keyof PrivacySettings; label: string; sub: string }> = [
    { key: 'show_profile_picture_publicly', label: 'Show profile photo to everyone', sub: 'When off, only followers and friends can see your profile photo' },
    { key: 'show_real_name', label: 'Show my real name', sub: 'Show your name to other travelers instead of just your @handle' },
    { key: 'show_stamps', label: 'Show stamps', sub: 'Others can see your collected stamps' },
    { key: 'show_current_city', label: 'Show current city', sub: 'Display your current city on your profile' },
    { key: 'show_upcoming_trips', label: 'Show upcoming trips', sub: 'Others can see your upcoming public trips' },
    { key: 'show_friends', label: 'Show who I follow', sub: 'Others can see who you follow and the circles you are in' },
  ];

  const closed = privacy.profile_visibility === 'private';
  const interactionToggles: Array<{ key: keyof PrivacySettings; label: string; sub: string }> = [
    // The server asks neither of these two for a private profile: whoever wants to follow it sends a friend request.
    { key: 'allow_friend_requests', label: 'Allow friend requests', sub: closed ? 'While your profile is private, people can send you friend requests even when this is off' : 'People can send you friend requests' },
    { key: 'allow_follow', label: 'Allow follows', sub: closed ? 'While your profile is private, a follow is sent to you as a friend request' : 'People can follow you' },
    { key: 'allow_profile_discovery', label: 'Discoverable', sub: 'Appear in search and suggestions' },
  ];

  return (
    <SettingsScreen
      title="Privacy & Visibility"
      right={saving ? <ActivityIndicator accessible accessibilityLabel="Saving privacy settings" size="small" color={brand.ink} /> : undefined}
    >
      {/* Profile visibility */}
      <SettingsSection
        title="Who can see your profile"
        subtitle="Controls who can open and view your full profile."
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
                accessibilityLabel={`${opt.label}: ${opt.sub}`}
                accessibilityState={{ checked }}
                right={<RadioMark on={checked} />}
              />
            </React.Fragment>
          );
        })}
      </SettingsSection>

      {/* Visibility toggles */}
      <SettingsSection
        title="Visibility"
        subtitle="Choose which parts of your profile other travelers can see."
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
        title="Interactions"
        subtitle="Decide how other people can connect with you."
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
        {/* "Allow tagging" stood here and wrote allow_tagging. A mention in a post or a message is decided by
            profiles.tag_permission (TaggingService), so a person who had switched it off was still tagged. That
            choice is made on the page this row opens. */}
        <SettingsDivider />
        <SettingsRow
          title="Tags and mentions"
          subtitle="Choose who can @mention you in posts and messages"
          onPress={() => router.push('/profile/edit/connected' as any)}
          testID="privacy-tag-settings-link"
        />
      </SettingsSection>

      {/* Who can message you — WP-08 / TEL-F23, decision TM-TEL-D6.
          These radios used to write profile_privacy_settings.allow_messages_from,
          which the server's canMessage (lib/messagingPermissions.ts) never
          reads: choosing "Nobody" here left a person fully reachable. The
          setting that IS enforced lives in user_message_settings, edited on
          the Message settings screen, so this row goes there instead of
          offering a control that could not keep its promise. */}
      <SettingsSection
        title="Who can message you"
        subtitle="Limit who's able to start a Telegraph conversation with you."
      >
        <SettingsRow
          title="Message settings"
          subtitle="Who can message you, message requests, and read receipts"
          onPress={() => router.push('/settings/messages' as any)}
          testID="privacy-message-settings-link"
        />
      </SettingsSection>

      {/* Lists */}
      <SettingsSection
        title="Lists"
        subtitle="Curate a smaller circle for content you only want a few people to see."
      >
        <SettingsRow
          title="Close Friends"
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
          title="Passport"
          subtitle={passportLoadError ? 'Failed to load settings.' : undefined}
        >
          <SettingsRow
            title="Try again"
            onPress={loadPassport}
            chevron={false}
          />
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            title="Passport"
            subtitle="Control how your Passport, stamps, and memories appear to others. Saved together with the button below."
          >
            <ToggleRow
              title="Public Passport"
              subtitle={passport.visibility === 'followers_only' && privacy.profile_visibility === 'public' ? 'Your followers and friends can open your Passport' : 'Anyone who can see your profile can open your Passport'}
              value={passport.visibility !== 'private'}
              onValueChange={(v) => markPassport({ visibility: v ? openAs.current : 'private' })}
            />
            {passport.visibility === 'private' && (
              <>
                <SettingsDivider />
                <View style={st.infoBox}>
                  <Lock size={18} color={brand.ink} strokeWidth={2.2} />
                  <Text style={st.infoText}>{stored?.visibility === 'private' ? 'Only' : 'Once this is saved, only'} you and your friends can open your Passport. Others may still see your name, photo and bio, as set above.</Text>
                </View>
              </>
            )}
          </SettingsSection>

          <SettingsSection
            title="Default stamp visibility"
            subtitle="Stamps you earn default to this visibility (city stamps are always public). Achievement stamps can't be shared with only your circle or trip crew, so those two choices keep them private."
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
            title="Default memory visibility"
            subtitle="Memories you add manually start with this visibility. Where trip crew can't be chosen, they start private."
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

          {/* Stored by the server and read by nothing: neither the Passport nor any other page asks for them. */}
          <SettingsSection title="Passport display" subtitle="These choices are saved, but your Passport does not use them yet.">
            <ToggleRow
              title="Show City Map"
              value={passport.showCityMap}
              onValueChange={(v) => markPassport({ showCityMap: v })}
            />
            <SettingsDivider />
            <ToggleRow
              title="Show Plan Stamps"
              value={passport.showPlanStamps}
              onValueChange={(v) => markPassport({ showPlanStamps: v })}
            />
          </SettingsSection>

          <SaveBar
            state={passportSave}
            error={passportError}
            disabled={!passportDirty}
            onPress={savePassport}
            label="Save passport settings"
          />
        </>
      )}

      <SettingsNote icon={ShieldCheck}>
        Your exact GPS coordinates are never shared publicly. A place you add to a post can be shown by its name.
      </SettingsNote>

      {/* Media v2 Phase 10 (§19): opt in/out of being asked to contribute a live
          view. ADDITIVE + flag-gated (media_request_a_view_enabled) — renders
          nothing until the capability is enabled. Off by default, revocable. */}
      <TrailOpenHistorySettings />
      <ContributorViewOptInToggle />
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  center: { paddingVertical: 80, alignItems: 'center', justifyContent: 'center' },
  chipWrap: { padding: space.lg },
  infoBox: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: 14 },
  infoText: { flex: 1, fontSize: 14, lineHeight: 19, color: brand.ink },
});
