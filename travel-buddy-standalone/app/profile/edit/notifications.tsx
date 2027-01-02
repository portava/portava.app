/**
 * Notifications — Edit Profile & Settings hub sub-page.
 *
 * Absorbs app/settings/notifications.tsx: same useNotificationPreferences
 * hook (load / toggle / quiet-hours wiring), immediate-save semantics.
 * Re-skinned with SettingsSection / ToggleRow. Per-category toggles are
 * grouped under plain-language headings.
 */
import React, { useCallback, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native'; import { AlertCircle, ChevronDown, ChevronUp } from 'lucide-react-native'; import { Modal, DraftDismiss, DraftInput } from '../../../src/components/ui/Modal.tsx';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { brand, corner, voice } from '../../../src/theme/brand.ts';
import { space, radius } from '../../../src/theme/tokens';
import { useNotificationPreferences } from '../../../src/hooks/useNotifications';
import type { NotificationCategory } from '../../../src/services/notifications';
import {
  SettingsButton, SettingsNote, SettingsScreen, SettingsSection, SettingsRow, SettingsDivider, SettingsState, SettingsSwitch, ToggleRow, fieldBox,
} from '../../../src/components/settings/SettingsUI';
import { getDeviceTimezone } from '../../../src/services/pushTokenService';
import { ErrorState } from '../../../src/components/ui/ErrorState.tsx';
import { PhoneNotificationsNotice } from '../../../src/components/settings/PhoneNotificationsNotice.tsx';
import { showClock, zoneWords } from '../../../src/lib/meetupTime.ts';

const CATEGORY_LABELS: Record<NotificationCategory, { label: string; description: string }> = {
  plans:       { label: 'Plans',        description: 'Plan items, approvals, check-ins' },
  trips:       { label: 'Trips',        description: 'Invites, membership changes, reminders' },
  telegraph:   { label: 'Telegraph',    description: 'Messages and message requests' },
  safe_return: { label: 'Safe Return',  description: 'Safety check-ins and alerts' },
  location:    { label: 'Location',     description: 'Arrivals, nearby travelers, live share' },
  trip_crew:   { label: 'Trip Crew',    description: 'Friend requests, circle invites, nudges' },
  compass:     { label: 'Compass AI',   description: 'Recommendations, warnings, daily briefs' },
  pulse:       { label: 'City Pulse',   description: 'Posts, likes, comments, highlights' },
  passport:    { label: 'Passport',     description: 'Stamps, milestones, profile views' },
  hidden_gems: { label: 'Hidden Gems',  description: 'Place saves, approvals, nearby gems' },
  trust:       { label: 'Trust',        description: 'Reliability score changes, reports' },
  airport:     { label: 'Airport Mode', description: 'Layover tips, nearby travelers' },
  admin:       { label: 'Admin',        description: 'Account notices and moderation actions' },
  rent_buddy:  { label: 'Buddy Requests', description: 'New traveler requests matching your buddy profile' },
};

/** The categories with a daily digest (NotificationPreferenceService on the server). Until the person switches it off, it is sent. */
const DIGESTED: readonly NotificationCategory[] = ['trips', 'pulse', 'passport', 'hidden_gems', 'compass'];

/**
 * Plain-language groupings of the existing notification categories. Every
 * category from the legacy screen is mapped into exactly one group; none are
 * dropped and no new categories are invented.
 */
const CATEGORY_GROUPS: { title: string; categories: NotificationCategory[] }[] = [
  { title: 'Social activity',      categories: ['pulse', 'trip_crew', 'passport'] },
  { title: 'Telegraph & messages', categories: ['telegraph'] },
  { title: 'Trips & Events',       categories: ['trips', 'plans'] },
  { title: 'Safety alerts',        categories: ['safe_return', 'trust', 'admin'] },
  { title: 'Buddy marketplace',    categories: ['rent_buddy'] },
  { title: 'Reminders',            categories: ['location', 'airport'] },
  { title: 'Marketing',            categories: ['compass', 'hidden_gems'] },
];

// ── QuietTimePicker (preserved from legacy) ─────────────────────────────────

function QuietTimePicker({
  label, value, onClose, onSave,
}: {
  label: string;
  value: string;
  onClose: () => void;
  onSave: (time: string) => void;
}) {
  const [hh, setHh] = useState(value.split(':')[0] ?? '22');
  const [mm, setMm] = useState(value.split(':')[1] ?? '00');

  const h = Math.min(23, Math.max(0, parseInt(hh, 10) || 0));
  const m = Math.min(59, Math.max(0, parseInt(mm, 10) || 0));
  const typed = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const handleSave = useCallback(() => {
    onSave(typed);
    onClose();
  }, [typed, onSave, onClose]);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardSafeScrollView>
        <DraftDismiss accessible={false} style={pk.overlay} onPress={onClose}>
          <Pressable accessible={false} accessibilityViewIsModal style={pk.sheet} onPress={() => {}}>
            <Text accessibilityRole="header" style={pk.label}>{label}</Text>
            <View style={pk.inputs}>
              <DraftInput
                style={[fieldBox, pk.input]}
                accessibilityLabel={`${label}, hours`}
                value={hh}
                onChangeText={setHh}
                keyboardType="number-pad"
                maxLength={2}
                placeholder="22"
                placeholderTextColor={brand.secondary}
              />
              <Text style={pk.colon}>:</Text>
              <DraftInput
                style={[fieldBox, pk.input]}
                accessibilityLabel={`${label}, minutes`}
                value={mm}
                onChangeText={setMm}
                keyboardType="number-pad"
                maxLength={2}
                placeholder="00"
                placeholderTextColor={brand.secondary}
              />
            </View>
            {/* The boxes take 24 hours. What they mean is said on the phone's own clock, so that "10" is not saved for 10 PM. */}
            <Text style={pk.reads} testID="quiet-time-reads">{hh.trim() ? showClock(typed, 'numeric') : ' '}</Text>
            <View style={pk.actions}>
              <DraftDismiss accessibilityRole="button" onPress={onClose} style={({ pressed }) => [pk.btn, pk.cancelBtn, pressed && pk.pressed]}>
                <Text style={pk.btnText}>Cancel</Text>
              </DraftDismiss>
              <Pressable accessibilityRole="button" onPress={handleSave} style={({ pressed }) => [pk.btn, pk.saveBtn, pressed && pk.pressed]}>
                <Text style={pk.btnText}>Save</Text>
              </Pressable>
            </View>
          </Pressable>
        </DraftDismiss>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const pk = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: space.xl },
  sheet: { backgroundColor: brand.paper, borderRadius: corner.card, padding: space.xl, width: '100%', maxWidth: 340, gap: space.lg },
  label: { ...voice.card, color: brand.ink },
  inputs: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  input: { flex: 1, minHeight: 64, fontSize: 28, fontWeight: '800', letterSpacing: -0.8, textAlign: 'center' },
  colon: { fontSize: 28, lineHeight: 34, fontWeight: '800', color: brand.ink },
  reads: { fontSize: 15, lineHeight: 20, color: brand.secondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  btn: { flexGrow: 1, flexBasis: 110, minHeight: 52, borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.md, alignItems: 'center', justifyContent: 'center' },
  cancelBtn: { backgroundColor: brand.soft },
  saveBtn: { backgroundColor: brand.orange },
  btnText: { ...voice.button, color: brand.ink },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});

