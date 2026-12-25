import { meetingChanged } from "../../lib/meetingChanged.ts";
import { useMediaSurfaceActivity } from "../../hooks/useMediaSurfaceActivity.ts";
import { InterruptedRoamActions } from "../roam/InterruptedRoamActions.tsx";
import { HoldNotice, lapsedHold, partyState } from "../roam/HoldNotice.tsx";
import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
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
import { Button, DeadlineButton } from "../sharedMoments/RoamOutingsPanel.tsx"; import { errorCopy } from "../../lib/errorCopy.ts";
import { dayTime } from "../../lib/dateTime/dayTime.ts"; import { codeText, joinSentences, ltrText, tr } from '../../i18n/index.ts'; import { listed } from './shared/tripWords.ts';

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
        throw new Error(tr('itinerary.theTripRosterCouldNotChecked'));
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
          setMessage(tr('itinerary.theMeetingPartyChangedReviewCurrent'));
        }
      }
      if (!panel.choices.length && !reviews.length)
        setMessage(tr('itinerary.noEligibleOutingsTheseDatedStops'));
    } catch (err) {
      if (!isCurrent()) return;
      setSelected([viewer]);
      setProposal(null);
      setChoices([]);
      setLinks([]);
      setAgain([]);
      setMembers([]);
      setMessage(
        errorCopy(err, tr('itinerary.refreshCheckTrip')),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function travelerName(id: string) {
    return id === viewer ? tr('itinerary.youYourself') : primaryIdentityText(members.find((m) => m.id === id));
  }
  function coordinatorName(c: { id: string; handle: string | null }) {
    if (c.id === viewer) return tr('itinerary.youYourself');
    const name = members.find((m) => m.id === c.id)?.name;
    if (name) return c.handle ? `${name} (${ltrText(`@${c.handle}`)})` : name;
    return c.handle ? ltrText(`@${c.handle}`) : tr('itinerary.someoneWithoutName');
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
    <View>
      <InterruptedRoamActions />
      <Button
        label={tr('itinerary.reviewRoamOutingsTrip')}
        run={() => void refresh()}
        disabled={busy}
      />
      {choices.length > 0 && (
        <>
          <Text>
            {tr('itinerary.chooseTravelersOutingEachTravelerConfirms')
}
          </Text>
          {members
            .filter((m) => m.id !== viewer)
            .map((m) => (
              <Button
                key={m.id}
                label={tr(selected.includes(m.id) ? 'itinerary.removeName' : 'itinerary.includeName', { name: travelerName(m.id) })}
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
          <View key={c.stop + c.outing}>
            <Text>
              {c.title} · {c.activity} · {c.meeting} ·{" "}
              {dayTime(c.starts_at)}
            </Text>
            {earlier && (
              <Text>
                {tr('itinerary.yourGroupAlreadyHasReviewOutingConfirm')
}
              </Text>
            )}
            {!existing && !earlier && (
              <Button
                label={tr('itinerary.proposeFor', { count: selected.length })}
                disabled={busy}
                run={() => propose(c)}
              />
            )}
            {editable && draftChange !== key && (
              <Button
                label={tr('itinerary.changeDraftTravelers')}
                disabled={busy}
                run={() => reviewChange(key)}
              />
            )}
            {editable && draftChange === key && (
              <>
                <Text>{tr('itinerary.previousGroup', { attendees: listed(existing.attendees.map(travelerName)) })}</Text>
                <Text>{tr('itinerary.newGroup', { selected: listed(selected.map(travelerName)) })}</Text>
                <Text>
                  {tr('itinerary.thisReplacesDraftWithdrawsCoordinator')
}
                </Text>
                <Button
                  label={tr('itinerary.replaceDraftFor', { count: selected.length })}
                  disabled={busy}
                  run={() => {
                    if (displayedChange.current === key) propose(c, existing.id);
                  }}
                />
                <Button
                  label={tr('itinerary.keepCurrentDraft')}
                  disabled={busy}
                  run={() => reviewChange(null)}
                />
              </>
            )}
          </View>
        );
      })}
      {links.map((l) => (
        <View key={l.id}>
          <Text>
            {tr('itinerary.revisionMeetBy', { title: l.title, meeting: l.meeting, dateTime: dayTime(l.meetUntil) })
}
          </Text>
          <Text>
            {tr('itinerary.ofConfirmed', { attendees: listed(l.attendees
              .map(travelerName)
              ), consentCount: l.consentCount, count: l.attendees.length })
}
          </Text>
          {refusedReview(l) ? (
            <Text>
              {tr('itinerary.requestReceiptNoPlacesWereReservedNew', { outcome: outcomeWord(l.receipt?.outcome ?? '') })
}
            </Text>
          ) : l.receipt && (
            <Text>
              {tr(l.wholePartyApproved ? 'itinerary.requestReceiptCurrentBookingWholeParty' : 'itinerary.requestReceiptCurrentBooking', {
                outcome: outcomeWord(l.receipt.outcome), partyState: codeText(partyState(withdrawalHold(l))),
              })}
            </Text>
          )}
          {["approved", "expired"].includes(l.currentState ?? "") && (
            <HoldNotice {...withdrawalHold(l)} />
          )}
          {!l.receipt && canReview(l) && l.coordinator !== undefined && (
            <Text>
              {l.coordinator
                ? tr('itinerary.coordinatorTheyCanRequestPlacesOnce', { coordinatorName: coordinatorName(l.coordinator), dateTime: dayTime(l.coordinator.expiresAt) })
                : tr('itinerary.thisTripHasNoCoordinatorWhoCan')}
            </Text>
          )}
          {!!l.approvalEndedAt && (
            <Text accessibilityRole="alert">
              {tr('itinerary.yourEarlierApprovalEndedBecauseTrips')


}
            </Text>
          )}
          {!l.approvalEndedAt && !l.myConsent && !l.receipt && l.currentState == null && again.includes(l.id) && (
            <Text accessibilityRole="alert">
              {tr('itinerary.approvalsGivenBeforeRoamUpdateNoLonger')

}
            </Text>
          )}
          {canReview(l) && l.currentState !== "checked_in" &&
            (!l.myConsent || l.checkpoint !== l.reviewedCheckpoint) && (
              <Button
                label={tr('itinerary.confirmMyPlaceMeeting')}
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
              {joinSentences(tr('itinerary.checkedInSentence'), meetingChanged(l.checkpoint, l.memberCheckpoint))}
            </Text>
          )}
          {viewer === l.booker &&
            (activeParty(l) || lapsedHold(withdrawalHold(l))) && (
              <Button
                label={tr('itinerary.withdrawThisPartyRequest')}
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
              label={l.myConsent ? tr('itinerary.revokeMyConsent') : tr('itinerary.leaveThisParty')}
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
                label={tr('itinerary.acceptRevisedMeetingParty')}
                closedLabel={
                  l.memberDeadline
                    ? tr('itinerary.meetingConfirmationExpired')
                    : tr('itinerary.refreshCheckPartyDeadline')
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
                  queued: tr('itinerary.theCoordinatorRequestQueued'),
                  submitted: tr('itinerary.roamRecordedPartyRequest'),
                  fenced: tr('itinerary.theCoordinatorOperationClosed'),
                  needs_review: tr('itinerary.theCoordinatorNeedsFreshReview'),
                }[l.coordinatorState]
              }
            </Text>
          )}
          {viewer === l.booker && (
            <>
              {canReview(l) && (proposal?.link === l.id ? (
                <>
                  <Text>
                    {tr('itinerary.canSubmitTravelersRevisionPermission', { handle: proposal.handle || proposal.principal, count: proposal.attendees.length, meeting: proposal.meeting, dateTime: dayTime(proposal.expiresAt) })


}
                  </Text>
                  <DeadlineButton
                    label={tr('itinerary.authorizeCoordinatorRequestParty')}
                    closedLabel={tr('itinerary.coordinatorPermissionExpired')}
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
                  label={tr('itinerary.reviewCoordinatorPermission')}
                  disabled={busy || l.consentCount !== l.attendees.length}
                  run={() => void refresh(undefined, l.id)}
                />
              ))}
              <Button
                label={tr('itinerary.withdrawCoordinatorPermission')}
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
              label={tr('itinerary.requestPlacesParty')}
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

/** Our words for the outcomes of a request that got no places (refusedReview). Every other outcome is a state the party is in. */
const OUTCOME_WORDS: Record<string, string> = {
  joining_closed: tr('itinerary.refusedJoiningClosed'), party_unavailable: tr('itinerary.refusedPartyUnavailable'),
  full: tr('itinerary.refusedFull'), waitlist: tr('itinerary.refusedWaitlist'),
};
const outcomeWord = (outcome: string): string => OUTCOME_WORDS[outcome] ?? codeText(outcome);
