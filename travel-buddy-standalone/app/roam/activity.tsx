import React, { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { mediaReturnHeader } from "../../src/components/ui/RouteBackButton.tsx";
import { Stack, router, useFocusEffect } from "expo-router";
import { useFeatureFlags } from "../../src/context/FeatureFlagsContext";
import { useSession } from "../../src/context/SessionContext";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest"; import { errorCopy } from "../../src/lib/errorCopy.ts";
import { dayTime } from "../../src/lib/dateTime/dayTime.ts";
import { AtSign, Bell, CalendarDays, ChevronRight, CircleCheck, Images, MapPin, MessageCircle, RefreshCw, TriangleAlert, type LucideIcon } from "lucide-react-native";
import { RoamButton, RoamHeadline, RoamNotice, RoamWaiting, roam } from "../../src/features/roam/roamLook.tsx";
import { EmptyState } from "../../src/components/ui/EmptyState.tsx";
import { choice } from "../../src/components/ui/formKit.tsx";
import { brand, corner } from "../../src/theme/brand.ts";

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
/** The notices with an explanation ask for something: they stand on the pale orange of a warning, with its sign. */
const icons: Partial<Record<keyof typeof labels, LucideIcon>> = {
  meeting_point: MapPin,
  join_decision: CircleCheck,
  mention: AtSign,
  reply: MessageCircle,
  album: Images,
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
    <View style={roam.page}>
      <Stack.Screen options={mediaReturnHeader("Roam activity")} />
      <EmptyState icon={Bell} title="Roam activity is unavailable." />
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
    <ScrollView style={roam.page} contentContainerStyle={roam.body}>
      <Stack.Screen options={mediaReturnHeader("Roam activity")} />
      <View style={roam.words}><RoamHeadline lead="News from" accent="outings" /></View>
      {busy && <RoamWaiting>Checking activity…</RoamWaiting>}
      {message && <RoamNotice><Text style={roam.strong} accessibilityRole="alert">{message}</Text></RoamNotice>}
      {!busy && !message && items.length === 0 && (
        <EmptyState icon={Bell} title={cursor ? "No current notices on this page." : "No current activity."} />
      )}
      {detail && (
        <View style={s.detail}>
          <Text style={[roam.title, s.onInk]}>{detail.meeting}</Text>
          {!!detail.state && <Text style={[roam.strong, s.onInk]}>Your request: {detail.state.replaceAll("_", " ")}</Text>}
        </View>
      )}
      {items.map((item) => {
        const explained = explanations[item.topic], Icon = explained ? TriangleAlert : icons[item.topic] ?? Bell;
        return (
          <Pressable
            accessibilityRole="button"
            key={item.id}
            disabled={busy}
            onPress={() => void read(null, item.id)}
            style={({ pressed }) => [s.row, !!explained && s.asks, pressed && choice.pressed]}
          >
            <Icon size={26} strokeWidth={2.2} color={brand.ink} style={s.icon} />
            <View style={s.words}>
              <Text style={roam.title}>{labels[item.topic] ?? "Roam activity"}</Text>
              {explained ? <Text style={roam.text}>{explained}</Text> : null}
              <Text style={[roam.quiet, !!explained && s.onTint]}>{dayTime(item.sent)}</Text>
            </View>
            <ChevronRight size={20} strokeWidth={2.4} color={brand.ink} style={s.icon} />
          </Pressable>
        );
      })}
      <View style={roam.acts}>
        {cursor && (
          <RoamButton tone="ink" wide={false} label="Next activity" disabled={busy} run={() => void read(cursor)} />
        )}
        <RoamButton icon={RefreshCw} label="Refresh" disabled={busy} run={() => void read()} />
        <RoamButton icon={CalendarDays} label="Open Roam calendar" run={() => router.push("/roam/calendar" as never)} />
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, borderRadius: corner.ticket, backgroundColor: brand.soft, paddingHorizontal: 18, paddingVertical: 17 },
  asks: { backgroundColor: brand.tint },
  icon: { marginTop: 1 },
  words: { flex: 1, gap: 5 },
  onTint: { color: "#55555C" },
  detail: { gap: 5, borderRadius: corner.card, backgroundColor: brand.ink, padding: 22 },
  onInk: { color: brand.paper },
});
