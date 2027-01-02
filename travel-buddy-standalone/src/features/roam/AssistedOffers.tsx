import { offerApplication } from "./offerApplication.ts"; import { forgetFiling, readFiling, rememberFiling, type LastFiling } from "./lastFiling.ts"; import { useSession } from "../../context/SessionContext.tsx"; import { currentDiscoveryScope, viewerKeyForUser } from "../../services/discoveryViewerScope.ts";
import { usePrivateSurfaceKey } from "../../hooks/usePrivateSurfaceKey.ts";
import { useMediaSurfaceActivity } from "../../hooks/useMediaSurfaceActivity.ts";
import { VenueChoice } from "./PublicHosting.tsx"; import { errorCopy } from "../../lib/errorCopy.ts";
import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Clock, RefreshCw, SlidersHorizontal, Ticket } from "lucide-react-native";
import { OutingTicket, RoamNotice, RoamSwitch, places, roam } from "./roamLook.tsx"; import { releaseLabel, releaseResult } from "./assistedWords.ts"; import { datedOutingName } from "./outingNames.ts";
import { brand } from "../../theme/brand.ts";
import { uuid } from "expo-modules-core";
import { MinutesInput, WhenInput } from "../trips/shared/PlainInputs.tsx";
import {
  DeadlineButton,
  Button,
  Input,
} from "../sharedMoments/RoamOutingsPanel.tsx";
import {
  assistance,
  type RecoveryCard,
  type CapacityDenial,
  type AssistanceLane,
  type AssistanceGrant,
  type RoamOuting,
} from "../../services/roamOutings.ts";
import { dayTime } from "../../lib/dateTime/dayTime.ts";

