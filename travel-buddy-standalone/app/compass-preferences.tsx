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
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft, Sparkles, Eye, EyeOff, Bell, Shield, Zap,
  ChevronDown, ChevronUp, Check, Globe, Users,
} from 'lucide-react-native';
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
import { AVOID_LABELS, AVOID_STYLES, BUDGET_STYLES, LOCATION_MODES, SAFETY_PREFERENCES, TRAVEL_STYLES } from '../src/lib/compassPreferenceOptions';
import { showAgain } from '../src/services/hiddenChoices';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../src/hooks/useBottomInset'; import { SenseNudgesPanel } from '../src/features/live/SenseNudgesPanel'; import { useRentABuddyFlag } from '../src/hooks/useRentABuddyFlag';

// ── Option constants ──────────────────────────────────────────────────────────

const INTEREST_OPTIONS = [
  'nightlife', 'food', 'beach', 'luxury', 'culture', 'adventure',
  'wellness', 'photography', 'backpacking', 'shopping', 'business',
  'events', 'nature', 'sports', 'art', 'music',
];

const LANGUAGE_OPTIONS = [
  'en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'ko', 'ar',
  'ru', 'hi', 'nl', 'pl', 'tr',
];

const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch',
  pt: 'Português', it: 'Italiano', ja: '日本語', zh: '中文',
  ko: '한국어', ar: 'العربية', ru: 'Русский', hi: 'हिन्दी',
  nl: 'Nederlands', pl: 'Polski', tr: 'Türkçe',
};

const NOTIFICATION_KEYS: { key: string; label: string }[] = [
  { key: 'new_recommendation',  label: 'New personalized recommendations' },
  { key: 'nearby_traveler',     label: 'Travelers nearby with shared interests' },
  { key: 'trending_city',       label: 'Trending spots in your city' },
  { key: 'buddy_available',     label: 'Buddies available in your city' },
  { key: 'event_match',         label: 'Events that match your interests' },
];

const VISIBILITY_SUB: { key: string; label: string }[] = [
  { key: 'show_in_nearby',      label: 'Show me in Nearby Travelers' },
  { key: 'wider_post_reach',    label: 'Boost my posts to a wider audience' },
  { key: 'recommend_events',    label: 'Recommend my events to others' },
  { key: 'recommend_crew',      label: 'Recommend me for Trip Crew' },
  { key: 'boost_buddy_profile', label: 'Show my Buddy profile more often' },
];

const sayNotConfirmed = () =>
  Alert.alert('Check your settings', 'We could not confirm the change. Look at the setting before you try again.');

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
              {labelMap?.[opt] ?? opt.replace(/_/g, ' ')}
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
  { key: 'passive', label: 'Passive', sub: 'Compass Sense stays silent' },
  { key: 'aware',   label: 'Aware',   sub: 'Only time-critical nudges (timing, events, weather)' },
  { key: 'active',  label: 'Active',  sub: 'All helpful nudges, still capped per day' },
];

