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
} from "../../src/features/roam/AssistedOffers.tsx"; import { formatDateTime, isolate, plainNumber, tr } from '../../src/i18n/index.ts'; import { roamWord } from '../../src/features/roam/roamWords.ts';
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
        <Stack.Screen options={{ title: tr('gems.livePlans'), headerShown: true }} />
        <Text>{tr('gems.livePlansAreUnavailable')}</Text>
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
        errorCopy(err, tr('gems.refreshCheckOutcome')),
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
      setMessage(
        receipt.party
          ? tr('gems.bookingResultFor', { outcome: roamWord(receipt.outcome), count: receipt.party })
          : tr('gems.outingResult', { outcome: roamWord(receipt.outcome) }),
      );
    });
  }
  const travelers = Number(plainNumber(qty, 0)), invalidSelection = busy || !city.trim() || !Number.isSafeInteger(travelers) || travelers < 1;
  function showPlans(upcoming: boolean) {
    void run(async () => {
      const stamp = ++revision.current;
      setCards(null);
      const venueId = place.trim() || undefined;
      const panel = upcoming
        ? await openUpcomingPlans(city, travelers, venueId)
        : await openLivePlans(city, travelers, venueId, prefer);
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
      setMessage(tr('gems.livePlanPublished'));
    });
  }
  return (
    <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 20, gap: 12 }}>
      <Stack.Screen options={{ title: tr('gems.livePlans'), headerShown: true }} />
      <InterruptedRoamActions />
      <CohostInvitations changed={refresh} revision={inviteRevision} />
      <Input
        label={tr('gems.city2')}
        value={city}
        set={(v) => {
          setPlace("");
          edit(setCity, v);
        }}
      />
      <Input
        label={tr('gems.partySize')}
        number
        value={qty}
        set={(v) => edit(setQty, v)}
      />
      <VenueChoice key={city} city={city} select={(v) => edit(setPlace, v)} />
      <Button
        label={prefer ? tr('gems.availabilitySortOn') : tr('gems.preferAvailableOutings')}
        run={() => {
          revision.current++;
          setCards(null);
          setPrefer(!prefer);
        }}
      />
      <Button
        label={tr('gems.showOutingsHappeningNow')}
        disabled={invalidSelection}
        run={() => showPlans(false)}
      />
      <Button
        label={tr('gems.showUpcomingOutings')}
        disabled={invalidSelection}
        run={() => showPlans(true)}
      />
      {cards?.length === 0 && (
        <Text>{tr('gems.noOutingFitsSelection')}</Text>
      )}
      {cards?.map((c) => (
        <View key={c.card}>
          <Text>
            {isolate(String(c.activity))} · {isolate(c.place)}
          </Text>
          <Text>
            {c.upcoming && c.startsAt ? tr('gems.startsPlacesAvailableMeetBefore', { start: formatDateTime(c.startsAt), count: c.remaining, meeting: c.meeting, until: formatDateTime(c.meetUntil) }) : tr('gems.placesAvailableMeetBefore', { count: c.remaining, meeting: c.meeting, until: formatDateTime(c.meetUntil) })

}
          </Text>
          <Button label={tr('gems.viewOutingDetails')} run={() => router.push(("/roam/outing/" + c.id) as any)} />
          <Button
            label={tr('gems.openOutingRecap')}
            run={() => router.push(("/roam/recap/" + c.id) as any)}
          />
          <DeadlineButton
            label={tr(c.waitlist ? 'gems.joinWaitlistFor' : 'gems.requestPlaces2', { count: c.party })}
            closedLabel={tr('gems.requestsClosed')}
            until={Math.min(Date.parse(c.requestUntil), Date.parse(c.meetUntil))}
            busy={busy}
            run={() =>
              submit(c, { action: c.waitlist ? "waitlist" : "request", party: c.party, card: c.card })
            }
          />
        </View>
      ))}
      <Button
        label={tr('gems.refreshMyOutings')}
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
        label={publishing ? tr('gems.closePublishing') : tr('gems.publishALivePlan')}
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
            <Text>{tr('gems.noEligiblePublicPostsCanonicalVenue')}</Text>
          )}
          {sources.map((s) => (
            <Button
              key={s.id}
              label={`${post === s.id ? `${tr('common.selected')} · ` : ""}${isolate(s.title || tr('gems.publicPost'))} · ${isolate(s.place)}`}
              run={() => {
                setPost(s.id);
                setVenue(s.venue);
              }}
            />
          ))}
          <Button
            label={
              publicMedia
                ? tr('gems.publicContributionsAllowed')
                : tr('gems.allowPublicContributions')
            }
            run={() => setPublicMedia(!publicMedia)}
          />
          <Input label={tr('gems.activity')} value={activity} set={setActivity} />
          <Input label={tr('gems.venueTimeZone')} value={zone} set={setZone} />
          <Button
            label={
              allow
                ? tr('gems.availabilityRankingAllowed')
                : tr('gems.allowInventoryAvailabilityRanking')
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
