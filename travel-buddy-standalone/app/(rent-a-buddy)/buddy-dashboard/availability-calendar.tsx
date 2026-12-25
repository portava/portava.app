import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, Switch, Alert, TextInput,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Zap, ZapOff, Save } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { changeNotice, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { TravelLoadingState, TravelErrorState } from '../../../src/components/primitives';
import {
  getAvailabilitySettings, updateAvailabilitySettings,
  setAvailableNow, clearAvailableNow,
  getMyBuddyProfile,
  type FullAvailabilitySettings, bookingErrorCopy
} from '../../../src/services/rentABuddy'; import { formatSpan, parseTypedInteger, tr } from '../../../src/i18n/index.ts';

const DURATION_OPTIONS = [30, 60, 120, 180];

function ToggleRow({ label, sub, value, onValueChange }: {
  label: string; sub?: string; value: boolean; onValueChange: (v: boolean) => void;
}) {
  return (
    <View style={tog.wrap}>
      <View style={{ flex: 1 }}>
        <Text style={tog.label}>{label}</Text>
        {sub ? <Text style={tog.sub}>{sub}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onValueChange} trackColor={{ false: color.haze, true: color.deep }} />
    </View>
  );
}

export default function AvailabilityCalendar() {
  const insets = useSafeAreaInsets();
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
      setError(failed ? bookingErrorCopy(failed.error, tr('common.pleaseTryAgain')) : null);
      if (!settRes.ok) return;
      setSettings(settRes.data.settings ?? {});
      if (profileRes.ok) {
        setIsAvailableNow(profileRes.data.profile?.availableNow ?? false);
      }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async () => {
    setSaving(true);
    const res = await updateAvailabilitySettings(settings);
    setSaving(false);
    if (!res.ok) { Alert.alert(...changeNotice(res, tr('common.error'), undefined, REPEAT_IS_SAFE)); return; }
    Alert.alert(tr('buddyHost.saved'), tr('buddyHost.availabilitySettingsUpdated'));
  }, [settings]);

  const toggleAvailableNow = useCallback(async () => {
    setTogglingNow(true);
    // Without an answer the switch shows what the server holds, where that can be read.
    const notDone = async (res: { ok: boolean; error: string }) => {
      const now = noReply(res) ? await getMyBuddyProfile() : null;
      if (now?.ok) setIsAvailableNow(now.data.profile?.availableNow ?? false);
      Alert.alert(...changeNotice(res, tr('common.error'), undefined, now?.ok ? tr('buddyHost.portavaDidNotAnswerSwitchReadAgain') : REPEAT_IS_SAFE));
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

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>{tr('buddyHost.availability')}</Text>
        {!loading && !error && <Pressable accessibilityRole="button" accessibilityLabel={tr('common.save')} style={s.saveBtn} onPress={save} disabled={saving}>
          <Save size={18} color={color.deep} />
        </Pressable>}
      </View>

      {loading ? <TravelLoadingState label={tr('buddyHost.loadingAvailability')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.failedToLoad')} sub={error} onRetry={() => { void load(); }} /></View>
        :
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[s.content, { paddingBottom: insets.bottom + space.xxxl }]} showsVerticalScrollIndicator={false}>
        <View style={s.card}>
          <View style={s.availableNowRow}>
            <View style={{ flex: 1 }}>
              <Text style={s.availableNowLabel}>
                {isAvailableNow ? tr('buddyHost.availableNowIsOn') : tr('buddyHost.availableNowIsOff')}
              </Text>
              <Text style={s.availableNowSub}>
                {isAvailableNow
                  ? tr('buddyHost.travelersCityCanSeeAvailableRightNow')
                  : tr('buddyHost.turnShowUpAvailableNowSection')}
              </Text>
            </View>
            <Pressable
              style={[s.nowBtn, isAvailableNow && s.nowBtnActive]}
              onPress={toggleAvailableNow}
              disabled={togglingNow}
            >
              {isAvailableNow
                ? <ZapOff size={16} color={color.signal} />
                : <Zap size={16} color={color.success} />}
              <Text style={[s.nowBtnLabel, { color: isAvailableNow ? color.signal : color.success }]}>
                {isAvailableNow ? tr('buddyHost.turnOff') : tr('buddyHost.turnOn')}
              </Text>
            </Pressable>
          </View>

          {!isAvailableNow ? (
            <>
              <Text style={s.sectionLabel}>{tr('buddyHost.durationWhenTurningOn')}</Text>
              <View style={s.row}>
                {DURATION_OPTIONS.map((d) => (
                  <Pressable
                    key={d}
                    style={[s.durBtn, availableNowDuration === d && s.durBtnSel]}
                    onPress={() => setAvailableNowDuration(d)}
                  >
                    <Text style={[s.durLabel, availableNowDuration === d && s.durLabelSel]}>
                      {d < 60 ? formatSpan(d, 'minute') : formatSpan(d / 60, 'hour')}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
        </View>

        <View style={s.card}>
          <Text style={s.cardTitle}>{tr('buddyHost.bufferLimits')}</Text>
          <Text style={s.label}>{tr('buddyHost.minNoticeHours')}</Text>
          <TextInput
            style={s.input}
            keyboardType="number-pad"
            value={settings.minNoticeHours != null ? String(settings.minNoticeHours) : ''}
            onChangeText={(v) => patch('minNoticeHours', v.trim() ? parseTypedInteger(v) ?? settings.minNoticeHours : undefined)}
            placeholder={tr('buddyHost.forExample', { value: 2 })}
            placeholderTextColor={color.mute}
          />
          <Text style={s.label}>{tr('buddyHost.bufferBetweenBookingsMinutes')}</Text>
          <TextInput
            style={s.input}
            keyboardType="number-pad"
            value={settings.bufferMinutes != null ? String(settings.bufferMinutes) : ''}
            onChangeText={(v) => patch('bufferMinutes', v.trim() ? parseTypedInteger(v) ?? settings.bufferMinutes : undefined)}
            placeholder={tr('buddyHost.forExample', { value: 30 })}
            placeholderTextColor={color.mute}
          />
          <Text style={s.label}>{tr('buddyHost.maxBookingsPerDay')}</Text>
          <TextInput
            style={s.input}
            keyboardType="number-pad"
            value={settings.maxBookingsPerDay != null ? String(settings.maxBookingsPerDay) : ''}
            onChangeText={(v) => patch('maxBookingsPerDay', v.trim() ? parseTypedInteger(v) ?? settings.maxBookingsPerDay : undefined)}
            placeholder={tr('buddyHost.forExample', { value: 3 })}
            placeholderTextColor={color.mute}
          />
        </View>

        <View style={s.card}>
          <Text style={s.cardTitle}>{tr('buddyHost.serviceAvailability')}</Text>
          <ToggleRow
            label={tr('buddyHost.nightlife')}
            sub={tr('buddyHost.availableForNightlifeBookings')}
            value={settings.nightlifeAvailable ?? false}
            onValueChange={(v) => patch('nightlifeAvailable', v)}
          />
          <ToggleRow
            label={tr('buddyHost.arrivalSupport2')}
            sub={tr('buddyHost.availableMeetTravelersAirportsStations')}
            value={settings.arrivalAvailable ?? false}
            onValueChange={(v) => patch('arrivalAvailable', v)}
          />
          <ToggleRow
            label={tr('buddyHost.groupExperiences')}
            sub={tr('buddyHost.availableGroups3')}
            value={settings.groupAvailable ?? false}
            onValueChange={(v) => patch('groupAvailable', v)}
          />
          <ToggleRow
            label={tr('buddyHost.customRequests')}
            sub={tr('buddyHost.openUniqueTravelerRequests')}
            value={settings.customAvailable ?? false}
            onValueChange={(v) => patch('customAvailable', v)}
          />
        </View>

        <Pressable
          style={[s.saveBottomBtn, saving && s.saveBottomBtnDisabled]}
          onPress={save}
          disabled={saving}
        >
          <Save size={16} color="#fff" />
          <Text style={s.saveBottomBtnLabel}>{saving ? tr('common.saving') : tr('buddyHost.saveSettings')}</Text>
        </Pressable>
      </FormScrollView>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: space.xs },
  title: { ...t.heading, color: color.ink, flex: 1 },
  saveBtn: { padding: space.sm },
  content: { padding: space.lg, gap: space.lg },
  card: { backgroundColor: color.paper, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, padding: space.lg, gap: space.md },
  cardTitle: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  availableNowRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  availableNowLabel: { ...t.body, color: color.ink, fontWeight: '700' },
  availableNowSub: { ...t.small, color: color.mute, marginTop: 2 },
  nowBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1.5, borderColor: `${color.success}40` },
  nowBtnActive: { borderColor: `${color.signal}40` },
  nowBtnLabel: { ...t.small, fontWeight: '700' },
  sectionLabel: { ...t.small, color: color.mute, fontWeight: '600' },
  row: { flexDirection: 'row', gap: space.sm },
  durBtn: { flex: 1, paddingHorizontal: space.xs, paddingVertical: space.md, alignItems: 'center', borderRadius: radius.md, borderWidth: 1.5, borderColor: color.haze },
  durBtnSel: { borderColor: color.deep, backgroundColor: `${color.deep}12` },
  durLabel: { ...t.small, textAlign: 'center', color: color.ink },
  durLabelSel: { color: color.deep, fontWeight: '700' },
  label: { ...t.small, color: color.mute, fontWeight: '600', marginBottom: space.sm },
  input: { ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: color.haze },
  saveBottomBtn: { backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, marginTop: space.sm },
  saveBottomBtnDisabled: { opacity: 0.4 },
  saveBottomBtnLabel: { ...t.body, color: '#fff', fontWeight: '700', flexShrink: 1 },
});

const tog = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.sm },
  label: { ...t.body, color: color.ink, fontWeight: '600' },
  sub: { ...t.small, color: color.mute },
});
