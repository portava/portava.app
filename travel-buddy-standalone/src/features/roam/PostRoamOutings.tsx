import React, { useCallback, useState } from "react";
import { View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { recapsForPost } from "../../services/roamOutings.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx";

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
          label="Publish a Live Plan from this post"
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
          label={`Outing recap · ${o.activity} · ${new Date(o.startsAt).toLocaleDateString()}`}
          onPress={() => router.push(("/roam/recap/" + o.id) as any)}
        />
      ))}
    </View>
  );
}
