import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View, StyleSheet } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useInputAccountEpoch } from '../../src/platform/input-assistance/hooks/useInputAccountEpoch'; import { ltrInput } from '../../src/i18n/direction';
import { GlobalPlacePicker } from '../../src/components/selectors/GlobalPlacePicker';
import { GlobalCalendarPicker } from '../../src/components/selectors/GlobalCalendarPicker';
import { GlobalTimePicker } from '../../src/components/selectors/GlobalTimePicker';
import type { Place } from '../../src/lib/location/placeTypes';
import { appointmentCriteria, requestAppointmentInventory } from '../../src/services/rentABuddy';
import { noReply, REPEAT_IS_SAFE } from '../../src/services/rentABuddyBookingErrors';
import { color, space, radius, type as typography } from '../../src/theme/tokens';
import { buddyServiceName } from '../../src/lib/buddyServices.ts'; import { typedNumber } from '../../src/lib/typedNumber.ts';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { deviceZone } from '../../src/features/trips/shared/tripWords.ts'; import { codeText, formatStoredClock, formatStoredDay, parseTypedNumber, plainNumber, tr } from '../../src/i18n/index.ts'; import { storedCity } from '../../src/lib/typedNames.ts';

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
      [tr('buddyBooking.latestStartMinutesAfterFirst'), windowMinutes, setWindowMinutes],
      [tr('buddyBooking.minutesBetweenPossibleStarts'), stepMinutes, setStepMinutes],
    ] as Array<[string, string, (v:string)=>void]> : []),
    [tr('buddyBooking.durationInHours'), duration, setDuration],
    [tr('buddyBooking.numberOfTravelers'), party, setParty],
    [tr('buddyBooking.serviceRadiusInKm'), radiusKm, setRadius],
    [tr('buddyBooking.maximumPartyTotalInUsd'), budget, setBudget],
  ];
  async function submit() {
    if (busy) return; const [travelers, latest, step] = [party, windowMinutes, stepMinutes].map((typed) => plainNumber(typed, 0)) as [string, string, string];
    const hours = parseTypedNumber(duration, 1), km = typedNumber(radiusKm), limitUsd = budget.trim() ? parseTypedNumber(budget, 2) : undefined;
    if (
      !place?.canonicalId ||
      !date ||
      !time ||
      !zone ||
      !market.trim() ||
      !hours || hours < 0 ||
      !/^[1-9]\d*$/.test(travelers) ||
      km === null ||
      limitUsd === null || (limitUsd ?? 0) < 0
    ) {
      setMessage(tr('buddyBooking.chooseVerifiedPublicPlaceLocalDateTime'));
      return;
    }
    if(flexible && (!/^[1-9]\d*$/.test(latest) || !/^[1-9]\d*$/.test(step) ||
      Number(step)>Number(latest) || Number(latest)>10080 ||
      Math.floor(Number(latest)/Number(step))>=48)){
      setMessage(tr('buddyBooking.chooseWindowUpSevenDays248'));return;
    }
    setBusy(true);
    const r = await requestAppointmentInventory({
      appointment: {
        market: storedCity(market),
        service,
        place_id: place.canonicalId,
        party: Number(travelers),
        radius_m: Math.round(km * 1000),
        currency: 'USD',
        required,
        preferred,
        budget_minor: limitUsd === undefined ? null : Math.round(limitUsd * 100),
        require_eta: requireEta,
      },
      flexible: flexible ? { minutes: Number(latest), stepMinutes: Number(step) } : undefined,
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
      setShowFold(r.error === 'invalid_appointment_time');
      setMessage(
        r.error === 'invalid_appointment_time'
          ? tr('buddyBooking.checkDateLocalTimeIfHourRepeats')
          : noReply(r) ? REPEAT_IS_SAFE : tr('buddyBooking.theRequestCouldNotRecordedCheckDetails'),
      );
      return;
    }
    router.replace({
      pathname: '/(rent-a-buddy)/appointments' as any,
      params: { market: storedCity(market), tripId, occurrences: r.data.occurrences?.join(','), requested: '1' },
    });
  }
  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
    <BuddyPageHeader title={flexible ? tr('buddyBooking.searchFlexibleAppointmentTimes') : tr('buddyBooking.requestAFixedAppointment')} />
    <FormScrollView
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      style={{ backgroundColor: color.paper }}
      contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.sm }}
    >
      <Choice selected={flexible} label={tr('buddyBooking.flexibleStartTimes')} onPress={() => setFlexible(!flexible)} />
      {flexible && <Text>{tr('buddyBooking.chooseFirstPossibleStartHowOftenCheck')}</Text>}
      <Choice label={place?.name ?? tr('buddyBooking.selectPublicMeetingPlace')} onPress={() => setDialog('place')} />
      <Text>{tr('buddyBooking.cityName')}</Text>
      <TextInput style={s.choice} accessibilityLabel={tr('buddyBooking.cityName')} value={market} onChangeText={setMarket} />
      <Text>{tr('buddyBooking.service')}</Text>
      <View style={s.row}>
        {categories.map((c) => (
          <Choice key={c} label={buddyServiceName(c)} selected={c === service} onPress={() => setService(c)} />
        ))}
      </View>
      <Choice label={formatStoredDay(date) ? formatISODay(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : tr('buddyBooking.selectDate')} onPress={() => setDialog('date')} />
      <Choice label={formatStoredClock(time) || tr('buddyBooking.selectLocalTime')} onPress={() => setDialog('time')} />
      <Text>{tr('buddyBooking.meetingTimeZone')}</Text>
      <TextInput
        style={[s.choice, ltrInput()]}
        accessibilityLabel={tr('buddyBooking.meetingTimeZone')}
        value={zone}
        onChangeText={setZone}
        autoCapitalize="none"
      />
      {!zone && !!phoneZone && <Choice label={tr('buddyBooking.useThisPhonesTimeZone', { zone: phoneZone })} onPress={() => setZone(phoneZone)} />}
      {showFold && (
        <View style={s.row}>
          {([0, 1] as const).map((v) => (
            <Choice
              key={v}
              selected={fold === v}
              label={v ? tr('buddyBooking.secondOccurrence') : tr('buddyBooking.firstOccurrence')}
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
        label={requireEta ? tr('buddyBooking.arrivalEstimateRequired') : tr('buddyBooking.requireFreshArrivalEstimate')}
        onPress={() => setEta(!requireEta)}
      />
      {catalog.map(({ key, label }) => (
        <View key={key}>
          <Text>{codeText(label)}</Text>
          <View style={s.row}>
            {[
              [tr('common.required'), required, setRequired],
              [tr('buddyBooking.preferred'), preferred, setPreferred],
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
                  label={`${title} · ${value ? value + '/5' : tr('buddyBooking.off2')}`}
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
      <Choice label={busy ? tr('common.sending') : tr('buddyBooking.requestMatchingOffers')} onPress={submit} />
      <GlobalPlacePicker
        visible={dialog === 'place'}
        usedFor="buddy_meeting"
        allowGPS={false}
        title={tr('buddyBooking.publicMeetingPlace')}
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
        title={tr('buddyBooking.appointmentDate')}
      />
      <GlobalTimePicker
        visible={dialog === 'time'}
        value={time || null}
        onChange={(v) => {
          setTime(v ?? '');
          setDialog(null);
        }}
        onClose={() => setDialog(null)}
        title={tr('buddyBooking.meetingTime')}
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
