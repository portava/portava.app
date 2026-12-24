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
import { watchRoamRecovery } from "../../src/services/roamRecovery.ts"; import { formatDateTime, tr } from '../../src/i18n/index.ts'; import { roamWord } from '../../src/features/roam/roamWords.ts';

// The last three fields are absent on an older server. A bad value must not stop
// the list, and a bad hold or review must not read as a confirmed place.
const flag = z.boolean().catch(false);
const count = z.number().nullish().catch(null);
const entry = z.object({
  id: z.string().min(1),
  meeting: z.string().catch(tr('gems.meetingPlaceNotAvailable')),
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
    return <Text>{item.membership === "checked_in" ? tr('gems.checkedSomethingChangedGroupSeeTrip')
      : (item.needsReconfirm ? tr('gems.meetingChangedNotConfirmedGroupsApproval') : tr('gems.notConfirmedGroupsApprovalNotComplete'))}</Text>;
  // The server tells a guest that the group has a booking, not how it stands.
  if (item.guestInParty && !item.membership && !item.needsReconfirm && !item.confirmed) return null;
  return <Text>{item.needsReconfirm ? tr('gems.meetingChangedReconfirmBeforeGoing')
    : item.confirmed && open ? tr('gems.confirmed')
    : item.membership != null ? roamWord(item.membership) : tr('gems.savedNoBooking')}</Text>;
}

export default function Calendar() {
  const { userId } = useSession();
  return userId ? <Saved key={userId} viewer={userId} /> : <View style={{ padding: 20 }}>
    <Stack.Screen options={{ title: tr('gems.roamCalendar'), headerShown: true }} />
    <Text>{tr('gems.signSeeSavedOutings')}</Text>
  </View>;
}

function Saved({ viewer }: { viewer: string }) {
  const [items, setItems] = useState<Entry[]>([]);
  const [status, setStatus] = useState(tr('gems.checkingSavedOutings'));
  const pending = useRef<AbortController | null>(null);
  const { active, isCurrent } = useMediaSurfaceActivity(() => {
    pending.current?.abort();
    setItems([]);
    setStatus(tr('gems.checkingSavedOutings'));
  });
  const read = useCallback(async (remove?: string) => {
    pending.current?.abort();
    const ctl = new AbortController();
    pending.current = ctl;
    setItems([]);
    setStatus(tr('gems.checkingSavedOutings'));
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
        setStatus(next.length < data.items.length ? tr('gems.someSavedOutingsCouldNotReadRefresh')
          : next.length ? "" : tr('gems.noSavedOutings'));
      }
    } catch {
      if (!ctl.signal.aborted && isCurrent()) setStatus(tr('gems.couldNotVerifyCalendarRefreshTryAgain'));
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
    <Stack.Screen options={{ title: tr('gems.roamCalendar'), headerShown: true }} />
    <Text>{tr('gems.onlyCanSeeListSavingRemovingLink')}</Text>
    <Pressable accessibilityRole="button" onPress={() => void read()}><Text>{tr('gems.refreshCalendar')}</Text></Pressable>
    {!!status && <Text>{status}</Text>}
    {items.map(item => {
      const ended = item.status === "ended" || Date.parse(item.endsAt) <= Date.now();
      return <View key={item.id} style={{ gap: 6, paddingVertical: 12, borderTopWidth: 1, borderColor: "#879495" }}>
        <Text style={{ fontSize: 17, fontWeight: "600" }}>{item.meeting}</Text>
        <Text>{Number.isFinite(Date.parse(item.startsAt)) ? formatDateTime(item.startsAt) : tr('gems.startTimeNotAvailable')}</Text>
        {ended ? <Text>{tr('gems.ended')}</Text> : bookingStatus(item, () => void read())}
        {item.guestInParty && !ended && !closed.includes(item.membership ?? "")
          && <Text>{tr('gems.joiningSomeoneElseWhoMadeRequestSee')}</Text>}
        <Text>{item.acceptedCheckpoint != null ? item.party ? tr('gems.meetingRevisionAcceptedParty', { checkpoint: item.checkpoint ?? tr('gems.notAvailable'), acceptedCheckpoint: item.acceptedCheckpoint, count: item.party }) : tr('gems.meetingRevisionAccepted', { checkpoint: item.checkpoint ?? tr('gems.notAvailable'), acceptedCheckpoint: item.acceptedCheckpoint }) : item.party ? tr('gems.meetingRevisionPartyOf', { checkpoint: item.checkpoint ?? tr('gems.notAvailable'), count: item.party }) : tr('gems.meetingRevision', { checkpoint: item.checkpoint ?? tr('gems.notAvailable') })
}</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push(("/roam/outing/" + item.id) as never)}>
          <Text>{tr('gems.viewOuting')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => void read(item.id)}><Text>{tr('gems.removeFromCalendar')}</Text></Pressable>
      </View>;
    })}
    <InterruptedRoamActions />
  </ScrollView>;
}