// ── CategoryRow (expandable per-category channel toggles) ───────────────────

function CategoryRow({
  cat, catPref, expanded, onToggleExpand, onChannelToggle, pushEnabled, digestsEnabled, saving,
}: {
  cat: NotificationCategory;
  catPref?: { inAppEnabled: boolean; pushEnabled: boolean; digestEnabled: boolean };
  expanded: boolean;
  onToggleExpand: () => void;
  onChannelToggle: (key: string, value: boolean) => void;
  pushEnabled: boolean;
  digestsEnabled: boolean;
  saving: boolean;
}) {
  const info = CATEGORY_LABELS[cat], digest = catPref?.digestEnabled ?? DIGESTED.includes(cat); // A kind the server did not send has no stored choice, and is on: a read that failed is refused as a whole (GET /me/notification-preferences).
  return (
    <>
      <SettingsRow
        title={info.label}
        subtitle={info.description}
        onPress={onToggleExpand}
        accessibilityState={{ expanded }}
        right={expanded
          ? <ChevronUp size={20} color={brand.secondary} strokeWidth={2.2} />
          : <ChevronDown size={20} color={brand.secondary} strokeWidth={2.2} />}
      />
      {expanded && (
        <View style={st.channels}>
          <View style={st.channelRow}>
            <Text style={st.channelLabel}>In-app</Text>
            <SettingsSwitch
              accessibilityState={{ checked: catPref?.inAppEnabled ?? true, disabled: saving }}
              accessibilityLabel={`${info.label}, in-app`}
              disabled={saving}
              value={catPref?.inAppEnabled ?? true}
              onValueChange={(v) => onChannelToggle('inAppEnabled', v)}
            />
          </View>
          <View style={st.channelRow}>
            <Text style={st.channelLabel}>Push</Text>
            <SettingsSwitch
              accessibilityState={{ checked: catPref?.pushEnabled ?? true, disabled: saving || !pushEnabled }}
              accessibilityLabel={`${info.label}, push`}
              value={catPref?.pushEnabled ?? true}
              onValueChange={(v) => onChannelToggle('pushEnabled', v)}
              disabled={saving || !pushEnabled}
            />
          </View>
          <View style={st.channelRow}>
            <Text style={st.channelLabel}>Digest</Text>
            <SettingsSwitch
              accessibilityState={{ checked: digest, disabled: saving || !digestsEnabled }}
              accessibilityLabel={`${info.label}, digest`}
              value={digest}
              onValueChange={(v) => onChannelToggle('digestEnabled', v)}
              disabled={saving || !digestsEnabled}
            />
          </View>
        </View>
      )}
    </>
  );
}

