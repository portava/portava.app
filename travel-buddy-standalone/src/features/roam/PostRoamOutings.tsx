import React, { useCallback, useState } from "react";
import { Button, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { recapsForPost } from "../../services/roamOutings.ts";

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
        <Button
          title="Publish a Live Plan from this post"
          onPress={() =>
            router.push({
              pathname: "/roam/live-plans",
              params: { source: id },
            } as any)
          }
        />
      )}
      {outings.map((o) => (
        <Button
          key={o.id}
          title={`Outing recap · ${o.activity} · ${new Date(o.startsAt).toLocaleDateString()}`}
          onPress={() => router.push(("/roam/recap/" + o.id) as any)}
        />
      ))}
    </View>
  );
}
