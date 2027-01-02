/**
 * Telegraph — Message settings (WP-08 / TEL-F23).
 *
 * WHICH STORE, AND WHY IT MATTERS
 * ===============================
 * Who may message a person is decided on the server by `canMessage`
 * (artifacts/api-server/src/lib/messagingPermissions.ts), which reads
 * `user_message_settings` through `GET/PATCH /api/me/message-settings`. The
 * Privacy screen's old "Who can message you" radios wrote a DIFFERENT column —
 * `profile_privacy_settings.allow_messages_from` — that `canMessage` never
 * reads, so a traveller who chose "Nobody" there was still reachable. This
 * screen edits the store the server enforces; the Privacy screen now links
 * here instead of offering the inert control (decision TM-TEL-D6).
 *
 * HONEST STATES
 * =============
 *   - loading: a spinner, no controls;
 *   - a failed read: an error with Try again, and NO editable controls — a
 *     screen that showed defaults after a failed read would invite the person to
 *     "change" settings from values that are not theirs (DV-83);
 *   - each change saves immediately; while it saves the controls are disabled,
 *     and a refused save puts the previous value back and says so.
 *
 * READ RECEIPTS ARE NOT A SWITCH HERE, ON PURPOSE
 * ===============================================
 * No stored read-receipt preference exists, and the Telegraph spec (§7.2–7.4)
 * makes "seen" load-bearing: it is what closes the unsend-before-seen window.
 * A hide-receipts switch would need a rule for how hidden reads interact with
 * unsend, which is a product/spec decision, not a settings row. So the screen
 * states the behaviour instead of offering a control that could not keep its
 * promise (decision TM-TEL-D7).
 */
import { ClearOutcomeFeedback } from '../memory/ClearOutcomeFeedback.tsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { CircleAlert } from 'lucide-react-native';
import { View, ActivityIndicator } from 'react-native';
import {
  getMyMessageSettings,
  updateMyMessageSettings,
  type MessageSettings,
} from '../../../services/messaging.ts';
import {
  RadioMark, SettingsDivider, SettingsNote, SettingsRow, SettingsScreen, SettingsSection, SettingsSwitch,
} from '../../../components/settings/SettingsUI.tsx';
import { brand } from '../../../theme/brand.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts';

type Privacy = MessageSettings['message_privacy'];

/**
 * Labels follow what the server does, not what the enum names suggest:
 * `followers` admits people who follow YOU, `following` admits people YOU
 * follow (messagingPermissions.ts, the `case 'followers'` / `case 'following'`
 * branches).
 */
export const MESSAGE_PRIVACY_OPTIONS: ReadonlyArray<{ value: Privacy; label: string; sub: string }> = [
  { value: 'everyone', label: 'Everyone', sub: 'Anyone who has not blocked you, or been blocked, can message you.' },
  { value: 'followers', label: 'People who follow me', sub: 'Others can send you a message request.' },
  { value: 'following', label: 'People I follow', sub: 'Others can send you a message request.' },
  { value: 'friends', label: 'Friends only', sub: 'Others can send you a message request.' },
  { value: 'trip_members', label: 'People on my trips', sub: 'Needs “Trip members can message me” on.' },
  { value: 'no_one', label: 'No one', sub: 'Nobody can start a new conversation with you.' },
];

type BoolKey = 'allow_message_requests' | 'allow_trip_member_messages' | 'allow_circle_member_messages';

const TOGGLES: ReadonlyArray<{ key: BoolKey; label: string; sub: string }> = [
  { key: 'allow_message_requests', label: 'Allow message requests', sub: 'People your setting above does not cover can ask to message you. You accept or decline.' },
  { key: 'allow_trip_member_messages', label: 'Trip members can message me', sub: 'People on a trip with you can message you directly.' },
  { key: 'allow_circle_member_messages', label: 'Circle members can message me', sub: 'People in your circle can message you directly.' },
];

