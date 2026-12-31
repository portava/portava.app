import { useMediaSurfaceActivity } from "../../src/hooks/useMediaSurfaceActivity.ts";
import { InterruptedRoamActions } from "../../src/features/roam/InterruptedRoamActions.tsx"; import { AroundSearch, OpenRequestsAt, useOpenRequests } from "../../src/features/roam/OpenRequestPlaces.tsx"; import { stillOpening } from "../../src/features/roam/openRequestPlace.ts";
import {
  VenueChoice,
  InviteCohost,
  CohostInvitations,
} from "../../src/features/roam/PublicHosting.tsx";
import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native"; import { CalendarClock, Clock, Megaphone, Radio, RefreshCw, Ticket, Users, X } from "lucide-react-native"; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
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
  publishLivePlan, RoamRefusal,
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
import { OutingTicket, RoamAnswer, RoamHero, RoamSwitch, hourBeside, places, readable, roam } from "../../src/features/roam/roamLook.tsx";
import { EmptyState } from "../../src/components/ui/EmptyState.tsx";
import { brand, corner } from "../../src/theme/brand.ts";
import { cityPhotoUri } from "../../src/lib/visuals/cityPhotos.ts";
import { receiptMessage } from "../../src/features/roam/receiptWords.ts"; import { outingName } from "../../src/features/roam/outingNames.ts";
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
      <ScrollView style={roam.page} contentContainerStyle={roam.body}>
        <Stack.Screen options={{ title: "Live Plans", headerShown: true }} />
        <EmptyState icon={Radio} title="Live Plans are unavailable." />
        <InterruptedRoamActions />
      </ScrollView>
    );
  return (
    <Panel key={userId} viewer={userId} assisted={isEnabled("roam_assisted_offers_enabled")} />
  );
}
function Panel({ viewer, assisted }: { viewer: string; assisted: boolean }) {
  const { source } = useLocalSearchParams<{ source?: string }>();
  const [sources, setSources] = useState<PublicationSource[]>([]),
    [publicMedia, setPublicMedia] = useState(false);
  const [prefer, setPrefer] = useState(false),
    [allow, setAllow] = useState(false);
  const [city, setCity] = useState(""),
    [qty, setQty] = useState("1"),
    [place, setPlace] = useState("");
  const [cards, setCards] = useState<LivePlanCard[] | null>(null),
    [rows, setRows] = useState<RoamOuting[] | null>(null);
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
    setRows(null);
    setMessage("");
  });
  // A request that is still open from before goes above the search, but only until somebody begins with the page.
  const begun = useRef(false),
    [openedAt] = useState(Date.now);
  const begin = () => {
    begun.current = true;
    return false;
  };
  const open = useOpenRequests(
    viewer,
    useCallback(() => stillOpening(begun.current, Date.now() - openedAt), [openedAt]),
  );
  const answered = () => setMessage("");
  function key(facts: unknown) {
    const fingerprint = JSON.stringify(facts);
    if (intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: uuid.v4() };
    return intent.current.key;
  }
  function edit(set: (value: string) => void, value: string) {
    begin();
    revision.current++;
    setCards(null);
    set(value);
  }
  /** `lost` is said when nothing readable came back. Whether it went through is only asked about what changes something. */
  async function run(work: () => Promise<void>, lost = "We could not confirm this. Refresh your outings to see how it stands.") {
    if (pending.current || !isCurrent()) return;
    begin();
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch (err) {
      if (!isCurrent()) return;
      const no = err instanceof RoamRefusal && err.status !== 401 && !!rows; if (!no) setRows(null);
      setCards(null);
      setMessage(
        errorCopy(err, lost),
      ); if (no) await reread(); // a clear no changed nothing: the person keeps the outings, as they stand now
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
  // After a change that has its answer. That the list then cannot be read does not make the answer unknown.
  const reread = () => refresh().catch(() => setRows(null));
  function submit(
    row: Pick<RoamOuting, "id" | "checkpoint">,
    command: SeatCommand,
  ) {
    void run(async () => {
      const receipt = await actOnOuting(row, command);
      setCards(null);
      await reread();
      if (!isCurrent()) return;
      setMessage(receiptMessage[receipt.outcome] ?? "Your outings show where it stands.");
    });
  }
  const invalidSelection = !city.trim() || !Number.isSafeInteger(Number(qty)) || Number(qty) < 1;
  function showPlans(upcoming: boolean) {
    void run(async () => {
      const stamp = ++revision.current;
      setCards(null);
      const venueId = place.trim() || undefined;
      const panel = upcoming
        ? await openUpcomingPlans(city, Number(qty), venueId)
        : await openLivePlans(city, Number(qty), venueId, prefer);
      if (isCurrent() && stamp === revision.current) setCards(panel.cards);
    }, "The outings could not be loaded. Please try again.");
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
      await reread();
      if (!isCurrent()) return;
      setMessage("Live Plan published.");
    });
  }
  // The picture changes when a city with one of its own is written, not with every letter on the way there.
  const pictured = cityPhotoUri(city) ? city : null;
  return (
    <View style={roam.page} onStartShouldSetResponderCapture={begin} onFocus={begin}>
      <Stack.Screen options={{ title: "Live Plans", headerShown: true }} />
      <FormScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        scrollEventThrottle={100}
        onScroll={(event) => { if (event.nativeEvent.contentOffset.y > 8) begin(); }}
      >
        <RoamHero city={pictured} scene={pictured ? undefined : "crowd"} lead="Find an" accent="outing" share={0.42} overlap />
        <View style={[roam.body, s.over]}>
          <AroundSearch open={open} onAnswer={answered}>
          <View style={s.finder}>
            <Input
              label="City"
              large
              placeholder="Where to?"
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
            <RoamSwitch
              label="Prefer available outings"
              help="Moves up outings happening now with a better chance of a place. Works only if every host in the results allows it."
              on={prefer}
              run={() => {
                begin();
                revision.current++;
                setCards(null);
                setPrefer(!prefer);
              }}
            />
            <Button
              tone="main"
              icon={Radio}
              label="Show outings happening now"
              disabled={busy}
              missing={invalidSelection}
              run={() => showPlans(false)}
            />
            <Button
              tone="ink"
              icon={CalendarClock}
              label="Show upcoming outings"
              disabled={busy}
              missing={invalidSelection}
              run={() => showPlans(true)}
            />
            {busy && <ActivityIndicator color={brand.ink} />}
          </View>
          <>
          {cards?.length === 0 && (
            <EmptyState icon={Ticket} title="No outing fits your search." />
          )}
          {cards?.map((c) => (
            <OutingTicket
              key={c.card}
              paper={c.upcoming ? "ahead" : "now"}
              sign={c.upcoming ? undefined : "Happening now"}
              title={String(c.activity)}
              place={c.place}
              startsAt={c.upcoming ? c.startsAt : undefined}
              facts={[
                { icon: Users, strong: true, text: `${places(c.remaining)} available` },
                { icon: Clock, strong: true, text: `Meet at ${c.meeting} before ${c.upcoming && readable(c.startsAt) && readable(c.meetUntil) ? hourBeside(c.meetUntil, c.startsAt) : dayTime(c.meetUntil)}` },
              ]}
            >
              <DeadlineButton
                tone={c.upcoming ? "main" : "ink"}
                label={c.waitlist ? `Join waitlist for ${c.party}` : `Request ${places(c.party)}`} spoken={outingName(c, cards)}
                closedLabel="Requests closed"
                closedStyle={c.upcoming && s.onInk}
                until={Math.min(Date.parse(c.requestUntil), Date.parse(c.meetUntil))}
                busy={busy}
                run={() =>
                  submit(c, { action: c.waitlist ? "waitlist" : "request", party: c.party, card: c.card })
                }
              />
              <View style={roam.acts}>
                <Button tone={c.upcoming ? "dim" : "paper"} label="View outing details" spoken={outingName(c, cards)} run={() => router.push(("/roam/outing/" + c.id) as any)} />
                {/* Nothing can be added to a recap before the server says that the outing has begun. */}
                {!c.upcoming && (
                  <Button tone="paper" label="Open outing recap" spoken={outingName(c, cards)} run={() => router.push(("/roam/recap/" + c.id) as any)} />
                )}
              </View>
            </OutingTicket>
          ))}
          </></AroundSearch>
          <Text accessibilityRole="header" style={roam.chapter}>Your outings</Text>
          <CohostInvitations changed={refresh} revision={inviteRevision} />
          {!rows?.length && (
            <Text style={[roam.quiet, roam.words]}>{rows ? "None right now. Live Plans you join or host appear here." : "Refresh to see the Live Plans you joined or host."}</Text>
          )}
          {rows?.map((row) => (
            <View key={row.id} style={s.mine}>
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
          <Button
            icon={RefreshCw}
            label="Refresh my outings"
            disabled={busy}
            run={() => void run(refresh, "Your outings could not be loaded. Please try again.")}
          />
          {assisted && <AssistancePanel key={epoch} />}

          <Text accessibilityRole="header" style={roam.chapter}>Host one yourself</Text>
          <Button
            tone={publishing ? "soft" : "ink"}
            wide
            icon={publishing ? X : Megaphone}
            label={publishing ? "Close the form" : "Publish a Live Plan"}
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
              }, "Your posts could not be loaded. Please try again.")
            }
          />
          {publishing && (
            <View style={roam.fields}>
              {!sources.length && (
                <Text style={roam.strong}>A Live Plan starts from a public post that names a place. You have none yet.</Text>
              )}
              {sources.map((s) => (
                <Button
                  key={s.id}
                  tone={post === s.id ? "ink" : "soft"}
                  wide
                  label={`${post === s.id ? "Selected · " : ""}${s.title || "Public post"} · ${s.place}`}
                  run={() => {
                    setPost(s.id);
                    setVenue(s.venue);
                  }}
                />
              ))}
              <RoamSwitch
                label="Allow public contributions"
                help="People who take part can then add photos and videos for everyone to see."
                on={publicMedia}
                run={() => setPublicMedia(!publicMedia)}
              />
              <Input label="Activity" value={activity} set={setActivity} />
              <Input label="Time zone of the place" placeholder="For example Europe/Lisbon" value={zone} set={setZone} />
              <RoamSwitch
                label="Allow sorting by free places"
                help="Travelers who prefer available outings may then see yours lower down, or not at all, while others are already asking for its free places."
                on={allow}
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
            </View>
          )}
          <OpenRequestsAt open={open} place="publish" onAnswer={answered} />
        </View>
      </FormScrollView>
      {/* Below the list and not in it: the press it answers can be anywhere on the page. */}
      {!!message && <RoamAnswer>{message}</RoamAnswer>}
    </View>
  );
}

const s = StyleSheet.create({
  /** The form lies over the foot of the photograph. */
  over: { marginTop: -46, paddingTop: 0 },
  finder: { backgroundColor: brand.paper, borderRadius: corner.card, padding: 18, paddingBottom: 8, gap: 14 },
  mine: { gap: 10 },
  onInk: { color: brand.paper },
});
