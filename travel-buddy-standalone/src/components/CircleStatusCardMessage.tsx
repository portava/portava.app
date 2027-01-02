/**
 * CircleStatusCardMessage — renders a circle_status_card system message as an
 * inline rich card in the Telegraph thread.
 *
 * Privacy design:
 *   - `isCircleMember === false` → show a generic "Shared a Circle update."
 *     placeholder.  Non-members can see the message exists but none of the
 *     Circle-specific content.
 *   - `isCircleMember === true`  → show the appropriate card variant based on
 *     the message subtype.
 *
 * Card variants:
 *   "meeting_point"          → MapPin icon + venue/approx label
 *   "arrived" | "with_group" | "leaving" | "safe" → check-in card
 *   null / unrecognised      → generic placeholder (safe for all viewers)
 *
 * The entire rendering decision is delegated to `resolveCardRenderFromProps`
 * from CircleStatusCardMessage.logic.ts so the component's render path is
 * directly covered by the logic unit tests.
 */
import React from 'react';
import { Text } from 'react-native';
import { CheckCircle, MapPin, UsersRound } from 'lucide-react-native';
import { MessageTicket, TicketNote, useTicketInk } from '../features/telegraph/ui/MessageTicket.tsx';
import { say } from '../features/telegraph/ui/look.ts';
import { resolveCardRenderFromProps } from './CircleStatusCardMessage.logic';

// ── Component ──────────────────────────────────────────────────────────────

interface Props {
  subtype:       string | null | undefined;
  venueLabel?:   string | null;
  approxArea?:   string | null;
  senderName?:   string | null;
  mine:          boolean;
  isCircleMember?: boolean | null;
  /** Called when the card is tapped. Parent handles navigation vs. alert logic. */
  onPress?:      () => void;
}

export function CircleStatusCardMessage({
  subtype,
  venueLabel,
  approxArea,
  senderName,
  mine,
  isCircleMember,
  onPress,
}: Props) {
  const ink = useTicketInk(mine);
  const isLoading = isCircleMember === null;

  const decision = resolveCardRenderFromProps(
    subtype,
    venueLabel ?? null,
    approxArea ?? null,
    isCircleMember,
    senderName ?? null,
  );

  // ── Shared footer. While loading, only the placeholder below is drawn. ────
  const foot = onPress ? 'View Circle' : null;

  // ── Privacy / unknown-subtype placeholder ─────────────────────────────────
  if (decision.show === 'placeholder') {
    return (
      <TicketNote mine={mine} kind="Circle" KindIcon={UsersRound} text={decision.text}>
        {/* In words: the whole card is one button that is read by its texts, and a spinner has none. */}
        {isLoading ? <Text style={{ ...say.small, color: ink.quiet, paddingHorizontal: 16, paddingBottom: 14 }}>Checking your circle…</Text> : null}
      </TicketNote>
    );
  }

  // ── Meeting-point card ────────────────────────────────────────────────────
  if (decision.show === 'meeting_point') {
    return <MessageTicket mine={mine} kind="Circle · Meeting point" KindIcon={MapPin} title={decision.locationText ?? 'Meeting point updated'} facts={[decision.senderName]} foot={foot} />;
  }

  // ── Check-in card ─────────────────────────────────────────────────────────
  return <MessageTicket mine={mine} kind="Circle · Check-in" KindIcon={CheckCircle} title={decision.label} facts={[decision.senderName]} foot={foot} />;
}
