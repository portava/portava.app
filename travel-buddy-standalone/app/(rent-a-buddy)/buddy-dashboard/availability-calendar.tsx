import React, { useCallback, useEffect, useState } from 'react';
import { View, StyleSheet, Alert } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Zap, ZapOff } from 'lucide-react-native';
import { brand } from '../../../src/theme/brand.ts';
import { SettingsButton, ToggleRow } from '../../../src/components/settings/SettingsUI.tsx';
import { Choices, FieldBox, FootButton, FormPage, Question } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { Words, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { Slab, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { changeNotice, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { TravelErrorState } from '../../../src/components/primitives';
import {
  getAvailabilitySettings, updateAvailabilitySettings,
  setAvailableNow, clearAvailableNow,
  getMyBuddyProfile,
  type FullAvailabilitySettings, bookingErrorCopy
} from '../../../src/services/rentABuddy';

const DURATION_OPTIONS = [30, 60, 120, 180];

const SERVICES = [
  { key: 'nightlifeAvailable', label: 'Nightlife', sub: 'Available for nightlife bookings' },
  { key: 'arrivalAvailable', label: 'Arrival support', sub: 'Available to meet travelers at airports / stations' },
  { key: 'groupAvailable', label: 'Group experiences', sub: 'Available for groups of 3+' },
  { key: 'customAvailable', label: 'Custom requests', sub: 'Open to unique traveler requests' },
] as const;

export default function AvailabilityCalendar() {
  const [settings, setSettings] = useState<FullAvailabilitySettings>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [isAvailableNow, setIsAvailableNow] = useState(false);
  const [availableNowDuration, setAvailableNowDuration] = useState(60);
  const [togglingNow, setTogglingNow] = useState(false);

  const load = useCallback(async () => {
      setLoading(true);
      const [settRes, profileRes] = await Promise.all([
        getAvailabilitySettings(),
        getMyBuddyProfile(),
      ]);
      setLoading(false);
      const failed = !settRes.ok ? settRes : !profileRes.ok && isTemporaryFailure(profileRes) ? profileRes : null;
      setError(failed ? bookingErrorCopy(failed.error, 'Please try again.') : null);
      if (!settRes.ok) return;
      setSettings(settRes.data.settings ?? {});
      if (profileRes.ok) {
        setIsAvailableNow(profileRes.data.profile?.availableNow ?? false);
      }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async () => {
    setSaving(true);
    const { minNoticeHours, bufferMinutes, maxBookingsPerDay, nightlifeAvailable, arrivalAvailable, groupAvailable, customAvailable } = settings; // what this page shows, and nothing that is changed elsewhere
    const res = await updateAvailabilitySettings({ minNoticeHours, bufferMinutes, maxBookingsPerDay, nightlifeAvailable, arrivalAvailable, groupAvailable, customAvailable });
    setSaving(false);
    if (!res.ok) { Alert.alert(...changeNotice(res, 'There was a problem', undefined, REPEAT_IS_SAFE)); return; }
    Alert.alert('Saved', 'Availability settings updated.');
  }, [settings]);

  const toggleAvailableNow = useCallback(async () => {
    setTogglingNow(true);
    // Without an answer the switch shows what the server holds, where that can be read.
    const notDone = async (res: { ok: boolean; error: string }) => {
      const now = noReply(res) ? await getMyBuddyProfile() : null;
      if (now?.ok) setIsAvailableNow(now.data.profile?.availableNow ?? false);
      Alert.alert(...changeNotice(res, 'There was a problem', undefined, now?.ok ? 'Rumazi did not answer. The switch was read again and shows what is saved now.' : REPEAT_IS_SAFE));
    };
    if (isAvailableNow) {
      const res = await clearAvailableNow();
      if (res.ok) setIsAvailableNow(false);
      else await notDone(res);
    } else {
      const res = await setAvailableNow(availableNowDuration);
      if (res.ok) setIsAvailableNow(true);
      else await notDone(res);
    }
    setTogglingNow(false);
  }, [isAvailableNow, availableNowDuration]);

  const patch = useCallback(<K extends keyof FullAvailabilitySettings>(key: K, val: FullAvailabilitySettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: val }));
  }, []);

  const header = <BuddyPageHeader inColumn title="Availability" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />;
  if (loading || error) {
    return (
      <View style={s.page}>
        {header}
        {loading ? <WorkLoading label="Loading availability…" tall={190} rows={3} />
          : <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Failed to load" sub={error ?? undefined} onRetry={() => { void load(); }} /></View>}
      </View>
    );
  }
  const number = (v: string) => (v ? Number(v) : null);

  return (
    <FormPage header={header} foot={<FootButton label={saving ? 'Saving…' : 'Save Settings'} ready={!saving} busy={saving} onPress={save} />}>
      <Slab title={isAvailableNow ? 'Available Now is ON' : 'Available Now is OFF'} icon={isAvailableNow ? Zap : ZapOff} style={isAvailableNow && s.on}>
        <Words style={{ color: brand.ink }}>
          {isAvailableNow
            ? 'Travelers in your city can see you as available right now'
            : 'Turn on to show up in the Available Now section'}
        </Words>
        {!isAvailableNow ? (
          <>
            <Words as="strong">Duration when turning on</Words>
            <Choices paper options={DURATION_OPTIONS.map((d) => ({ key: d, label: d < 60 ? `${d} min` : `${d / 60} h` }))} chosen={availableNowDuration} onPick={setAvailableNowDuration} />
          </>
        ) : null}
        <SettingsButton tone="ink" icon={isAvailableNow ? ZapOff : Zap} busy={togglingNow} disabled={togglingNow} label={isAvailableNow ? 'Turn Off' : 'Turn On'} onPress={toggleAvailableNow} />
      </Slab>

      <Question title="Buffer & Limits">
        <FieldBox label="Minimum notice (hours)" keyboardType="number-pad" placeholder="e.g. 2"
          value={settings.minNoticeHours != null ? String(settings.minNoticeHours) : ''} onChangeText={(v) => patch('minNoticeHours', number(v))} />
        <FieldBox label="Buffer between bookings (minutes)" keyboardType="number-pad" placeholder="e.g. 30"
          value={settings.bufferMinutes != null ? String(settings.bufferMinutes) : ''} onChangeText={(v) => patch('bufferMinutes', number(v))} />
        <FieldBox label="Max bookings per day" keyboardType="number-pad" placeholder="e.g. 3"
          value={settings.maxBookingsPerDay != null ? String(settings.maxBookingsPerDay) : ''} onChangeText={(v) => patch('maxBookingsPerDay', number(v))} />
      </Question>

      <Question title="Service Availability">
        <Slab style={s.rows}>
          {SERVICES.map(({ key, label, sub }) => <ToggleRow key={key} title={label} subtitle={sub} value={settings[key] ?? false} onValueChange={(v) => patch(key, v)} />)}
        </Slab>
      </Question>
    </FormPage>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  on: { backgroundColor: brand.orange },
  rows: { paddingVertical: 8, paddingHorizontal: 4 },
});
