import { meetingChanged } from "../../lib/meetingChanged.ts";
import { useMediaSurfaceActivity } from "../../hooks/useMediaSurfaceActivity.ts";
import { InterruptedRoamActions } from "../roam/InterruptedRoamActions.tsx";
import { HoldNotice, lapsedHold, partyWords } from "../roam/HoldNotice.tsx";
import React, { useRef, useState } from "react";
import { Pressable, StyleSheet, Text as PlainText, View, type TextProps } from "react-native";
import { uuid } from "expo-modules-core";
import { getTripInvitableUsers, type FriendUser } from "../../services/friends.ts"; import { primaryIdentityText } from "../../lib/displayIdentity.ts";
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
import { DeadlineButton } from "../sharedMoments/RoamOutingsPanel.tsx"; import { brand, voice } from "../../theme/brand.ts"; import { tripCard } from "./shared/tripLook.tsx"; import { errorCopy } from "../../lib/errorCopy.ts";
import { dayTime } from "../../lib/dateTime/dayTime.ts";

/** The words of the panel, in the print of the trip. */
function Text(props: TextProps) {
  return <PlainText {...props} style={[s.text, props.style]} />;
}

function Button({ label, run, disabled = false, main = false }: { label: string; run: () => void; disabled?: boolean; main?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={run}
      style={({ pressed }) => [s.button, main && s.main, disabled && { opacity: 0.5 }, pressed && s.pressed]}
    >
      <PlainText style={[s.buttonText, main && s.mainText]}>{label}</PlainText>
    </Pressable>
  );
}

/** Why no party came of a request, for the four outcomes below. */
const REFUSED: Record<string, string> = { joining_closed: "The outing takes nobody else any more.", party_unavailable: "The outing cannot take a party of this size.", full: "The outing is full.", waitlist: "There were not enough free places for your party." };
// Match 4384. These request outcomes never created a party. Unknown receipts
// and admitted parties (including a later withdrawal) keep their reservation.
function refusedReview(link: TripPartyReview) {
  return link.currentState == null && !link.wholePartyApproved &&
    ["joining_closed", "party_unavailable", "full", "waitlist"].includes(link.receipt?.outcome ?? "");
}

// A submitted party can still approve a changed meeting while it is
// active. Its receipt remains visible after the owner closes the request.
function activeParty(link: TripPartyReview) {
  return ["held", "waitlisted", "pending", "approved", "reconfirm", "checked_in"]
    .includes(link.currentState ?? "");
}

function withdrawalHold(link: TripPartyReview) {
  return { state: link.currentState, heldUntil: link.heldUntil };
}

