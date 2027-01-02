import { ANONYMOUS_VIEWER, currentDiscoveryScope } from '../../src/services/discoveryViewerScope.ts';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { fetchOwnedApi } from '../../src/services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts'; import { forThisAccount } from '../../src/services/forThisAccount.ts'; import { mayLogOut } from '../../src/features/trips/crew/ownShares.ts';
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet, TextInput, Alert, ActivityIndicator } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  Bell, CalendarClock, Compass, EyeOff, Flag, History, KeyRound, Lock, LogOut, MapPin, Phone, Radio, RotateCcw, Scale,
  ShieldCheck, SlidersHorizontal, Trash2, UserRound, UserX, UsersRound, VolumeX, X, type LucideIcon,
} from 'lucide-react-native';
import {
  ChipGrid, FieldHint, FieldLabel, PanelMessage, RadioMark, SettingsButton, SettingsDivider, SettingsRow, SettingsScreen,
  SettingsSection, SettingsSwitch, fieldBox,
} from '../../src/components/settings/SettingsUI.tsx';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSession } from '../../src/context/SessionContext';
import { supabase } from '../../src/lib/supabase';
import { brand, voice } from '../../src/theme/brand.ts';
import { PP } from '../../src/theme/passportTokens';
import { space, radius, dot } from '../../src/theme/tokens';
import { useTelegraphSettings } from '../../src/components/settings/TelegraphSettings.tsx';
import { fetchPreferences, patchPreferences, resetLearnedPreferences } from '../../src/services/intelligence';
import {
  deactivateAccount, requestAccountDeletion, reactivateAccount,
  getAccountDeletionRequest, cancelAccountDeletion,
} from '../../src/services/profile';
import { resolveAccountButton, applyReactivateResult } from '../../src/screens/settings/settings.machine';
import { useRentABuddyFlag } from '../../src/hooks/useRentABuddyFlag';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { InputAssistanceSettings } from '../../src/platform/input-assistance/components/InputAssistanceSettings';
import { KILL_SWITCH_FLAGS } from '../../src/screens/admin/featureFlags.machine'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts';
import { privacyEntryDetails } from '../../src/lib/privacyInformation';
export default function Settings() {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <ViewerSettings key={JSON.stringify([scope, userId])} />;
}

