import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Stack, router } from "expo-router";
import { useSession } from "../../src/context/SessionContext";
import { useMediaSurfaceActivity } from "../../src/hooks/useMediaSurfaceActivity";
import { captureMessagingOwnerRequest } from "../../src/services/messagingOwnerRequest";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest";

type Entry = {
  id: string;
  meeting: string;
  startsAt: string;
  endsAt: string;
  status: string;
  membership: string | null;
  confirmed: boolean;
  needsReconfirm: boolean;
  checkpoint: number;
  acceptedCheckpoint: number | null;
  party: number | null;
};

export default function Calendar() {
  const { userId } = useSession();
  return userId ? <Saved key={userId} viewer={userId} /> : <Text>Sign in to see saved outings.</Text>;
}

function Saved({ viewer }: { viewer: string }) {
  const [items, setItems] = useState<Entry[]>([]);
  const [status, setStatus] = useState("Checking saved outings…");
  const pending = useRef<AbortController | null>(null);
  const { active, isCurrent } = useMediaSurfaceActivity(() => {
    pending.current?.abort();
    setItems([]);
    setStatus("Checking saved outings…");
  });
  const read = useCallback(async (remove?: string) => {
    pending.current?.abort();
    const ctl = new AbortController();
    pending.current = ctl;
    setItems([]);
    setStatus("Checking saved outings…");
    const owner = captureMessagingOwnerRequest();
    try {
      if (owner?.ownerId !== viewer) throw Error();
      const post = async (body: object) => {
        const response = await fetchOwnedApi("/api/roam/calendar", {
          method: "POST", body, owner, isCurrent, signal: ctl.signal,
        });
        if (!response.ok) throw Error();
        return response.json();
      };
      if (remove && (await post({ action: "remove", outing: remove })).linked !== false) throw Error();
      const data = await post({ action: "list" });
      if (!Array.isArray(data.items)) throw Error();
      if (!ctl.signal.aborted && isCurrent() && owner.isCurrent()) {
        setItems(data.items);
        setStatus(data.items.length ? "" : "No saved outings.");
      }
    } catch {
      if (!ctl.signal.aborted && isCurrent()) setStatus("Could not verify your calendar. Refresh to try again.");
    } finally { owner?.invalidate(); }
  }, [viewer, isCurrent]);
  useEffect(() => {
    if (!active) return;
    void read();
    const timer = setInterval(() => { void read(); }, 60000);
    return () => { clearInterval(timer); pending.current?.abort(); };
  }, [active, read]);
  return <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
    <Stack.Screen options={{ title: "Roam calendar", headerShown: true }} />
    <Text>Only you can see this list. Saving or removing a link leaves your booking unchanged.</Text>
    <Pressable accessibilityRole="button" onPress={() => void read()}><Text>Refresh calendar</Text></Pressable>
    {!!status && <Text>{status}</Text>}
    {items.map(item => {
      const ended = item.status === "ended" || Date.parse(item.endsAt) <= Date.now();
      return <View key={item.id} style={{ gap: 6, paddingVertical: 12, borderTopWidth: 1, borderColor: "#879495" }}>
        <Text style={{ fontSize: 17, fontWeight: "600" }}>{item.meeting}</Text>
        <Text>{new Date(item.startsAt).toLocaleString()}</Text>
        <Text>{ended ? "Ended" : item.needsReconfirm ? "Meeting changed · Reconfirm before going"
          : item.confirmed ? "Confirmed" : item.membership?.replaceAll("_", " ") ?? "Saved · No booking"}</Text>
        <Text>Meeting revision {item.checkpoint}{item.acceptedCheckpoint != null ? " · Accepted " + item.acceptedCheckpoint : ""}
          {item.party ? " · Party of " + item.party : ""}</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push(("/roam/outing/" + item.id) as never)}>
          <Text>View outing</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => void read(item.id)}><Text>Remove from calendar</Text></Pressable>
      </View>;
    })}
  </ScrollView>;
}
