import { useMediaSurfaceActivity } from "../../hooks/useMediaSurfaceActivity.ts";
import { InterruptedRoamActions } from "../roam/InterruptedRoamActions.tsx";
import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
import { uuid } from "expo-modules-core";
import { getTripMembers, type FriendUser } from "../../services/friends.ts";
import {
  delegateTripOuting,
  dispatchTripRoam,
  reviewTripCoordinator,
  type CoordinatorProposal,
  actOnOuting,
  tripOutingPanel,
  tripPartyAction,
  type TripOutingChoice,
  type TripPartyReview,
} from "../../services/roamOutings.ts";
import { Button, DeadlineButton } from "../sharedMoments/RoamOutingsPanel.tsx";

export function TripRoamPanel({
  trip,
  viewer,
}: {
  trip: string;
  viewer: string;
}) {
  const [choices, setChoices] = useState<TripOutingChoice[]>([]),
    [links, setLinks] = useState<TripPartyReview[]>([]),
    [members, setMembers] = useState<FriendUser[]>([]),
    [selected, setSelected] = useState<string[]>([viewer]);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<
    (CoordinatorProposal & { link: string }) | null
  >(null);
  const pending = useRef(false),
    intent = useRef({ key: "", id: "" });
  const { isCurrent } = useMediaSurfaceActivity(() => {
    setChoices([]);
    setMembers([]);
    setLinks([]);
    setSelected([viewer]);
    setMessage("");
    setProposal(null);
  });
  async function refresh(task?: () => Promise<unknown>, reviewLink?: string) {
    if (pending.current || !isCurrent()) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setProposal(null);
    try {
      if (task) await task();
      const terms = reviewLink ? await reviewTripCoordinator(reviewLink) : null;
      if (!isCurrent()) return;
      const [panel, crew] = await Promise.all([
        tripOutingPanel(trip),
        getTripMembers(trip),
      ]);
      if (!isCurrent()) return;
      if (!crew.ok || !crew.data)
        throw new Error("The trip roster could not be checked.");
      const reviews = await Promise.all(
        panel.links.map((link) => tripPartyAction(link, { action: "read" })),
      );
      if (!isCurrent()) return;
      const roster = new Set([viewer, ...crew.data.members.map(member => member.id)]);
      setSelected(previous => previous.filter(member => roster.has(member)));
      setChoices(panel.choices);
      setMembers(crew.data.members);
      setLinks(reviews);
      if (terms && reviewLink) {
        const link = reviews.find(row => row.id === reviewLink);
        const party = new Set(terms.attendees);
        if (
          link?.booker === viewer &&
          link.meeting === terms.meeting &&
          link.checkpoint === terms.checkpoint &&
          link.reviewedCheckpoint === link.checkpoint &&
          link.consentCount === link.attendees.length &&
          party.size === terms.attendees.length &&
          party.size === link.attendees.length &&
          new Set(link.attendees).size === party.size &&
          link.attendees.every(person => party.has(person))
        ) {
          setProposal({ ...terms, link: reviewLink });
        } else {
          setMessage("The meeting or party changed. Review the current details.");
        }
      }
      if (!panel.choices.length && !reviews.length)
        setMessage("No eligible outings for these dated stops.");
    } catch (err) {
      if (!isCurrent()) return;
      setSelected([viewer]);
      setProposal(null);
      setChoices([]);
      setLinks([]);
      setMembers([]);
      setMessage(
        err instanceof Error ? err.message : "Refresh to check the trip.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function propose(c: TripOutingChoice) {
    const command = {
      action: "propose",
      stop: c.stop,
      version: c.version,
      outing: c.outing,
      checkpoint: c.checkpoint,
      people: [...selected].sort(),
    };
    const signature = JSON.stringify(command);
    if (intent.current.key !== signature)
      intent.current = { key: signature, id: uuid.v4() };
    void refresh(() => tripPartyAction(intent.current.id, command));
  }
  return (
    <View>
      <InterruptedRoamActions />
      <Button
        label="Review Roam outings for this trip"
        run={() => void refresh()}
        disabled={busy}
      />
      {choices.length > 0 && (
        <>
          <Text>
            Choose the travelers for this outing. Each traveler confirms
            separately.
          </Text>
          {members
            .filter((m) => m.id !== viewer)
            .map((m) => (
              <Button
                key={m.id}
                label={`${selected.includes(m.id) ? "Remove" : "Include"} ${m.name}`}
                disabled={busy}
                run={() =>
                  setSelected((ids) =>
                    ids.includes(m.id)
                      ? ids.filter((id) => id !== m.id)
                      : [...ids, m.id],
                  )
                }
              />
            ))}
        </>
      )}
      {choices.map((c) => (
        <View key={c.stop + c.outing}>
          <Text>
            {c.title} · {c.activity} · {c.meeting} ·{" "}
            {new Date(c.starts_at).toLocaleString()}
          </Text>
          <Button
            label={`Propose for ${selected.length}`}
            disabled={busy}
            run={() => propose(c)}
          />
        </View>
      ))}
      {links.map((l) => (
        <View key={l.id}>
          <Text>
            {l.title} · {l.meeting} · revision {l.checkpoint}. Meet by{" "}
            {new Date(l.meetUntil).toLocaleString()}.
          </Text>
          <Text>
            {l.attendees
              .map(
                (id) =>
                  members.find((m) => m.id === id)?.name ??
                  (id === viewer ? "You" : "Traveler"),
              )
              .join(", ")}{" "}
            · {l.consentCount} of {l.attendees.length} confirmed.
          </Text>
          {l.receipt && (
            <Text>
              Request receipt: {l.receipt.outcome}. Current booking:{" "}
              {l.currentState ?? "unavailable"}.{" "}
              {l.wholePartyApproved ? "Whole party approved." : ""}
            </Text>
          )}
          {l.currentState !== "checked_in" &&
            (!l.myConsent || l.checkpoint !== l.reviewedCheckpoint) && (
              <Button
                label="Confirm my place at this meeting"
                disabled={busy}
                run={() =>
                  void refresh(() =>
                    tripPartyAction(l.id, {
                      action: "consent",
                      checkpoint: l.checkpoint,
                    }),
                  )
                }
              />
            )}
          {l.currentState === "checked_in" && (
            <Text>
              Checked in at revision {l.memberCheckpoint}. Current meeting
              revision {l.checkpoint}.
            </Text>
          )}
          {viewer === l.booker &&
            l.currentState &&
            [
              "held",
              "waitlisted",
              "pending",
              "approved",
              "reconfirm",
              "checked_in",
            ].includes(l.currentState) && (
              <Button
                label="Withdraw this party request"
                disabled={busy}
                run={() =>
                  void refresh(() =>
                    actOnOuting(
                      { id: l.outing, checkpoint: l.checkpoint },
                      { action: "withdraw", requestId: l.id },
                    ),
                  )
                }
              />
            )}
          {l.myConsent && (
            <Button
              label="Revoke my consent"
              disabled={busy}
              run={() =>
                void refresh(() => tripPartyAction(l.id, { action: "revoke" }))
              }
            />
          )}
          {viewer === l.booker &&
            l.memberCheckpoint !== l.checkpoint &&
            l.consentCount === l.attendees.length &&
            l.reviewedCheckpoint === l.checkpoint &&
            ["reconfirm", "pending", "held", "waitlisted"].includes(
              l.currentState ?? "",
            ) && (
              <DeadlineButton
                label="Accept the revised meeting for this party"
                closedLabel={
                  l.memberDeadline
                    ? "Meeting confirmation expired"
                    : "Refresh to check the party deadline"
                }
                until={Date.parse(l.memberDeadline ?? "")}
                busy={busy}
                run={() =>
                  void refresh(() =>
                    actOnOuting(
                      { id: l.outing, checkpoint: l.checkpoint },
                      { action: "accept_move", requestId: l.id },
                    ),
                  )
                }
              />
            )}
          {viewer === l.booker && l.coordinatorState && (
            <Text>
              {
                {
                  queued: "The coordinator request is queued.",
                  submitted: "Roam recorded the party request.",
                  fenced: "The coordinator operation is closed.",
                  needs_review: "The coordinator needs a fresh review.",
                }[l.coordinatorState]
              }
            </Text>
          )}
          {viewer === l.booker && (
            <>
              {proposal?.link === l.id ? (
                <>
                  <Text>
                    {proposal.handle || proposal.principal} can submit for{" "}
                    {proposal.attendees.length} travelers at {proposal.meeting},
                    revision {proposal.checkpoint}. Permission expires{" "}
                    {new Date(proposal.expiresAt).toLocaleString()}.
                  </Text>
                  <DeadlineButton
                    label="Authorize coordinator and request this party"
                    closedLabel="Coordinator permission expired"
                    until={Date.parse(proposal.expiresAt)}
                    busy={
                      busy ||
                      proposal.checkpoint !== l.checkpoint ||
                      l.consentCount !== l.attendees.length
                    }
                    run={() =>
                      void refresh(() =>
                        dispatchTripRoam(
                          l.id,
                          proposal.checkpoint,
                          proposal.scope,
                        ),
                      )
                    }
                  />
                </>
              ) : (
                <Button
                  label="Review coordinator permission"
                  disabled={busy || l.consentCount !== l.attendees.length}
                  run={() => void refresh(undefined, l.id)}
                />
              )}
              <Button
                label="Withdraw coordinator permission"
                disabled={busy}
                run={() =>
                  void refresh(() =>
                    delegateTripOuting(l.id, l.checkpoint, null),
                  )
                }
              />
            </>
          )}
          {viewer === l.booker && !l.receipt && (
            <Button
              label="Request places for this party"
              disabled={busy || l.consentCount !== l.attendees.length}
              run={() =>
                void refresh(() => tripPartyAction(l.id, { action: "submit" }))
              }
            />
          )}
        </View>
      ))}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