function ViewerSettings() {
  const { signOut, isAuthed, configured, userId } = useSession();
  const [owner] = useState(captureMessagingOwnerRequest);
  const current = useCallback(() => !!owner && owner.ownerId === userId && owner.isCurrent(), [owner, userId]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [accountStatus, setAccountStatus] = useState<string | null>(null); const [statusUnread, setStatusUnread] = useState(false); const [statusAttempt, setStatusAttempt] = useState(0);
  // Retained deletion state and the owner recovery deadline come from the server.
  const [deletionScheduledAt, setDeletionScheduledAt] = useState<string | null>(null);
  const [selfRecoverableUntil, setSelfRecoverableUntil] = useState<string | null>(null);
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();
  const [killSwitchCount, setKillSwitchCount] = useState(0);
  const privacyEntry = privacyEntryDetails();
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (!owner || !current() || data.session?.user?.id !== userId || !userId) return;
      supabase.from('profiles').select('role, account_status').eq('id', userId).maybeSingle().then(({ data: p, error }) => {
        if (!current()) return;
        if ((p as any)?.role === 'admin') setIsAdmin(true);
        setAccountStatus((p as any)?.account_status ?? null); setStatusUnread(!!error);
      });
      getAccountDeletionRequest(owner).then((r) => {
        if (!current()) return;
        if (r.ok && r.data?.pending) { setDeletionScheduledAt(r.data.scheduledAt ?? ''); setSelfRecoverableUntil(r.data.selfRecoverableUntil); }
      });
    });
  }, [owner, current, userId, statusAttempt]);

  useFocusEffect(useCallback(() => {
    if (!isAdmin || !owner || !current()) return;
    let cancelled = false;
    const checkKillSwitches = async () => {
      try {
        const res = await fetchOwnedApi('/api/admin/feature-flags', {
          owner, isCurrent: () => !cancelled && current(),
        });
        if (!res.ok || cancelled) return;
        const body = await res.json();
        const flags: Array<{ flag: string; enabled: boolean }> = body?.flags ?? [];
        const count = flags.filter((f) => KILL_SWITCH_FLAGS.includes(f.flag) && f.enabled).length;
        if (!cancelled && current()) setKillSwitchCount(count);
      } catch { }
    };
    checkKillSwitches();
    const interval = setInterval(checkKillSwitches, 60_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isAdmin, owner, current]));

  const chat = useTelegraphSettings(userId);

  const [prefLoading, setPrefLoading] = useState(false);
  const [prefSaving, setPrefSaving] = useState(false);
  const [prefUnread, setPrefUnread] = useState(false);
  const [pace, setPace] = useState<'relaxed' | 'balanced' | 'packed'>('balanced');
  const [groupStyle, setGroupStyle] = useState<'solo' | 'small' | 'group' | 'mixed'>('mixed');
  const [interests, setInterests] = useState<string[]>([]);
  const [avoidList, setAvoidList] = useState<string[]>([]);
  const [avoidInput, setAvoidInput] = useState('');
  const [foodPreferences, setFoodPreferences] = useState<string[]>([]);
  const [nightlifePreferences, setNightlifePreferences] = useState<string[]>([]);
  const [prefTimes, setPrefTimes] = useState<string[]>([]);

  const live = configured && isAuthed;

  const loadPrefs = useCallback(async () => {
    if (!live) return;
    setPrefLoading(true);
    const res = await fetchPreferences();
    setPrefLoading(false);
    // Defaults in place of lists that could not be read looked like the person's own,
    // and the first tap would have replaced theirs with that one choice.
    setPrefUnread(!res.ok);
    if (res.ok) {
      const e = res.data?.explicit ?? {};
      setPace(e.pace ?? 'balanced');
      setGroupStyle(e.groupStyle ?? 'mixed');
      setInterests(e.interests ?? []);
      setAvoidList(e.avoidList ?? []);
      setFoodPreferences(e.foodPreferences ?? []);
      setNightlifePreferences(e.nightlifePreferences ?? []);
      setPrefTimes(e.preferredActivityTimes ?? []);
    }
  }, [live]);

  useEffect(() => { loadPrefs(); }, [loadPrefs]);

  async function handleDeactivate() {
    Alert.alert(
      'Deactivate account?',
      'Your profile will be hidden. You can sign in and choose Reactivate account within one year of deactivating. After that, contact an admin for help.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Deactivate', style: 'destructive',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await deactivateAccount(owner);
            if (!current()) return;
            if (res.ok) {
              await signOut('everywhere'); // the server ends no login itself, and another device would go on as before
              if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
            } else {
              Alert.alert('There was a problem', errorCopy(res.message, 'Could not deactivate. Try again.', UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }

  async function handleReactivate() {
    Alert.alert(
      'Reactivate account?',
      'Your profile will become visible to other users again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reactivate',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await reactivateAccount(owner);
            if (!current()) return;
            const directive = applyReactivateResult(res);
            if (directive.type === 'success') {
              setAccountStatus(directive.nextStatus);
              Alert.alert('Account reactivated', 'Your account is active again. Your privacy settings still apply.');
            } else {
              Alert.alert('There was a problem', directive.message);
            }
          },
        },
      ],
    );
  }

  async function handleRequestDeletion() {
    Alert.alert(
      'Request account deletion?',
      'Your profile will be hidden. You can recover it for 90 days, unless an admin permanently deletes it. Admin recovery remains available after 90 days until permanent deletion.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Request deletion', style: 'destructive',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await requestAccountDeletion(owner);
            if (!current()) return;
            if (res.ok) {
              const scheduledAt = res.data?.scheduledAt ?? null;
              // The server hides the account while the deletion is pending.
              setAccountStatus('deactivated');
              setDeletionScheduledAt(scheduledAt ?? '');
              setSelfRecoverableUntil(res.data?.selfRecoverableUntil ?? null);
              Alert.alert(
                'Profile deleted',
                'Your profile is hidden. You can recover it here for 90 days while it remains available. It is retained until an admin permanently deletes it.',
              );
            } else {
              Alert.alert('There was a problem', errorCopy(res.message, 'Could not submit request. Try again.', UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }

  async function handleCancelDeletion() {
    Alert.alert(
      'Recover your profile?',
      'Restore your profile to its previous state. Existing moderation restrictions still apply.',
      [
        { text: 'Keep deletion', style: 'cancel' },
        {
          text: 'Recover profile',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await cancelAccountDeletion(owner);
            if (!current()) return;
            if (res.ok) {
              setDeletionScheduledAt(null);
              setAccountStatus(res.data?.accountStatus ?? 'deactivated');
              setSelfRecoverableUntil(null);
              Alert.alert('Profile recovered', 'Your profile has been restored to its previous state.');
            } else {
              Alert.alert('There was a problem', errorCopy(res.message, 'Could not cancel the deletion. Try again.', UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }

  async function savePref(patch: Record<string, any>) {
    if (!live) return;
    setPrefSaving(true);
    const res = await patchPreferences(patch);
    setPrefSaving(false);
    if (res.ok) return;
    Alert.alert('Not saved', 'Your travel preferences could not be saved. Check your connection and try again.');
    void loadPrefs(); // back to what is stored
  }

  async function handleResetLearned() {
    if (!live) return;
    Alert.alert(
      'Reset learned preferences?',
      'Rumazi will forget what it learned from your saves and dismissals. Your explicit preferences (interests, pace, avoid list) are kept.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset', style: 'destructive',
          onPress: forThisAccount(async () => {
            const { ok } = await resetLearnedPreferences();
            if (ok) Alert.alert('Done', 'Learned preferences have been reset.');
            else Alert.alert('Not reset', 'Learned preferences could not be reset. Check your connection and try again.');
          }),
        },
      ],
    );
  }

  function toggleInterest(item: string) {
    const next = interests.includes(item) ? interests.filter((i) => i !== item) : [...interests, item];
    setInterests(next);
    savePref({ interests: next });
  }

  function toggleFoodPref(item: string) {
    const next = foodPreferences.includes(item) ? foodPreferences.filter((f) => f !== item) : [...foodPreferences, item];
    setFoodPreferences(next);
    savePref({ foodPreferences: next });
  }

  function toggleNightlifePref(item: string) {
    const next = nightlifePreferences.includes(item) ? nightlifePreferences.filter((n) => n !== item) : [...nightlifePreferences, item];
    setNightlifePreferences(next);
    savePref({ nightlifePreferences: next });
  }

  function toggleTime(item: string) {
    const next = prefTimes.includes(item) ? prefTimes.filter((p) => p !== item) : [...prefTimes, item];
    setPrefTimes(next);
    savePref({ preferredActivityTimes: next });
  }

  function addAvoid() {
    const trimmed = avoidInput.trim().toLowerCase();
    if (!trimmed || avoidList.includes(trimmed)) { setAvoidInput(''); return; }
    const next = [...avoidList, trimmed];
    setAvoidList(next);
    setAvoidInput('');
    savePref({ avoidList: next });
  }

  function removeAvoid(item: string) {
    const next = avoidList.filter((a) => a !== item);
    setAvoidList(next);
    savePref({ avoidList: next });
  }

  const { isEnabled } = useFeatureFlags();

  async function onItem(label: string) {
    if (label === 'Log out') {
      if (!current() || !(await mayLogOut()) || !current()) return;
      await signOut();
      if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
    } else if (label === 'Close Friends') {
      router.push('/close-friends' as any);
    } else if (label === 'Blocked accounts') {
      router.push('/blocked-users');
    } else if (label === 'Muted accounts') {
      router.push('/muted-users' as any);
    } else if (label === 'Restricted accounts') {
      router.push('/restricted-users' as any);
    } else if (label === 'Safety & Privacy') {
      router.push('/profile/edit/safety' as any);
    } else if (label === 'Edit profile') {
      router.push('/profile/edit');
    } else if (label === 'Change password') {
      router.push('/profile/change-password' as any);
    } else if (label === 'Notifications') {
      router.push('/profile/edit/notifications' as any);
    } else if (label === 'Location settings') {
      router.push('/profile/edit/location' as any);
    } else if (label === 'Hide current location') {
      router.push('/profile/edit/location' as any);
    } else if (label === 'Nearby visibility') {
      router.push('/profile/edit/location' as any);
    } else if (label === 'Message permissions') { router.push('/settings/messages' as any); /* WP-08 TM-TEL-D6 */ } else if (label === 'Private account' || label === 'Hide upcoming trips') {
      router.push('/profile/edit/privacy' as any);
    } else if (label === 'Safe Return history') {
      router.push('/safety-history' as any);
    } else if (label === 'Emergency Contacts') {
      router.push('/profile/edit/emergency-contacts' as any);
    } else if (label === 'Compass Preferences') {
      router.push('/compass-preferences' as any);
    } else if (label === 'Compass Settings') {
      router.push('/compass-settings' as any);
    } else if (label === 'My Appeals') {
      router.push('/appeals' as any);
    } else if (label === 'Reminders') {
      router.push('/reminders' as any);
    } else if (label === 'Live intel prompts') {
      router.push('/settings/intel-prompts' as any);
    }
  }

  const SAFETY_ITEMS = ['Blocked accounts', 'Muted accounts', 'Restricted accounts', 'Safety & Privacy', 'Safe Return history', 'Emergency Contacts'];
  const ACCOUNT_ITEMS = ['Edit profile', 'Change password', 'Notifications', 'Location settings', 'Reminders', 'Compass Preferences', 'Compass Settings', 'My Appeals',
    // Intelligence Gathering prompt-pause controls — only surfaced when capture is enabled (flag off by default).
    ...(isEnabled('intel_capture_quick_signal') ? ['Live intel prompts'] : [])];

  const INTERESTS_OPTIONS = ['beach', 'food', 'nightlife', 'adventure', 'culture', 'wellness', 'photography', 'shopping', 'luxury', 'backpacking'];
  const FOOD_OPTIONS = ['street food', 'seafood', 'vegetarian', 'vegan', 'local cuisine', 'fine dining', 'coffee'];
  const NIGHTLIFE_OPTIONS = ['bars', 'clubs', 'live music', 'rooftop', 'night markets'];
  const PACE_OPTIONS: Array<{ value: 'relaxed' | 'balanced' | 'packed'; label: string; sub: string }> = [
    { value: 'relaxed', label: 'Relaxed', sub: 'Slow down, soak it in' },
    { value: 'balanced', label: 'Balanced', sub: 'Mix of plans + free time' },
    { value: 'packed', label: 'Packed', sub: 'Make the most of every day' },
  ];
  const GROUP_OPTIONS: Array<{ value: 'solo' | 'small' | 'group' | 'mixed'; label: string }> = [
    { value: 'solo', label: 'Solo' },
    { value: 'small', label: 'Small group (2 to 4)' },
    { value: 'group', label: 'Large group (5+)' },
    { value: 'mixed', label: 'Mixed / flexible' },
  ];
  const TIME_OPTIONS = ['morning', 'afternoon', 'evening', 'late_night'];
  const TIME_LABELS: Record<string, string> = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', late_night: 'Late night' };

  const chats = [
    { key: 'show_telegraph_dm', title: 'Direct messages', sub: 'Show suggestions in 1-on-1 chats', label: 'Suggestions in direct messages' },
    { key: 'show_telegraph_trip', title: 'Trip chats', sub: 'Show suggestions in trip group chats', label: 'Suggestions in trip chats' },
    { key: 'show_telegraph_circle', title: 'Circle chats', sub: 'Show suggestions in circle group chats', label: 'Suggestions in circle chats' },
  ] as const;
  const same = (options: string[]) => options.map((key) => ({ key, label: key }));

  return (
    <SettingsScreen title="Settings" backLabel="Back" onBack={() => returnToPreviousScreen('/(tabs)/passport')}>

      {/* Telegraph suggestions section */}
      <SettingsSection
        title="Telegraph"
        subtitle="Smart suggestions appear above the composer when Telegraph detects travel planning in your chats."
      >
        {chat.status}
        {chat.settings ? chats.map(({ key, title, sub, label }, i) => (
          <React.Fragment key={key}>
            {i > 0 || chat.status ? <SettingsDivider /> : null}
            <SettingsRow
              title={title}
              subtitle={sub}
              right={(
                <SettingsSwitch
                  accessibilityLabel={label}
                  value={chat.settings![key]}
                  disabled={chat.disabled}
                  onValueChange={(v) => chat.change?.(key, v)}
                />
              )}
            />
          </React.Fragment>
        )) : null}
      </SettingsSection>

      {/* Travel Preferences section */}
      <View style={styles.group}>
        <View style={styles.groupHead}>
          <Text accessibilityRole="header" style={styles.groupTitle}>Travel Preferences</Text>
          {prefSaving && <ActivityIndicator size="small" color={brand.ink} />}
        </View>
        <SettingsSection subtitle="Rumazi learns from what you save, dismiss, and add to trips so suggestions get better over time.">
          {prefLoading ? (
            <View style={styles.loadRow}><ActivityIndicator color={brand.ink} /><Text style={styles.loadText}>Loading…</Text></View>
          ) : prefUnread ? (
            <PanelMessage onRetry={() => { void loadPrefs(); }}>Your travel preferences could not be loaded. Nothing you saved was changed.</PanelMessage>
          ) : (
            <>
              <View style={styles.prefs}>
                <View style={styles.pref}>
                  <FieldLabel>Interests</FieldLabel>
                  <ChipGrid mode="button" options={same(INTERESTS_OPTIONS)} selected={interests} onToggle={toggleInterest} />
                </View>

                <View style={styles.pref}>
                  <FieldLabel>Food preferences</FieldLabel>
                  <ChipGrid mode="button" options={same(FOOD_OPTIONS)} selected={foodPreferences} onToggle={toggleFoodPref} />
                </View>

                <View style={styles.pref}>
                  <FieldLabel>Nightlife preferences</FieldLabel>
                  <ChipGrid mode="button" options={same(NIGHTLIFE_OPTIONS)} selected={nightlifePreferences} onToggle={toggleNightlifePref} />
                </View>
              </View>

              {/* Travel pace */}
              <View style={styles.paceLabel}><FieldLabel>Travel pace</FieldLabel></View>
              {PACE_OPTIONS.map((p, i) => (
                <React.Fragment key={p.value}>
                  {i > 0 ? <SettingsDivider /> : null}
                  <SettingsRow
                    title={p.label}
                    subtitle={p.sub}
                    accessibilityState={{ selected: pace === p.value }}
                    onPress={() => { setPace(p.value); savePref({ pace: p.value }); }}
                    right={<RadioMark on={pace === p.value} />}
                  />
                </React.Fragment>
              ))}

              <View style={styles.prefs}>
                {/* Group style */}
                <View style={styles.pref}>
                  <FieldLabel>Who do you travel with?</FieldLabel>
                  <ChipGrid
                    mode="button"
                    options={GROUP_OPTIONS.map((g) => ({ key: g.value, label: g.label }))}
                    selected={[groupStyle]}
                    onToggle={(value) => { setGroupStyle(value as typeof groupStyle); savePref({ groupStyle: value }); }}
                  />
                </View>

                {/* Preferred activity times */}
                <View style={styles.pref}>
                  <FieldLabel>Preferred activity times</FieldLabel>
                  <ChipGrid
                    mode="button"
                    options={TIME_OPTIONS.map((tm) => ({ key: tm, label: TIME_LABELS[tm]! }))}
                    selected={prefTimes}
                    onToggle={toggleTime}
                  />
                </View>

                {/* Avoid list */}
                <View style={styles.pref}>
                  <FieldLabel>Avoid list</FieldLabel>
                  <View style={styles.avoidInput}>
                    <TextInput
                      style={[fieldBox, styles.avoidField]}
                      value={avoidInput}
                      onChangeText={setAvoidInput}
                      placeholder="e.g. gambling, crowded places…" accessibilityLabel="Avoid list"
                      placeholderTextColor={brand.secondary}
                      onSubmitEditing={addAvoid}
                      returnKeyType="done"
                      maxLength={50}
                    />
                    <SettingsButton small tone="ink" label="Add" onPress={addAvoid} style={styles.avoidAdd} />
                  </View>
                  {avoidList.length > 0 && (
                    <View style={styles.avoided}>
                      {avoidList.map((a) => (
                        <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${a}`} key={a} style={({ pressed }) => [styles.avoidedChip, pressed && styles.pressed]} onPress={() => removeAvoid(a)}>
                          <Text style={styles.avoidedText}>{a}</Text>
                          <X size={16} color={brand.ink} strokeWidth={2.4} />
                        </Pressable>
                      ))}
                    </View>
                  )}
                </View>

                {/* Reset learned */}
                <View style={styles.pref}>
                  <SettingsButton tone="danger" label="Reset learned preferences" onPress={handleResetLearned} />
                  <FieldHint>Clears what Telegraph learned from your behaviour. Your explicit settings above are kept.</FieldHint>
                </View>
              </View>
            </>
          )}
        </SettingsSection>
      </View>

      {/* Admin section — visible to users with role = 'admin' */}
      {isAdmin && (
        <SettingsSection title="Admin">
          <SettingsRow
            icon={<RowIcon of={Flag} />}
            title="Feature Flags"
            onPress={() => router.push('/admin/feature-flags' as any)}
            valueText={killSwitchCount > 0 ? `${killSwitchCount} active` : undefined}
            right={killSwitchCount > 0 ? (
              <View style={styles.killPill}>
                <View style={styles.killDot} />
                <Text style={styles.killCount}>{killSwitchCount} active</Text>
              </View>
            ) : undefined}
          />
          {rentBuddyEnabled && (
            <>
              <SettingsDivider />
              <SettingsRow icon={<RowIcon of={UsersRound} />} title="Rent a Buddy Admin" onPress={() => router.push('/(rent-a-buddy)/admin' as any)} />
            </>
          )}
        </SettingsSection>
      )}

      {/* Find Your Circle section */}
      <SettingsSection title="Find Your Circle">
        <SettingsRow icon={<RowIcon of={UsersRound} />} title="Find Your Circle settings" onPress={() => router.push('/profile/edit/location' as any)} />
      </SettingsSection>

      {/* Privacy section */}
      <SettingsSection title="Privacy">
        <SettingsRow icon={<RowIcon of={Lock} />} title="Privacy settings" onPress={() => router.push('/profile/edit/privacy' as any)} />
        <SettingsDivider />
        <SettingsRow
          icon={<RowIcon of={ShieldCheck} />}
          title="Privacy information"
          subtitle={privacyEntry.subtitle}
          accessibilityRole="link"
          accessibilityLabel="Privacy information"
          accessibilityHint={privacyEntry.accessibilityHint}
          onPress={() => router.push('/settings/privacy-policy')}
        />
      </SettingsSection>

      {/* Safety section */}
      <SettingsSection title="Safety">
        {SAFETY_ITEMS.map((i, at) => (
          <React.Fragment key={i}>
            {at > 0 ? <SettingsDivider /> : null}
            <SettingsRow icon={<RowIcon of={ROW_ICONS[i]!} />} title={i} onPress={() => onItem(i)} />
          </React.Fragment>
        ))}
      </SettingsSection>

      {/* Account section */}
      <View style={styles.group}>
        <SettingsSection title="Account">
          {ACCOUNT_ITEMS.map((i, at) => (
            <React.Fragment key={i}>
              {at > 0 ? <SettingsDivider /> : null}
              <SettingsRow icon={<RowIcon of={ROW_ICONS[i]!} />} title={i} onPress={() => onItem(i)} />
            </React.Fragment>
          ))}
        </SettingsSection>

        {/* Input Intelligence opt-ins (OD-INPUT-1, OD-INPUT-3): shown to every signed-in person,
            NOT behind the client's flag map — a person who opted in can always withdraw. Each row
            asks the server and hides itself when it is neither offered nor on for this person. */}
        {(configured && isAuthed) && <InputAssistanceSettings />}

        {(configured && isAuthed) && (
          <SettingsSection>
            {deletionScheduledAt === null && resolveAccountButton(accountStatus) === 'reactivate' && (
              <><SettingsRow icon={<RowIcon of={RotateCcw} color={GOOD} />} title="Reactivate account" onPress={handleReactivate} /><SettingsDivider /></>
            )}
            {deletionScheduledAt === null && statusUnread && (
              <><SettingsRow icon={<RowIcon of={RotateCcw} />} title="Account status not loaded. Tap to try again." onPress={() => setStatusAttempt((n) => n + 1)} chevron={false} /><SettingsDivider /></>
            )}
            {deletionScheduledAt === null && !statusUnread && resolveAccountButton(accountStatus) === 'deactivate' && (
              <><SettingsRow icon={<RowIcon of={EyeOff} />} title="Deactivate account" onPress={handleDeactivate} /><SettingsDivider /></>
            )}
            {deletionScheduledAt !== null ? (
              <SettingsRow
                icon={<RowIcon of={RotateCcw} color={GOOD} />}
                title="Recover deleted profile"
                subtitle={selfRecoverableUntil && Date.parse(selfRecoverableUntil) > Date.now()
                  ? `Recover your profile until ${formatDeletionDate(selfRecoverableUntil)}, unless it is permanently deleted by an admin.`
                  : 'Contact an admin about recovery. Only an admin can permanently delete your retained profile.'}
                onPress={handleCancelDeletion}
                disabled={!selfRecoverableUntil || Date.parse(selfRecoverableUntil) <= Date.now()}
                accessibilityLabel="Recover deleted profile"
                valueText={selfRecoverableUntil && Date.parse(selfRecoverableUntil) > Date.now() ? `Until ${formatDeletionDate(selfRecoverableUntil)}, unless it is permanently deleted by an admin` : 'Contact an admin about recovery. Only an admin can permanently delete your retained profile.'}
              />
            ) : (
              <SettingsRow danger icon={<RowIcon of={Trash2} color={PP.seal} />} title="Delete account" onPress={handleRequestDeletion} />
            )}
            <SettingsDivider />
            <SettingsRow danger icon={<RowIcon of={LogOut} color={PP.seal} />} title="Log out" onPress={() => onItem('Log out')} chevron={false} />
          </SettingsSection>
        )}
      </View>
    </SettingsScreen>
  );
}

/** Something that is well again, as on the other settings pages. */
const GOOD = '#2E7D5B';

const ROW_ICONS: Record<string, LucideIcon> = {
  'Blocked accounts': UserX, 'Muted accounts': VolumeX, 'Restricted accounts': EyeOff, 'Safety & Privacy': ShieldCheck,
  'Safe Return history': History, 'Emergency Contacts': Phone,
  'Edit profile': UserRound, 'Change password': KeyRound, 'Notifications': Bell, 'Location settings': MapPin, 'Reminders': CalendarClock,
  'Compass Preferences': SlidersHorizontal, 'Compass Settings': Compass, 'My Appeals': Scale, 'Live intel prompts': Radio,
};

function RowIcon({ of: Icon, color = brand.ink }: { of: LucideIcon; color?: string }) {
  return <Icon size={20} color={color} strokeWidth={2.2} />;
}

function formatDeletionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'the scheduled date';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

const styles = StyleSheet.create({
  group: { gap: space.md },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: -space.sm },
  groupTitle: { ...voice.card, flexShrink: 1, color: brand.ink },
  loadRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  loadText: { fontSize: 15, lineHeight: 21, color: brand.secondary },
  prefs: { padding: space.lg, gap: space.xl },
  pref: { gap: space.sm },
  paceLabel: { paddingHorizontal: space.lg, paddingTop: space.xs },
  avoidInput: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  avoidField: { flexGrow: 1, flexShrink: 1, flexBasis: 250, minWidth: 0 },
  avoidAdd: { alignSelf: 'stretch', minHeight: 52, paddingHorizontal: space.xl },
  avoided: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  avoidedChip: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, backgroundColor: brand.paper,
    borderRadius: radius.pill, paddingLeft: space.lg, paddingRight: space.md, paddingVertical: space.sm,
  },
  avoidedText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  pressed: { opacity: 0.7 },
  killPill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: PP.sealLight, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
  killDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: '#B3261E' },
  killCount: { fontSize: 13, lineHeight: 17, fontWeight: '700', color: '#B3261E' },
});
