/**
 * Compass Preferences Screen
 *
 * Controls personalisation, visibility, notification preferences, and the
 * "Boost my visibility" toggle with granular sub-controls.
 *
 * Accessible from: Profile → Settings → Compass Preferences
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { space, radius } from '../src/theme/tokens';
import { brand } from '../src/theme/brand';
import { CompassPage, RowsWaiting } from '../src/components/compass/CompassPage';
import { FieldHint, RadioMark, SettingsDivider, SettingsRow, SettingsSection, SettingsState, SettingsSwitch } from '../src/components/settings/SettingsUI';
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
import { webName, webState } from '../src/lib/spokenOnWeb';
import { SenseNudgesPanel } from '../src/features/live/SenseNudgesPanel'; import { useRentABuddyFlag } from '../src/hooks/useRentABuddyFlag';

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

/** A group of rows on one panel, with a line between them. */
function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  const rows = React.Children.toArray(children);
  return (
    <SettingsSection title={title} subtitle={subtitle}>
      {rows.map((row, i) => <React.Fragment key={i}>{i ? <SettingsDivider /> : null}{row}</React.Fragment>)}
    </SettingsSection>
  );
}

/** What the rows below it are about. */
function PartName({ title, note }: { title: string; note?: string }) {
  return (
    <View style={s.partName}>
      <Text style={s.partTitle}>{title}</Text>
      {note ? <Text style={s.partNote}>{note}</Text> : null}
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
    <SettingsRow
      title={label}
      subtitle={sub}
      right={<SettingsSwitch accessibilityLabel={label} value={value} onValueChange={onChange} />}
    />
  );
}

// ── Chip selector ─────────────────────────────────────────────────────────────

