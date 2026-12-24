/**
 * Fields for hosts. The page keeps what the server takes, an instant ("…Z") or a number of seconds; the person types a
 * day with the time on this phone's clock, or minutes.
 */
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { ZonedTimeField } from "../trips/shared/ZonedTimeField.tsx";
import { readTypedTime, typedTimeOf, type TypedTime } from "../trips/shared/tripLocalTime.ts";
import { deviceZone } from "../trips/shared/tripWords.ts";
import { color, radius, space, type as t } from "../../theme/tokens.ts";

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
  return <ZonedTimeField label={label} zone={zone} zoneNote=" (this phone's)" value={typed} onChange={change} testID={testID} />;
}

const minutesOf = (seconds: string) => (seconds.trim() && Number.isFinite(Number(seconds)) ? String(Number(seconds) / 60) : "");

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
    const minutes = Number(next.trim().replace(",", "."));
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

const s = StyleSheet.create({
  label: { ...t.body, color: color.ink },
  input: { ...t.body, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: space.sm, color: color.ink },
});