function useAction() {
  const lock = useRef(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const { isCurrent } = useMediaSurfaceActivity(() => setMessage(""));
  async function run(work: () => Promise<string | void>, pending = "", lost = "We could not confirm this. Open the offers again to see how they stand.") {
    if (lock.current || !isCurrent()) return;
    lock.current = true;
    setBusy(true);
    setMessage(pending);
    try {
      const answer = await work();
      if (isCurrent()) setMessage(answer || "");
    } catch (err) {
      if (isCurrent()) setMessage(
        errorCopy(err, lost),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { run, busy, message };
}
const UNREAD = "The offers could not be loaded. Please try again."; const label = (lane: AssistanceLane) =>
  lane === "early" ? "early backup" : "last-call offers";
export function AssistancePanel() {
  const scope = usePrivateSurfaceKey();
  return <ViewerOffers key={scope} />;
}
function ViewerOffers() {
  const { run, busy, message } = useAction();
  const { filed, file, over } = useLastFiling();
  const [prefs, setPrefs] = useState<Record<AssistanceLane, boolean> | null>(
      null,
    ),
    [denials, setDenials] = useState<CapacityDenial[]>([]),
    [venue, setVenue] = useState(""),
    [activity, setActivity] = useState(""),
    [cards, setCards] = useState<RecoveryCard[]>([]);
  const generation = useRef(0);
  async function refresh() {
    setCards([]);
    setDenials([]);
    setPrefs(null);
    const [consent, history] = await Promise.all([
      assistance<Record<AssistanceLane, boolean>>({ action: "preferences" }),
      assistance<{ denials: CapacityDenial[] }>({ action: "denials" }),
    ]);
    setPrefs(consent);
    setDenials(history.denials);
  }
  return (
    <View style={{ gap: 12 }}>
      <Button
        icon={Ticket}
        label="Review backup and last-call offers"
        disabled={busy}
        run={() => void run(refresh, "", UNREAD)}
      />
      {prefs && (
        <>
          {(["early", "last"] as const).map((lane) => (
            <RoamSwitch
              key={lane}
              on={prefs[lane]}
              label={`Opt in to ${label(lane)}`}
              disabled={busy}
              run={() =>
                void run(async () => {
                  await assistance({
                    action: "consent",
                    lane,
                    enabled: !prefs[lane],
                  });
                  await refresh();
                })
              }
            />
          ))}
          {!denials.length && (
            <Text style={[roam.text, roam.words]}>No past outing had too few places for your party.</Text>
          )}
          {denials.length > 0 && (
            <VenueChoice
              select={(v) => {
                generation.current++;
                setVenue(v);
                setCards([]);
              }}
            />
          )}
          {denials.length > 0 && (
            <Input
              label="Preferred activity (optional)"
              value={activity}
              set={(v) => {
                generation.current++;
                setActivity(v);
                setCards([]);
              }}
            />
          )}
          {denials.map((d) => (
            <View key={d.denial} style={roam.panel}>
              <Text style={roam.title}>
                {d.meeting} · too few places for {d.party}
              </Text>
              {(["early", "last"] as const)
                .filter((l) => prefs[l])
                .map((lane) => (
                  <Button
                    key={lane}
                    tone="paper"
                    label={`Check ${label(lane)} for ${d.party}`} spoken={d.meeting}
                    disabled={busy}
                    run={() =>
                      void run(async () => {
                        const stamp = generation.current;
                        setCards([]);
                        const result = await assistance<{
                          cards: RecoveryCard[];
                        }>({
                          action: "open",
                          lane,
                          source: d.source,
                          denial: d.denial,
                          venue: venue.trim() || d.venue,
                          activity: activity.trim() || undefined,
                        });
                        if (stamp !== generation.current) return;
                        setCards(result.cards);
                        if (!result.cards.length)
                          return "There is no offer for your party at this venue right now.";
                      })
                    }
                  />
                ))}
            </View>
          ))}
        </>
      )}
      {cards.map((c) => (
        <OutingTicket
          key={c.token}
          paper="ahead"
          over="Meet at"
          title={c.meeting}
          facts={[{ icon: Clock, strong: true, text: `Party of ${c.party}, offer ends ${dayTime(c.expires)}` }]}
        >
          <DeadlineButton
            tone="main"
            closedStyle={{ color: brand.paper }}
            label={`Apply for ${places(c.party)}`} spoken={`${c.meeting}, offer ends ${dayTime(c.expires)}`}
            closedLabel="Offer expired"
            until={Date.parse(c.expires)}
            busy={busy}
            run={() =>
              void run(async () => {
                setCards([]);
                file({ token: c.token, party: c.party });
                return offerApplication("file", c.token, c.party);
              }, "Sending your application…")
            }
          />
        </OutingTicket>
      ))}
      {filed && <Button
        icon={RefreshCw}
        label="Check application status"
        disabled={busy}
        run={() => void run(() => offerApplication("status", filed.token, filed.party, () => over(filed)), "Checking application status…")}
      />}
      {!!message && <RoamNotice><Text style={roam.strong} accessibilityLiveRegion="polite">{message}</Text></RoamNotice>}
    </View>
  );
}
const emptyWindow = {
  opens: "",
  closes: "",
  releaseAt: "",
  releaseUntil: "",
  cutoff: "",
  publicClose: "",
  marginUntil: "",
  pendingSeconds: "",
  delaySeconds: "",
  entrySeconds: "",
  offerSeconds: "",
};
const fields = {
  opens: "Applications open",
  closes: "Applications close",
  releaseAt: "You can approve applications from",
  releaseUntil: "You can approve applications until",
  cutoff: "Check-in ends",
  publicClose: "Last moment for public requests",
  marginUntil: "Keep the walk-up place free until",
  pendingSeconds: "Minutes an application may wait",
  delaySeconds: "Minutes to wait before an application can be approved",
  entrySeconds: "Minutes a guest needs to arrive",
  offerSeconds: "Minutes an offer stays open",
};
export function HostAssistance({ row }: { row: RoamOuting }) {
  const { run, busy, message } = useAction(),
    [grants, setGrants] = useState<AssistanceGrant[] | null>(null),
    [lane, setLane] = useState<AssistanceLane | null>(null),
    [form, setForm] = useState(emptyWindow);
  const [batch, setBatch] = useState<{
      grant: string;
      tickets: { token: string; party: number; state: string }[];
    } | null>(null),
    [accepted, setAccepted] = useState<string[]>([]);
  const intent = useRef({ fingerprint: "", id: "" });
  const scope = { outing: row.id, checkpoint: row.checkpoint }, name = datedOutingName(row); // a host can have several on one page
  async function refresh() {
    setBatch(null);
    setAccepted([]);
    setGrants(null);
    setGrants(
      (
        await assistance<{ grants: AssistanceGrant[] }>({
          action: "grants",
          ...scope,
        })
      ).grants,
    );
  }
  async function save() {
    const body = {
      ...form,
      ...scope,
      lane,
      action: "grant",
      pendingSeconds: Number(form.pendingSeconds),
      delaySeconds: Number(form.delaySeconds),
      entrySeconds: Number(form.entrySeconds),
      offerSeconds: Number(form.offerSeconds),
    };
    const fingerprint = JSON.stringify(body);
    if (intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, id: uuid.v4() };
    await assistance({ ...body, id: intent.current.id });
    setLane(null);
    await refresh();
    return "The times are saved.";
  }
  return (
    <View style={{ gap: 12 }}>
      <Button
        icon={SlidersHorizontal}
        label="Manage backup and last-call offers" spoken={name}
        disabled={busy}
        run={() => void run(refresh, "", UNREAD)}
      />
      {grants && (
        <>
          {(["early", "last"] as const)
            .filter((l) => !grants.some((g) => g.lane === l))
            .map((l) => (
              <Button
                key={l}
                label={`Set the times for ${label(l)}`} spoken={name}
                disabled={busy}
                run={() => {
                  setLane(l);
                  setForm(emptyWindow);
                }}
              />
            ))}
          {lane && (
            <>
              {(Object.keys(form) as (keyof typeof emptyWindow)[]).map((k) => (
                k.endsWith("Seconds") ? <MinutesInput
                  key={k}
                  label={fields[k]}
                  value={form[k]}
                  set={(v) => setForm((old) => ({ ...old, [k]: v }))}
                /> : <WhenInput
                  key={k}
                  label={fields[k]}
                  value={form[k]}
                  set={(v) => setForm((old) => ({ ...old, [k]: v }))}
                  testID={`window-${k}`}
                />
              ))}
              <Button
                tone="ink"
                label="Save these times" spoken={name}
                disabled={busy || Object.values(form).some((v) => !v.trim())}
                run={() => void run(save)}
              />
            </>
          )}
          {grants.map((g) => (
            <View key={g.id} style={roam.panel}>
              <Text style={roam.strong}>
                {g.lane === "early" ? "Early backup" : "Last-call offers"}:{" "}
                {g.released ? "you have answered the parties that applied" : `you can approve applications from ${dayTime(g.releaseAt)}`}.{" "}
                Check-in ends {dayTime(g.cutoff)}.
              </Text>
              <Button
                tone="paper"
                label={`Stop ${label(g.lane)}`} spoken={name}
                disabled={busy}
                run={() =>
                  void run(async () => {
                    await assistance({
                      action: "revoke_grant",
                      grant: g.id,
                      ...scope,
                    });
                    await refresh();
                  })
                }
              />
              {g.lane === "early" && !g.released && (
                <Button
                  tone="paper"
                  label="See the parties that applied" spoken={name}
                  disabled={busy}
                  run={() =>
                    void run(async () => {
                      const q = await assistance<{
                        tickets: {
                          token: string;
                          party: number;
                          state: string;
                        }[];
                      }>({ action: "queue", grant: g.id, ...scope });
                      setBatch({
                        grant: g.id,
                        tickets: q.tickets.filter((t) => t.state === "filed"),
                      });
                      setAccepted([]);
                    })
                  }
                />
              )}
            </View>
          ))}
        </>
      )}
      {batch && (
        <>
          <Text style={roam.strong}>
            {batch.tickets.length ? "Choose every party you want to approve. All others are declined with the same press." : "No party is waiting for an answer."}
          </Text>
          {batch.tickets.map((q, i) => (
            <Button
              key={q.token}
              tone={accepted.includes(q.token) ? "ink" : "soft"}
              wide
              disabled={busy}
              label={`${accepted.includes(q.token) ? "Remove" : "Select"} party ${i + 1} · ${q.party} ${q.party === 1 ? "guest" : "guests"}`} spoken={name}
              run={() =>
                setAccepted((a) =>
                  a.includes(q.token)
                    ? a.filter((t) => t !== q.token)
                    : [...a, q.token],
                )
              }
            />
          ))}
          {batch.tickets.length > 0 && <Button
            tone="main"
            label={releaseLabel(accepted.length, batch.tickets.length)} spoken={name}
            disabled={busy}
            run={() =>
              void run(async () => {
                const r = await assistance<{ release: { outcome: string }[] }>({
                  action: "release",
                  grant: batch.grant,
                  ...scope,
                  accepted,
                  reviewed: batch.tickets.map((q) => q.token),
                });
                await refresh();
                return releaseResult(r.release.map((x) => x.outcome));
              })
            }
          />}
        </>
      )}
      {!!message && <RoamNotice><Text style={roam.strong} accessibilityLiveRegion="polite">{message}</Text></RoamNotice>}
    </View>
  );
}

/** The last filing of the signed-in account, kept on this device. */
function useLastFiling() {
  "use no memo"; const { userId } = useSession();
  const viewer = currentDiscoveryScope().viewer;
  // The session can change a moment before the account id on screen does.
  const owner = userId && (viewer === undefined || viewer === viewerKeyForUser(userId)) ? userId : null;
  const [last, setLast] = useState<{ owner: string; filing: LastFiling } | null>(null);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    void readFiling(owner).then((filing) => {
      if (live && filing) setLast((now) => (now?.owner === owner ? now : { owner, filing }));
    });
    return () => { live = false; };
  }, [owner]);
  return {
    filed: owner && last?.owner === owner ? last.filing : null,
    file(filing: LastFiling) {
      if (!owner) return;
      setLast({ owner, filing });
      // Started before the request leaves, so a lost reply still leaves a receipt.
      void rememberFiling(owner, filing);
    },
    /** The answer stays on screen; the next visit starts without it. */
    over(filing: LastFiling) { if (owner) void forgetFiling(owner, filing.token); },
  };
}
