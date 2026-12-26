import { useMediaSurfaceActivity } from "../../src/hooks/useMediaSurfaceActivity.ts";
import { InterruptedRoamActions } from "../../src/features/roam/InterruptedRoamActions.tsx";
import {
  VenueChoice,
  InviteCohost,
  CohostInvitations,
} from "../../src/features/roam/PublicHosting.tsx";
import React, { useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native"; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, Stack, useLocalSearchParams } from "expo-router";
import { uuid } from "expo-modules-core";
import { useSession } from "../../src/context/SessionContext";
import { useFeatureFlags } from "../../src/context/FeatureFlagsContext"; import { errorCopy } from "../../src/lib/errorCopy.ts";
import {
  Button,
  DeadlineButton,
  Input,
  Outing,
  Schedule,
} from "../../src/features/sharedMoments/RoamOutingsPanel";
import {
  ownedRoamSources,
  type PublicationSource,
  actOnOuting,
  myLivePlans,
  openLivePlans,
  openUpcomingPlans,
  publishLivePlan,
  type LivePlanCard,
  type RoamOuting,
  type SeatCommand,
  type DatedOuting,
} from "../../src/services/roamOutings";

import {
  AssistancePanel,
  HostAssistance,
} from "../../src/features/roam/AssistedOffers.tsx";
import { dayTime } from "../../src/lib/dateTime/dayTime.ts";
import { receiptMessage } from "../../src/features/roam/receiptWords.ts";
export default function LivePlans() {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  // People can withdraw from what they already joined while Live Plans are off.
  if (
    !userId ||
    !isEnabled("shared_moments_enabled") ||
    !isEnabled("roam_public_live_plans_enabled")
  )
    return (
      <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }}>
        <Stack.Screen options={{ title: "Live Plans", headerShown: true }} />
        <Text>Live Plans are unavailable.</Text>
        <InterruptedRoamActions />
      </ScrollView>
    );
  return (
    <Panel key={userId} assisted={isEnabled("roam_assisted_offers_enabled")} />
  );
}
function Panel({ assisted }: { assisted: boolean }) {
  const { source } = useLocalSearchParams<{ source?: string }>();
  const [sources, setSources] = useState<PublicationSource[]>([]),
    [publicMedia, setPublicMedia] = useState(false);
  const [prefer, setPrefer] = useState(false),
    [allow, setAllow] = useState(false);
  const [city, setCity] = useState(""),
    [qty, setQty] = useState("1"),
    [place, setPlace] = useState("");
  const [cards, setCards] = useState<LivePlanCard[] | null>(null),
    [rows, setRows] = useState<RoamOuting[]>([]);
  const [post, setPost] = useState(""),
    [venue, setVenue] = useState(""),
    [activity, setActivity] = useState(""),
    [zone, setZone] = useState("");
  const [publishing, setPublishing] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const pending = useRef(false),
    revision = useRef(0),
    intent = useRef({ fingerprint: "", key: "" });
  // Retire reviewed seats and host grants when this screen is covered.
  // Preserve the search and publication inputs. Never resubmit on resume.
  const { isCurrent, epoch } = useMediaSurfaceActivity(() => {
    revision.current++;
    setCards(null);
    setRows([]);
    setMessage("");
  });
  function key(facts: unknown) {
    const fingerprint = JSON.stringify(facts);
    if (intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: uuid.v4() };
    return intent.current.key;
  }
  function edit(set: (value: string) => void, value: string) {
    revision.current++;
    setCards(null);
    set(value);
  }
  async function run(work: () => Promise<void>) {
    if (pending.current || !isCurrent()) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch (err) {
      if (!isCurrent()) return;
      setRows([]);
      setCards(null);
      setMessage(
        errorCopy(err, "Refresh to check the outcome."),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const [inviteRevision, setInviteRevision] = useState(0);
  const refresh = async () => {
    if (!isCurrent()) return;
    const current = await myLivePlans();
    if (!isCurrent()) return;
    setRows(current.outings);
    setInviteRevision((n) => n + 1);
  };
  function submit(
    row: Pick<RoamOuting, "id" | "checkpoint">,
    command: SeatCommand,
  ) {
    void run(async () => {
      const receipt = await actOnOuting(row, command);
      setCards(null);
      await refresh();
      if (!isCurrent()) return;
      setMessage(receiptMessage[receipt.outcome] ?? "Your outings below show where it stands.");
    });
  }
  const invalidSelection = busy || !city.trim() || !Number.isSafeInteger(Number(qty)) || Number(qty) < 1;
  function showPlans(upcoming: boolean) {
    void run(async () => {
      const stamp = ++revision.current;
      setCards(null);
      const venueId = place.trim() || undefined;
      const panel = upcoming
        ? await openUpcomingPlans(city, Number(qty), venueId)
        : await openLivePlans(city, Number(qty), venueId, prefer);
      if (isCurrent() && stamp === revision.current) setCards(panel.cards);
    });
  }
  function publish(terms: DatedOuting) {
    void run(async () => {
      await publishLivePlan(
        key([post, venue, activity, zone, terms, allow, publicMedia]),
        post.trim(),
        venue.trim(),
        activity.trim(),
        zone.trim(),
        terms,
        allow,
        publicMedia,
      );
      setPublishing(false);
      await refresh();
      if (!isCurrent()) return;
      setMessage("Live Plan published.");
    });
  }
  return (
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Stack.Screen options={{ title: "Live Plans", headerShown: true }} />
      <InterruptedRoamActions />
      <CohostInvitations changed={refresh} revision={inviteRevision} />
      <Input
        label="City"
        value={city}
        set={(v) => {
          setPlace("");
          edit(setCity, v);
        }}
      />
      <Input
        label="Party size"
        number
        value={qty}
        set={(v) => edit(setQty, v)}
      />
      <VenueChoice key={city} city={city} select={(v) => edit(setPlace, v)} />
      <Button
        label={prefer ? "Availability sort on" : "Prefer available outings"}
        run={() => {
          revision.current++;
          setCards(null);
          setPrefer(!prefer);
        }}
      />
      <Button
        label="Show outings happening now"
        disabled={invalidSelection}
        run={() => showPlans(false)}
      />
      <Button
        label="Show upcoming outings"
        disabled={invalidSelection}
        run={() => showPlans(true)}
      />
      {cards?.length === 0 && (
        <Text>No outing fits this selection.</Text>
      )}
      {cards?.map((c) => (
        <View key={c.card}>
          <Text>
            {c.activity} · {c.place}
          </Text>
          <Text>
            {c.upcoming && c.startsAt ? `Starts ${dayTime(c.startsAt)}. ` : ""}
            {c.remaining} places available. Meet at {c.meeting} before{" "}
            {dayTime(c.meetUntil)}.
          </Text>
          <Button label="View outing details" run={() => router.push(("/roam/outing/" + c.id) as any)} />
          <Button
            label="Open outing recap"
            run={() => router.push(("/roam/recap/" + c.id) as any)}
          />
          <DeadlineButton
            label={c.waitlist ? `Join waitlist for ${c.party}` : `Request ${c.party} places`}
            closedLabel="Requests closed"
            until={Math.min(Date.parse(c.requestUntil), Date.parse(c.meetUntil))}
            busy={busy}
            run={() =>
              submit(c, { action: c.waitlist ? "waitlist" : "request", party: c.party, card: c.card })
            }
          />
        </View>
      ))}
      <Button
        label="Refresh my outings"
        disabled={busy}
        run={() => void run(refresh)}
      />
      {rows.map((row) => (
        <View key={row.id}>
          <Outing
            row={row}
            submit={submit}
            allowNewRequest={false}
            busy={busy}
          />
          {row.myRole === "host" && row.active && row.published && (
            <InviteCohost row={row} changed={refresh} />
          )}
          {assisted && row.myRole === "host" && row.active && (
            <HostAssistance key={row.checkpoint} row={row} />
          )}
        </View>
      ))}
      {assisted && <AssistancePanel key={epoch} />}
      <Button
        label={publishing ? "Close publishing" : "Publish a Live Plan"}
        disabled={busy}
        run={() =>
          void run(async () => {
            if (publishing) {
              setPublishing(false);
              return;
            }
            const data = await ownedRoamSources(
              typeof source === "string" ? source : undefined,
            );
            if (!isCurrent()) return;
            setSources(data.sources);
            const pick = data.sources.length === 1 ? data.sources[0] : null;
            setPost(pick?.id ?? "");
            setVenue(pick?.venue ?? "");
            setPublishing(true);
          })
        }
      />
      {publishing && (
        <>
          {!sources.length && (
            <Text>You have no public post yet that names a place.</Text>
          )}
          {sources.map((s) => (
            <Button
              key={s.id}
              label={`${post === s.id ? "Selected · " : ""}${s.title || "Public post"} · ${s.place}`}
              run={() => {
                setPost(s.id);
                setVenue(s.venue);
              }}
            />
          ))}
          <Button
            label={
              publicMedia
                ? "Public contributions allowed"
                : "Allow public contributions"
            }
            run={() => setPublicMedia(!publicMedia)}
          />
          <Input label="Activity" value={activity} set={setActivity} />
          <Input label="Venue time zone" value={zone} set={setZone} />
          <Button
            label={
              allow
                ? "Availability ranking allowed"
                : "Allow inventory in availability ranking"
            }
            run={() => setAllow(!allow)}
          />
          <Schedule
            key={post}
            draftScope={post ? "publish/" + post : undefined}
            publication={{ activity, zone, allow, publicMedia }}
            restorePublication={(d) => {
              setActivity(d.activity);
              setZone(d.zone);
              setAllow(d.allow);
              setPublicMedia(d.publicMedia);
            }}
            save={publish}
            members={[]}
            busy={busy || ![post, venue, activity, zone].every((v) => v.trim())}
          />
        </>
      )}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </FormScrollView>
  );
}