export function MessageSettingsScreen() {
  const [settings, setSettings] = useState<MessageSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const lock = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const r = await getMyMessageSettings();
    // `ok` with no data is an unconfigured build answering nothing — still not
    // the person's settings, so it is an error here, not an empty form.
    if (r.ok && r.data) setSettings(r.data);
    else { setSettings(null); setLoadError(errorCopy(r.message, 'We could not load your message settings.')); }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const apply = useCallback(async (patch: Partial<Omit<MessageSettings, 'updated_at'>>) => {
    if (!settings || lock.current) return;
    lock.current = true;
    const previous = settings;
    setSaving(true);
    setSaveError(null);
    setSettings({ ...settings, ...patch });
    const r = await updateMyMessageSettings(patch);
    if (r.ok && r.data) setSettings(r.data);
    else {
      // The change may have arrived all the same: then what the server holds now is shown, not what stood here before.
      const now = r.unconfirmed ? await getMyMessageSettings() : null;
      const held = now?.ok && now.data ? now.data : null;
      const arrived = held !== null && (Object.keys(patch) as (keyof typeof patch)[]).every((key) => held[key] === patch[key]);
      setSettings(held ?? previous);
      if (!arrived) setSaveError(held ? 'That change is not saved. This is what is saved now. Please try again.'
        : errorCopy(r.message, 'That change was not saved. Your previous setting is still in place.', UNCONFIRMED_CHANGE));
    }
    setSaving(false);
    lock.current = false;
  }, [settings]);

  if (loading) {
    return (
      <SettingsScreen title="Message settings">
        <View style={{ paddingVertical: 48, alignItems: 'center' }} testID="message-settings-loading"><ActivityIndicator color={brand.ink} /></View>
      </SettingsScreen>
    );
  }

  if (!settings) {
    return (
      <SettingsScreen title="Message settings">
        <SettingsSection subtitle={loadError ?? 'We could not load your message settings.'}>
          <SettingsRow title="Try again" testID="message-settings-retry" onPress={() => { void load(); }} />
        </SettingsSection>
        {/* Withdrawal stays reachable when ordinary settings reads are refused. */}
        <SettingsSection title="Coordination feedback"><ClearOutcomeFeedback /></SettingsSection>
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen title="Message settings" subtitle={saving ? 'Saving…' : undefined}>
      {saveError ? (
        <SettingsNote tone="danger" icon={CircleAlert} testID="message-settings-save-error">{saveError}</SettingsNote>
      ) : null}

      <SettingsSection
        title="Who can message you"
        subtitle="Who can start a new Telegraph conversation with you. Blocked people never can."
      >
        {MESSAGE_PRIVACY_OPTIONS.map((opt, idx) => {
          const checked = settings.message_privacy === opt.value;
          return (
            <React.Fragment key={opt.value}>
              {idx > 0 && <SettingsDivider />}
              <SettingsRow
                title={opt.label}
                subtitle={opt.sub}
                testID={`message-privacy-${opt.value}`}
                disabled={saving}
                onPress={() => { if (!checked) void apply({ message_privacy: opt.value }); }}
                accessibilityRole="radio"
                accessibilityState={{ checked, disabled: saving }}
                right={<RadioMark on={checked} />}
              />
            </React.Fragment>
          );
        })}
      </SettingsSection>

      <SettingsSection title="Requests and groups">
        {TOGGLES.map((tg, idx) => (
          <React.Fragment key={tg.key}>
            {idx > 0 && <SettingsDivider />}
            <SettingsRow
              title={tg.label}
              subtitle={tg.sub}
              right={
                <SettingsSwitch
                  testID={`message-setting-${tg.key}`}
                  accessibilityLabel={tg.label}
                  value={settings[tg.key]}
                  disabled={saving}
                  onValueChange={(v) => { void apply({ [tg.key]: v } as Partial<MessageSettings>); }}
                />
              }
            />
          </React.Fragment>
        ))}
      </SettingsSection>

      <SettingsSection title="Nearby and availability">
        <SettingsRow title="Manage Nearby sharing" subtitle="Availability audiences, proximity detail and timed ETA permissions." onPress={() => router.push('/messages/nearby' as never)} />
      </SettingsSection>

      <SettingsSection title="Coordination feedback"><ClearOutcomeFeedback /></SettingsSection>

      <SettingsSection title="Read receipts">
        <SettingsNote testID="message-settings-receipts-note">
          Read receipts are always on. When someone opens your message you see “Seen”, and once a
          message has been seen it can no longer be unsent. There is no setting to hide them.
        </SettingsNote>
      </SettingsSection>
    </SettingsScreen>
  );
}

export default MessageSettingsScreen;
