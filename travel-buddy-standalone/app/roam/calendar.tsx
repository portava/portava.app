import { meetingChanged } from "../../src/lib/meetingChanged";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { CalendarDays, Lock, RefreshCw, Users } from "lucide-react-native";
import { Stack, router } from "expo-router";
import { z } from "zod";
import { useSession } from "../../src/context/SessionContext";
import { HoldNotice } from "../../src/features/roam/HoldNotice.tsx";
import { InterruptedRoamActions } from "../../src/features/roam/InterruptedRoamActions.tsx";
import { useMediaSurfaceActivity } from "../../src/hooks/useMediaSurfaceActivity";
import { captureMessagingOwnerRequest } from "../../src/services/messagingOwnerRequest";
import { fetchOwnedApi } from "../../src/services/ownedApiRequest";
import { watchRoamRecovery } from "../../src/services/roamRecovery.ts";
import { OutingTicket, RoamButton, RoamHeadline, RoamNotice, RoamWaiting, readable, roam } from "../../src/features/roam/roamLook.tsx";
import { EmptyState } from "../../src/components/ui/EmptyState.tsx";
import { brand } from "../../src/theme/brand.ts";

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

/** A short state stands as a sign over the name; what has to be read or done stands in full, on the panel of a warning. */
const Sign = ({ children }: { children: string }) => <View style={s.sign}><Text style={s.signText}>{children}</Text></View>;
const Warn = ({ children }: { children: string }) => <RoamNotice><Text style={roam.strong}>{children}</Text></RoamNotice>;

function bookingStatus(item: Entry, reread: () => void) {
  const open = !closed.includes(item.membership ?? "");
  if (item.heldUntil && (open || item.membership === "expired"))
    return <HoldNotice boxed state={item.membership} heldUntil={item.heldUntil} onLapse={reread} />;
  // The server does not say why the group's approval no longer counts, or whether it can be given again. So this never
  // asks for it, and never says what happened.
  if (item.needsPartyReview && open)
    return <Warn>{item.membership === "checked_in" ? "Checked in · Something changed for your group. See your trip."
      : (item.needsReconfirm ? "Meeting changed · " : "") + "Not confirmed. Your group's approval is not complete or no longer counts. See your trip, or withdraw."}</Warn>;
  // The server tells a guest that the group has a booking, not how it stands.
  if (item.guestInParty && !item.membership && !item.needsReconfirm && !item.confirmed) return null;
  return item.needsReconfirm ? <Warn>Meeting changed · Reconfirm before going</Warn>
    : <Sign>{item.confirmed && open ? "Confirmed"
    : item.membership?.replaceAll("_", " ") ?? "Saved · No booking"}</Sign>;
}

export default function Calendar() {
  const { userId } = useSession();
  return userId ? <Saved key={userId} viewer={userId} /> : <View style={roam.page}>
    <Stack.Screen options={{ title: "Roam calendar", headerShown: true }} />
    <EmptyState icon={CalendarDays} title="Sign in to see saved outings." />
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
  return <ScrollView style={roam.page} contentContainerStyle={roam.body}>
    <Stack.Screen options={{ title: "Roam calendar", headerShown: true }} />
    <View style={roam.words}><RoamHeadline lead="Saved" accent="outings" /></View>
    <View style={[s.private, roam.words]}>
      <Lock size={20} strokeWidth={2.3} color={brand.ink} />
      <Text style={[roam.text, s.fill]}>Only you can see this list. Saving or removing a link leaves your booking unchanged.</Text>
    </View>
    {!!status && (status === "No saved outings." ? <EmptyState icon={CalendarDays} title={status} />
      : status === "Checking saved outings…" ? <RoamWaiting>{status}</RoamWaiting> : <Warn>{status}</Warn>)}
    {items.map(item => {
      const ended = item.status === "ended" || Date.parse(item.endsAt) <= Date.now(), changed = meetingChanged(item.checkpoint, item.acceptedCheckpoint);
      const quiet = ended && s.pastWords;
      return <OutingTicket key={item.id} paper={ended ? "past" : "ahead"} title={item.meeting} startsAt={item.startsAt} endsAt={readable(item.endsAt) ? item.endsAt : null}
        unknownStart="Start time not available" sign={ended ? "Ended" : bookingStatus(item, () => void read())}
        facts={item.party ? [{ icon: Users, strong: true, text: `Party of ${item.party}` }] : []}>
        {item.guestInParty && !ended && !closed.includes(item.membership ?? "")
          && <Text style={s.words}>Joining with someone else, who made the request. See your trip for the current status.</Text>}
        {!!changed && <Text style={[s.words, quiet]}>{changed}</Text>}
        <View style={roam.acts}>
          <RoamButton tone={ended ? "ink" : "paper"} wide={false} label="View outing" run={() => router.push(("/roam/outing/" + item.id) as never)} />
          <RoamButton tone={ended ? "paper" : "dim"} label="Remove from calendar" run={() => void read(item.id)} />
        </View>
      </OutingTicket>;
    })}
    <RoamButton icon={RefreshCw} label="Refresh calendar" run={() => void read()} />
    <InterruptedRoamActions />
  </ScrollView>;
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  sign: { borderRadius: 16, paddingHorizontal: 13, paddingVertical: 7, backgroundColor: brand.paper },
  signText: { fontSize: 15, lineHeight: 19, fontWeight: "800", letterSpacing: -0.3, color: brand.ink },
  words: { fontSize: 16, lineHeight: 22, fontWeight: "600", letterSpacing: -0.25, color: brand.paper },
  pastWords: { color: brand.ink },
  private: { flexDirection: "row", gap: 12, marginTop: 6 },
});