function ChipSelector({
  title, note, noteBelow, options, selected, onToggle, labelMap,
}: {
  title: string;
  note?: string;
  noteBelow?: string;
  options: string[];
  selected: string[];
  onToggle: (key: string) => void;
  labelMap?: Record<string, string>;
}) {
  return (
    <View style={s.chips}>
      <Text style={s.partTitle}>{title}</Text>
      {note ? <Text style={s.partNote}>{note}</Text> : null}
      <View style={s.chipWrap}>
        {options.map((opt) => {
          const active = selected.includes(opt);
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(active) }} {...webState({ selected: Boolean(active) })}
              key={opt}
              style={[s.chip, active && s.chipActive]}
              onPress={() => onToggle(opt)}
            >
              <Text style={[s.chipLabel, active && s.chipLabelActive]}>
                {labelMap?.[opt] ?? opt.replace(/_/g, ' ')}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {noteBelow ? <Text style={s.partNote}>{noteBelow}</Text> : null}
    </View>
  );
}

// ── One of several, each with what it does ────────────────────────────────────

function OptionRows({ options, value, onChange }: {
  options: { key: string; label: string; sub: string }[]; value: string; onChange: (key: string) => void;
}) {
  return (
    <View>
      {options.map((option, i) => (
        <React.Fragment key={option.key}>
          {i ? <SettingsDivider /> : null}
          <SettingsRow
            title={option.label}
            subtitle={option.sub}
            accessibilityLabel={webName(option.label, option.sub)?.['aria-label'] ?? option.label}
            accessibilityHint={option.sub}
            accessibilityState={{ selected: value === option.key }}
            onPress={() => onChange(option.key)}
            right={<RadioMark on={value === option.key} />}
          />
        </React.Fragment>
      ))}
    </View>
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

  if (enabled && !sense && loadFailed) return (
    <Section title="Compass Sense">
      <View style={s.unread}>
        <Text style={s.unreadText} testID="sense-settings-failed">Couldn't load your Compass Sense settings. This is not "off". It could not be read.</Text>
        <Pressable accessibilityRole="button" onPress={() => setReloadKey((k) => k + 1)} testID="sense-settings-retry" style={({ pressed }) => [s.retry, pressed && s.pressed]}><Text style={s.retryText}>Try again</Text></Pressable>
      </View>
    </Section>
  );
  if (!enabled || !sense) return null;

  return (
    <View style={s.sense}>
      <Section
        title="Compass Sense"
        subtitle="Proactive nudges that stay quiet unless something genuinely useful comes up. Everything is enforced server-side with daily caps and quiet hours."
      >
        <PartName title="Presence level" />
        {SENSE_PRESENCE_LEVELS.map((p) => (
          <SettingsRow
            key={p.key}
            title={p.label}
            subtitle={p.sub}
            accessibilityState={{ selected: Boolean(sense.presenceLevel === p.key) }}
            onPress={() => save({ presenceLevel: p.key })}
            right={<RadioMark on={sense.presenceLevel === p.key} />}
          />
        ))}
        {sense.presenceLevel !== 'passive' ? <PartName title="Nudge categories" /> : null}
        {sense.presenceLevel !== 'passive' ? SENSE_CATEGORY_ROWS.map((c) => (
          <ToggleRow
            key={c.key}
            label={c.label}
            sub={c.sub}
            value={sense.categories[c.key] !== false}
            onChange={(v) => save({ categories: { [c.key]: v } })}
          />
        )) : null}
      </Section>
      <SenseNudgesPanel />
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function CompassPreferencesScreen() {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <ViewerPreferences key={JSON.stringify([scope, userId])} />;
}

function ViewerPreferences() {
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
      <CompassPage title="Compass Preferences" onBack={() => returnToPreviousScreen('/')}>
        {loading
          ? <SettingsSection><RowsWaiting label="Loading your preferences" rows={6} /></SettingsSection>
          : <SettingsState><ErrorState message="Your Compass preferences could not be loaded. Nothing you saved was changed." onRetry={reload} /></SettingsState>}
      </CompassPage>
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
    <CompassPage
      title="Compass Preferences"
      onBack={() => returnToPreviousScreen('/')}
      right={saving ? <ActivityIndicator accessible accessibilityLabel="Saving changes" size="small" color={brand.ink} /> : null}
      onScroll={navBarScrollHandler}
    >
      {/* ── Interests & Style ── */}
      <Section title="Interests & Style">
        <ChipSelector
          title="Your interests"
          options={INTEREST_OPTIONS}
          selected={interests}
          onToggle={toggleIn('interests')}
        />
        <ChipSelector
          title="How you travel"
          note="Styles you pick here are used only for your suggestions. Taking one off also removes it from your profile."
          options={[...TRAVEL_STYLES, ...travelStyles.filter((style) => !TRAVEL_STYLES.includes(style))]}
          selected={travelStyles}
          onToggle={toggleIn('travel_styles')}
        />
        <ChipSelector
          title="Budget styles to exclude from feed"
          options={BUDGET_STYLES}
          selected={excludeBudgetStyles}
          onToggle={toggleIn('exclude_budget_styles')}
        />
        <ChipSelector
          title="Leave out"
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
      <Section title="Language Preferences">
        <ChipSelector
          title="Preferred content languages"
          note="Shows more in these languages near the top."
          options={LANGUAGE_OPTIONS}
          selected={preferredLanguages}
          onToggle={toggleIn('preferred_languages')}
          labelMap={LANGUAGE_LABELS}
        />
      </Section>

      {/* ── Safety & Visibility ── */}
      <Section title="Safety & Visibility">
        <PartName title="Safety preference" />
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
        <PartName title="Location privacy mode" note="The same setting as in your location settings." />
        <OptionRows options={LOCATION_MODES} value={locationMode} onChange={(key) => { if (key !== locationMode || key === 'full_sharing') void toggle('location_privacy_mode', key); }} />
        <SettingsRow title="Open location settings" onPress={() => router.push('/profile/edit/location' as any)} />
      </Section>

      {/* ── Hidden Content ── */}
      <Section title="Hidden Content">
        {hiddenCats.length === 0 && mutedHashtags.length === 0 ? (
          <FieldHint inRow>
            You haven't hidden any categories or muted any topics yet.
            Most suggestions have a ⋯ menu, also on the map. Use it to hide their category or mute a topic. You still find what you save, plan or search for.
          </FieldHint>
        ) : null}
        {hiddenCats.length > 0 ? (
          <ChipSelector
            title="Hidden categories"
            noteBelow="Tap a chip to unhide that category"
            options={hiddenCats}
            selected={[]}
            onToggle={(cat) => { showAgain('category', cat); void toggleIn('hidden_categories')(cat); }}
          />
        ) : null}
        {mutedHashtags.length > 0 ? (
          <ChipSelector
            title="Muted topics"
            noteBelow="Tap a chip to unmute that topic"
            options={mutedHashtags}
            selected={[]}
            onToggle={(tag) => { showAgain('topic', tag); void toggleIn('muted_hashtags')(tag); }}
          />
        ) : null}
      </Section>

      {/* ── Rent a Buddy ── */}
      {rentABuddyOn ? (
        <Section title="Rent a Buddy">
          <ToggleRow
            label="Show my Buddy profile in recommendations"
            sub="Compass will suggest you as a Buddy to compatible travelers"
            value={buddyDiscoverable}
            onChange={(v) => toggle('rent_buddy_discoverable', v)}
          />
          <SettingsRow title="Edit Buddy profile & pricing" onPress={() => router.push('/(rent-a-buddy)/buddy-dashboard' as any)} />
        </Section>
      ) : null}

      {/* ── Notification Preferences ── */}
      <Section
        title="Notification Preferences"
        subtitle="Extra notices: at most two a day, and never in your quiet hours. We are still switching these on, so you may not get any yet."
      >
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
      <Section title="Visibility Rewards">
        <ToggleRow
          label="Boost my visibility when I'm active"
          sub="Compass will show your content to more travelers based on your activity"
          value={boostEnabled}
          onChange={handleBoostToggle}
        />
        <SettingsRow
          title="Where you can be shown"
          subtitle="These count whether the boost is on or off."
          accessibilityLabel={webName('Where you can be shown', 'These count whether the boost is on or off.')?.['aria-label'] ?? 'Where you can be shown'} accessibilityHint="These count whether the boost is on or off."
          accessibilityState={{ expanded: subsOpen }}
          onPress={() => setSubsOpen((open) => !open)}
          right={subsOpen
            ? <ChevronUp size={20} strokeWidth={2.2} color={brand.secondary} />
            : <ChevronDown size={20} strokeWidth={2.2} color={brand.secondary} />}
        />
        {subsOpen ? VISIBILITY_SUB.map((vs) => (
          <ToggleRow
            key={vs.key}
            label={vs.label}
            value={visibilitySubs[vs.key] !== false}
            onChange={(v) => update({ visibility_sub_controls: { [vs.key]: v } })}
          />
        )) : null}
      </Section>

      {/* ── Compass Remembers (Phase 6) ── */}
      <Section title="Memory">
        <SettingsRow
          testID="compass-remembers-link"
          title="Compass Remembers"
          subtitle="View, edit, or forget what Compass has learned, and teach it new preferences."
          onPress={() => router.push('/compass-memories')}
        />
        <SettingsRow
          testID="compass-memory-link"
          title="Memory Intelligence"
          subtitle="Review, correct, export, or reset the memory Compass derives from your activity."
          onPress={() => router.push('/compass-memory' as any)}
        />
      </Section>

      {/* ── Data & Privacy ── */}
      <Section title="Data & Privacy">
        <SettingsRow
          testID="compass-settings-link"
          title="Compass Settings"
          subtitle="Data and privacy controls: manage what Compass stores and how it uses it."
          onPress={() => router.push('/compass-settings' as any)}
        />
      </Section>
    </CompassPage>
  );
}

const s = StyleSheet.create({
  partName: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm, gap: 2 },
  partTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  partNote: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
  chips: { padding: space.lg, gap: 6 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginVertical: 6 },
  chip: {
    flexDirection: 'row', maxWidth: '100%', // a muted topic can be longer than the card
    alignItems: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: 10, minHeight: 44, minWidth: 44, justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: brand.paper,
  },
  chipActive: { backgroundColor: brand.ink },
  chipLabel: {
    fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, flexShrink: 1,
    color: brand.ink,
    textTransform: 'capitalize',
  },
  chipLabelActive: { color: brand.paper },
  sense: { gap: space.lg },
  unread: { padding: space.xl, gap: space.lg, alignItems: 'flex-start' },
  unreadText: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  retry: { minHeight: 44, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: brand.ink, paddingHorizontal: space.lg, paddingVertical: space.sm },
  retryText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
