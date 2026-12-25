import { ANONYMOUS_VIEWER, currentDiscoveryScope } from '../../src/services/discoveryViewerScope.ts';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { fetchOwnedApi } from '../../src/services/ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts'; import { forThisAccount } from '../../src/services/forThisAccount.ts'; import { mayLogOut } from '../../src/features/trips/crew/ownShares.ts';
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, Pressable, Switch, StyleSheet, TextInput, Alert, ActivityIndicator } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router';
import { Zap, Brain, Globe } from 'lucide-react-native';
import { ScreenHeader } from '../../src/components/ScreenHeader';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { useSession } from '../../src/context/SessionContext';
import { supabase } from '../../src/lib/supabase';
import { color, space, type as t, radius, layout, icon, dot } from '../../src/theme/tokens';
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
import { KILL_SWITCH_FLAGS } from '../../src/screens/admin/featureFlags.machine'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../src/lib/errorCopy.ts'; import { tr, formatDate, appLocale, type MessageKey } from '../../src/i18n/index.ts'; import { LOCALES } from '../../src/i18n/locales.ts';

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
      tr('settings.deactivateTitle'),
      tr('settings.deactivateBody'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('settings.deactivate'), style: 'destructive',
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await deactivateAccount(owner);
            if (!current()) return;
            if (res.ok) {
              await signOut('everywhere'); // the server ends no login itself, and another device would go on as before
              if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
            } else {
              Alert.alert(tr('common.error'), errorCopy(res.message, tr('settings.deactivateFailed'), UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }

  async function handleReactivate() {
    Alert.alert(
      tr('settings.reactivateTitle'),
      tr('settings.reactivateBody'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('settings.reactivate'),
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await reactivateAccount(owner);
            if (!current()) return;
            const directive = applyReactivateResult(res);
            if (directive.type === 'success') {
              setAccountStatus(directive.nextStatus);
              Alert.alert(tr('settings.reactivatedTitle'), tr('settings.reactivatedBody'));
            } else {
              Alert.alert(tr('common.error'), directive.message);
            }
          },
        },
      ],
    );
  }

  async function handleRequestDeletion() {
    Alert.alert(
      tr('settings.deletionTitle'),
      tr('settings.deletionBody'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('settings.requestDeletion'), style: 'destructive',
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
                tr('settings.deletedTitle'),
                tr('settings.deletedBody'),
              );
            } else {
              Alert.alert(tr('common.error'), errorCopy(res.message, tr('settings.deletionFailed'), UNCONFIRMED_CHANGE));
            }
          },
        },
      ],
    );
  }

  async function handleCancelDeletion() {
    Alert.alert(
      tr('settings.recoverTitle'),
      tr('settings.recoverBody'),
      [
        { text: tr('settings.keepDeletion'), style: 'cancel' },
        {
          text: tr('settings.recoverProfile'),
          onPress: async () => {
            if (!owner || !current()) return;
            const res = await cancelAccountDeletion(owner);
            if (!current()) return;
            if (res.ok) {
              setDeletionScheduledAt(null);
              setAccountStatus(res.data?.accountStatus ?? 'deactivated');
              setSelfRecoverableUntil(null);
              Alert.alert(tr('settings.recoveredTitle'), tr('settings.recoveredBody'));
            } else {
              Alert.alert(tr('common.error'), errorCopy(res.message, tr('settings.recoverFailed'), UNCONFIRMED_CHANGE));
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
    Alert.alert(tr('settings.notSaved'), tr('settings.preferencesNotSaved'));
    void loadPrefs(); // back to what is stored
  }

  async function handleResetLearned() {
    if (!live) return;
    Alert.alert(
      tr('settings.resetTitle'),
      tr('settings.resetBody'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('settings.reset'), style: 'destructive',
          onPress: forThisAccount(async () => {
            const { ok } = await resetLearnedPreferences();
            if (ok) Alert.alert(tr('common.done'), tr('settings.resetDoneBody'));
            else Alert.alert(tr('settings.resetFailedTitle'), tr('settings.resetFailedBody'));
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

  async function onItem(row: Row) {
    if (row === 'settings.logOut') {
      if (!current() || !(await mayLogOut()) || !current()) return;
      await signOut();
      if (currentDiscoveryScope().viewer === ANONYMOUS_VIEWER) router.replace('/(auth)/sign-in');
    } else if (row === 'closeFriends') {
      router.push('/close-friends' as any);
    } else if (row === 'settings.blockedAccounts') {
      router.push('/blocked-users');
    } else if (row === 'settings.mutedAccounts') {
      router.push('/muted-users' as any);
    } else if (row === 'settings.restrictedAccounts') {
      router.push('/restricted-users' as any);
    } else if (row === 'settings.safetyPrivacy') {
      router.push('/profile/edit/safety' as any);
    } else if (row === 'settings.editProfile') {
      router.push('/profile/edit');
    } else if (row === 'settings.changePassword') {
      router.push('/profile/change-password' as any);
    } else if (row === 'settings.notifications') {
      router.push('/profile/edit/notifications' as any);
    } else if (row === 'settings.locationSettings') {
      router.push('/profile/edit/location' as any);
    } else if (row === 'hideCurrentLocation') {
      router.push('/profile/edit/location' as any);
    } else if (row === 'nearbyVisibility') {
      router.push('/profile/edit/location' as any);
    } else if (row === 'messagePermissions') { router.push('/settings/messages' as any); /* WP-08 TM-TEL-D6 */ } else if (row === 'privateAccount' || row === 'hideUpcomingTrips') {
      router.push('/profile/edit/privacy' as any);
    } else if (row === 'settings.safeReturnHistory') {
      router.push('/safety-history' as any);
    } else if (row === 'settings.emergencyContacts') {
      router.push('/profile/edit/emergency-contacts' as any);
    } else if (row === 'settings.compassPreferences') {
      router.push('/compass-preferences' as any);
    } else if (row === 'settings.compassSettings') {
      router.push('/compass-settings' as any);
    } else if (row === 'settings.myAppeals') {
      router.push('/appeals' as any);
    } else if (row === 'settings.reminders') {
      router.push('/reminders' as any);
    } else if (row === 'settings.liveIntelPrompts') {
      router.push('/settings/intel-prompts' as any);
    }
  }

  const SAFETY_ITEMS = ['settings.blockedAccounts', 'settings.mutedAccounts', 'settings.restrictedAccounts', 'settings.safetyPrivacy', 'settings.safeReturnHistory', 'settings.emergencyContacts'] as const;
  const ACCOUNT_ITEMS = ['settings.editProfile', 'settings.changePassword', 'settings.notifications', 'settings.locationSettings', 'settings.reminders', 'settings.compassPreferences', 'settings.compassSettings', 'settings.myAppeals',
    // Intelligence Gathering prompt-pause controls — only surfaced when capture is enabled (flag off by default).
    ...(isEnabled('intel_capture_quick_signal') ? ['settings.liveIntelPrompts'] as const : [])] as const;

  const INTERESTS_OPTIONS = ['beach', 'food', 'nightlife', 'adventure', 'culture', 'wellness', 'photography', 'shopping', 'luxury', 'backpacking'] as const;
  const FOOD_OPTIONS = ['street food', 'seafood', 'vegetarian', 'vegan', 'local cuisine', 'fine dining', 'coffee'] as const;
  const NIGHTLIFE_OPTIONS = ['bars', 'clubs', 'live music', 'rooftop', 'night markets'] as const;
  const PACE_OPTIONS: Array<{ value: 'relaxed' | 'balanced' | 'packed'; label: string; sub: string }> = [
    { value: 'relaxed', label: tr('settings.relaxed'), sub: tr('settings.relaxedHint') },
    { value: 'balanced', label: tr('settings.balanced'), sub: tr('settings.balancedHint') },
    { value: 'packed', label: tr('settings.packed'), sub: tr('settings.packedHint') },
  ];
  const GROUP_OPTIONS: Array<{ value: 'solo' | 'small' | 'group' | 'mixed'; label: string }> = [
    { value: 'solo', label: tr('settings.solo') },
    { value: 'small', label: tr('settings.smallGroup') },
    { value: 'group', label: tr('settings.largeGroup') },
    { value: 'mixed', label: tr('settings.mixedGroup') },
  ];
  const TIME_OPTIONS = ['morning', 'afternoon', 'evening', 'late_night'] as const;
  const TIME_LABELS = { morning: tr('settings.morning'), afternoon: tr('settings.afternoon'), evening: tr('settings.evening'), late_night: tr('settings.lateNight') };

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <ScreenHeader title={tr('settings.title')} back />
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: space.lg, gap: space.xl, paddingBottom: space.xxxl }}>
        <LanguageRow />
        {/* Telegraph suggestions section */}
        <View style={{ gap: space.sm }}>
          <View style={styles.sectionHeader}>
            <Zap size={13} color={color.signal} fill={color.signal} />
            <Text style={styles.h}>{tr('settings.telegraph')}</Text>
          </View>
          <Text style={styles.sectionDesc}>
            {tr('settings.telegraphHint')}
          </Text>

          {chat.status}
          {chat.settings && <>
            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleLabel}>{tr('settings.directMessages')}</Text>
                <Text style={styles.toggleSub}>{tr('settings.directMessagesHint')}</Text>
              </View>
              <Switch
                accessibilityLabel={tr('settings.directMessagesSwitch')}
                value={chat.settings.show_telegraph_dm}
                disabled={chat.disabled}
                onValueChange={(v) => chat.change?.('show_telegraph_dm', v)}
                trackColor={{ true: color.signal }}
                thumbColor={color.onInk}
              />
            </View>

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleLabel}>{tr('settings.tripChats')}</Text>
                <Text style={styles.toggleSub}>{tr('settings.tripChatsHint')}</Text>
              </View>
              <Switch
                accessibilityLabel={tr('settings.tripChatsSwitch')}
                value={chat.settings.show_telegraph_trip}
                disabled={chat.disabled}
                onValueChange={(v) => chat.change?.('show_telegraph_trip', v)}
                trackColor={{ true: color.signal }}
                thumbColor={color.onInk}
              />
            </View>

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.toggleLabel}>{tr('settings.circleChats')}</Text>
                <Text style={styles.toggleSub}>{tr('settings.circleChatsHint')}</Text>
              </View>
              <Switch
                accessibilityLabel={tr('settings.circleChatsSwitch')}
                value={chat.settings.show_telegraph_circle}
                disabled={chat.disabled}
                onValueChange={(v) => chat.change?.('show_telegraph_circle', v)}
                trackColor={{ true: color.signal }}
                thumbColor={color.onInk}
              />
            </View>
          </>}

        </View>

        {/* Travel Preferences section */}
        <View style={{ gap: space.md }}>
          <View style={styles.sectionHeader}>
            <Brain size={13} color={color.deep} />
            <Text style={styles.h}>{tr('settings.travelPreferences')}</Text>
            {prefSaving && <ActivityIndicator size="small" color={color.mute} />}
          </View>
          <Text style={styles.sectionDesc}>
            {tr('settings.travelPreferencesHint')}
          </Text>

          {prefLoading ? (
            <View style={styles.loadRow}><ActivityIndicator color={color.signal} /><Text style={styles.loadText}>{tr('common.loading')}</Text></View>
          ) : prefUnread ? (
            <ErrorState message={tr('settings.preferencesUnread')} onRetry={() => { void loadPrefs(); }} />
          ) : (
            <>
              {/* Interests */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.interests')}</Text>
                <View style={styles.chipGrid}>
                  {INTERESTS_OPTIONS.map((i) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(interests.includes(i)) }}
                      key={i} style={[styles.chip, interests.includes(i) && styles.chipActive]} onPress={() => toggleInterest(i)}>
                      <Text style={[styles.chipText, interests.includes(i) && styles.chipTextActive]}>{tr(OPTION_LABELS[i])}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {/* Food preferences */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.foodPreferences')}</Text>
                <View style={styles.chipGrid}>
                  {FOOD_OPTIONS.map((f) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(foodPreferences.includes(f)) }}
                      key={f} style={[styles.chip, foodPreferences.includes(f) && styles.chipActive]} onPress={() => toggleFoodPref(f)}>
                      <Text style={[styles.chipText, foodPreferences.includes(f) && styles.chipTextActive]}>{tr(OPTION_LABELS[f])}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {/* Nightlife preferences */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.nightlifePreferences')}</Text>
                <View style={styles.chipGrid}>
                  {NIGHTLIFE_OPTIONS.map((n) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(nightlifePreferences.includes(n)) }}
                      key={n} style={[styles.chip, nightlifePreferences.includes(n) && styles.chipActive]} onPress={() => toggleNightlifePref(n)}>
                      <Text style={[styles.chipText, nightlifePreferences.includes(n) && styles.chipTextActive]}>{tr(OPTION_LABELS[n])}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {/* Travel pace */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.travelPace')}</Text>
                {PACE_OPTIONS.map((p) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: Boolean(pace === p.value) }}
                    key={p.value}
                    style={[styles.radioRow, pace === p.value && styles.radioRowActive]}
                    onPress={() => { setPace(p.value); savePref({ pace: p.value }); }}
                  >
                    <View style={[styles.radio, pace === p.value && styles.radioChecked]} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.radioLabel}>{p.label}</Text>
                      <Text style={styles.radioSub}>{p.sub}</Text>
                    </View>
                  </Pressable>
                ))}
              </View>

              {/* Group style */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.travelWith')}</Text>
                <View style={styles.chipGrid}>
                  {GROUP_OPTIONS.map((g) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(groupStyle === g.value) }}
                      key={g.value}
                      style={[styles.chip, groupStyle === g.value && styles.chipActive]}
                      onPress={() => { setGroupStyle(g.value); savePref({ groupStyle: g.value }); }}
                    >
                      <Text style={[styles.chipText, groupStyle === g.value && styles.chipTextActive]}>{g.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {/* Preferred activity times */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.activityTimes')}</Text>
                <View style={styles.chipGrid}>
                  {TIME_OPTIONS.map((tm) => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: Boolean(prefTimes.includes(tm)) }}
                      key={tm} style={[styles.chip, prefTimes.includes(tm) && styles.chipActive]} onPress={() => toggleTime(tm)}>
                      <Text style={[styles.chipText, prefTimes.includes(tm) && styles.chipTextActive]}>{TIME_LABELS[tm]}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              {/* Avoid list */}
              <View style={{ gap: space.sm }}>
                <Text style={styles.prefLabel}>{tr('settings.avoidList')}</Text>
                <View style={styles.avoidInput}>
                  <TextInput
                    style={styles.avoidField}
                    value={avoidInput}
                    onChangeText={setAvoidInput}
                    placeholder={tr('settings.avoidPlaceholder')}
                    placeholderTextColor={color.faint}
                    onSubmitEditing={addAvoid}
                    returnKeyType="done"
                    maxLength={50}
                  />
                  <Pressable style={styles.avoidAdd} onPress={addAvoid}><Text style={styles.avoidAddText}>{tr('settings.avoidAdd')}</Text></Pressable>
                </View>
                {avoidList.length > 0 && (
                  <View style={styles.chipGrid}>
                    {avoidList.map((a) => (
                      <Pressable key={a} style={[styles.chip, styles.chipDanger]} onPress={() => removeAvoid(a)}>
                        <Text style={[styles.chipText, styles.chipTextDanger]}>{a} ×</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>

              {/* Reset learned */}
              <Pressable style={styles.resetBtn} onPress={handleResetLearned}>
                <Text style={styles.resetText}>{tr('settings.resetLearned')}</Text>
              </Pressable>
              <Text style={styles.resetSub}>{tr('settings.resetLearnedHint')}</Text>
            </>
          )}
        </View>

        {/* Admin section — visible to users with role = 'admin' */}
        {isAdmin && (
          <View style={{ gap: space.sm }}>
            <Text style={styles.h}>{tr('settings.admin')}</Text>
            <Pressable
              style={({ pressed }) => [styles.row, styles.rowInline, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => router.push('/admin/feature-flags' as any)}
            >
              <Text style={[styles.item, { flexShrink: 1 }]}>{tr('settings.featureFlags')}</Text>
              {killSwitchCount > 0 && (
                <View style={styles.killPill}>
                  <View style={styles.killDot} />
                  <Text style={styles.killCount}>{tr('settings.killSwitchesOn', { count: killSwitchCount })}</Text>
                </View>
              )}
            </Pressable>
            {rentBuddyEnabled && (
              <Pressable
                style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                onPress={() => router.push('/(rent-a-buddy)/admin' as any)}
              >
                <Text style={styles.item}>{tr('settings.buddyAdmin')}</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Find Your Circle section */}
        <View style={{ gap: space.sm }}>
          <Text style={styles.h}>{tr('settings.findYourCircle')}</Text>
          <Pressable
            style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
            onPress={() => router.push('/profile/edit/location' as any)}
          >
            <Text style={styles.item}>{tr('settings.findYourCircleSettings')}</Text>
          </Pressable>
        </View>

        {/* Privacy section */}
        <View style={{ gap: space.sm }}>
          <Text style={styles.h}>{tr('settings.privacy')}</Text>
          <Pressable
            style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
            onPress={() => router.push('/profile/edit/privacy' as any)}
          >
            <Text style={styles.item}>{tr('settings.privacySettings')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={tr('settings.privacyInformation')}
            accessibilityHint={tr('settings.privacyInformationHint')}
            style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
            onPress={() => router.push('/settings/privacy-policy')}
          >
            <Text style={styles.item}>{tr('settings.privacyInformation')}</Text>
            <Text style={styles.sectionDesc}>{tr('settings.privacyInformationState')}</Text>
          </Pressable>
        </View>

        {/* Safety section */}
        <View style={{ gap: space.sm }}>
          <Text style={styles.h}>{tr('settings.safety')}</Text>
          {SAFETY_ITEMS.map((i) => (
            <Pressable
              key={i}
              style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => onItem(i)}
            >
              <Text style={styles.item}>{tr(i)}</Text>
            </Pressable>
          ))}
        </View>

        {/* Account section */}
        <View style={{ gap: space.sm }}>
          <Text style={styles.h}>{tr('settings.account')}</Text>
          {ACCOUNT_ITEMS.map((i) => (
            <Pressable
              key={i}
              style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
              onPress={() => onItem(i)}
            >
              <Text style={styles.item}>{tr(i)}</Text>
            </Pressable>
          ))}

          {/* Input Intelligence opt-ins (OD-INPUT-1, OD-INPUT-3): shown to every signed-in person,
              NOT behind the client's flag map — a person who opted in can always withdraw. Each row
              asks the server and hides itself when it is neither offered nor on for this person. */}
          {(configured && isAuthed) && <InputAssistanceSettings />}

          {(configured && isAuthed) && (
            <>
              {deletionScheduledAt === null && resolveAccountButton(accountStatus) === 'reactivate' && (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={handleReactivate}
                >
                  <Text style={[styles.item, { color: color.success }]}>{tr('settings.reactivateAccount')}</Text>
                </Pressable>
              )}
              {deletionScheduledAt === null && statusUnread && (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={() => setStatusAttempt((n) => n + 1)}
                  accessibilityRole="button"
                >
                  <Text style={[styles.item, { color: color.mute }]}>{tr('settings.accountStatusUnread')}</Text>
                </Pressable>
              )}
              {deletionScheduledAt === null && !statusUnread && resolveAccountButton(accountStatus) === 'deactivate' && (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={handleDeactivate}
                >
                  <Text style={[styles.item, { color: color.mute }]}>{tr('settings.deactivateAccount')}</Text>
                </Pressable>
              )}
              {deletionScheduledAt !== null ? (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={handleCancelDeletion}
                  disabled={!selfRecoverableUntil || Date.parse(selfRecoverableUntil) <= Date.now()}
                  accessibilityRole="button"
                  accessibilityLabel={tr('settings.recoverDeleted')}
                >
                  <Text style={[styles.item, { color: color.success }]}>{tr('settings.recoverDeleted')}</Text>
                  <Text style={styles.sectionDesc}>
                    {selfRecoverableUntil && Date.parse(selfRecoverableUntil) > Date.now()
                      ? tr('settings.recoverUntil', { date: formatDeletionDate(selfRecoverableUntil) })
                      : tr('settings.recoverAskAdmin')}
                  </Text>
                </Pressable>
              ) : (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                  onPress={handleRequestDeletion}
                >
                  <Text style={[styles.item, { color: color.signal }]}>{tr('settings.deleteAccount')}</Text>
                </Pressable>
              )}
              <Pressable
                style={({ pressed }) => [styles.row, pressed && { opacity: layout.pressedOpacity }]}
                onPress={() => onItem('settings.logOut')}
              >
                <Text style={[styles.item, styles.logout]}>{tr('settings.logOut')}</Text>
              </Pressable>
            </>
          )}
        </View>
      </FormScrollView>
    </View>
  );
}

function formatDeletionDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return tr('settings.scheduledDate');
  return formatDate(d, { day: 'numeric', month: 'long', year: 'numeric' });
}

const styles = StyleSheet.create({
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  h: { ...t.stamp, fontFamily: 'Courier', color: color.mute },
  sectionDesc: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 17 },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md,
  },
  toggleLabel: { ...t.body, color: color.ink },
  toggleSub: { ...t.small, color: color.mute, fontSize: 12, marginTop: 1 },
  loadRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  loadText: { ...t.small, color: color.mute },
  prefLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill,
    borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
  },
  chipActive: { backgroundColor: color.deep, borderColor: color.deep },
  chipDanger: { backgroundColor: '#FFF0EE', borderColor: color.signal },
  chipText: { ...t.small, color: color.ink, fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: color.onInk },
  chipTextDanger: { color: color.signal },
  radioRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, padding: space.md,
  },
  radioRowActive: { borderColor: color.deep, backgroundColor: '#EAF2F4' },
  radio: { width: icon.s18, height: icon.s18, borderRadius: icon.s18 / 2, borderWidth: 2, borderColor: color.haze },
  radioChecked: { borderColor: color.deep, backgroundColor: color.deep },
  radioLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  radioSub: { ...t.small, color: color.mute, fontSize: 11 },
  avoidInput: { flexDirection: 'row', gap: space.sm },
  avoidField: {
    flex: 1, backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.md,
    paddingVertical: space.sm, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, fontSize: 13,
  },
  avoidAdd: {
    paddingHorizontal: space.md, paddingVertical: space.sm, backgroundColor: color.deep,
    borderRadius: radius.md, alignItems: 'center', justifyContent: 'center',
  },
  avoidAddText: { ...t.small, color: color.onInk, fontWeight: '700' },
  resetBtn: {
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.signal,
    borderRadius: radius.md, padding: space.md, alignItems: 'center',
  },
  resetText: { ...t.bodyStrong, color: color.signal, fontSize: 13 },
  resetSub: { ...t.small, color: color.mute, fontSize: 11, lineHeight: 16 },
  row: { backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.lg },
  rowInline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  killPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FFF0EE', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
  killDot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, backgroundColor: '#E03131' },
  killCount: { ...t.small, color: '#E03131', fontWeight: '700', fontSize: 11 },
  item: { ...t.body, color: color.ink },
  logout: { color: color.signal, fontWeight: '700' },
  langRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  langRowLabel: { ...t.body, color: color.ink, fontSize: 14 },
  langRowValue: { ...t.small, color: color.mute, fontSize: 12, marginTop: 2 },
  langChevron: { fontSize: 22, color: color.mute, lineHeight: 26 },
});

/** A row is known by the key of its label, whatever the language. The others are rows that no list shows at the moment. */
type Row = Extract<MessageKey, `settings.${string}`>
  | 'closeFriends' | 'hideCurrentLocation' | 'nearbyVisibility' | 'messagePermissions' | 'privateAccount' | 'hideUpcomingTrips';

/** The words on the left are stored on the server and stay English; only what is shown follows the language. */
const OPTION_LABELS = {
  beach: 'settings.beach', food: 'settings.food', nightlife: 'settings.nightlife', adventure: 'settings.adventure', culture: 'settings.culture',
  wellness: 'settings.wellness', photography: 'settings.photography', shopping: 'settings.shopping', luxury: 'settings.luxury', backpacking: 'settings.backpacking',
  'street food': 'settings.streetFood', seafood: 'settings.seafood', vegetarian: 'settings.vegetarian', vegan: 'settings.vegan',
  'local cuisine': 'settings.localCuisine', 'fine dining': 'settings.fineDining', coffee: 'settings.coffee',
  bars: 'settings.bars', clubs: 'settings.clubs', 'live music': 'settings.liveMusic', rooftop: 'settings.rooftop', 'night markets': 'settings.nightMarkets',
} as const;

/** First on the page, with a globe and the language's own name: somebody who cannot read the rest must find it. */
function LanguageRow() {
  const language = LOCALES[appLocale()].nativeName;
  return (
    <Pressable
      style={({ pressed }) => [styles.langRow, pressed && { opacity: layout.pressedOpacity }]}
      onPress={() => router.push('/settings/language')}
      accessibilityRole="button"
      accessibilityLabel={tr('settings.appLanguageIs', { language })}
      testID="settings-app-language"
    >
      <Globe size={icon.s18} color={color.ink} />
      <View style={{ flex: 1 }}>
        <Text style={styles.langRowLabel}>{tr('settings.appLanguage')}</Text>
        <Text style={styles.langRowValue}>{language}</Text>
      </View>
    </Pressable>
  );
}
