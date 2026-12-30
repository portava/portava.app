import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View, StyleSheet } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { appointmentCriteria, requestAppointmentInventory } from '../../src/services/rentABuddy';
import { noReply, REPEAT_IS_SAFE, wishRefused, type BookingRefusalAction } from '../../src/services/rentABuddyBookingErrors';
import { color, space, radius, type as typography } from '../../src/theme/tokens';
import { buddyServiceName } from '../../src/lib/buddyServices.ts'; import { typedNumber } from '../../src/lib/typedNumber.ts';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { deviceZone } from '../../src/features/trips/shared/tripWords.ts';

const categories = ['city', 'language', 'shopping', 'arrival', 'content', 'adventure', 'nightlife', 'other'];
function Choice({
  label,
  onPress,
  selected = false,
}: {
  label: string;
  onPress: () => void;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[s.choice, selected && { borderColor: color.deep }]}
    >
      <Text style={s.label}>{label}</Text>
    </Pressable>
  );
}
export default function RequestAppointment() {
  const epoch=useInputAccountEpoch();
  return <AppointmentForm key={epoch}/>;
}
function AppointmentForm() {
  const mounted=useRef(true); const [phoneZone] = useState(deviceZone);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const insets = useSafeAreaInsets();
  const {
    market: initialMarket = '',
    tripId,
    bookingDate,
    service: initialService,
    party: initialParty,
  } = useLocalSearchParams<{
    market?: string;
    tripId?: string;
    bookingDate?: string;
    service?: string;
    party?: string;
  }>();
  const [market, setMarket] = useState(initialMarket),
    [place, setPlace] = useState<Place | null>(null);
  const [dialog, setDialog] = useState<'place' | 'date' | 'time' | null>(null);
  const [date, setDate] = useState(bookingDate ?? ''),
    [time, setTime] = useState(''),
    [zone, setZone] = useState('');
  const [fold, setFold] = useState<0 | 1>(),
    [showFold, setShowFold] = useState(false);
  const [duration, setDuration] = useState('2'),
    [party, setParty] = useState(initialParty ?? '1'),
    [radiusKm, setRadius] = useState('5');
  const [budget, setBudget] = useState(''),
    [service, setService] = useState(
      initialService && categories.includes(initialService) ? initialService : 'city',
    ),
    [requireEta, setEta] = useState(false);
  const [catalog, setCatalog] = useState<Array<{ key: string; label: string }>>([]);
  const [required, setRequired] = useState<Record<string, number>>({}),
    [preferred, setPreferred] = useState<Record<string, number>>({});
  const [clearedBy, setClearedBy] = useState<BookingRefusalAction | null>(null);
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    appointmentCriteria().then((r) => {
      if (mounted && r.ok) setCatalog(r.data.criteria);
    });
    return () => {
      mounted = false;
    };
  }, []);
  const [flexible, setFlexible] = useState(false);
  const [windowMinutes, setWindowMinutes] = useState('120');
  const [stepMinutes, setStepMinutes] = useState('30');
  const numericFields: Array<[string, string, (v: string) => void]> = [
    ...(flexible ? [
      ['Latest start, minutes after the first', windowMinutes, setWindowMinutes],
      ['Minutes between possible starts', stepMinutes, setStepMinutes],
    ] as Array<[string, string, (v:string)=>void]> : []),
    ['Duration in hours', duration, setDuration],
    ['Travelers', party, setParty],
    ['Service radius in km', radiusKm, setRadius],
    ['Maximum party total in USD (optional)', budget, setBudget],
  ];
  async function submit() {
    if (busy) return;
    const hours = typedNumber(duration, 1), km = typedNumber(radiusKm), limitUsd = budget.trim() ? typedNumber(budget) : undefined;
    if (
      !place?.canonicalId ||
      !date ||
      !time ||
      !zone ||
      !market.trim() ||
      !hours ||
      !/^[1-9]\d*$/.test(party) ||
      km === null ||
      limitUsd === null
    ) {
      setMessage('Choose a verified public place, local date and time, and check the appointment amounts.');
      return;
    }
    if(flexible && (!/^[1-9]\d*$/.test(windowMinutes) || !/^[1-9]\d*$/.test(stepMinutes) ||
      Number(stepMinutes)>Number(windowMinutes) || Number(windowMinutes)>10080 ||
      Math.floor(Number(windowMinutes)/Number(stepMinutes))>=48)){
      setMessage('Choose a window of up to seven days with 2 to 48 possible starts.');return;
    }
    setBusy(true); setClearedBy(null);
    const r = await requestAppointmentInventory({
      appointment: {
        market: market.trim(),
        service,
        place_id: place.canonicalId,
        party: Number(party),
        radius_m: Math.round(km * 1000),
        currency: 'USD',
        required,
        preferred,
        budget_minor: limitUsd === undefined ? null : Math.round(limitUsd * 100),
        require_eta: requireEta,
      },
      flexible: flexible ? { minutes: Number(windowMinutes), stepMinutes: Number(stepMinutes) } : undefined,
      bookingDate: date,
      startTime: time,
      timeZone: zone,
      fold,
      durationSeconds: Math.round(hours * 3600),
      meetingPlace: place.name,
    });
    if(!mounted.current)return;
    setBusy(false);
    if (!r.ok) {
      const refused = wishRefused(r, 'The request could not be recorded. Check the details and try again.');
      setClearedBy(noReply(r) ? null : refused.action);
      setShowFold(r.error === 'invalid_appointment_time');
      setMessage(
        r.error === 'invalid_appointment_time'
          ? 'Check the date and local time. If this hour repeats, choose the intended occurrence.'
          : noReply(r) ? REPEAT_IS_SAFE : refused.body,
      );
      return;
    }
    router.replace({
      pathname: '/(rent-a-buddy)/appointments' as any,
      params: { market, tripId, occurrences: r.data.occurrences?.join(','), requested: '1' },
    });
  }
  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
    <BuddyPageHeader title={flexible ? 'Search flexible appointment times' : 'Request a fixed appointment'} />
    <FormScrollView
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      style={{ backgroundColor: color.paper }}
      contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.sm }}
    >
      <Choice selected={flexible} label="Flexible start times" onPress={() => setFlexible(!flexible)} />
      {flexible && <Text>Choose the first possible start and how often to check. You can review each verified offer separately.</Text>}
      <Choice label={place?.name ?? 'Select public meeting place'} onPress={() => setDialog('place')} />
      <Text>City</Text>
      <TextInput style={s.choice} accessibilityLabel="City" value={market} onChangeText={setMarket} />
      <Text>Service</Text>
      <View style={s.row}>
        {categories.map((c) => (
          <Choice key={c} label={buddyServiceName(c)} selected={c === service} onPress={() => setService(c)} />
        ))}
      </View>
      <Choice label={date ? formatISODay(date, undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : 'Select date'} onPress={() => setDialog('date')} />
      <Choice label={time || 'Select local time'} onPress={() => setDialog('time')} />
      <Text>Meeting time zone</Text>
      <TextInput
        style={s.choice}
        accessibilityLabel="Meeting time zone"
        value={zone}
        onChangeText={setZone}
        autoCapitalize="none"
      />
      {!zone && !!phoneZone && <Choice label={`Use this phone's time zone (${phoneZone})`} onPress={() => setZone(phoneZone)} />}
      {showFold && (
        <View style={s.row}>
          {([0, 1] as const).map((v) => (
            <Choice
              key={v}
              selected={fold === v}
              label={v ? 'Second occurrence' : 'First occurrence'}
              onPress={() => setFold(v)}
            />
          ))}
        </View>
      )}
      {numericFields.map(([label, value, set]) => (
        <View key={label}>
          <Text>{label}</Text>
          <TextInput
            accessibilityLabel={label}
            style={s.choice}
            keyboardType="decimal-pad"
            value={value}
            onChangeText={set}
          />
        </View>
      ))}
      <Choice
        selected={requireEta}
        label={requireEta ? 'Arrival estimate required' : 'Require a fresh arrival estimate'}
        onPress={() => setEta(!requireEta)}
      />
      {catalog.map(({ key, label }) => (
        <View key={key}>
          <Text>{label}</Text>
          <View style={s.row}>
            {[
              ['Required', required, setRequired],
              ['Preferred', preferred, setPreferred],
            ].map((entry) => {
              const [title, levels, setLevels] = entry as [
                string,
                Record<string, number>,
                React.Dispatch<React.SetStateAction<Record<string, number>>>,
              ];
              const value = levels[key] ?? 0;
              return (
                <Choice
                  key={title}
                  label={`${title} · ${value ? value + '/5' : 'off'}`}
                  selected={value > 0}
                  onPress={() =>
                    setLevels((old) => {
                      const next = { ...old };
                      const level = key.startsWith('transport:') ? (value ? 0 : 5) : (value + 1) % 6;
                      if (level) next[key] = level;
                      else delete next[key];
                      return next;
                    })
                  }
                />
              );
            })}
          </View>
        </View>
      ))}
      {!!message && <Text accessibilityRole="alert">{message}</Text>}
      {clearedBy && <Choice label={clearedBy.label} onPress={() => router.push(clearedBy.route as any)} />}
      <Choice label={busy ? 'Sending…' : 'Request matching offers'} onPress={submit} />
      <GlobalPlacePicker
        visible={dialog === 'place'}
        usedFor="buddy_meeting"
        allowGPS={false}
        title="Public meeting place"
        onClose={() => setDialog(null)}
        onSelect={(p) => {
          setPlace(p);
          setMarket(p.city ?? market);
          setZone(p.timezone ?? zone);
          setDialog(null);
        }}
      />
      <GlobalCalendarPicker
        visible={dialog === 'date'}
        mode="single"
        value={date || null}
        allowPast={false}
        onConfirm={(v) => {
          setDate(v ?? '');
          setDialog(null);
        }}
        onCancel={() => setDialog(null)}
        title="Appointment date"
      />
      <GlobalTimePicker
        visible={dialog === 'time'}
        value={time || null}
        onChange={(v) => {
          setTime(v ?? '');
          setDialog(null);
        }}
        onClose={() => setDialog(null)}
        title="Meeting time"
      />
    </FormScrollView>
    </View>
  );
}
const s = StyleSheet.create({
  label: { ...typography.bodyStrong, color: color.ink },
  choice: { borderWidth: 1, borderColor: color.haze, padding: space.sm, borderRadius: radius.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
});
