/**
 * Telegraph §2.1 — what the conversation list calls a §6.2 typed message.
 *
 * ── THE DEFECT THIS EXISTS TO CLOSE ─────────────────────────────────────────
 * Every §6.2 typed kind stores a validated JSON ENVELOPE in `messages.body`.
 * `TelegraphInboxScreen`'s preview resolver labelled the OLDER shared cards
 * (post_card, discovery_card, meetup …) and had no entry for any §6.2 kind, so
 * the last line of a conversation in which someone had sent a location, a GIF,
 * an announcement, a Memory Note, a safety check-in or a voice note was the
 * envelope itself:
 *
 *   {"kind":"VOICE","envelopeVersion":"1","payload":{"url":"post-media/…
 *
 * That is the exact failure the resolver's own header describes — "showing it
 * raw leaks `{"postId":"..."}` into the conversation list" — reappearing on a
 * newer set of kinds.
 *
 * ── WHY THESE ARE KEYED ON `msgType`, NOT ON `subtype` ──────────────────────
 * For a shared card, `subtype` IS the kind (`post_card`, `discovery_card`), and
 * the resolver has always read `subtype ?? msgType` for exactly that reason.
 * For a §6.2 typed kind `subtype` is a discriminator WITHIN the kind —
 * LOCATION's precision (`area`/`venue`/`exact`), GIF's provider (`giphy`),
 * ACTION's verb. Looking at `subtype` first finds `area` for a location
 * message, matches nothing, and falls through to the raw envelope.
 *
 * Worse, the two namespaces COLLIDE: `subtypeFor(ACTION)` in
 * `artifacts/api-server/src/services/telegraph/messageKinds.ts` writes the
 * action verb lower-cased into `subtype`, and `meetup` is a key of the shared
 * card table. Resolved in the wrong order, an ACTION proposing a meetup reads
 * as "Created a meetup" — stating that a meetup EXISTS, when §8.2 says an
 * ACTION message is a PROPOSAL until someone confirms it. So the typed lookup
 * runs FIRST, and that order is pinned by a test.
 *
 * ── WHY THIS IS A MODULE AND NOT TWENTY LINES IN THE SCREEN ─────────────────
 * census-telegraph cites `components/TelegraphInboxScreen.tsx` by LINE NUMBER
 * (:33, :222, :226, :457). Fifty-five lines inserted near the top of that file
 * silently repoints every one of them. Here it costs nothing and moves nothing.
 */

import { rendersKnownMessageType, safeUnknownBody } from '../kinds/unsupportedPayload.ts'; import { tr } from '../../../i18n/index.ts';

/** §6.2's typed kinds, keyed on `msgType`. */
export const TYPED_KIND_LABELS: Record<string, string> = {
  voice: tr('telegraph.voiceMessage'),
  location: tr('telegraph.sharedALocation'),
  gif: tr('telegraph.gif'),
  media_album: tr('telegraph.sharedPhotos'),
  announcement: tr('telegraph.announcement2'),
  memory_note: tr('telegraph.memoryNote2'),
  action: tr('telegraph.suggestedAPlan'),
  portava_object: tr('telegraph.sharedAPortavaItem'),
};

/**
 * SAFETY is labelled from its `subtype` rather than generically, because the
 * four classes are not interchangeable in a list: "Asked for help" and "All
 * clear" are the reason someone looks at their inbox, and collapsing them into
 * "Safety update" would hide the one that matters behind the one that does not.
 */
export const SAFETY_SUBTYPE_LABELS: Record<string, string> = {
  check_in: tr('telegraph.checkedIn'),
  heads_up: tr('telegraph.headsUp2'),
  need_help: tr('telegraph.askedForHelp2'),
  all_clear: tr('telegraph.allClear2'),
};

/**
 * The label for a §6.2 typed message, or null when this is not one — in which
 * case the caller falls through to the shared-card table and then to the body.
 *
 * `media` deliberately has NO entry: a photo's caption is better than the word
 * "Photo", and an empty caption is an honest empty preview.
 */
export function typedKindPreviewLabel(
  msgType: string | null | undefined,
  subtype: string | null | undefined,
): string | null {
  if (msgType === 'safety') {
    return (subtype ? SAFETY_SUBTYPE_LABELS[subtype] : undefined) ?? tr('telegraph.safetyUpdate');
  }
  return (msgType ? TYPED_KIND_LABELS[msgType] : undefined) ?? null;
}

/** Human-readable labels for system message types whose `body` is raw JSON. */
const SYSTEM_MESSAGE_LABELS: Record<string, string> = {
  post_card: tr('telegraph.sharedAPost'),
  discovery_card: tr('telegraph.sharedAPlace'),
  compass_card: tr('telegraph.sharedACompassResult'),
  meetup: tr('telegraph.createdAMeetup'),
  meetup_confirmed: tr('telegraph.meetupConfirmed'), meetup_cancelled: tr('telegraph.meetupCancelled'), event_context_card: tr('telegraph.eventDetails'), hidden_gem: tr('telegraph.sharedAHiddenGem'), booking_card: tr('telegraph.bookingUpdate'), // census-telegraph T448: a card's preview body carries nothing from its source, so every card kind needs its label
  ai_recommendation: tr('telegraph.aiSuggestion'),
};

/** One label for an envelope in the inbox, a menu and the reply composer. */
export function structuredMessageLabel(msgType?: string | null, subtype?: string | null): string | null {
  const typed = typedKindPreviewLabel(msgType, subtype);
  if (typeof typed === 'string') return typed;
  const kind = msgType === 'booking_card' ? 'booking_card' : (subtype ?? msgType);
  return kind && Object.prototype.hasOwnProperty.call(SYSTEM_MESSAGE_LABELS, kind)
    ? SYSTEM_MESSAGE_LABELS[kind] : null;
}

/** Older reply projections have only the authorized body, without the original type.
 * Preserve ordinary prose and quoted JSON unless it identifies a stored envelope. */
export function replyQuoteText(body: string): string {
  if (!body.trimStart().startsWith('{')) return body;
  try {
    const data = JSON.parse(body);
    if (data?.envelopeVersion === '1' && typeof data.kind === 'string' && 'payload' in data) {
      return structuredMessageLabel(data.kind.toLowerCase()) ?? tr('telegraph.sharedMessage');
    }
    if (data?.type === 'meetup_card' && data.meetupId && data.title) return SYSTEM_MESSAGE_LABELS.meetup;
  } catch { /* Plain text can start with a brace. */ }
  return body;
}

export function actionPreview(message: {
  msgType?: string | null; subtype?: string | null; body?: string | null; displayBody?: string | null; deleted?: boolean;
}): string | null {
  if (message.deleted) return tr('telegraph.thisMessageWasDeleted');
  const label = structuredMessageLabel(message.msgType, message.subtype);
  if (label) return label;
  if (message.msgType === 'circle_status_card' || message.subtype === 'circle_status_card') return tr('telegraph.circleUpdate');
  const body = message.displayBody ?? message.body ?? '';
  const quote = replyQuoteText(body);
  if (body !== quote) return quote;
  if (message.msgType === 'system' || !rendersKnownMessageType(message.msgType)) {
    const safe = safeUnknownBody(body);
    if (safe !== body) return safe;
  }
  return null;
}
