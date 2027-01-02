import React, { useCallback, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Images, Megaphone } from "lucide-react-native";
import { router, useFocusEffect } from "expo-router";
import { recapsForPost } from "../../services/roamOutings.ts";
import { RoamButton } from "./roamLook.tsx"; import { dayOnly } from '../../lib/dateTime/dayTime.ts';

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
    <View style={s.list}>
      {own && (
        <RoamButton
          wide
          icon={Megaphone}
          label="Publish a Live Plan from this post"
          run={() =>
            router.push({
              pathname: "/roam/live-plans",
              params: { source: id },
            } as any)
          }
        />
      )}
      {outings.map((o) => (
        <RoamButton
          key={o.id}
          wide
          icon={Images}
          label={`Outing recap · ${o.activity} · ${dayOnly(o.startsAt)}`}
          run={() => router.push(("/roam/recap/" + o.id) as any)}
        />
      ))}
    </View>
  );
}

const s = StyleSheet.create({ list: { gap: 10 } });
