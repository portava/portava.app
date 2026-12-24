import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Stack, router } from "expo-router";
import { z } from "zod";
import { useSession } from "../../src/context/SessionContext";
import { HoldNotice } from "../../src/features/roam/HoldNotice.tsx";
import { InterruptedRoamActions } from "../../src/features/roam/InterruptedRoamActions.tsx";
import { useMediaSurfaceActivity } from "../../src/hooks/useMediaSurfaceActivity";
import { captureMessagingOwnerRequest } from "../../src/services/messagingOwnerRequest";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest";
import { watchRoamRecovery } from "../../src/services/roamRecovery.ts";
import { dayTime } from "../../src/lib/dateTime/dayTime.ts";

// The last three fields are absent on an older server. A bad value must not stop
// the list, and a bad hold or review must not read as a confirmed place.
const flag = z.boolean().catch(false);
const count = z.number().nullish().catch(null);
const entry = z.object({
  id: z.string().min(1),
  meeting: z.string().catch("Meeting place not available"),
  startsAt: z.string().catch(""),
  endsAt: z.string().catch(""),
  status: z.string().catch(""),
  membership: z.string().nullish().catch(null),
  confirmed: flag,
  needsReconfirm: flag,
  checkpoint: count,
  acceptedCheckpoint: count,
  party: count,
  heldUntil: z.string().nullish().catch("not readable"),
  needsPartyReview: z.boolean().nullish().catch(true),
  guestInParty: flag,
});
type Entry = z.infer<typeof entry>;
const closed = ["ended", "withdrawn", "closed", "expired"];

function bookingStatus(item: Entry, reread: () => void) {
  const open = !closed.includes(item.membership ?? "");
  if (item.heldUntil && (open || item.membership === "expired"))
    return <HoldNotice state={item.membership} heldUntil={item.heldUntil} onLapse={reread} />;
  // The server does not say why the group's approval no longer counts, or whether it can be given again. So this never
  // asks for it, and never says what happened.
  if (item.needsPartyReview && open)
    return <Text>{item.membership === "checked_in" ? "Checked in · Something changed for your group. See your trip."
      : (item.needsReconfirm ? "Meeting changed · " : "") + "Not confirmed. Your group's approval is not complete or no longer counts. See your trip, or withdraw."}</Text>;
  // The server tells a guest that the group has a booking, not how it stands.
  if (item.guestInParty && !item.membership && !item.needsReconfirm && !item.confirmed) return null;
  return <Text>{item.needsReconfirm ? "Meeting changed · Reconfirm before going"
    : item.confirmed && open ? "Confirmed"
    : item.membership?.replaceAll("_", " ") ?? "Saved · No booking"}</Text>;
}

export default function Calendar() {
  const { userId } = useSession();
  return userId ? <Saved key={userId} viewer={userId} /> : <View style={{ padding: 20 }}>
    <Stack.Screen options={{ title: "Roam calendar", headerShown: true }} />
    <Text>Sign in to see saved outings.</Text>
  </View>;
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
      const next = (data.items as unknown[]).flatMap((raw) => {
        const read = entry.safeParse(raw);
        return read.success ? [read.data] : [];
      });
      if (!ctl.signal.aborted && isCurrent() && owner.isCurrent()) {
        setItems(next);
        setStatus(next.length < data.items.length ? "Some saved outings could not be read. Refresh to try again."
          : next.length ? "" : "No saved outings.");
      }
    } catch {
      if (!ctl.signal.aborted && isCurrent()) setStatus("Could not verify your calendar. Refresh to try again.");
    } finally { owner?.invalidate(); }
  }, [viewer, isCurrent]);
  useEffect(() => {
    if (!active) return;
    void read();
    const timer = setInterval(() => { void read(); }, 60000);
    const stop = watchRoamRecovery(() => { void read(); }); // a withdrawal below changes this list
    return () => { stop(); clearInterval(timer); pending.current?.abort(); };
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
        <Text>{Number.isFinite(Date.parse(item.startsAt)) ? dayTime(item.startsAt) : "Start time not available"}</Text>
        {ended ? <Text>Ended</Text> : bookingStatus(item, () => void read())}
        {item.guestInParty && !ended && !closed.includes(item.membership ?? "")
          && <Text>Joining with someone else, who made the request. See your trip for the current status.</Text>}
        <Text>Meeting revision {item.checkpoint ?? "not available"}{item.acceptedCheckpoint != null ? " · Accepted " + item.acceptedCheckpoint : ""}
          {item.party ? " · Party of " + item.party : ""}</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push(("/roam/outing/" + item.id) as never)}>
          <Text>View outing</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => void read(item.id)}><Text>Remove from calendar</Text></Pressable>
      </View>;
    })}
    <InterruptedRoamActions />
  </ScrollView>;
}