const SENSE_CATEGORY_ROWS: { key: string; label: string; sub: string }[] = [
  { key: 'timing',    label: 'Leave-earlier alerts',   sub: 'When travel time threatens a planned arrival' },
  { key: 'events',    label: 'Saved events',           sub: 'When an event you saved starts soon' },
  { key: 'weather',   label: 'Weather changes',        sub: 'When the forecast affects today\u2019s plans' },
  { key: 'circle',    label: 'Circle plan changes',    sub: 'When a meetup you joined changes' },
  { key: 'free_time', label: 'Free time suggestions',  sub: 'When a free block opens in your day' },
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

  if (enabled && !sense && loadFailed) return (<Section title="Compass Sense" Icon={Bell}><Text style={s.fieldSubLabel} testID="sense-settings-failed">Couldn't load your Compass Sense settings. This is not "off" — it could not be read.</Text><Pressable accessibilityRole="button" onPress={() => setReloadKey((k) => k + 1)} testID="sense-settings-retry"><Text style={s.fieldLabel}>Try again</Text></Pressable></Section>); if (!enabled || !sense) return null;

  return (
    <Section title="Compass Sense" Icon={Bell}>
      <Text style={s.fieldSubLabel}>
        Proactive nudges that stay quiet unless something genuinely useful comes up.
        Everything is enforced server-side with daily caps and quiet hours.
      </Text>
      <Text style={[s.fieldLabel, { marginTop: space.sm }]}>Presence level</Text>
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
          <Text style={[s.fieldLabel, { marginTop: space.md }]}>Nudge categories</Text>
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
  // pricing") is shown only while rent_buddy_enabled is on (corrected
  // 2026-12-30): with it off, its link opened the (rent-a-buddy) "COMING SOON" gate.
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
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/')} hitSlop={11}>
            <ArrowLeft size={22} color={color.ink} />
          </Pressable>
          <Text style={s.headerTitle}>Compass Preferences</Text>
        </View>
        <View style={s.center}>
          {loading ? <ActivityIndicator size="large" color={color.signal} />
            : <ErrorState message="Your Compass preferences could not be loaded. Nothing you saved was changed." onRetry={reload} />}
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
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/')} hitSlop={11}>
          <ArrowLeft size={22} color={color.ink} />
        </Pressable>
        <Text style={s.headerTitle}>Compass Preferences</Text>
        {saving && <ActivityIndicator size="small" color={color.signal} style={{ marginLeft: 'auto' }} />}
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 80 }}
        onScroll={navBarScrollHandler}
        scrollEventThrottle={16}
      >

        {/* ── Interests & Style ── */}
        <Section title="Interests & Style" Icon={Sparkles}>
          <Text style={s.fieldLabel}>Your interests</Text>
          <ChipSelector
            options={INTEREST_OPTIONS}
            selected={interests}
            onToggle={toggleIn('interests')}
          />

          <Text style={[s.fieldLabel, { marginTop: space.lg }]}>How you travel</Text>
          <Text style={s.fieldSubLabel}>Styles you pick here are used only for your suggestions. Taking one off also removes it from your profile.</Text>
          <ChipSelector
            options={[...TRAVEL_STYLES, ...travelStyles.filter((style) => !TRAVEL_STYLES.includes(style))]}
            selected={travelStyles}
            onToggle={toggleIn('travel_styles')}
          />

          <Text style={[s.fieldLabel, { marginTop: space.lg }]}>Budget styles to exclude from feed</Text>
          <ChipSelector
            options={BUDGET_STYLES}
            selected={excludeBudgetStyles}
            onToggle={toggleIn('exclude_budget_styles')}
          />

          <Text style={[s.fieldLabel, { marginTop: space.lg }]}>Leave out</Text>
          <ChipSelector
            options={AVOID_STYLES}
            selected={avoidStyles}
            onToggle={toggleIn('avoid_styles')}
            labelMap={AVOID_LABELS}
          />

          <ToggleRow
            label="Use delayed posting by default"
            sub="A new post with a place waits until you have left. If we can’t tell when you leave, it waits 24 hours. Highlights cannot wait, so they go out without the place. When this is off, a post with an exact place may still wait."
            value={delayedDefault}
            onChange={(v) => toggle('delayed_post_default', v)}
          />
        </Section>

        {/* ── Language Preferences ── */}
        <Section title="Language Preferences" Icon={Globe}>
          <Text style={s.fieldLabel}>Preferred content languages</Text>
          <Text style={s.fieldSubLabel}>Shows more in these languages near the top.</Text>
          <ChipSelector
            options={LANGUAGE_OPTIONS}
            selected={preferredLanguages}
            onToggle={toggleIn('preferred_languages')}
            labelMap={LANGUAGE_LABELS}
          />
        </Section>

        {/* ── Safety & Visibility ── */}
        <Section title="Safety & Visibility" Icon={Shield}>
          <Text style={s.fieldLabel}>Safety preference</Text>
          <OptionRows options={SAFETY_PREFERENCES} value={safetyPref} onChange={(key) => toggle('safety_preference', key)} />
          <ToggleRow
            label="Verified people only"
            sub="Suggest only verified people"
            value={prefs.verified_users_only === true}
            onChange={(v) => toggle('verified_users_only', v)}
          />
          <ToggleRow
            label="Public meetups only"
            sub="Suggest only meetups that are open to everybody"
            value={prefs.public_meetups_only === true}
            onChange={(v) => toggle('public_meetups_only', v)}
          />

          <Text style={[s.fieldLabel, { marginTop: space.md }]}>Location privacy mode</Text>
          <Text style={s.fieldSubLabel}>The same setting as in your location settings.</Text>
          <OptionRows options={LOCATION_MODES} value={locationMode} onChange={(key) => { if (key !== locationMode || key === 'full_sharing') void toggle('location_privacy_mode', key); }} />
          <Pressable accessibilityRole="button" style={s.linkRow} onPress={() => router.push('/profile/edit/location' as any)}>
            <Text style={s.linkLabel}>Open location settings →</Text>
          </Pressable>
        </Section>

        {/* ── Hidden Content ── */}
        <Section title="Hidden Content" Icon={EyeOff}>
          {hiddenCats.length === 0 && mutedHashtags.length === 0 ? (
            <Text style={s.emptyHint}>
              You haven't hidden any categories or muted any topics yet.
              Most suggestions have a ⋯ menu, also on the map. Use it to hide their category or mute a topic. You still find what you save, plan or search for.
            </Text>
          ) : (
            <>
              {hiddenCats.length > 0 && (
                <>
                  <Text style={s.fieldLabel}>Hidden categories</Text>
                  <ChipSelector
                    options={hiddenCats}
                    selected={[]}
                    onToggle={(cat) => { showAgain('category', cat); void toggleIn('hidden_categories')(cat); }}
                  />
                  <Text style={s.fieldSubLabel}>Tap a chip to unhide that category</Text>
                </>
              )}
              {mutedHashtags.length > 0 && (
                <>
                  <Text style={[s.fieldLabel, { marginTop: space.md }]}>Muted topics</Text>
                  <ChipSelector
                    options={mutedHashtags}
                    selected={[]}
                    onToggle={(tag) => { showAgain('topic', tag); void toggleIn('muted_hashtags')(tag); }}
                  />
                  <Text style={s.fieldSubLabel}>Tap a chip to unmute that topic</Text>
                </>
              )}
            </>
          )}
        </Section>

        {/* ── Rent a Buddy ── */}
        {rentABuddyOn ? (
          <Section title="Rent a Buddy" Icon={Users}>
            <ToggleRow
              label="Show my Buddy profile in recommendations"
              sub="Compass will suggest you as a Buddy to compatible travelers"
              value={buddyDiscoverable}
              onChange={(v) => toggle('rent_buddy_discoverable', v)}
            />
            <Pressable accessibilityRole="button"
              style={s.linkRow}
              onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard' as any)}
            >
              <Text style={s.linkLabel}>Edit Buddy profile & pricing →</Text>
            </Pressable>
          </Section>
        ) : null}

        {/* ── Notification Preferences ── */}
        <Section title="Notification Preferences" Icon={Bell}>
          <Text style={s.fieldSubLabel}>Extra notices: at most two a day, and never in your quiet hours. We are still switching these on, so you may not get any yet.</Text>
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
        <Section title="Visibility Rewards" Icon={Zap}>
          <ToggleRow
            label="Boost my visibility when I'm active"
            sub="Compass will show your content to more travelers based on your activity"
            value={boostEnabled}
            onChange={handleBoostToggle}
          />

          <Pressable
            style={s.expandRow}
            accessibilityRole="button"
            accessibilityLabel="Where you can be shown" accessibilityHint="These count whether the boost is on or off."
            accessibilityState={{ expanded: subsOpen }}
            onPress={() => setSubsOpen((open) => !open)}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.expandLabel}>Where you can be shown</Text>
              <Text style={s.toggleSub}>These count whether the boost is on or off.</Text>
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
        <Section title="Memory" Icon={Sparkles}>
          <Pressable
            style={s.expandRow}
            testID="compass-remembers-link" accessibilityRole="button"
            onPress={() => router.push('/compass-memories')}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>Compass Remembers</Text>
              <Text style={{ ...t.small, color: color.mute }}>
                View, edit, or forget what Compass has learned — and teach it new preferences.
              </Text>
            </View>
            <ChevronDown size={16} color={color.mute} style={{ transform: [{ rotate: '-90deg' }] }} />
          </Pressable>
          <Pressable
            style={s.expandRow}
            testID="compass-memory-link" accessibilityRole="button"
            onPress={() => router.push('/compass-memory' as any)}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>Memory Intelligence</Text>
              <Text style={{ ...t.small, color: color.mute }}>
                Review, correct, export, or reset the memory Compass derives from your activity.
              </Text>
            </View>
            <ChevronDown size={16} color={color.mute} style={{ transform: [{ rotate: '-90deg' }] }} />
          </Pressable>
        </Section>

        {/* ── Data & Privacy ── */}
        <Section title="Data & Privacy" Icon={Shield}>
          <Pressable
            style={s.expandRow}
            testID="compass-settings-link" accessibilityRole="button"
            onPress={() => router.push('/compass-settings' as any)}
          >
            <View style={{ flex: 1 }}>
              <Text style={s.fieldLabel}>Compass Settings</Text>
              <Text style={{ ...t.small, color: color.mute }}>
                Data and privacy controls — manage what Compass stores and how it uses it.
              </Text>
            </View>
            <ChevronDown size={16} color={color.mute} style={{ transform: [{ rotate: '-90deg' }] }} />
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
    fontSize: 17,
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
    fontSize: 15,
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
    textTransform: 'capitalize',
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
    textTransform: 'capitalize',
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
