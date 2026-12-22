import React, { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { mediaReturnHeader } from "../../src/components/ui/RouteBackButton.tsx";
import { Stack, router, useFocusEffect } from "expo-router";
import { useFeatureFlags } from "../../src/context/FeatureFlagsContext";
import { useSession } from "../../src/context/SessionContext";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest";

const labels = {
  meeting_point: "Meeting updated",
  join_decision: "Party decision",
  mention: "Mention",
  reply: "Reply",
  album: "Outing album updated",
};
type Notice = {
  id: string;
  object: string;
  topic: keyof typeof labels;
  sent: string;
  kind: "post" | "outing";
};
type Detail = { meeting: string; checkpoint: number; state: string | null };

export default function Activity() {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  return userId && isEnabled("roam_activity_enabled") ? (
    <Inbox key={userId} />
  ) : (
    <View style={{ padding: 18 }}>
      <Stack.Screen options={mediaReturnHeader("Roam activity")} />
      <Text>Roam activity is unavailable.</Text>
    </View>
  );
}

function Inbox() {
  const [items, setItems] = useState<Notice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  const active = useRef<AbortController | null>(null);
  const read = useCallback(async (next?: string | null, notice?: string) => {
    active.current?.abort();
    const ctl = new AbortController();
    active.current = ctl;
    setBusy(true);
    setMessage("");
    setDetail(null);
    if (!notice) {
      setItems([]);
      setCursor(null);
    }
    const query = notice
      ? "?notice=" + encodeURIComponent(notice)
      : next
        ? "?cursor=" + encodeURIComponent(next)
        : "";
    try {
      const res = await fetchOwnedApi("/api/roam/activity" + query, {
        signal: ctl.signal,
      });
      if (!res.ok)
        throw Error(
          res.status === 404
            ? "This activity is no longer available."
            : "Could not check activity. Refresh to try again.",
        );
      const data = await res.json();
      if (ctl.signal.aborted) return;
      if (!notice) {
        setItems(data.items);
        setCursor(data.nextCursor);
        return;
      }
      if (data.detail) setDetail(data.detail);
      else if (data.item.kind === "post")
        router.push(("/post/" + data.item.object) as never);
      else router.push(("/roam/recap/" + data.item.object) as never);
    } catch (err) {
      if (!ctl.signal.aborted) {
        setItems([]);
        setCursor(null);
        setMessage(
          err instanceof Error ? err.message : "Could not check activity.",
        );
      }
    } finally {
      if (!ctl.signal.aborted) setBusy(false);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void read();
      return () => {
        active.current?.abort();
      };
    }, [read]),
  );
  return (
    <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
      <Stack.Screen options={mediaReturnHeader("Roam activity")} />
      <Pressable accessibilityRole="button" onPress={() => router.push("/roam/calendar" as never)}>
        <Text>Open Roam calendar</Text>
      </Pressable>
      {busy && <Text>Checking activity…</Text>}
      {message && <Text accessibilityRole="alert">{message}</Text>}
      {!busy && !message && items.length === 0 && (
        <Text>
          {cursor ? "No current notices on this page." : "No current activity."}
        </Text>
      )}
      {detail && (
        <View>
          <Text>{detail.meeting}</Text>
          <Text>
            Meeting revision {detail.checkpoint}
            {detail.state ? " · " + detail.state.replaceAll("_", " ") : ""}
          </Text>
        </View>
      )}
      {items.map((item) => (
        <Pressable
          accessibilityRole="button"
          key={item.id}
          disabled={busy}
          onPress={() => void read(null, item.id)}
        >
          <Text>{labels[item.topic]}</Text>
          <Text>{new Date(item.sent).toLocaleString()}</Text>
        </Pressable>
      ))}
      {cursor && (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => void read(cursor)}
        >
          <Text>Next activity</Text>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => void read()}
      >
        <Text>Refresh</Text>
      </Pressable>
    </ScrollView>
  );
}
