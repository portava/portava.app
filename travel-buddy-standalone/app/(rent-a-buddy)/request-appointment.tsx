import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Calendar, Clock, MapPin } from 'lucide-react-native';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { appointmentCriteria, requestAppointmentInventory } from '../../src/services/rentABuddy';
import { noReply, REPEAT_IS_SAFE, wishRefused, type BookingRefusalAction } from '../../src/services/rentABuddyBookingErrors';
import { brand, corner } from '../../src/theme/brand.ts';
import { SwitchMark } from '../../src/components/ui/formKit.tsx';
import { SettingsButton } from '../../src/components/settings/SettingsUI.tsx';
import { Words } from '../../src/components/rentabuddy/BookingKit.tsx';
import { Choices, FieldBox, FootButton, FormPage, PickField, Question } from '../../src/components/rentabuddy/BookingForm.tsx';
import { buddyServiceName } from '../../src/lib/buddyServices.ts'; import { typedNumber } from '../../src/lib/typedNumber.ts';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { deviceZone } from '../../src/features/trips/shared/tripWords.ts';
import { webState } from '../../src/lib/spokenOnWeb.ts';

const categories = ['city', 'language', 'shopping', 'arrival', 'content', 'adventure', 'nightlife', 'other'];
/** Something that is asked for or not: the whole box is pressed, and says whether it is on. */
function Switched({ label, about, on, onPress }: { label: string; about?: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} {...webState({ selected: on })} onPress={onPress} style={({ pressed }) => [s.switched, pressed && s.pressed]}>
      <View style={s.switchedWords}>
        <Text style={s.switchedLabel}>{label}</Text>
        {about ? <Words as="quiet">{about}</Words> : null}
      </View>
      <SwitchMark on={on} />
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
    <FormPage
      header={<BuddyPageHeader inColumn title={flexible ? 'Search flexible appointment times' : 'Request a fixed appointment'} />}
      foot={<>
        {!!message && <Words as="strong" accessibilityRole="alert">{message}</Words>}
        {clearedBy && <SettingsButton label={clearedBy.label} onPress={() => router.push(clearedBy.route as any)} />}
        <FootButton ready busy={busy} label={busy ? 'Sending…' : 'Request matching offers'} onPress={submit} />
      </>}
    >
      <Question title="Where you meet">
        <PickField icon={MapPin} value={place?.name ?? null} empty="Select public meeting place" onPress={() => setDialog('place')} />
        <FieldBox label="City" value={market} onChangeText={setMarket} />
      </Question>

      <Question title="Service">
        <Choices options={categories.map((key) => ({ key, label: buddyServiceName(key) }))} chosen={service} onPick={setService} />
      </Question>

      <Question title="When">
        <View style={s.pair}>
          <PickField icon={Calendar} style={s.date} empty="Select date" onPress={() => setDialog('date')}
            value={date ? formatISODay(date, undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : null} />
          <PickField icon={Clock} style={s.time} value={time || null} empty="Local time" onPress={() => setDialog('time')} />
        </View>
        {showFold && (
          <Choices options={([0, 1] as const).map((key) => ({ key, label: key ? 'Second occurrence' : 'First occurrence' }))} chosen={fold ?? null} onPick={setFold} />
        )}
        <FieldBox label="Meeting time zone" value={zone} onChangeText={setZone} autoCapitalize="none" />
        {!zone && !!phoneZone && <SettingsButton label={`Use this phone's time zone (${phoneZone})`} onPress={() => setZone(phoneZone)} />}
        <Switched on={flexible} label="Flexible start times" onPress={() => setFlexible(!flexible)}
          about={flexible ? 'Choose the first possible start and how often to check. You can review each verified offer separately.' : undefined} />
      </Question>

      <Question title="The details">
        <View style={s.pair}>
          {numericFields.map(([label, value, set]) => (
            <View key={label} style={s.number}>
              <FieldBox label={label} keyboardType="decimal-pad" value={value} onChangeText={set} />
            </View>
          ))}
        </View>
        <Switched
          on={requireEta}
          label={requireEta ? 'Arrival estimate required' : 'Require a fresh arrival estimate'}
          onPress={() => setEta(!requireEta)}
        />
      </Question>

      {catalog.length > 0 && <Question title="What your Buddy should bring" hint="Press again for more weight, up to 5.">
        {catalog.map(({ key, label }) => (
          <View key={key} style={s.criterion}>
            <Words as="strong">{label}</Words>
            <View style={s.levels}>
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
                  <Pressable
                    key={title}
                    accessibilityRole="button"
                    accessibilityState={{ selected: value > 0 }} {...webState({ selected: value > 0 })}
                    style={({ pressed }) => [s.level, value > 0 && s.levelOn, pressed && s.pressed]}
                    onPress={() =>
                      setLevels((old) => {
                        const next = { ...old };
                        const level = key.startsWith('transport:') ? (value ? 0 : 5) : (value + 1) % 6;
                        if (level) next[key] = level;
                        else delete next[key];
                        return next;
                      })
                    }
                  >
                    <Text style={[s.levelText, value > 0 && s.levelTextOn]}>{`${title} · ${value ? value + '/5' : 'off'}`}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
      </Question>}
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
    </FormPage>
  );
}
const s = StyleSheet.create({
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.88 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  date: { flexGrow: 1, flexBasis: 190 },
  time: { flexGrow: 1, flexBasis: 150 },
  number: { flexGrow: 1, flexBasis: 146, justifyContent: 'flex-end' },
  switched: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 64, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 15, backgroundColor: brand.soft },
  switchedWords: { flex: 1, gap: 4 },
  switchedLabel: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  criterion: { gap: 8 },
  levels: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  level: { flexGrow: 1, flexBasis: 140, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, paddingHorizontal: 16, paddingVertical: 11, backgroundColor: brand.soft },
  levelOn: { backgroundColor: brand.ink },
  levelText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, fontVariant: ['tabular-nums'] },
  levelTextOn: { color: brand.paper },
});
