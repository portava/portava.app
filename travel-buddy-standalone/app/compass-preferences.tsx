/**
 * Compass Preferences Screen
 *
 * Controls personalisation, visibility, notification preferences, and the
 * "Boost my visibility" toggle with granular sub-controls.
 *
 * Accessible from: Profile → Settings → Compass Preferences
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet, Switch,
  ActivityIndicator, Alert,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Sparkles, Eye, EyeOff, Bell, Shield, Zap,
  ChevronDown, ChevronUp, Check, Globe, Users,
} from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional';
import { color, space, radius, type as t, icon, dot} from '../src/theme/tokens';
import { useCompassPreferences } from '../src/hooks/compass/useCompassPreferences';
import { ErrorState } from '../src/components/ui/ErrorState'; import { useSession } from '../src/context/SessionContext'; import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey';
import {
  fetchCompassSenseSettings,
  putCompassSenseSettings,
  type CompassSenseSettings,
  type CompassSensePresence,
  type CompassListKey,
} from '../src/services/compass';
import { AVOID_LABELS, AVOID_STYLES, BUDGET_LABELS, BUDGET_STYLES, LOCATION_MODES, SAFETY_PREFERENCES, TRAVEL_STYLES } from '../src/lib/compassPreferenceOptions';
import { showAgain } from '../src/services/hiddenChoices';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../src/hooks/useBottomInset'; import { SenseNudgesPanel } from '../src/features/live/SenseNudgesPanel'; import { useRentABuddyFlag } from '../src/hooks/useRentABuddyFlag'; import { appLocale, codeLabel, codeText, isRTL, tr } from '../src/i18n/index.ts';

// ── Option constants ──────────────────────────────────────────────────────────

const INTEREST_OPTIONS = [
  'nightlife', 'food', 'beach', 'luxury', 'culture', 'adventure',
  'wellness', 'photography', 'backpacking', 'shopping', 'business',
  'events', 'nature', 'sports', 'art', 'music',
];

const LANGUAGE_OPTIONS = [
  'en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'ko', 'ar',
  'ru', 'hi', 'nl', 'pl', 'tr', 'vi', 'th',
];

const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', // i18n-ignore: each language in its own name
  pt: 'Português', it: 'Italiano', ja: '日本語', zh: '中文', // i18n-ignore: each language in its own name
  ko: '한국어', ar: 'العربية', ru: 'Русский', hi: 'हिन्दी', // i18n-ignore: each language in its own name
  nl: 'Nederlands', pl: 'Polski', tr: 'Türkçe', vi: 'Tiếng Việt', th: 'ไทย', // i18n-ignore: each language in its own name
};

const NOTIFICATION_KEYS: { key: string; label: string }[] = [
  { key: 'new_recommendation',  label: tr('compassSettings.noticeRecommendations') },
  { key: 'nearby_traveler',     label: tr('compassSettings.noticeTravelers') },
  { key: 'trending_city',       label: tr('compassSettings.noticeTrending') },
  { key: 'buddy_available',     label: tr('compassSettings.noticeBuddies') },
  { key: 'event_match',         label: tr('compassSettings.noticeEvents') },
];

const VISIBILITY_SUB: { key: string; label: string }[] = [
  { key: 'show_in_nearby',      label: tr('compassSettings.showInNearby') },
  { key: 'wider_post_reach',    label: tr('compassSettings.widerReach') },
  { key: 'recommend_events',    label: tr('compassSettings.recommendEvents') },
  { key: 'recommend_crew',      label: tr('compassSettings.recommendCrew') },
  { key: 'boost_buddy_profile', label: tr('compassSettings.boostBuddyProfile') },
];

const sayNotConfirmed = () =>
  Alert.alert(tr('compass.checkYourSettings'), tr('compassSettings.checkBeforeTryingAgain'));

// ── Section wrapper ───────────────────────────────────────────────────────────

function Section({
  title, Icon, children,
}: {
  title: string;
  Icon: React.ComponentType<{ size: number; color: string }>;
  children: React.ReactNode;
}) {
  return (
    <View style={s.section}>
      <View style={s.sectionHeader}>
        <Icon size={16} color={color.signal} />
        <Text style={s.sectionTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

// ── Toggle row ────────────────────────────────────────────────────────────────

function ToggleRow({
  label, value, onChange, sub,
}: {
  label: string; value: boolean; onChange: (v: boolean) => void; sub?: string;
}) {
  return (
    <View style={s.toggleRow}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.toggleLabel}>{label}</Text>
        {sub && <Text style={s.toggleSub}>{sub}</Text>}
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: color.haze, true: color.signal + '88' }}
        thumbColor={value ? color.signal : '#fff'}
      />
    </View>
  );
}

// ── Chip selector ─────────────────────────────────────────────────────────────

function ChipSelector({
  options, selected, onToggle, labelMap,
}: {
  options: string[];
  selected: string[];
  onToggle: (key: string) => void;
  labelMap?: Record<string, string>;
}) {
  return (
    <View style={s.chipWrap}>
      {options.map((opt) => {
        const active = selected.includes(opt);
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: Boolean(active) }}
            key={opt}
            style={[s.chip, active && s.chipActive]}
            onPress={() => onToggle(opt)}
          >
            {active && <Check size={10} color={color.signal} />}
            <Text style={[s.chipLabel, active && s.chipLabelActive]}>
              {labelMap?.[opt] ?? (appLocale() === 'en' ? codeText : codeLabel)(opt)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── One of several, each with what it does ────────────────────────────────────

function OptionRows({ options, value, onChange }: {
  options: { key: string; label: string; sub: string }[]; value: string; onChange: (key: string) => void;
}) {
  return (
    <>
      {options.map((option) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={option.label}
          accessibilityHint={option.sub}
          accessibilityState={{ selected: value === option.key }}
          key={option.key}
          style={s.radioRow}
          onPress={() => onChange(option.key)}
        >
          <View style={[s.radio, value === option.key && s.radioActive]}>
            {value === option.key && <View style={s.radioDot} />}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.radioLabel}>{option.label}</Text>
            <Text style={s.toggleSub}>{option.sub}</Text>
          </View>
        </Pressable>
      ))}
    </>
  );
}

// ── Compass Sense section ─────────────────────────────────────────────────────

const SENSE_PRESENCE_LEVELS: { key: CompassSensePresence; label: string; sub: string }[] = [
  { key: 'passive', label: tr('compassSettings.sensePassive'), sub: tr('compassSettings.sensePassiveNote') },
  { key: 'aware',   label: tr('compassSettings.senseAware'),   sub: tr('compassSettings.senseAwareNote') },
  { key: 'active',  label: tr('compassSettings.senseActive'),  sub: tr('compassSettings.senseActiveNote') },
];

const SENSE_CATEGORY_ROWS: { key: string; label: string; sub: string }[] = [
  { key: 'timing',    label: tr('compassSettings.nudgeTiming'),   sub: tr('compassSettings.nudgeTimingNote') },
  { key: 'events',    label: tr('compassSettings.nudgeEvents'),           sub: tr('compassSettings.nudgeEventsNote') },
  { key: 'weather',   label: tr('compassSettings.nudgeWeather'),        sub: tr('compassSettings.nudgeWeatherNote') },
  { key: 'circle',    label: tr('compassSettings.nudgeCircle'),    sub: tr('compassSettings.nudgeCircleNote') },
  { key: 'free_time', label: tr('compassSettings.nudgeFreeTime'),  sub: tr('compassSettings.nudgeFreeTimeNote') },
];

function SenseSection() {
  const [sense, setSense] = useState<CompassSenseSettings | null>(null);
  const [enabled, setEnabled] = useState(true);
  const stored = useRef<CompassSenseSettings | null>(null), newest = useRef(0), queue = useRef<Promise<unknown>>(Promise.resolve()); const [loadFailed, setLoadFailed] = useState(false); const [reloadKey, setReloadKey] = useState(0); // TM-live COMP-F11: a failed settings read is said, with a retry

  useEffect(() => {
    let mounted = true;
    (async () => {
      const r = await fetchCompassSenseSettings();
      if (!mounted) return;
      if (r.ok && r.compassEnabled === false) { setEnabled(false); return; }
      if (r.ok && r.data) { stored.current = r.data; setSense(r.data); setLoadFailed(false); } else setLoadFailed(true);
    })();
    return () => { mounted = false; };
  }, [reloadKey]);

  const save = useCallback((patch: { presenceLevel?: CompassSensePresence; categories?: Record<string, boolean> }) => { // Shown at once and saved one after the other: a second quick tap was lost before.
    const mine = ++newest.current; setSense((prev) => prev && { ...prev, ...patch, categories: { ...prev.categories, ...patch.categories } });
    queue.current = queue.current.then(async () => {
      const r = await putCompassSenseSettings(patch);
      if (r.ok && r.data) stored.current = r.data; else sayNotConfirmed(); if (mine === newest.current) setSense(stored.current);
    });
  }, []);

  if (enabled && !sense && loadFailed) return (<Section title={tr('compassSettings.compassSense')} Icon={Bell}><Text style={s.fieldSubLabel} testID="sense-settings-failed">{tr('compassSettings.senseNotLoaded')}</Text><Pressable onPress={() => setReloadKey((k) => k + 1)} testID="sense-settings-retry"><Text style={s.fieldLabel}>{tr('common.tryAgain')}</Text></Pressable></Section>); if (!enabled || !sense) return null;

  return (
    <Section title={tr('compassSettings.compassSense')} Icon={Bell}>
      <Text style={s.fieldSubLabel}>
        {/* The server keeps to the caps and the quiet hours. */}
        {tr('compassSettings.senseIntro')}
      </Text>
      <Text style={[s.fieldLabel, { marginTop: space.sm }]}>{tr('compassSettings.presenceLevel')}</Text>
      {SENSE_PRESENCE_LEVELS.map((p) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: Boolean(sense.presenceLevel === p.key) }}
          key={p.key}
          style={s.radioRow}
          onPress={() => save({ presenceLevel: p.key })}
        >
          <View style={[s.radio, sense.presenceLevel === p.key && s.radioActive]}>
            {sense.presenceLevel === p.key && <View style={s.radioDot} />}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.radioLabel}>{p.label}</Text>
            <Text style={s.fieldSubLabel}>{p.sub}</Text>
          </View>
        </Pressable>
      ))}
      {sense.presenceLevel !== 'passive' && (
        <>
          <Text style={[s.fieldLabel, { marginTop: space.md }]}>{tr('compassSettings.nudgeCategories')}</Text>
          {SENSE_CATEGORY_ROWS.map((c) => (
            <ToggleRow
              key={c.key}
              label={c.label}
              sub={c.sub}
              value={sense.categories[c.key] !== false}
              onChange={(v) => save({ categories: { [c.key]: v } })}
            />
          ))}
        </>
      )}<SenseNudgesPanel />
    </Section>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function CompassPreferencesScreen() {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <ViewerPreferences key={JSON.stringify([scope, userId])} />;
}

