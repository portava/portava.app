import { offerApplication } from "./offerApplication.ts"; import { forgetFiling, readFiling, rememberFiling, type LastFiling } from "./lastFiling.ts"; import { useSession } from "../../context/SessionContext.tsx"; import { currentDiscoveryScope, viewerKeyForUser } from "../../services/discoveryViewerScope.ts";
import { usePrivateSurfaceKey } from "../../hooks/usePrivateSurfaceKey.ts";
import { useMediaSurfaceActivity } from "../../hooks/useMediaSurfaceActivity.ts";
import { VenueChoice } from "./PublicHosting.tsx"; import { errorCopy } from "../../lib/errorCopy.ts";
import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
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
  async function run(work: () => Promise<string | void>, pending = "") {
    if (lock.current || !isCurrent()) return;
    lock.current = true;
    setBusy(true);
    setMessage(pending);
    try {
      const answer = await work();
      if (isCurrent()) setMessage(answer || "");
    } catch (err) {
      if (isCurrent()) setMessage(
        errorCopy(err, "Refresh to check this offer."),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { run, busy, message };
}
const label = (lane: AssistanceLane) =>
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
    <View>
      <Button
        label="Review backup and last-call offers"
        disabled={busy}
        run={() => void run(refresh)}
      />
      {prefs && (
        <>
          {(["early", "last"] as const).map((lane) => (
            <Button
              key={lane}
              label={`${prefs[lane] ? "Turn off" : "Opt in to"} ${label(lane)}`}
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
            <Text>No ended outing has a capacity denial for your party.</Text>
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
            <View key={d.denial}>
              <Text>
                {d.meeting} · capacity denial for {d.party}
              </Text>
              {(["early", "last"] as const)
                .filter((l) => prefs[l])
                .map((lane) => (
                  <Button
                    key={lane}
                    label={`Check ${label(lane)} for ${d.party}`}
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
                          return "No eligible offer for this party and venue.";
                      })
                    }
                  />
                ))}
            </View>
          ))}
        </>
      )}
      {cards.map((c) => (
        <View key={c.token}>
          <Text>
            {c.meeting} · party of {c.party} · revision {c.checkpoint} · expires{" "}
            {dayTime(c.expires)}
          </Text>
          <DeadlineButton
            label={`Apply for ${c.party} places`}
            closedLabel="Offer expired"
            until={Date.parse(c.expires)}
            busy={busy}
            run={() =>
              void run(async () => {
                setCards([]);
                file({ token: c.token, party: c.party });
                return offerApplication("file", c.token, c.party);
              }, "Submitting application…")
            }
          />
        </View>
      ))}
      {filed && <Button
        label="Check application status"
        disabled={busy}
        run={() => void run(() => offerApplication("status", filed.token, filed.party, () => over(filed)), "Checking application status…")}
      />}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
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
  releaseAt: "Earliest host release",
  releaseUntil: "Host release window closes",
  cutoff: "Check-in cutoff",
  publicClose: "Final public request cutoff",
  marginUntil: "Protect the walk-up seat until",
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
  const scope = { outing: row.id, checkpoint: row.checkpoint };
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
    return "Host window saved.";
  }
  return (
    <View>
      <Button
        label="Manage assisted admission windows"
        disabled={busy}
        run={() => void run(refresh)}
      />
      {grants && (
        <>
          {(["early", "last"] as const)
            .filter((l) => !grants.some((g) => g.lane === l))
            .map((l) => (
              <Button
                key={l}
                label={`Set ${label(l)} window`}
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
                label="Confirm host window"
                disabled={busy || Object.values(form).some((v) => !v.trim())}
                run={() => void run(save)}
              />
            </>
          )}
          {grants.map((g) => (
            <View key={g.id}>
              <Text>
                {label(g.lane)} · host release{" "}
                {dayTime(g.releaseAt)} · cutoff{" "}
                {dayTime(g.cutoff)}
              </Text>
              <Button
                label={`Revoke ${label(g.lane)} window`}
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
                  label="Review filed backup parties"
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
          <Text>
            Select every party to approve. The release declines unselected
            filings.
          </Text>
          {batch.tickets.map((q) => (
            <Button
              key={q.token}
              disabled={busy}
              label={`${accepted.includes(q.token) ? "Remove" : "Select"} party of ${q.party} · ${q.token.slice(0, 8)}`}
              run={() =>
                setAccepted((a) =>
                  a.includes(q.token)
                    ? a.filter((t) => t !== q.token)
                    : [...a, q.token],
                )
              }
            />
          ))}
          <Button
            label={`Confirm release with ${accepted.length} selected`}
            disabled={busy || batch.tickets.length === 0}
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
                return r.release.map((x) => x.outcome).join(", ");
              })
            }
          />
        </>
      )}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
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
