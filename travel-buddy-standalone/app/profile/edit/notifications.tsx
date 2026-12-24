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
  View, Text, Pressable, StyleSheet, ActivityIndicator, Switch,
  Modal, TextInput, Alert,
} from 'react-native';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t } from '../../../src/theme/tokens';
import { useNotificationPreferences } from '../../../src/hooks/useNotifications';
import type { NotificationCategory } from '../../../src/services/notifications';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider, ToggleRow,
} from '../../../src/components/settings/SettingsUI';
import { getDeviceTimezone } from '../../../src/services/pushTokenService'; import { formatStoredClock, numberProblem, parseTypedInteger, tr } from '../../../src/i18n/index.ts'; import { ltrBox } from '../../../src/i18n/direction';

const CATEGORY_LABELS: Record<NotificationCategory, { label: string; description: string }> = {
  plans:       { label: tr('profile.plans'),        description: tr('profile.planItemsApprovalsCheckIns') },
  trips:       { label: tr('passport.tripsLabel'),        description: tr('profile.invitesMembershipChangesReminders') },
  telegraph:   { label: tr('profile.telegraph'),    description: tr('profile.messagesAndMessageRequests') },
  safe_return: { label: tr('profile.safeReturn'),  description: tr('profile.safetyCheckInsAlerts') },
  location:    { label: tr('profile.location'),     description: tr('profile.arrivalsNearbyTravelersLiveShare') },
  trip_crew:   { label: tr('profile.tripCrew'),    description: tr('profile.friendRequestsCircleInvitesNudges') },
  compass:     { label: tr('profile.compassAi'),   description: tr('profile.recommendationsWarningsDailyBriefs') },
  pulse:       { label: tr('profile.cityPulse'),   description: tr('profile.postsLikesCommentsHighlights') },
  passport:    { label: tr('profile.passport'),     description: tr('profile.stampsMilestonesProfileViews') },
  hidden_gems: { label: tr('profile.hiddenGemsTitle'),  description: tr('profile.placeSavesApprovalsNearbyGems') },
  trust:       { label: tr('profile.trust'),        description: tr('profile.reliabilityScoreChangesReports') },
  airport:     { label: tr('profile.airportMode'), description: tr('profile.layoverTipsNearbyTravelers') },
  admin:       { label: tr('profile.admin'),        description: tr('profile.accountNoticesModerationActions') },
  rent_buddy:  { label: tr('profile.buddyRequests'), description: tr('profile.newTravelerRequestsMatchingBuddyProfile') },
};

/**
 * Plain-language groupings of the existing notification categories. Every
 * category from the legacy screen is mapped into exactly one group; none are
 * dropped and no new categories are invented.
 */
