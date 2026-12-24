import React, { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useSession } from "../../context/SessionContext.tsx";
import { useFeatureFlags } from "../../context/FeatureFlagsContext.tsx";
import { compassRoamOutings } from "../../services/roamOutings.ts"; import { formatDateTime, tr } from '../../i18n/index.ts';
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
  return (
    <View>
      {rows.map((r) => (
        <Text key={r.id}>
          {r.state === "checked_in" ? tr('compass.checkedRevisionCurrentMeetingRevision', { meeting: r.meeting, dateTime: formatDateTime(r.startsAt), acceptedCheckpoint: r.acceptedCheckpoint, checkpoint: r.checkpoint }) : tr('compass.approvedRevisionCurrentMeetingRevision', { meeting: r.meeting, dateTime: formatDateTime(r.startsAt), acceptedCheckpoint: r.acceptedCheckpoint, checkpoint: r.checkpoint })

}
        </Text>
      ))}
    </View>
  );
}
