import React, { useCallback, useState } from "react";
import { View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { recapsForPost } from "../../services/roamOutings.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx"; import { formatDate, tr } from '../../i18n/index.ts';

export function PostRoamOutings({ id, own }: { id: string; own: boolean }) {
  const [outings, setOutings] = useState<
    Awaited<ReturnType<typeof recapsForPost>>["outings"]
  >([]);
  useFocusEffect(
    useCallback(() => {
      let focused = true;
      setOutings([]);
      recapsForPost(id)
        .then((data) => {
          if (focused) setOutings(data.outings);
        })
        .catch(() => {
          if (focused) setOutings([]);
        });
      return () => {
        focused = false;
      };
    }, [id]),
  );
  return (
    <View>
      {own && (
        <SmallButton
          label={tr('gems.publishLivePlanFromPost')}
          onPress={() =>
            router.push({
              pathname: "/roam/live-plans",
              params: { source: id },
            } as any)
          }
        />
      )}
      {outings.map((o) => (
        <SmallButton
          key={o.id}
          label={tr('gems.outingRecap', { activity: o.activity, date: formatDate(o.startsAt) })}
          onPress={() => router.push(("/roam/recap/" + o.id) as any)}
        />
      ))}
    </View>
  );
}
