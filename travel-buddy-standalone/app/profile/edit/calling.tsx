/**
 * Calling — Edit Profile & Settings hub sub-page (spec §22).
 *
 * Who can call me / Rent a Buddy call access / video calls / incoming call
 * notifications. Preferences persist server-side (GET/PUT /api/calls/
 * preferences) and the server enforces them on every call attempt —
 * immediate-save semantics like the Notifications screen.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import { Check } from 'lucide-react-native';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t } from '../../../src/theme/tokens'; import { errorCopy } from '../../../src/lib/errorCopy'; import { TryAgain } from '../../../src/components/ui/TryAgain';
import {
  SettingsScreen, SettingsSection, SettingsDivider, ToggleRow,
} from '../../../src/components/settings/SettingsUI';
import {
  getCallPreferences, updateCallPreferences,
  type CallPreferences, type WhoCanCall,
} from '../../../src/services/callPreferences'; import { tr } from '../../../src/i18n/index.ts';

const WHO_OPTIONS: { value: WhoCanCall; label: string; description: string }[] = [
  {
    value: 'people_i_message',
    label: tr('profile.peopleIMessageWith'),
    description: tr('profile.anyoneHaveActiveTelegraphConversation'),
  },
  {
    value: 'rab_contacts',
    label: tr('profile.rentABuddyContacts'),
    description: tr('profile.onlyPeopleConnectedThroughBooking'),
  },
  {
    value: 'nobody',
    label: tr('profile.nobody'),
    description: tr('profile.noOneCanCall'),
  },
];

export default function CallingSettingsScreen() {
  const [prefs, setPrefs] = useState<CallPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setLoadError(null);
    getCallPreferences().then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) setPrefs(res.data);
      else setLoadError(errorCopy(res.error, tr('profile.couldNotLoadCallingSettings')));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [attempt]);

  async function apply(patch: Partial<CallPreferences>) {
    if (!prefs) return;
    const prev = prefs;
    const next = { ...prefs, ...patch };
    setPrefs(next); // optimistic — revert on failure
    const res = await updateCallPreferences(patch);
    if (!res.ok) {
      setPrefs(prev);
      Alert.alert(tr('profile.couldNotSave'), errorCopy(res.error, tr('common.pleaseTryAgain')));
    } else if (res.data) {
      setPrefs(res.data);
    }
  }

  return (
    <SettingsScreen title={tr('profile.calling')} subtitle={tr('profile.whoCanCallHow')}>
      {loading ? (
        <View style={s.center}><ActivityIndicator color={PP.ink} /></View>
      ) : loadError || !prefs ? (
        <View style={s.center}><Text style={s.errText}>{loadError ?? tr('profile.couldNotLoadCallingSettings')}</Text><TryAgain onPress={() => setAttempt((n) => n + 1)} /></View>
      ) : (
        <>
          <SettingsSection title={tr('profile.whoCanCallMe')}>
            {WHO_OPTIONS.map((opt, i) => (
              <React.Fragment key={opt.value}>
                {i > 0 && <SettingsDivider />}
                <Pressable
                  style={s.option}
                  onPress={() => { void apply({ whoCanCall: opt.value }); }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: prefs.whoCanCall === opt.value }}
                  accessibilityLabel={opt.label}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={s.optionLabel}>{opt.label}</Text>
                    <Text style={s.optionDesc}>{opt.description}</Text>
                  </View>
                  {prefs.whoCanCall === opt.value && <Check size={18} color={PP.ink} />}
                </Pressable>
              </React.Fragment>
            ))}
          </SettingsSection>

          <SettingsSection title={tr('profile.callTypes')}>
            <ToggleRow
              title={tr('profile.allowCallsRelatedRentBuddyBookings')}
              subtitle={tr('profile.coordinationCallsActiveBookings')}
              value={prefs.allowRentABuddyCalls}
              onValueChange={(v) => { void apply({ allowRentABuddyCalls: v }); }}
            />
            <SettingsDivider />
            <ToggleRow
              title={tr('profile.allowVideoCalls')}
              subtitle={tr('profile.whenOffPeopleCanOnlyReachVoice')}
              value={prefs.allowVideoCalls}
              onValueChange={(v) => { void apply({ allowVideoCalls: v }); }}
            />
          </SettingsSection>

          <SettingsSection title={tr('profile.notifications')}>
            <ToggleRow
              title={tr('profile.incomingCallNotifications')}
              subtitle={tr('profile.alertMeWhenSomeoneCalls')}
              value={prefs.incomingCallNotifications}
              onValueChange={(v) => { void apply({ incomingCallNotifications: v }); }}
            />
          </SettingsSection>

          <View style={s.note}>
            <Text style={s.noteText}>
              {tr('profile.whileAppOpenIncomingCallsRingApp')

}
            </Text>
          </View>
        </>
      )}
    </SettingsScreen>
  );
}

const s = StyleSheet.create({
  center: { paddingVertical: 60, alignItems: 'center' },
  errText: { ...t.body, color: PP.inkMuted, textAlign: 'center', paddingHorizontal: space.xl },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: 12, paddingHorizontal: space.md,
  },
  optionLabel: { ...t.bodyStrong, color: PP.ink },
  optionDesc: { ...t.small, color: PP.inkMuted, marginTop: 2 },
  note: {
    marginTop: space.lg, marginHorizontal: space.md,
    padding: space.md, borderRadius: radius.md,
    backgroundColor: PP.paperShadow + '55',
  },
  noteText: { ...t.small, color: PP.inkMuted, lineHeight: 18 },
});
