/**
 * Fields for hosts. The page keeps what the server takes, an instant ("…Z") or a number of seconds; the person types a
 * day with the time on this phone's clock, or minutes.
 */
import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ZonedTimeField } from "./ZonedTimeField.tsx";
import { readTypedTime, typedTimeOf, type TypedTime } from "./tripLocalTime.ts";
import { deviceZone } from "./tripWords.ts"; import { asTyped, latinDigits, sentenceGap, tr } from "../../../i18n/index.ts";
import { SmallButton } from "../../../components/ui/SmallButton.tsx";
import { avatar, color, radius, space, type as t } from "../../../theme/tokens.ts";

/** "" until the day and the time make one instant. */
export function WhenInput({ label, value, set, testID }: {
  label: string; value: string; set: (iso: string) => void; testID: string;
}) {
  const [zone] = useState(deviceZone);
  const [typed, setTyped] = useState<TypedTime>(() => typedTimeOf(value, zone));
  const sent = useRef(value);
  // A restored draft, or a form that is opened anew, comes from the page.
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setTyped(typedTimeOf(value, zone));
  }, [value, zone]);
  const change = (next: TypedTime) => {
    setTyped(next);
    const read = readTypedTime(next, zone);
    sent.current = read.kind === "ok" ? new Date(read.iso).toISOString() : "";
    set(sent.current);
  };
  return <ZonedTimeField label={label} zone={zone} zoneNote={`${sentenceGap()}${tr("tripPayments.thisPhones")}`} value={typed} onChange={change} testID={testID} />;
}

const minutesOf = (seconds: string) => (seconds.trim() && Number.isFinite(Number(seconds)) ? asTyped(Number(seconds) / 60) : "");

/** Whole or half minutes ("1.5"); "" for anything that is not a number of minutes. */
export function MinutesInput({ label, value, set }: { label: string; value: string; set: (seconds: string) => void }) {
  const [text, setText] = useState(() => minutesOf(value));
  const sent = useRef(value);
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(minutesOf(value));
  }, [value]);
  const change = (next: string) => {
    setText(next);
    const minutes = Number(latinDigits(next).trim().replace(/[,\u066b]/, "."));
    sent.current = next.trim() && Number.isFinite(minutes) ? String(Math.round(minutes * 60)) : "";
    set(sent.current);
  };
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={text} onChangeText={change} keyboardType="decimal-pad" style={s.input} />
    </View>
  );
}

const dollarsOf = (cents: string) => (cents.trim() && Number.isFinite(Number(cents)) ? asTyped(Number(cents) / 100, 2) : "");

/** Dollars ("12.50"); the page keeps whole cents. "" for an empty field, and "invalid", never 0, for what is no amount. */
export function DollarsInput({ label, value, set }: { label: string; value: string; set: (cents: string) => void }) {
  const [text, setText] = useState(() => dollarsOf(value));
  const sent = useRef(value);
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(dollarsOf(value));
  }, [value]);
  const change = (next: string) => {
    setText(next);
    const typed = latinDigits(next).trim().replace(/[,\u066b]/, ".");
    sent.current = /^\d+(\.\d{0,2})?$/.test(typed) ? String(Math.round(Number(typed) * 100)) : typed ? "invalid" : "";
    set(sent.current);
  };
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={text} onChangeText={change} keyboardType="decimal-pad" placeholder={asTyped("0.00", 2)} placeholderTextColor={color.mute} style={s.input} />
    </View>
  );
}

export type Stop = { area: string; minutes: string };

/** Stops of a route: where, and how many minutes. An empty row counts as no stop. */
export function StopsInput({ id, label, stops, set }: { /** For the testID: the label is in the language of the reader. */ id: string; label: string; stops: Stop[]; set: (stops: Stop[]) => void }) {
  const change = (at: number, part: Partial<Stop>) => set(stops.map((stop, i) => (i === at ? { ...stop, ...part } : stop)));
  return (
    <View style={{ gap: space.sm }}>
      <Text style={s.label}>{label}</Text>
      {stops.map((stop, i) => (
        <View key={i} style={s.row}>
          <TextInput accessibilityLabel={tr("itinerary.stopArea", { label, number: i + 1 })} placeholder={tr("buddyBooking.area")} placeholderTextColor={color.mute}
            value={stop.area} onChangeText={(area) => change(i, { area })} style={[s.input, { flex: 1 }]} />
          <TextInput accessibilityLabel={tr("itinerary.stopMinutes", { label, number: i + 1 })} placeholder={tr("buddyBooking.numberOfMinutes")} placeholderTextColor={color.mute}
            keyboardType="number-pad" value={stop.minutes} onChangeText={(minutes) => change(i, { minutes })} style={[s.input, { width: 90 }]} />
          <Pressable accessibilityRole="button" accessibilityLabel={tr("itinerary.removeStopOf", { label, number: i + 1 })} onPress={() => set(stops.filter((_, n) => n !== i))} style={s.remove}>
            <Text style={s.label}>{tr("common.remove")}</Text>
          </Pressable>
        </View>
      ))}
      <SmallButton label={tr("itinerary.addAStop")} testID={`add-${id}-stop`} onPress={() => set([...stops, { area: "", minutes: "" }])} />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  remove: { minHeight: avatar.s44, justifyContent: "center" },
  label: { ...t.body, color: color.ink },
  input: { ...t.body, lineHeight: undefined, minHeight: 44, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: space.sm, color: color.ink },
});