function canReview(link: TripPartyReview) {
  return activeParty(link) || (!link.receipt && link.currentState == null);
}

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
  const [draftChange, setDraftChange] = useState<string | null>(null);
  const [again, setAgain] = useState<string[]>([]);
  const displayedChange = useRef<string | null>(null);
  function reviewChange(key: string | null) {
    displayedChange.current = key;
    setDraftChange(key);
  }
  const pending = useRef(false),
    intent = useRef({ key: "", id: "", observed: false });
  const { isCurrent } = useMediaSurfaceActivity(() => {
    reviewChange(null);
    setChoices([]);
    setMembers([]);
    setLinks([]);
    setAgain([]);
    setSelected([viewer]);
    setMessage("");
    setProposal(null);
  });
  async function refresh(task?: () => Promise<unknown>, reviewLink?: string) {
    if (pending.current || !isCurrent()) return;
    pending.current = true;
    reviewChange(null);
    setBusy(true);
    setMessage("");
    setProposal(null);
    try {
      if (task) await task();
      const terms = reviewLink ? await reviewTripCoordinator(reviewLink) : null;
      if (!isCurrent()) return;
      const [panel, crew] = await Promise.all([
        tripOutingPanel(trip),
        getTripInvitableUsers(trip), // its groupMembers leave out everybody across a block, whom roam_trip_scope refuses
      ]);
      if (!isCurrent()) return;
      if (!crew.ok || !crew.data)
        throw new Error("The trip roster could not be checked.");
      const reviews = await Promise.all(
        panel.links.map((link) => tripPartyAction(link, { action: "read" })),
      );
      if (!isCurrent()) return;
      const roster = new Set([viewer, ...crew.data.groupMembers.map(member => member.id)]);
      setSelected(previous => previous.filter(member => roster.has(member)));
      // Retry an uncertain proposal under its original ID. Only a complete
      // owner refresh can retire an already acknowledged review.
      if (reviews.some(row => row.id === intent.current.id && refusedReview(row))) {
        intent.current = { key: "", id: "", observed: false };
      } else if (panel.links.includes(intent.current.id)) {
        intent.current.observed = true;
      } else if (intent.current.observed) {
        intent.current = { key: "", id: "", observed: false };
      }
      setChoices(panel.choices);
      setMembers(crew.data.groupMembers);
      setLinks(reviews);
      setAgain(Array.isArray(panel.approveAgain) ? panel.approveAgain : []);
      if (terms && reviewLink) {
        const link = reviews.find(row => row.id === reviewLink);
        const party = new Set(terms.attendees);
        if (
          link?.booker === viewer && canReview(link) &&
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
      setAgain([]);
      setMembers([]);
      setMessage(
        errorCopy(err, "Refresh to check the trip."),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function travelerName(id: string) {
    return id === viewer ? "You" : primaryIdentityText(members.find((m) => m.id === id));
  }
  function coordinatorName(c: { id: string; handle: string | null }) {
    if (c.id === viewer) return "You";
    const name = members.find((m) => m.id === c.id)?.name;
    if (name) return c.handle ? `${name} (@${c.handle})` : name;
    return c.handle ? `@${c.handle}` : "someone whose name isn’t available";
  }
  function propose(c: TripOutingChoice, previous?: string) {
    if (pending.current || !isCurrent()) return;
    const command = {
      ...(previous ? { action: "replace_party", previous } : { action: "propose" }),
      stop: c.stop,
      version: c.version,
      outing: c.outing,
      checkpoint: c.checkpoint,
      people: [...selected].sort(),
    };
    const signature = JSON.stringify([trip, viewer, command]);
    if (intent.current.key !== signature)
      intent.current = { key: signature, id: uuid.v4(), observed: false };
    const attempt = intent.current;
    void refresh(async () => {
      const accepted = await tripPartyAction(attempt.id, command);
      if (accepted?.id === attempt.id) attempt.observed = true;
    });
  }
  return (
    <View style={s.wrap}>
      <InterruptedRoamActions />
      <Text accessibilityRole="header" style={s.heading}>Roam outings</Text>
      <Button
        main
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
                label={`${selected.includes(m.id) ? "Remove" : "Include"} ${travelerName(m.id)}`}
                disabled={busy}
                run={() => {
                  reviewChange(null);
                  setSelected((ids) =>
                    ids.includes(m.id)
                      ? ids.filter((id) => id !== m.id)
                      : [...ids, m.id],
                  );
                }}
              />
            ))}
        </>
      )}
      {choices.map((c) => {
        const existing = links.find(
          (l) => l.booker === viewer && l.stop === c.stop &&
            l.outing === c.outing && l.reviewedCheckpoint === c.checkpoint && !refusedReview(l),
        );
        // A review from before the host moved the meeting. Confirming takes it to the new meeting; a second review there
        // would hold that place, and the group could no longer confirm.
        const earlier = !existing && links.some(
          (l) => l.booker === viewer && l.stop === c.stop && l.outing === c.outing &&
            l.reviewedCheckpoint !== c.checkpoint && canReview(l) && l.currentState !== "checked_in",
        );
        const unchanged = existing && existing.attendees.length === selected.length &&
          existing.attendees.every((id) => selected.includes(id));
        const editable = existing && !unchanged && !existing.receipt &&
          existing.currentState == null && existing.coordinatorState !== "submitted" &&
          existing.checkpoint === c.checkpoint;
        const key = JSON.stringify([
          trip, viewer, c.stop, c.outing, c.version, c.checkpoint, existing?.id, selected,
        ]);
        return (
          <View key={c.stop + c.outing} style={s.outing}>
            <Text style={s.title}>{c.title}</Text>
            <Text>
              {c.activity}, {c.meeting}, {dayTime(c.starts_at)}
            </Text>
            {earlier && (
              <Text>
                Your group already has a review for this outing. Confirm the
                changed meeting there.
              </Text>
            )}
            {!existing && !earlier && (
              <Button
                label={`Propose for ${selected.length}`}
                disabled={busy}
                run={() => propose(c)}
              />
            )}
            {editable && draftChange !== key && (
              <Button
                label="Change draft travelers"
                disabled={busy}
                run={() => reviewChange(key)}
              />
            )}
            {editable && draftChange === key && (
              <>
                <Text>Previous group: {existing.attendees.map(travelerName).join(", ")}</Text>
                <Text>New group: {selected.map(travelerName).join(", ")}</Text>
                <Text>
                  This replaces the draft and withdraws coordinator permission.
                  Everyone must confirm again.
                </Text>
                <Button
                  label={`Replace draft for ${selected.length}`}
                  disabled={busy}
                  run={() => {
                    if (displayedChange.current === key) propose(c, existing.id);
                  }}
                />
                <Button
                  label="Keep current draft"
                  disabled={busy}
                  run={() => reviewChange(null)}
                />
              </>
            )}
          </View>
        );
      })}
      {links.map((l) => (
        <View key={l.id} style={s.outing}>
          <Text style={s.title}>{l.title}</Text>
          <Text>
            {l.meeting}. Meet by {dayTime(l.meetUntil)}.
          </Text>
          <Text>
            {l.attendees
              .map(travelerName)
              .join(", ")}
            . {l.consentCount} of {l.attendees.length} confirmed.
          </Text>
          {refusedReview(l) ? (
            <Text>
              {REFUSED[l.receipt?.outcome ?? ""] ?? "The outing did not take this request."} No places were reserved.
              A new proposal needs everyone’s confirmation.
            </Text>
          ) : l.receipt && (
            <Text>
              Your request was sent. It is now {partyWords(withdrawalHold(l))}.{" "}
              {l.wholePartyApproved ? "Whole party approved." : ""}
            </Text>
          )}
          {["approved", "expired"].includes(l.currentState ?? "") && (
            <HoldNotice {...withdrawalHold(l)} />
          )}
          {!l.receipt && canReview(l) && l.coordinator !== undefined && (
            <Text>
              {l.coordinator
                ? `Coordinator: ${coordinatorName(l.coordinator)}. They can request places once everyone has confirmed and the booker hands over, until ${dayTime(l.coordinator.expiresAt)}.`
                : "This trip has no coordinator who can request places right now."}
            </Text>
          )}
          {!!l.approvalEndedAt && (
            <Text accessibilityRole="alert">
              Your earlier approval ended because the trip’s coordinator, or
              their permission, changed. Approvals are given for one
              coordinator arrangement and don’t carry over. Confirm again if
              you still want to join.
            </Text>
          )}
          {!l.approvalEndedAt && !l.myConsent && !l.receipt && l.currentState == null && again.includes(l.id) && (
            <Text accessibilityRole="alert">
              Approvals given before a Roam update no longer count. Places
              are requested only when everyone in this group has confirmed.
              Confirm your place if you still want to join.
            </Text>
          )}
          {canReview(l) && l.currentState !== "checked_in" &&
            (!l.myConsent || l.checkpoint !== l.reviewedCheckpoint) && (
              <Button
                label="Confirm my place at this meeting"
                disabled={busy}
                run={() =>
                  void refresh(() =>
                    tripPartyAction(l.id, {
                      action: "consent",
                      checkpoint: l.checkpoint,
                      ...(l.approvalCycle ? { cycle: l.approvalCycle } : {}),
                    }),
                  )
                }
              />
            )}
          {l.currentState === "checked_in" && (
            <Text>
              Checked in. {meetingChanged(l.checkpoint, l.memberCheckpoint)}
            </Text>
          )}
          {viewer === l.booker &&
            (activeParty(l) || lapsedHold(withdrawalHold(l))) && (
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
          {(l.myConsent || l.stillCounted) && (
            <Button
              label={l.myConsent ? "Revoke my consent" : "Leave this party"}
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
          {viewer === l.booker && l.coordinatorState && !refusedReview(l) && (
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
              {canReview(l) && (proposal?.link === l.id ? (
                <>
                  <Text>
                    {coordinatorName({ id: proposal.principal, handle: proposal.handle })} can submit for{" "}
                    {proposal.attendees.length} {proposal.attendees.length === 1 ? "traveler" : "travelers"} at {proposal.meeting}.
                    Permission expires{" "}
                    {dayTime(proposal.expiresAt)}.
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
              ))}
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

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, marginHorizontal: 0, paddingHorizontal: 20, paddingVertical: 20, gap: 10 },
  heading: { ...voice.section, color: brand.ink },
  outing: { marginTop: 6, padding: 18, gap: 8, borderRadius: 20, backgroundColor: brand.paper },
  title: { ...voice.card, color: brand.ink },
  text: tripCard.body,
  button: { ...tripCard.button, borderWidth: 1.5, borderColor: brand.ink },
  buttonText: tripCard.buttonText,
  main: { minHeight: 50, borderRadius: 25, backgroundColor: brand.ink },
  mainText: { color: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