const CATEGORY_GROUPS: { title: string; categories: NotificationCategory[] }[] = [
  { title: tr('profile.socialActivity'),      categories: ['pulse', 'trip_crew', 'passport'] },
  { title: tr('profile.telegraphMessages'), categories: ['telegraph'] },
  { title: tr('profile.tripsEvents'),       categories: ['trips', 'plans'] },
  { title: tr('profile.safetyAlerts'),        categories: ['safe_return', 'trust', 'admin'] },
  { title: tr('profile.buddyMarketplace'),    categories: ['rent_buddy'] },
  { title: tr('profile.reminders'),            categories: ['location', 'airport'] },
  { title: tr('profile.marketing'),            categories: ['compass', 'hidden_gems'] },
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

  const handleSave = useCallback(() => { const unread = numberProblem([tr('profile.hours', { label }), hh], [tr('profile.minutes', { label }), mm]); if (unread) { Alert.alert(tr('common.notSaved'), unread); return; }
    const h = Math.min(23, Math.max(0, parseTypedInteger(hh) ?? 0));
    const m = Math.min(59, Math.max(0, parseTypedInteger(mm) ?? 0));
    onSave(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    onClose();
  }, [hh, mm, label, onSave, onClose]);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardSafeScrollView>
        <Pressable accessible={false} style={pk.overlay} onPress={onClose}>
          <Pressable accessible={false} accessibilityViewIsModal style={pk.sheet} onPress={() => {}}>
            <Text accessibilityRole="header" style={pk.label}>{label}</Text>
            <View style={[pk.inputs, ltrBox()]}>{/* 22:00 has the hours on the left in every language */}
              <TextInput
                style={pk.input}
                accessibilityLabel={tr('profile.hours', { label })}
                value={hh}
                onChangeText={setHh}
                keyboardType="number-pad"
                maxLength={2}
                placeholder="22"
                placeholderTextColor={PP.inkMuted}
              />
              <Text style={pk.colon}>:</Text>
              <TextInput
                style={pk.input}
                accessibilityLabel={tr('profile.minutes', { label })}
                value={mm}
                onChangeText={setMm}
                keyboardType="number-pad"
                maxLength={2}
                placeholder="00"
                placeholderTextColor={PP.inkMuted}
              />
            </View>
            <View style={pk.actions}>
              <Pressable accessibilityRole="button" onPress={onClose} style={pk.cancelBtn}>
                <Text style={pk.cancelText}>{tr('common.cancel')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={handleSave} style={pk.saveBtn}>
                <Text style={pk.saveText}>{tr('common.save')}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

const pk = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', alignItems: 'center' },
  sheet: { backgroundColor: '#FFFDF7', borderRadius: radius.md, padding: space.xl, width: 260, gap: space.lg },
  label: { ...t.bodyStrong, color: PP.ink, textAlign: 'center' },
  inputs: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  input: {
    ...t.heading, color: PP.ink,
    borderWidth: 1, borderColor: PP.border, borderRadius: radius.sm,
    width: 64, textAlign: 'center', paddingVertical: space.sm, backgroundColor: PP.paper,
  },
  colon: { ...t.heading, color: PP.ink },
  actions: { flexDirection: 'row', gap: space.md, justifyContent: 'center' },
  cancelBtn: { paddingVertical: space.sm, paddingHorizontal: space.lg },
  cancelText: { ...t.body, color: PP.inkMuted },
  saveBtn: { backgroundColor: PP.ink, borderRadius: radius.sm, paddingVertical: space.sm, paddingHorizontal: space.lg },
  saveText: { ...t.bodyStrong, color: PP.paper },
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
  const info = CATEGORY_LABELS[cat];
  return (
    <>
      <SettingsRow
        title={info.label}
        subtitle={info.description}
        onPress={onToggleExpand}
        accessibilityState={{ expanded }}
        right={<Text style={st.chev}>{expanded ? '▲' : '▼'}</Text>}
      />
      {expanded && (
        <View style={st.channels}>
          <View style={st.channelRow}>
            <Text style={st.channelLabel}>{tr('profile.inApp')}</Text>
            <Switch
              accessibilityState={{ checked: catPref?.inAppEnabled ?? true, disabled: saving }}
              accessibilityLabel={tr('profile.inApp2', { label: info.label })}
              disabled={saving}
              value={catPref?.inAppEnabled ?? true}
              onValueChange={(v) => onChannelToggle('inAppEnabled', v)}
              trackColor={{ true: PP.inkLight, false: PP.paperShadow }}
              thumbColor="#FFFFFF"
            />
          </View>
          <View style={st.channelRow}>
            <Text style={st.channelLabel}>{tr('profile.push')}</Text>
            <Switch
              accessibilityState={{ checked: catPref?.pushEnabled ?? true, disabled: saving || !pushEnabled }}
              accessibilityLabel={tr('profile.push2', { label: info.label })}
              value={catPref?.pushEnabled ?? true}
              onValueChange={(v) => onChannelToggle('pushEnabled', v)}
              trackColor={{ true: PP.inkLight, false: PP.paperShadow }}
              thumbColor="#FFFFFF"
              disabled={saving || !pushEnabled}
            />
          </View>
          <View style={st.channelRow}>
            <Text style={st.channelLabel}>{tr('profile.digest')}</Text>
            <Switch
              accessibilityState={{ checked: catPref?.digestEnabled ?? false, disabled: saving || !digestsEnabled }}
              accessibilityLabel={tr('profile.digest2', { label: info.label })}
              value={catPref?.digestEnabled ?? false}
              onValueChange={(v) => onChannelToggle('digestEnabled', v)}
              trackColor={{ true: PP.inkLight, false: PP.paperShadow }}
              thumbColor="#FFFFFF"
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
    const current = getCatPref(cat);
    await save({
      categoryPreferences: [{
        category: cat,
        inAppEnabled:  current?.inAppEnabled  ?? true,
        pushEnabled:   current?.pushEnabled   ?? true,
        emailEnabled:  current?.emailEnabled  ?? false,
        digestEnabled: current?.digestEnabled ?? false,
        [key]: value,
      }],
    });
  }, [getCatPref, save]);

  if (loading) {
    return (
      <SettingsScreen title={tr('profile.notifications')}>
        <View style={st.center}>
          <ActivityIndicator size="large" color={PP.inkLight} />
        </View>
      </SettingsScreen>
    );
  }

  const prefs = preferences;
  const feedback = error ? (
    <View style={st.center}>
      <Text accessibilityRole="alert">{error}</Text>
      <Pressable accessibilityRole="button" onPress={reload} hitSlop={8}><Text>{tr('common.retry')}</Text></Pressable>
    </View>
  ) : null;
  if (!prefs) return <SettingsScreen title={tr('profile.notifications')}>{feedback}</SettingsScreen>;

  return (
    <SettingsScreen
      title={tr('profile.notifications')}
      right={saving ? <ActivityIndicator accessibilityLabel={tr('profile.savingNotificationSettings')} size="small" color={PP.inkLight} /> : undefined}
    >
      {feedback}
      {/* Delivery */}
      <SettingsSection title={tr('profile.delivery')} subtitle={tr('profile.whereNotificationsReachYou')}>
        <ToggleRow
          disabled={saving}
          title={tr('profile.pushNotifications')}
          subtitle={tr('profile.receiveAlertsDevice')}
          value={prefs.pushEnabled}
          onValueChange={(v) => handleGlobalToggle('pushEnabled', v)}
        />
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title={tr('profile.emailNotifications')}
          subtitle={tr('profile.receiveAlertsViaEmail')}
          value={prefs.emailEnabled}
          onValueChange={(v) => handleGlobalToggle('emailEnabled', v)}
        />
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title={tr('profile.inAppNotifications')}
          subtitle={tr('profile.showActivityCenter')}
          value={prefs.inAppEnabled}
          onValueChange={(v) => handleGlobalToggle('inAppEnabled', v)}
        />
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title={tr('profile.dailyDigests')}
          subtitle={tr('profile.aOnceDailySummaryInsteadIndividualAlerts')}
          value={prefs.digestsEnabled}
          onValueChange={(v) => handleGlobalToggle('digestsEnabled', v)}
        />
      </SettingsSection>

      {/* Safety override */}
      <SettingsSection
        title={tr('profile.safetyOverride')}
        subtitle={tr('profile.urgentNotificationsLikeSafeReturnAlerts')}
      >
        <ToggleRow
          disabled={saving}
          title={tr('profile.safetyOverrideEnabled')}
          value={prefs.safetyOverride}
          onValueChange={(v) => handleGlobalToggle('safetyOverride', v)}
        />
      </SettingsSection>

      {/* Quiet hours */}
      <SettingsSection title={tr('profile.quietHours')} subtitle={tr('profile.suppressPushDuringQuietWindow')}>
        <View style={st.tzRow}>
          <Text style={st.tzText}>
            {prefs.timezone ? tr('profile.quietHoursUseSavedTimezone', { timezone: prefs.timezone ?? getDeviceTimezone() ?? tr('profile.unknown') }) : tr('profile.quietHoursUseDeviceTimezone', { timezone: prefs.timezone ?? getDeviceTimezone() ?? tr('profile.unknown') })}
          </Text>
        </View>
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title={tr('profile.enableQuietHours')}
          subtitle={tr('profile.suppressPushDuringQuietWindow2')}
          value={prefs.quietHoursEnabled}
          onValueChange={(v) => handleGlobalToggle('quietHoursEnabled', v)}
        />
        {prefs.quietHoursEnabled && (
          <>
            <SettingsDivider />
            <SettingsRow
              title={tr('profile.start')}
              disabled={saving}
              onPress={() => setEditingTime('start')}
              right={
                <View style={st.timeBtn}>
                  <Text style={st.timeDisplay}>{formatStoredClock(prefs.quietStart)}</Text>
                  <Text style={st.timeEdit}>{tr('common.edit')}</Text>
                </View>
              }
            />
            <SettingsDivider />
            <SettingsRow
              title={tr('profile.end')}
              disabled={saving}
              onPress={() => setEditingTime('end')}
              right={
                <View style={st.timeBtn}>
                  <Text style={st.timeDisplay}>{formatStoredClock(prefs.quietEnd)}</Text>
                  <Text style={st.timeEdit}>{tr('common.edit')}</Text>
                </View>
              }
            />
          </>
        )}
      </SettingsSection>

      {/* Previews */}
      <SettingsSection title={tr('profile.previews')} subtitle={tr('profile.whatShowsInsideNotificationBanners')}>
        <ToggleRow
          disabled={saving}
          title={tr('profile.messagePreviews')}
          subtitle={tr('profile.showSenderNamePreviewTextPush')}
          value={prefs.messagePreviews}
          onValueChange={(v) => handleGlobalToggle('messagePreviews', v)}
        />
        <SettingsDivider />
        <ToggleRow
          disabled={saving}
          title={tr('profile.locationSensitivePreviews')}
          subtitle={tr('profile.includeLocationContextNotifications')}
          value={prefs.locationPreviews}
          onValueChange={(v) => handleGlobalToggle('locationPreviews', v)}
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
          label={editingTime === 'start' ? tr('profile.quietHoursStart') : tr('profile.quietHoursEnd')}
          value={editingTime === 'start' ? prefs.quietStart : prefs.quietEnd}
          onClose={() => setEditingTime(null)}
          onSave={(tm) => handleQuietTimeSave(editingTime, tm)}
        />
      )}
    </SettingsScreen>
  );
}

const st = StyleSheet.create({
  center: { paddingVertical: space.xxl, alignItems: 'center', justifyContent: 'center' },
  chev: { ...t.small, color: PP.inkMuted, fontSize: 11 },
  channels: {
    backgroundColor: PP.paper,
    paddingHorizontal: space.lg, paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PP.borderLight,
  },
  channelRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: space.xs, minHeight: 44,
  },
  channelLabel: { ...t.small, color: PP.inkMuted, fontWeight: '500' },
  timeBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  timeDisplay: { ...t.bodyStrong, color: PP.inkLight, fontFamily: 'Courier' },
  timeEdit: { ...t.small, color: PP.inkLight, fontWeight: '600' },
  tzRow: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  tzText: { ...t.small, color: PP.inkMuted },
});