// ── Main screen ─────────────────────────────────────────────────────────────

export default function NotificationsScreen() {
  const settings = useNotificationPreferences();
  // The hook retires preferences on scope loss. Retire private form state with them.
  return <NotificationSettings key={settings.preferences?.userId} settings={settings} />;
}

function NotificationSettings({ settings }: { settings: ReturnType<typeof useNotificationPreferences> }) {
  const { preferences, categoryPreferences, loading, saving, save, error, reload } = settings;
  const [expandedCategory, setExpandedCategory] = useState<NotificationCategory | null>(null);
  const [editingTime, setEditingTime] = useState<'start' | 'end' | null>(null);

  const getCatPref = useCallback((cat: NotificationCategory) =>
    categoryPreferences.find((c) => c.category === cat), [categoryPreferences]);

  const handleGlobalToggle = useCallback(async (key: string, value: boolean) => {
    await save({ [key]: value });
  }, [save]);

  const handleQuietTimeSave = useCallback(async (field: 'start' | 'end', time: string) => {
    await save(field === 'start' ? { quietStart: time } : { quietEnd: time });
  }, [save]);

  const handleCategoryToggle = useCallback(async (
    cat: NotificationCategory,
    key: string,
    value: boolean,
  ) => {
    // Only this switch: the others may have been changed on another device since the page was read.
    await save({ categoryPreferences: [{ category: cat, [key]: value }] });
  }, [save]);

  if (loading) {
    return (
      <SettingsScreen title="Notifications">
        <View style={st.center}>
          <ActivityIndicator accessible size="large" color={brand.ink} accessibilityLabel="Loading" />
        </View>
      </SettingsScreen>
    );
  }

  const prefs = preferences;
  const quietZone = prefs?.timezone ?? getDeviceTimezone();
  if (!prefs) return (
    <SettingsScreen title="Notifications">
      {error ? <SettingsState><ErrorState alert message={error} onRetry={reload} /></SettingsState> : null}
    </SettingsScreen>
  );

  return (
    <SettingsScreen
      title="Notifications"
      right={saving ? <ActivityIndicator accessible accessibilityLabel="Saving notification settings" size="small" color={brand.ink} /> : undefined}
    >
      {error ? (
        <View style={st.failed}>
          <SettingsNote tone="danger" icon={AlertCircle} alert>{error}</SettingsNote>
          <SettingsButton small label="Retry" onPress={reload} />
        </View>
      ) : null}
      <PhoneNotificationsNotice />
      {/* Delivery */}
      <SettingsSection title="Delivery" subtitle="Where notifications reach you.">
        <ToggleRow
          disabled={saving}
          title="Push notifications"
          subtitle="Receive alerts on your device"
          value={prefs.pushEnabled}
          onValueChange={(v) => handleGlobalToggle('pushEnabled', v)}
        />
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title="In-app notifications"
          subtitle="Show in the Activity Center"
          value={prefs.inAppEnabled}
          onValueChange={(v) => handleGlobalToggle('inAppEnabled', v)}
        />
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title="Daily digests"
          subtitle="Once a day, a summary of the day before"
          value={prefs.digestsEnabled}
          onValueChange={(v) => handleGlobalToggle('digestsEnabled', v)}
        />
      </SettingsSection>

      {/* Safety override */}
      <SettingsSection
        title="Safety override"
        subtitle="Urgent notifications, like Safe Return alerts and account notices, are always delivered, even when push is off. This keeps you reachable in situations that matter."
      >
        <ToggleRow
          disabled={saving}
          title="Safety override enabled"
          value={prefs.safetyOverride}
          onValueChange={(v) => handleGlobalToggle('safetyOverride', v)}
        />
      </SettingsSection>

      {/* Quiet hours */}
      <SettingsSection title="Quiet hours" subtitle="No notifications during these hours.">
        <View style={st.tzRow}>
          <Text style={st.tzText}>
            {quietZone ? `Quiet hours follow ${zoneWords(quietZone)}.` : 'Quiet hours follow the clock of this phone.'}
          </Text>
        </View>
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title="Enable quiet hours"
          subtitle="No notifications during these hours"
          value={prefs.quietHoursEnabled}
          onValueChange={(v) => handleGlobalToggle('quietHoursEnabled', v)}
        />
        {prefs.quietHoursEnabled && (
          <>
            <SettingsDivider />
            <SettingsRow
              title="Start" valueText={showClock(prefs.quietStart, 'numeric')}
              disabled={saving}
              onPress={() => setEditingTime('start')}
              right={
                <View style={st.timeBtn}>
                  <Text style={st.timeDisplay}>{showClock(prefs.quietStart, 'numeric')}</Text>
                  <Text style={st.timeEdit}>Edit</Text>
                </View>
              }
            />
            <SettingsDivider />
            <SettingsRow
              title="End" valueText={showClock(prefs.quietEnd, 'numeric')}
              disabled={saving}
              onPress={() => setEditingTime('end')}
              right={
                <View style={st.timeBtn}>
                  <Text style={st.timeDisplay}>{showClock(prefs.quietEnd, 'numeric')}</Text>
                  <Text style={st.timeEdit}>Edit</Text>
                </View>
              }
            />
          </>
        )}
      </SettingsSection>

      {/* Previews */}
      <SettingsSection title="Previews" subtitle="What shows inside notification banners.">
        <ToggleRow
          disabled={saving}
          title="Message previews"
          subtitle="Alerts say who wrote to you. What they wrote is never shown."
          value={prefs.messagePreviews}
          onValueChange={(v) => handleGlobalToggle('messagePreviews', v)}
        />
      </SettingsSection>

      {/* Per-category, grouped */}
      {CATEGORY_GROUPS.map((group) => (
        <SettingsSection key={group.title} title={group.title}>
          {group.categories.map((cat, idx) => (
            <React.Fragment key={cat}>
              {idx > 0 && <SettingsDivider />}
              <CategoryRow
                cat={cat}
                catPref={getCatPref(cat)}
                expanded={expandedCategory === cat}
                onToggleExpand={() => setExpandedCategory(expandedCategory === cat ? null : cat)}
                onChannelToggle={(key, value) => handleCategoryToggle(cat, key, value)}
                pushEnabled={prefs.pushEnabled}
                digestsEnabled={prefs.digestsEnabled}
                saving={saving}
              />
            </React.Fragment>
          ))}
        </SettingsSection>
      ))}

      {/* Each edit starts with the last confirmed value, never a cancelled draft. */}
      {editingTime && prefs.quietHoursEnabled && (
        <QuietTimePicker
          key={editingTime}
          label={editingTime === 'start' ? 'Quiet hours start' : 'Quiet hours end'}
          value={editingTime === 'start' ? prefs.quietStart : prefs.quietEnd}
          onClose={() => setEditingTime(null)}
          onSave={(tm) => handleQuietTimeSave(editingTime, tm)}
        />
      )}
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  center: { paddingVertical: 80, alignItems: 'center', justifyContent: 'center' },
  failed: { gap: space.md },
  // Set in below the name of the category, on the same panel.
  channels: {
    marginHorizontal: space.lg, marginBottom: space.lg, borderRadius: 16,
    backgroundColor: brand.paper, paddingHorizontal: space.lg, paddingVertical: space.xs,
  },
  channelRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md,
    paddingVertical: space.xs, minHeight: 48,
  },
  channelLabel: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', color: brand.ink },
  timeBtn: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'baseline', gap: space.sm, flexShrink: 1 },
  timeDisplay: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  timeEdit: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.secondary },
  tzRow: { paddingHorizontal: space.lg, paddingVertical: 14 },
  tzText: { fontSize: 14, lineHeight: 19, color: brand.secondary },
});
