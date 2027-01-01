/**
 * LayoverFlightTimeForm: when the flight leaves now, as the airline said it. A day and an hour on the airport's clocks,
 * and the start of boarding if somebody knows it, in the date and time fields of every other form.
 *
 * LayoverNewFlight is the same form for a new flight that is confirmed. Until its time is entered, the page counts with
 * the hour of the old one. What is asked, said and sent: `layoverNewFlight.ts`.
 */
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { DatePickerField } from '../DateTimePickerField';
import { field } from '../ui/formKit.tsx';
import { fromHHmm, fromISODate } from '../../lib/dateTime/formatters.ts';
import { lay, press } from './layoverKit.tsx';
import { flightTimeReport, newFlightWords, noBoardingWords, type FlightTimeKind, type NewFlightStanding } from './layoverNewFlight.ts';
import type { DisruptionReport } from '../../services/layoverDisruption.ts';

interface FormProps {
  kind: FlightTimeKind;
  /** `YYYY-MM-DD HH:MM` on the airport's clocks: what the fields start with. */
  initial?: string | null;
  /** `YYYY-MM-DD` at the airport: no flight leaves before today. */
  today?: string | null;
  /** `HH:MM`: the boarding time that is stored. */
  boardingLocal?: string | null;
  busy: boolean;
  disabled: boolean;
  /** `departs`: the departure as it is sent. */
  onSend: (report: DisruptionReport, departs: string) => void;
  testID: string;
}

export function LayoverFlightTimeForm({ kind, initial, today, boardingLocal, busy, disabled, onSend, testID }: FormProps) {
  const [startDay = '', startHour = ''] = (initial ?? '').split(/[ T]/);
  const [day, setDay] = useState<Date | null>(() => fromISODate(startDay)), [hour, setHour] = useState<Date | null>(() => fromHHmm(startHour));
  const [boarding, setBoarding] = useState<Date | null>(null), [problem, setProblem] = useState<string | null>(null);

  const send = () => {
    const entry = flightTimeReport(kind, { day, hour, boarding });
    setProblem(entry.ok ? null : entry.problem);
    if (entry.ok) onSend(entry.report, entry.departs);
  };

  return (
    <View style={styles.form}>
      <View style={styles.field}>
        <Text style={field.label}>Day it leaves</Text>
        <DatePickerField label="Day it leaves" value={day} onChange={(d) => { setDay(d); setProblem(null); }} minimumDate={fromISODate(today ?? '') ?? undefined} placeholder="Pick the day" />
      </View>
      <View style={styles.field}>
        <Text style={field.label}>Time it leaves</Text>
        <DatePickerField mode="time" label="Time it leaves" value={hour} onChange={(d) => { setHour(d); setProblem(null); }} placeholder="Pick the time" />
      </View>
      <View style={styles.field}>
        <Text style={field.label}>Boarding starts, if you know it</Text>
        <DatePickerField mode="time" label="Boarding starts" value={boarding} onChange={(d) => { setBoarding(d); setProblem(null); }} onClear={() => { setBoarding(null); setProblem(null); }} placeholder="Pick the time" />
        <Text style={field.hint}>{noBoardingWords(kind, boardingLocal)}</Text>
      </View>
      {problem ? <Text style={field.error} accessibilityRole="alert" testID="layover-flight-time-problem">{problem}</Text> : null}
      <Pressable
        accessibilityRole="button" accessibilityLabel="Save the new departure time" accessibilityState={{ disabled, busy }} testID={testID}
        style={press(lay.button, disabled && !busy && lay.off)} disabled={disabled} onPress={send}
      >
        {busy ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={lay.buttonText}>Save the new departure time</Text>}
      </Pressable>
    </View>
  );
}

/** A new flight is confirmed: when it leaves is asked for as long as the page has the hour of the old one. */
export function LayoverNewFlight({ standing, departureLocal, timezone, clockKnown, ...form }: Omit<FormProps, 'kind' | 'initial' | 'testID'> & {
  standing: NewFlightStanding; departureLocal?: string | null; timezone: string | null; clockKnown: boolean;
}) {
  const [open, setOpen] = useState(false);
  const said = newFlightWords({ standing, departureLocal, timezone, clockKnown });
  const asks = clockKnown && (standing === 'old' || standing === 'unknown' || open);
  return (
    <View style={lay.inset} testID={`layover-new-flight-${standing}`}>
      <Text style={lay.lead} testID="layover-new-flight-title">{said.title}</Text>
      {said.body ? <Text style={lay.body} testID="layover-new-flight-body">{said.body}</Text> : null}
      {asks ? <LayoverFlightTimeForm kind="rebooking_confirmed" testID="layover-new-flight-send" {...form} /> : null}
      {said.open && !asks ? (
        <Pressable accessibilityRole="button" testID="layover-new-flight-open" style={press(lay.second, lay.soft, styles.open)} onPress={() => setOpen(true)}>
          <Text style={lay.secondText}>{said.open}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  form:  { gap: 16, marginTop: 6 },
  field: { gap: 7 },
  open:  { alignSelf: 'flex-start', marginTop: 6 },
});
