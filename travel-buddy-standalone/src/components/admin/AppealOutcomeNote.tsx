/**
 * What came of an appeal, in plain words, for an administrator. An approval is not a restoration: the reversal can have
 * done nothing, or can still be owed, and the notice to the person can have failed. Each of these is said, and an action
 * this page does not know is not called done. What is owed can be restored from the row, or closed there with a record of
 * what was found; a closed one is not called restored.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AdminLine, adminLook as a } from './AdminKit.tsx';
import type { AppealOutcome, LaterDecision, QueuedAppeal } from '../../services/appealsAdmin.ts'; import { dayOnly } from '../../lib/dateTime/dayTime.ts';

const WARNING_STAYS = 'The warning itself was not taken back. That has to be done by hand.';
const TRIP_NOT_CHANGED = 'Nothing on the trip was changed. If a moderator hid it, its organizer can choose again who sees it.';
/** `action` of services/appeals/resolveAppeal.ts on the server. */
const WHAT_WAS_DONE: Readonly<Record<string, string>> = {
  post_restored: 'The post is back.',
  memory_restored: 'The memory is back.',
  highlight_restored: 'The highlight is back.',
  story_restored: 'The story is back as it was. If its time is over, nobody else sees it.',
  shared_moment_restored: 'The shared moment is back for its members.',
  review_restored: 'The review is shown again.',
  trip_restored: 'The trip is back.',
  event_restored: 'The event is back as it was.',
  event_visibility_restored_state_kept: 'The event is visible again. Its status was not changed.',
  trip_membership_restored: 'The person is back on the trip.',
  trip_record_access_restored: 'The trip is over. The person can open its record again.',
  trip_membership_already_present: 'The person is on the trip, so there was nothing to restore.',
  event_membership_already_present: 'The person still has their RSVP for the event. Their answer was not changed.',
  trust_event_dismissed: 'The trust event no longer counts.',
  no_show_cleared: 'The no-show was taken back.',
  trust_restriction_lifted: 'The restriction was lifted.',
  account_warning_acknowledged: WARNING_STAYS,
  event_not_withheld: 'No decision of a moderator is holding the event back, so there was nothing to restore.',
  trip_not_changed: TRIP_NOT_CHANGED,
  decision_not_in_force: 'The decision is not in force, so nothing more had to be undone.',
};
const PLACE: Readonly<Record<string, string>> = { trip_membership: 'the place on the trip', event_membership: 'the place at the event', event: 'the event' };

/** `later` of an owed event. It stands: the appeal was not about it. */
const LATER: Readonly<Record<string, string>> = { admin_hide: 'hid', admin_cancel: 'cancelled', admin_remove: 'removed' };
const laterOf = ({ action, at }: LaterDecision) =>
  `A moderator ${LATER[action] ?? 'decided about'} the event on ${dayOnly(at)}, after this appeal was made. That decision stands.`;
/** What an administrator can do about an owed one from the row. */
function wayOut({ crewFull, retry, close, later }: Extract<AppealOutcome, { is: 'owed' }>, targetType: string): string[] {
  if (crewFull) return ['The trip is full, and nobody is removed to make room. Try again once a place is free.'];
  if (retry) return [targetType === 'event' ? 'You can restore it: the decision that the appeal is about can be taken back.' : 'You can try the restoration again.'];
  if (close) return [...(later ? [laterOf(later)] : []), 'Nothing can be restored here. Look at the event, then record what you found to close this.'];
  return ['This page cannot restore it. Somebody has to see to it.'];
}

type Said = { lines: string[]; /** Somebody still has to do or to know something. */ open: boolean; /** The server's own text. */ detail?: string };
const told = (stored: boolean | undefined): string[] => (stored === undefined ? [] : [stored ? 'The person was told.'
  : 'The person was not told: the message to them could not be stored. They see only the decision and any note, in their own list of appeals.']);

function said({ status, targetType, outcome, closed }: Pick<QueuedAppeal, 'status' | 'targetType' | 'outcome' | 'closed'>): Said | null {
  const place = PLACE[targetType] ?? 'what was taken away';
  switch (outcome?.is) {
    case 'denied': return { lines: ['Denied. The decision stays as it was.', ...told(outcome.told)], open: !outcome.told };
    case 'done': {
      const what = WHAT_WAS_DONE[outcome.action];
      return { lines: [`Approved. ${what ?? 'What this restored is not known here. Check it before you call it done.'}`, ...told(outcome.told)],
        open: !what || what === WARNING_STAYS || what === TRIP_NOT_CHANGED || outcome.told === false };
    }
    case 'owed': return { open: true, detail: outcome.crewFull ? undefined : outcome.reason, lines: [
      `Approved, but ${place} has not been restored.`,
      ...(closed ? [] : wayOut(outcome, targetType)), // an administrator whose own it is can do nothing about it (app/admin/appeals.tsx says so)
      ...told(outcome.told)] };
    case 'closed': return { open: !outcome.told, lines: [`Closed. Nothing was restored: ${place} is as it was. What you found is in the moderation log.`, ...told(outcome.told)] };
    case 'unread': return { open: true, lines: [`Whether ${place} has been restored could not be read. It may still be owed. Load the appeals again.`] };
    case 'not_reversed': return { open: true, detail: outcome.reason, lines: ['Not approved: the decision could not be undone. The appeal is still under review, and the person was not told anything.'] };
    case 'not_restored': return { open: true, detail: outcome.reason, lines: [`The new attempt failed: ${place} has still not been restored.`] };
    case 'own': return { open: true, lines: [outcome.reason] };
  }
  if (status !== 'approved') return null;
  // Read from the queue, and nothing is listed as owed. No approval takes a warning back.
  return targetType === 'account_warning' ? { open: true, lines: [WARNING_STAYS] } : null;
}

export function AppealOutcomeNote({ appeal }: { appeal: Pick<QueuedAppeal, 'id' | 'status' | 'targetType' | 'outcome' | 'closed'> }) {
  const say = said(appeal), { outcome } = appeal;
  if (!say) return null;
  const answered = outcome !== undefined && outcome.is !== 'unread' && !(outcome.is === 'owed' && outcome.listed); // to a press, so it is announced
  return (
    <View style={s.box} testID={`appeal-outcome-${appeal.id}`} accessibilityRole={answered ? 'alert' : undefined}>
      {say.lines.map((line) => <AdminLine key={line} tone={say.open ? 'todo' : 'done'}>{line}</AdminLine>)}
      {say.detail ? <Text style={a.meta}>The server says: {say.detail}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({ box: { gap: 8, marginTop: 4 } });
