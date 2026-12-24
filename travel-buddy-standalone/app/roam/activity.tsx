import React, { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { mediaReturnHeader } from "../../src/components/ui/RouteBackButton.tsx";
import { Stack, router, useFocusEffect } from "expo-router";
import { useFeatureFlags } from "../../src/context/FeatureFlagsContext";
import { useSession } from "../../src/context/SessionContext";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest"; import { errorCopy } from "../../src/lib/errorCopy.ts";
import { dayTime } from "../../src/lib/dateTime/dayTime.ts";
import { SmallButton } from "../../src/components/ui/SmallButton.tsx";
import { color, radius } from "../../src/theme/tokens.ts";

const labels = {
  meeting_point: "Meeting updated",
  join_decision: "Party decision",
  mention: "Mention",
  reply: "Reply",
  album: "Outing album updated",
  // The two notices the owner added on 2026-12-22 (texts decided 2026-12-23).
  hosts_changed: "Hosts changed: confirm again",
  request_expired: "Request not sent",
  request_revoked: "Request stopped",
  request_unfinished: "Request not completed",
  request_review: "Request needs a check",
  group_request_stopped: "Group request stopped",
};
/** The one line under a label that says what happened and what to do. Older topics have none. */
const explanations: Partial<Record<keyof typeof labels, string>> = {
  hosts_changed: "The hosts of this outing changed. Everyone in your group must confirm again. The outing allows a limited time for this; after it your group is no longer on the outing.",
  request_expired: "Your request to join was not sent in time, so nothing was requested or charged. Send it again from your trip.",
  request_revoked: "The hosts or your trip's coordinator changed before your request was sent, so nothing was requested or charged. Everyone in your group needs to approve again.",
  request_review: "Your request to join stopped part-way and we could not confirm how it ended. Do not send it again yet. Check the outing and your payment in your trip; if something is wrong, contact support.",
  request_unfinished: "Your request to join was not completed. Open the outing to see where it stands before you send it again.",
  group_request_stopped: "Your group's request to join this outing was stopped. Open the outing to see whether you need to approve again.",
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
          errorCopy(err, "Could not check activity."),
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
      <SmallButton label="Open Roam calendar" onPress={() => router.push("/roam/calendar" as never)} />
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
          style={{ gap: 4, padding: 12, borderWidth: 1, borderColor: color.haze, borderRadius: radius.md }}
        >
          <Text style={{ fontWeight: "600" }}>{labels[item.topic] ?? "Roam activity"}</Text>
          {explanations[item.topic] ? <Text>{explanations[item.topic]}</Text> : null}
          <Text>{dayTime(item.sent)}</Text>
        </Pressable>
      ))}
      {cursor && (
        <SmallButton label="Next activity" disabled={busy} onPress={() => void read(cursor)} />
      )}
      <SmallButton label="Refresh" disabled={busy} onPress={() => void read()} />
    </ScrollView>
  );
}
