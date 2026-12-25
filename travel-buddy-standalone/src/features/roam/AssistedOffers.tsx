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
import { dayTime } from "../../lib/dateTime/dayTime.ts"; import { tr } from '../../i18n/index.ts'; import { commaList } from '../../lib/commaList.ts'; import { roamWord } from './roamWords.ts';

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
        errorCopy(err, tr('gems.refreshCheckOffer')),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { run, busy, message };
}
const label = (lane: AssistanceLane) =>
  lane === "early" ? tr('gems.earlyBackup') : tr('gems.lastCallOffers');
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
        label={tr('gems.reviewBackupLastCallOffers')}
        disabled={busy}
        run={() => void run(refresh)}
      />
      {prefs && (
        <>
          {(["early", "last"] as const).map((lane) => (
            <Button
              key={lane}
              label={tr(prefs[lane] ? 'gems.optOutOf' : 'gems.optInTo', { label: label(lane) })}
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
            <Text>{tr('gems.noEndedOutingHasCapacityDenialParty')}</Text>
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
              label={tr('gems.preferredActivityOptional')}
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
                {tr('gems.capacityDenialFor', { meeting: d.meeting, count: d.party })}
              </Text>
              {(["early", "last"] as const)
                .filter((l) => prefs[l])
                .map((lane) => (
                  <Button
                    key={lane}
                    label={tr('gems.checkFor', { label: label(lane), count: d.party })}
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
                          return tr('gems.noEligibleOfferPartyVenue');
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
            {tr('gems.partyOfOfferEnds', { meeting: c.meeting, count: c.party, dateTime: dayTime(c.expires) })
}
          </Text>
          <DeadlineButton
            label={tr('gems.applyForPlaces', { count: c.party })}
            closedLabel={tr('gems.offerExpired')}
            until={Date.parse(c.expires)}
            busy={busy}
            run={() =>
              void run(async () => {
                setCards([]);
                file({ token: c.token, party: c.party });
                return offerApplication("file", c.token, c.party);
              }, tr('gems.submittingApplication'))
            }
          />
        </View>
      ))}
      {filed && <Button
        label={tr('gems.checkApplicationStatus')}
        disabled={busy}
        run={() => void run(() => offerApplication("status", filed.token, filed.party, () => over(filed)), tr('gems.checkingApplicationStatus'))}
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
  opens: tr('gems.applicationsOpen'),
  closes: tr('gems.applicationsClose'),
  releaseAt: tr('gems.earliestHostRelease'),
  releaseUntil: tr('gems.hostReleaseWindowCloses'),
  cutoff: tr('gems.checkInCutoff'),
  publicClose: tr('gems.finalPublicRequestCutoff'),
  marginUntil: tr('gems.protectWalkUpSeatUntil'),
  pendingSeconds: tr('gems.minutesApplicationMayWait'),
  delaySeconds: tr('gems.minutesBeforeApplicationCanBeApproved'),
  entrySeconds: tr('gems.minutesGuestNeedsToArrive'),
  offerSeconds: tr('gems.minutesOfferStaysOpen'),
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
    return tr('gems.hostWindowSaved');
  }
  return (
    <View>
      <Button
        label={tr('gems.manageAssistedAdmissionWindows')}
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
                label={tr('gems.setWindow', { label: label(l) })}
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
                label={tr('gems.confirmHostWindow')}
                disabled={busy || Object.values(form).some((v) => !v.trim())}
                run={() => void run(save)}
              />
            </>
          )}
          {grants.map((g) => (
            <View key={g.id}>
              <Text>
                {tr('gems.hostReleaseCutoff', { label: label(g.lane).charAt(0).toUpperCase() + label(g.lane).slice(1), dateTime: dayTime(g.releaseAt), dateTime2: dayTime(g.cutoff) })

}
              </Text>
              <Button
                label={tr('gems.revokeWindow', { label: label(g.lane) })}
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
                  label={tr('gems.reviewFiledBackupParties')}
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
            {tr('gems.selectEveryPartyApproveReleaseDeclines')
}
          </Text>
          {batch.tickets.map((q) => (
            <Button
              key={q.token}
              disabled={busy}
              label={accepted.includes(q.token) ? tr('gems.removePartyOf', { count: q.party, token: q.token.slice(0, 8) }) : tr('gems.selectPartyOf', { count: q.party, token: q.token.slice(0, 8) })}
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
            label={tr('gems.confirmReleaseWithSelected', { count: accepted.length })}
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
                return commaList(r.release.map((x) => roamWord(x.outcome)));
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