function ViewerPreferences() {
  const insets = useSafeAreaInsets();
  const { prefs, loading, saving, update: send, reload, refresh } = useCompassPreferences();
  // The location settings screen changes the same setting, and a card's menu the hidden content.
  const seen = useRef(false);
  useFocusEffect(useCallback(() => {
    if (seen.current) refresh();
    seen.current = true;
  }, [refresh]));
  const update = useCallback(async (patch: Parameters<typeof send>[0]) => {
    if (!(await send(patch))) sayNotConfirmed();
  }, [send]);
  const [subsOpen, setSubsOpen] = useState(false);
  const navBarScrollHandler = useNavBarScrollHandler();
  // The Rent a Buddy section (discoverable toggle, "Edit Buddy profile &
  // pricing") is shown only while rent_buddy_enabled is on (off in production,
  // 2026-10-22): its link opened the (rent-a-buddy) "COMING SOON" gate.
  const rentABuddyOn = useRentABuddyFlag().enabled;

  const toggle = useCallback(
    async (key: keyof import('../src/services/compass').CompassPreferences, value: unknown) => {
      await update({ [key]: value } as any);
    },
    [update],
  );

  /** Sends the one entry that was tapped: another phone may have changed the rest of the list. */
  const toggleIn = (list: CompassListKey) => (entry: string) =>
    update({ list_changes: { [list]: (prefs?.[list] ?? []).includes(entry) ? { remove: [entry] } : { add: [entry] } } });

  const handleBoostToggle = useCallback((enabled: boolean) => update({ boost_visibility_enabled: enabled }), [update]);

  // Defaults in place of unread preferences looked like the person's own, and the
  // first tap on a chip replaced the stored list with that one entry.
  if (loading || !prefs) {
    return (
      <View style={[s.root, { paddingTop: insets.top }]}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={8}>
            <ArrowLeft size={22} color={color.ink} />
          </Pressable>
          <Text style={s.headerTitle}>{tr('settings.compassPreferences')}</Text>
        </View>
        <View style={s.center}>
          {loading ? <ActivityIndicator size="large" color={color.signal} />
            : <ErrorState message={tr('compassSettings.couldNotBeLoaded')} onRetry={reload} />}
        </View>
      </View>
    );
  }

  const interests            = prefs?.interests ?? [];
  const travelStyles         = prefs?.travel_styles ?? [];
  const preferredLanguages   = prefs?.preferred_languages ?? [];
  const hiddenCats           = prefs?.hidden_categories ?? [];
  const mutedHashtags        = prefs?.muted_hashtags ?? [];
  const excludeBudgetStyles  = prefs?.exclude_budget_styles ?? [];
  const notifPrefs           = prefs?.notification_preferences ?? {};
  const boostEnabled         = prefs?.boost_visibility_enabled ?? true; // on until somebody switches it off, as the ranking takes it
  const locationMode         = prefs?.location_privacy_mode ?? 'city_only';
  const delayedDefault       = prefs?.delayed_post_default ?? false;
  const visibilitySubs       = prefs?.visibility_sub_controls ?? {};
  const avoidStyles          = prefs?.avoid_styles ?? [];
  const safetyPref           = prefs?.safety_preference ?? 'standard';
  const buddyDiscoverable    = prefs?.rent_buddy_discoverable ?? true;

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('settings.compassPreferences')}</Text>
        {saving && <ActivityIndicator size="small" color={color.signal} style={{ marginStart: 'auto' }} />}
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 80 }}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >

        {/* ── Interests & Style ── */}
        <Section title={tr('compassSettings.interestsAndStyle')} Icon={Sparkles}>
          <Text style={s.fieldLabel}>{tr('compass.yourInterests')}</Text>
          <ChipSelector
            options={INTEREST_OPTIONS}
            selected={interests}
            onToggle={toggleIn('interests')}
          />

          <Text style={[s.fieldLabel, { marginTop: space.lg }]}>{tr('compassSettings.howYouTravel')}</Text>
          <Text style={s.fieldSubLabel}>{tr('compassSettings.howYouTravelNote')}</Text>
          <ChipSelector
            options={[...TRAVEL_STYLES, ...travelStyles.filter((style) => !TRAVEL_STYLES.includes(style))]}
            selected={travelStyles}
            onToggle={toggleIn('travel_styles')}
          />

          <Text style={[s.fieldLabel, { marginTop: space.lg }]}>{tr('compassSettings.excludeBudgets')}</Text>
          <ChipSelector
            options={BUDGET_STYLES} labelMap={BUDGET_LABELS}
            selected={excludeBudgetStyles}
            onToggle={toggleIn('exclude_budget_styles')}
          />

          <Text style={[s.fieldLabel, { marginTop: space.lg }]}>{tr('compassSettings.leaveOut')}</Text>
          <ChipSelector
            options={AVOID_STYLES}
            selected={avoidStyles}
            onToggle={toggleIn('avoid_styles')}
            labelMap={AVOID_LABELS}
          />

          <ToggleRow
            label={tr('compassSettings.delayedPosting')}
            sub={tr('compassSettings.delayedPostingNote')}
            value={delayedDefault}
            onChange={(v) => toggle('delayed_post_default', v)}
          />
        </Section>

        {/* ── Language Preferences ── */}
        <Section title={tr('compassSettings.languagePreferences')} Icon={Globe}>
          <Text style={s.fieldLabel}>{tr('compassSettings.contentLanguages')}</Text>
          <Text style={s.fieldSubLabel}>{tr('compassSettings.contentLanguagesNote')}</Text>
          <ChipSelector
            options={LANGUAGE_OPTIONS}
            selected={preferredLanguages}
            onToggle={toggleIn('preferred_languages')}
            labelMap={LANGUAGE_LABELS}
          />
        </Section>

        {/* ── Safety & Visibility ── */}
        <Section title={tr('compassSettings.safetyAndVisibility')} Icon={Shield}>
          <Text style={s.fieldLabel}>{tr('compass.safetyPreference')}</Text>
          <OptionRows options={SAFETY_PREFERENCES} value={safetyPref} onChange={(key) => toggle('safety_preference', key)} />
          <ToggleRow
            label={tr('compassSettings.verifiedPeopleOnly')}
            sub={tr('compassSettings.verifiedPeopleOnlyNote')}
            value={prefs.verified_users_only === true}
            onChange={(v) => toggle('verified_users_only', v)}
          />
          <ToggleRow
            label={tr('compassSettings.publicMeetupsOnly')}
            sub={tr('compassSettings.publicMeetupsOnlyNote')}
            value={prefs.public_meetups_only === true}
            onChange={(v) => toggle('public_meetups_only', v)}
          />

          <Text style={[s.fieldLabel, { marginTop: space.md }]}>{tr('compassSettings.locationMode')}</Text>
          <Text style={s.fieldSubLabel}>{tr('compassSettings.locationModeNote')}</Text>
          <OptionRows options={LOCATION_MODES} value={locationMode} onChange={(key) => toggle('location_privacy_mode', key)} />
          <Pressable accessibilityRole="button" style={s.linkRow} onPress={() => router.push('/profile/edit/location' as any)}>
            <Text style={s.linkLabel}>{tr('compassSettings.openLocationSettings')}</Text>
          </Pressable>
        </Section>

        {/* ── Hidden Content ── */}
        <Section title={tr('compassSettings.hiddenContent')} Icon={EyeOff}>
          {hiddenCats.length === 0 && mutedHashtags.length === 0 ? (
            <Text style={s.emptyHint}>
              {/* Says where something is hidden, because it cannot be done here. */}
              {tr('compassSettings.nothingHidden')}
            </Text>
          ) : (
            <>
              {hiddenCats.length > 0 && (
                <>
                  <Text style={s.fieldLabel}>{tr('compassSettings.hiddenCategories')}</Text>
                  <ChipSelector
                    options={hiddenCats}
                    selected={[]}
                    onToggle={(cat) => { showAgain('category', cat); void toggleIn('hidden_categories')(cat); }}
                  />
                  <Text style={s.fieldSubLabel}>{tr('compassSettings.tapToUnhide')}</Text>
                </>
              )}
              {mutedHashtags.length > 0 && (
                <>
                  <Text style={[s.fieldLabel, { marginTop: space.md }]}>{tr('compassSettings.mutedTopics')}</Text>
                  <ChipSelector
                    options={mutedHashtags} labelMap={Object.fromEntries(mutedHashtags.map((tag) => [tag, tag.replace(/_/g, ' ')]))} // i18n-ignore: a hashtag stays as it was written
                    selected={[]}
                    onToggle={(tag) => { showAgain('topic', tag); void toggleIn('muted_hashtags')(tag); }}
                  />
                  <Text style={s.fieldSubLabel}>{tr('compassSettings.tapToUnmute')}</Text>
                </>
              )}
            </>
          )}
        </Section>

        {/* ── Rent a Buddy ── */}
        {rentABuddyOn ? (
          <Section title={tr('profile.rentABuddy')} Icon={Users}>
            <ToggleRow
              label={tr('compassSettings.showBuddyProfile')}
              sub={tr('compassSettings.showBuddyProfileNote')}
              value={buddyDiscoverable}
              onChange={(v) => toggle('rent_buddy_discoverable', v)}
            />
            <Pressable
              style={s.linkRow}
              onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard' as any)}
            >
              <Text style={s.linkLabel}>{tr('compassSettings.editBuddyProfile')}</Text>
            </Pressable>
          </Section>
        ) : null}

        {/* ── Notification Preferences ── */}
        <Section title={tr('compassSettings.notificationPreferences')} Icon={Bell}>
          <Text style={s.fieldSubLabel}>{tr('compassSettings.notificationNote')}</Text>
          {NOTIFICATION_KEYS.map((n) => (
            <ToggleRow
              key={n.key}
              label={n.label}
              value={notifPrefs[n.key] !== false}
              onChange={(v) => update({ notification_preferences: { [n.key]: v } })}
            />
          ))}
        </Section>

        {/* ── Compass Sense ── */}
        <SenseSection />

        {/* ── Visibility Rewards ── */}
        <Section title={tr('compassSettings.visibilityRewards')} Icon={Zap}>
          <ToggleRow
            label={tr('compassSettings.boost')}
            sub={tr('compassSettings.boostNote')}
            value={boostEnabled}
            onChange={handleBoostToggle}
          />

          <Pressable
            style={s.expandRow}
            accessibilityRole="button"
            accessibilityLabel={tr('compassSettings.whereShown')}
            accessibilityState={{ expanded: subsOpen }}
            onPress={() => setSubsOpen((open) => !open)}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.expandLabel}>{tr('compassSettings.whereShown')}</Text>
              <Text style={s.toggleSub}>{tr('compassSettings.whereShownNote')}</Text>
            </View>
            {subsOpen
              ? <ChevronUp size={16} color={color.mute} />
              : <ChevronDown size={16} color={color.mute} />}
          </Pressable>

          {subsOpen && VISIBILITY_SUB.map((vs) => (
            <ToggleRow
              key={vs.key}
              label={vs.label}
              value={visibilitySubs[vs.key] !== false}
              onChange={(v) => update({ visibility_sub_controls: { [vs.key]: v } })}
            />
          ))}
        </Section>

        {/* ── Compass Remembers (Phase 6) ── */}
        <Section title={tr('compassSettings.memory')} Icon={Sparkles}>
          <Pressable
            style={s.expandRow}
            testID="compass-remembers-link"
            onPress={() => router.push('/compass-memories')}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>{tr('compass.compassRemembers')}</Text>
              <Text style={{ ...t.small, color: color.mute }}>
                {tr('compassSettings.remembersNote')}
              </Text>
            </View>
            <ChevronDown size={16} color={color.mute} style={{ transform: [{ rotate: isRTL() ? '90deg' : '-90deg' }] }} />
          </Pressable>
          <Pressable
            style={s.expandRow}
            testID="compass-memory-link"
            onPress={() => router.push('/compass-memory' as any)}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>{tr('compass.memoryIntelligence')}</Text>
              <Text style={{ ...t.small, color: color.mute }}>
                {tr('compassSettings.memoryIntelligenceNote')}
              </Text>
            </View>
            <ChevronDown size={16} color={color.mute} style={{ transform: [{ rotate: isRTL() ? '90deg' : '-90deg' }] }} />
          </Pressable>
        </Section>

        {/* ── Data & Privacy ── */}
        <Section title={tr('compassSettings.dataAndPrivacy')} Icon={Shield}>
          <Pressable
            style={s.expandRow}
            testID="compass-settings-link"
            onPress={() => router.push('/compass-settings' as any)}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>{tr('compass.compassSettings')}</Text>
              <Text style={{ ...t.small, color: color.mute }}>
                {tr('compassSettings.dataNote')}
              </Text>
            </View>
            <ChevronDown size={16} color={color.mute} style={{ transform: [{ rotate: isRTL() ? '90deg' : '-90deg' }] }} />
          </Pressable>
        </Section>

        <PlainBottomFiller />

      </ScrollView>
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
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  headerTitle: {
    ...t.heading,
    color: color.ink,
    fontSize: 17, flexShrink: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: {
    marginTop: space.lg,
    marginHorizontal: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.sm,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginBottom: space.xs,
  },
  sectionTitle: {
    ...t.bodyStrong,
    color: color.ink,
    fontSize: 15, flexShrink: 1,
  },
  fieldLabel: {
    ...t.small,
    color: color.deep,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: space.xs,
  },
  fieldSubLabel: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
    marginTop: 2,
    fontStyle: 'italic',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
  },
  chip: {
    flexDirection: 'row', maxWidth: '100%', // a muted topic can be longer than the card
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.md,
    paddingVertical: 7, minHeight: 44, minWidth: 44, justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  chipActive: {
    backgroundColor: color.signal + '12',
    borderColor: color.signal + '50',
  },
  chipLabel: {
    ...t.small, flexShrink: 1,
    color: color.deep,
    fontSize: 12,
    textTransform: appLocale() === 'en' ? 'capitalize' : 'none',
  },
  chipLabelActive: {
    color: color.signal,
    fontWeight: '700',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  toggleLabel: {
    ...t.body,
    color: color.ink,
    fontSize: 14,
  },
  toggleSub: {
    ...t.small,
    color: color.mute,
    fontSize: 11,
    lineHeight: 15,
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  radio: {
    width: icon.s20, height: icon.s20,
    borderRadius: icon.s20 / 2,
    borderWidth: 2,
    borderColor: color.haze,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioActive: {
    borderColor: color.signal,
  },
  radioDot: {
    width: dot.s10,
    height: dot.s10,
    borderRadius: dot.s10 / 2,
    backgroundColor: color.signal,
  },
  radioLabel: {
    ...t.body,
    color: color.ink,
    fontSize: 14,
    textTransform: appLocale() === 'en' ? 'capitalize' : 'none',
  },
  emptyHint: {
    ...t.small,
    color: color.mute,
    lineHeight: 18,
    fontStyle: 'italic',
  },
  expandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  expandLabel: {
    ...t.bodyStrong,
    color: color.deep,
    fontSize: 13,
  },
  linkRow: {
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.haze,
  },
  linkLabel: {
    ...t.body,
    color: color.signal,
    fontSize: 14,
  },
});
