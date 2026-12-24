/**
 * Telegraph §6.1 — the composer's `+` menu, as data.
 *
 * Spec §6.1:
 *   [ + ]  Message…                         [🎤]
 *   + menu:  Camera   Photos
 *            Video    GIF
 *            Voice    Memory Note
 *            Location Portava
 *
 *   "The composer remains visually calm; rich actions live behind the + menu."
 *
 * WHY THIS IS DATA AND NOT JSX. §6.1 names EIGHT entries, not all in the same state. An
 * entry that opens a picker whose result cannot be sent is worse than one that says why:
 * the traveler records thirty seconds of audio and loses it. So each entry carries its OWN
 * availability and its OWN reason, and a census row can cite this list rather than a shot.
 *
 * VOICE WAS THAT ENTRY AND IS NOT ANY MORE. It read "Voice messages need an audio asset
 * type. messages.media_type allows only image and video, so there is nowhere to store the
 * recording yet", and promised "when the audio migration lands, one field changes here".
 * `2989_messages_audio_media_type.sql` is that migration, `lib/mediaPipeline.ts` carries a
 * voice-only upload policy, `routes/telegraphVoice.ts` is the door. The field changed. ONE
 * CAVEAT, recorded rather than hidden behind the `true`: a voice note is refused by the
 * DATABASE until 2989 is APPLIED, and the send route says so by name rather than failing
 * opaquely — a deployment state, and the one unavailability this list cannot express.
 */
export type ComposerEntryId =
  | 'CAMERA'
  | 'PHOTOS'
  | 'VIDEO'
  | 'GIF'
  | 'VOICE'
  | 'MEMORY_NOTE'
  | 'LOCATION'
  | 'PORTAVA';

export interface ComposerEntry {
  id: ComposerEntryId;
  label: string;
  /** Which §6.2 kind this entry produces, where it produces one. */
  kind: string | null;
  /** False when the entry cannot complete in this tree. */
  available: boolean;
  /** Why not. Shown to the user, and read by the census. */
  unavailableReason: string | null;
}

export const COMPOSER_ENTRIES: readonly ComposerEntry[] = [ // §6.1's eight, in the spec's two-column reading order.
  { id: 'CAMERA', label: tr('telegraph.camera'), kind: 'IMAGE', available: true, unavailableReason: null },
  { id: 'PHOTOS', label: tr('telegraph.photos'), kind: 'IMAGE', available: true, unavailableReason: null },
  { id: 'VIDEO', label: tr('telegraph.video'), kind: 'VIDEO', available: true, unavailableReason: null },
  {
    id: 'GIF',
    label: tr('telegraph.gif'),
    kind: 'GIF',
    available: false,
    unavailableReason: tr('telegraph.gifSharingNotAvailableBuildYet'),
  },
  { id: 'VOICE', label: tr('telegraph.voice'), kind: 'VOICE', available: true, unavailableReason: null },
  { id: 'MEMORY_NOTE', label: tr('telegraph.memoryNote2'), kind: 'MEMORY_NOTE', available: true, unavailableReason: null },
  { id: 'LOCATION', label: tr('telegraph.location2'), kind: 'LOCATION', available: true, unavailableReason: null },
  {
    id: 'PORTAVA',
    label: tr('telegraph.portava'),
    kind: 'PORTAVA_OBJECT',
    available: false,
    unavailableReason:
      tr('telegraph.tripSharingAvailableOnlySupportedConversation'),
  },
] as const;

export function composerEntry(id: ComposerEntryId): ComposerEntry {
  const found = COMPOSER_ENTRIES.find((e) => e.id === id);
  if (!found) throw new Error(`unknown composer entry: ${id}`);
  return found;
}

/** How many of §6.1's eight a traveler can actually complete today. */
export function availableEntryCount(): number {
  return COMPOSER_ENTRIES.filter((e) => e.available).length;
}

// ── §15.2 — entertainment is put away while a conversation's safety mode is raised ──
//
// census-telegraph T218: "Safety mode promotes trusted contact, status, help, route/return,
// call, block/report; DE-PRIORITIZES ENTERTAINMENT." The server says when (SafetyModeBar's
// `onModeChange` → `deprioritizeEntertainment`); this list says WHAT, for the + menu. GIF is
// the menu's one entertainment entry. While the mode is raised it is not offered at all — the
// same treatment the AI suggestion tray and the Ask Compass chip get on the thread screen —
// and it comes back the moment a successful NORMAL read takes the mode down. Every other
// entry (camera, voice, location, Memory Note …) is how a person in trouble shows or says
// where they are, so none of them moves.

/** The + menu's entertainment entries: put away while safety mode is raised. */
export const ENTERTAINMENT_ENTRY_IDS: readonly ComposerEntryId[] = ['GIF'];

/** Nothing of this menu can be encrypted yet. */ export const ENCRYPTED_CHAT_REASON = tr('telegraph.thisChatEncryptedCantSharedThereYet2'); /** The entries the + menu offers, given whether the conversation's safety mode puts entertainment away. */
export function composerEntriesFor(opts: { deprioritizeEntertainment: boolean; portavaTripsAvailable?: boolean; gifsAvailable?:boolean; /** The chat is known to be encrypted. */ encrypted?: boolean }): readonly ComposerEntry[] {
  return COMPOSER_ENTRIES
    .filter((entry) => !opts.deprioritizeEntertainment || !ENTERTAINMENT_ENTRY_IDS.includes(entry.id))
    .map((entry) => entry.id === 'PORTAVA' && opts.portavaTripsAvailable === true
      ? { ...entry, label: tr('telegraph.portavaTrips'), available: true, unavailableReason: null }
      : entry.id === 'GIF' && opts.gifsAvailable ? {...entry,available:true,unavailableReason:null} : entry).map((entry) => opts.encrypted && entry.available ? { ...entry, available: false, unavailableReason: ENCRYPTED_CHAT_REASON } : entry);
}

import { tr } from '../../../i18n/index.ts';
