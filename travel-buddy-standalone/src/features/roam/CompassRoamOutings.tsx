import { meetingChanged } from "../../lib/meetingChanged.ts";
import React, { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { CalendarClock } from "lucide-react-native";
import { brand, corner, voice } from "../../theme/brand.ts";
import { useFocusEffect } from "expo-router";
import { useSession } from "../../context/SessionContext.tsx";
import { useFeatureFlags } from "../../context/FeatureFlagsContext.tsx";
import { compassRoamOutings } from "../../services/roamOutings.ts";
import { dayTime } from "../../lib/dateTime/dayTime.ts";
export function CompassRoamOutings() {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  return userId && isEnabled("roam_public_live_plans_enabled") ? (
    <Current key={userId} />
  ) : null;
}
function Current() {
  const [rows, setRows] = useState<
    Awaited<ReturnType<typeof compassRoamOutings>>["outings"]
  >([]);
  useFocusEffect(
    useCallback(() => {
      let current = true,
        version = 0;
      setRows([]);
      const read = () => {
        const v = ++version;
        return compassRoamOutings()
          .then((r) => {
            if (current && v === version) setRows(r.outings);
          })
          .catch(() => {
            if (current && v === version) setRows([]);
          });
      };
      void read();
      const timer = setInterval(() => void read(), 30000);
      return () => {
        current = false;
        clearInterval(timer);
      };
    }, []),
  );
  if (!rows.length) return null;
  return (
    <View style={s.list}>
      {rows.map((r) => (
        <View key={r.id} style={s.row}>
          <CalendarClock size={26} strokeWidth={2.2} color={brand.accent} />
          <Text style={s.words}>
            <Text style={s.place}>{r.meeting}</Text>{"\n"}
            {dayTime(r.startsAt)} ·{" "}
            {r.state === "checked_in" ? "Checked in" : "Approved"}.{" "}
            {meetingChanged(r.checkpoint, r.acceptedCheckpoint)}
          </Text>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  list: { gap: 8 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, borderRadius: corner.ticket, backgroundColor: brand.ink, paddingHorizontal: 18, paddingVertical: 16 },
  words: { flex: 1, fontSize: 15, lineHeight: 22, fontWeight: "600", letterSpacing: -0.2, color: brand.onInk },
  place: { ...voice.card, color: brand.paper },
});
