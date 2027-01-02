/**
 * The shared sheets Media opens, measured as they render when opened from
 * Media (census-media §33, the owner's H7 ruling of 2026-09-27: "Include
 * comments, share, place picker, and plan picker in Media's contrast
 * requirement").
 *
 * Data only — no test() here. Two suites read it:
 *   - src/features/media/__tests__/mediaContrast.test.ts asserts every pair as
 *     one of Media's own (§46, WCAG AA: text 4.5:1, state marks 3:1), with the
 *     needles below tying each colour to its source line;
 *   - src/theme/__tests__/sharedSheetContrast.consumers.test.ts is the
 *     design-system regression guard: it measures every pair as it is now on
 *     every consumer's ground, and those with a `was` as they were before §33
 *     too, enumerates every consumer of each changed component and token from
 *     the source tree, and fails if a pair ended below AA or reads worse than
 *     its `was`.
 *
 * The five sheets and the shared components drawn inside their own layouts:
 *   CommentsSheet (via MediaCommentSheet: Watch, Gems, the Grid viewer) with
 *     RichText, TranslationToggle, VerifiedStamp, StampIcon, MentionInput and
 *     MentionSuggestionList;
 *   ShareSheet (Watch; the World shell's Telegraph share) with PortavaSheet,
 *     the portraits of ShareFaces and Avatar;
 *   GlobalPlacePicker (the add-gem sheet);
 *   PlanPickerController (the World action rail, Route It, the Watch list) with
 *     DatePickerField and LockTypeSelector;
 *   DisambiguationSheet (CreationAssist's "See all" in the add-gem sheet) with
 *     EntitySuggestionRow.
 * Since 2026-12-30 the comments, share, plan, tag, passport, likers and report sheets draw their
 * header, rows, buttons and messages with one kit, ui/SheetParts; most colours live there.
 *
 * `was` / `wasOn` record the colour and the ground at e9e0b0404, before §33, for
 * a part that was there then and could not be read. That ground is measured in
 * the shade it had that day (SURFACES_BEFORE, at the tail), because the paper,
 * the haze and the ink of the redesign are other values. A pair with neither
 * was drawn since, could be read before, or is one of a few marks that could
 * not and whose tinted disc is gone from the lists (the spinners of the place
 * picker and of the camera). It is measured so the whole render is graded, not
 * only what moved. It is not compared with an earlier design: it may read lower
 * than it did there, and has to clear its bar.
 *
 * Kinds, as in mediaContrast.test.ts: `text` 4.5:1; `ui` 3:1 for a state mark
 * or an icon-only control; `decor` measured and printed, never asserted — an
 * icon beside the label that names it (§31.13.8 (c)), a field or button
 * outline its label or placeholder identifies, a disabled control (1.4.3), a
 * backdrop. Plain-View drag handles carry no state and name no control and are
 * not paired, as §31 did not pair the Media sheets' own.
 */
import { color } from '../tokens.ts'; import { brand } from '../brand.ts';
/** `color.mute` until it took the shade of `muteStrong`: 4.41:1 on the haze of that day ('#E8E5DE'). The pairs below record what they were drawn in. */
export const MUTE_BEFORE = '#6B6862';

export type Needle = readonly [file: string, needle: string | RegExp];
export type Kind = 'text' | 'ui' | 'decor';

/** `color.signal + 'AA'` (an 8-digit hex the source builds) as the rgba() the contrast helpers read. */
export function hexA(hex: string, alphaHex: string): string {
  const n = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!n || !/^[0-9a-f]{2}$/i.test(alphaHex)) throw new Error(`hexA: ${hex} ${alphaHex}`);
  const v = n[1];
  return `rgba(${parseInt(v.slice(0, 2), 16)},${parseInt(v.slice(2, 4), 16)},${parseInt(v.slice(4, 6), 16)},${parseInt(alphaHex, 16) / 255})`;
}

/** The opaque pixel a colour makes at `opacity` over `ground` — a whole control drawn at reduced opacity. */
export function atOpacity(hex: string, opacity: number, ground: string): string {
  const p = (h: string) => { const n = /^#([0-9a-f]{6})$/i.exec(h); if (!n) throw new Error(`atOpacity: ${h}`); return [0, 2, 4].map((i) => parseInt(n[1].slice(i, i + 2), 16)); };
  const [f, g] = [p(hex), p(ground)];
  return `rgba(${f.map((c, i) => c * opacity + g[i] * (1 - opacity)).join(',')},1)`;
}

/** Files, relative to the standalone app root. */
export const SF = {
  comments: 'src/components/CommentsSheet.tsx',
  mediaComments: 'src/components/media/MediaCommentSheet.tsx',
  richText: 'src/components/RichText.tsx',
  translation: 'src/components/TranslationToggle.tsx',
  verified: 'src/components/ui/VerifiedStamp.tsx',
  stampIcon: 'src/components/stamps/StampIcon.tsx',
  mentionInput: 'src/components/MentionInput.tsx',
  mentionList: 'src/components/MentionSuggestionList.tsx',
  share: 'src/components/ShareSheet.tsx',
  portavaSheet: 'src/components/ui/PortavaSheet.tsx',
  /** The kit every one of these sheets draws its header, rows, buttons and messages with. */
  sheetParts: 'src/components/ui/SheetParts.tsx',
  sheetTicket: 'src/components/ui/SheetTicket.tsx',
  shareFaces: 'src/components/share/ShareFaces.tsx',
  avatar: 'src/components/ui/Avatar.tsx',
  placePicker: 'src/components/selectors/GlobalPlacePicker.tsx',
  planPicker: 'src/components/PlanPickerController.tsx',
  dateField: 'src/components/DateTimePickerField.tsx',
  lockType: 'src/components/itinerary/LockTypeSelector.tsx',
  disambiguation: 'src/platform/input-assistance/components/DisambiguationSheet.tsx',
  entityRow: 'src/platform/input-assistance/components/EntitySuggestionRow.tsx',
  tokens: 'src/theme/tokens.ts',
} as const;

/** Grounds, bottom-first; translucent layers are composited onto what is beneath them. */
export const SHEET_SURFACES = {
  sheetPaper: [color.paper],
  sheetPaperRaised: [color.paperRaised],
  sheetWhite: ['#FFFFFF'],
  sheetHaze: [color.haze],
  sheetInk: [color.ink],
  sheetSignal: [color.signal],
  sheetSignalStrong: [color.signalStrong],
  /** The grounds of the sheet kit (ui/SheetParts): fields and round buttons, tickets and postcards. */
  sheetSoft: [brand.soft],
  sheetTint: [brand.tint],
  /** CommentsSheet's send button while there is nothing to send. */
  sheetSendOff: ['#E6E7EC'],
  /** The round button that empties a field (ui/formKit). */
  sheetClear: ['#E2E3E8'],
  /** GlobalPlacePicker: the letters of a city whose photo is not there. They stand in the middle of CityPhoto's sunset,
   *  which runs from '#2A1D22' over '#8E3325' (at 0.62) to orange; this is its colour under their last lower corner, at
   *  0.80 of the way on the 58 by 46 box. */
  sheetCityCode: ['#C4402A'],
  /** The chat fields of the dark Telegraph scheme (telegraphTheme DARK `soft`), where MentionInput stands too. */
  sheetChatDark: ['#1F1F23'],
  /** Only before 2026-12-30: signal at 0x15 on paperRaised, the chip of "Start a chat". */
  sheetPrSignal15: [color.paperRaised, hexA(color.signal, '15')],
} as const satisfies Record<string, readonly string[]>;
export type SheetSurface = keyof typeof SHEET_SURFACES | keyof typeof NESTED_SURFACES; // §33.13: plus the nested sheets' grounds, declared at the tail

export interface SheetPair {
  /** Unique within this module; mediaContrast.test.ts prefixes `sheets.`. */
  id: string;
  fg: string;
  on: SheetSurface;
  kind: Kind;
  at: readonly Needle[];
  /** The fg at e9e0b0404, when §33 changed it. */
  was?: string;
  /** The ground at e9e0b0404, when §33 changed it. */
  wasOn?: SheetSurface;
  /** CommentsSheet only: drawn on the comment list's ground (paperRaised in the sheet, paper in CommentsSection on the post screen). */
  list?: true;
}

const P: SheetPair[] = [];
const add = (p: SheetPair) => P.push(p);

// ═══ The sheet kit — ui/SheetParts, drawn by every sheet below ═════════════════
//
// The header, the rows, the buttons and the messages of a sheet live in one file. A pair names the sheet that draws the
// part, and the line of the kit that colours it.
const SP = SF.sheetParts;
const SP_PAGE: Needle = [SP, /page: \{[^}]*backgroundColor: brand\.paper,/];
const SP_TITLE: Needle = [SP, 'title: { ...voice.section, color: brand.ink },'];
const SP_SUBTITLE: Needle = [SP, /subtitle: \{[^}]*color: brand\.secondary,/];
const SP_ROUND: Needle = [SP, /round: \{[^}]*backgroundColor: brand\.soft,/];
const SP_CLOSE: Needle[] = [SP_ROUND, [SP, '<X size={21} color={brand.ink} strokeWidth={2.3} />']];
const SP_BACK: Needle[] = [SP_ROUND, [SP, '<Icon size={21} color={brand.ink} strokeWidth={2.3} />']];
const SP_HANDLE: Needle = [SP, /handle: \{[^}]*backgroundColor: '#D3D4DA',/];
const SP_ROW: Needle[] = [[SP, 'const ink = danger ? brand.strong : brand.ink;'], [SP, '<Text style={[s.rowLabel, { color: ink }]} numberOfLines={labelLines}>{label}</Text>']];
const SP_ROW_ICON: Needle = [SP, '<Icon size={24} color={ink} strokeWidth={2.1} />'];
const SP_ROW_SUB: Needle = [SP, /rowSub: \{[^}]*color: brand\.secondary,/];
const SP_LABEL: Needle = [SP, /labelText: \{[^}]*color: brand\.ink,/];
const SP_INK: Needle = [SP, "const ink = off ? brand.secondary : tone === 'ink' ? brand.paper : tone === 'danger' ? brand.strong : brand.ink;"];
const SP_BUTTON: Needle[] = [SP_INK, [SP, '<Text style={[s.buttonText, small && s.buttonTextSmall, { color: ink }]}>{label}</Text>']];
const SP_BUTTON_BUSY: Needle[] = [SP_INK, [SP, '{busy ? <ActivityIndicator size="small" color={ink} /> : (\n        <>']];
const SP_MAIN: Needle = [SP, 'main: { backgroundColor: brand.orange, minHeight: 56 },'];
const SP_DARK: Needle = [SP, '  ink: { backgroundColor: brand.ink },'];
const SP_QUIET: Needle = [SP, 'quiet: { backgroundColor: brand.soft },'];
const SP_DANGER: Needle = [SP, 'danger: { backgroundColor: brand.tint },'];
const SP_OFF: Needle[] = [[SP, 'off && s.buttonOff'], [SP, 'buttonOff: { backgroundColor: brand.soft },']]; // nothing to do yet: quiet words on a quiet ground, no longer the whole button at 0.45
const SP_MESSAGE: Needle = [SP, 'messageTitle: { ...voice.card, color: brand.ink },'];
const SP_MESSAGE_TEXT: Needle = [SP, /messageText: \{[^}]*color: brand\.secondary \}/];
const SP_MESSAGE_ICON: Needle[] = [[SP, 'fill={failed ? brand.ink : brand.orange} tilted />'], [SP, '<Icon size={24} color={failed ? brand.accent : brand.ink} strokeWidth={2.2} />']]; // above the words that say it
/** The boxes, chips, tiles and sheets of every form and picker (ui/formKit). */
const FK = 'src/components/ui/formKit.tsx';
const FK_BOX: Needle = [FK, /  box: \{[^}]*backgroundColor: brand\.soft,/];
const FK_ON: Needle = [FK, '  on: { borderColor: brand.ink, backgroundColor: brand.paper },'];
const FK_ERROR: Needle[] = [[FK, /  error: \{[^}]*color: DANGER \}/], [FK, "export const DANGER = '#B3261E';"]];
const FK_HINT: Needle = [FK, /  hint: \{[^}]*color: brand\.secondary \}/];
const FK_CHIP: Needle = [FK, /  chip: \{[^}]*backgroundColor: brand\.soft,/];
const FK_CHIP_ON: Needle = [FK, '  on: { backgroundColor: brand.ink },'];
const FK_CHIP_TEXT: Needle = [FK, /  text: \{ fontSize: 15,[^}]*color: brand\.ink \}/];
const FK_CHIP_TEXT_ON: Needle = [FK, '  textOn: { color: brand.paper },'];
const FK_SMALL: Needle = [FK, /  small: \{[^}]*color: brand\.secondary \}/];
const FK_SMALL_ON: Needle = [FK, '  smallOn: { color: brand.onInk },'];
const FK_BODY: Needle = [FK, /  body: \{[^}]*backgroundColor: brand\.paper,/];
const FK_SECOND: Needle = [FK, /  second: \{[^}]*backgroundColor: brand\.soft,/];
const FK_SECOND_TEXT: Needle = [FK, /  secondText: \{[^}]*color: brand\.ink,/];
/** The rows of every list of suggestions. */
const RL = 'src/platform/input-assistance/components/rowLook.ts';
const RL_TITLE: Needle = [RL, /  title: \{[^}]*color: brand\.ink,/];
const RL_SUBTITLE: Needle = [RL, /  subtitle: \{[^}]*color: color\.mute,/];
const RL_TAG: Needle[] = [[RL, /  tag: \{[^}]*backgroundColor: brand\.soft \}/], [RL, /  tagText: \{[^}]*color: brand\.ink \}/]];
/** The field of a form, as in the settings. */
const FIELD: Needle[] = [['src/components/settings/SettingsUI.tsx', /input: \{[^}]*color: brand\.ink,\s*backgroundColor: brand\.paper,/], ['src/components/settings/SettingsUI.tsx', 'export const fieldBox = st.input;']];

// ═══ CommentsSheet — opened from Media through MediaCommentSheet ═══════════════
const CS = SF.comments;
const CS_SHEET: Needle[] = [[CS, 'style={[sheetLook.page, s.sheet, sheetAnimStyle, sheetWideOverride]}'], SP_PAGE];
const CS_OPENED: Needle = [SF.mediaComments, '<CommentsSheet'];
// Chrome.
add({ id: 'comments.title', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [CS_OPENED, ...CS_SHEET, [CS, '<SheetHeader title="Comments" onClose={doClose} closeLabel="Close comments" />'], SP_TITLE] });
add({ id: 'comments.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[CS, 'closeLabel="Close comments"'], ...SP_CLOSE] });
add({ id: 'comments.handle', fg: '#D3D4DA', on: 'sheetPaperRaised', kind: 'decor', at: [...CS_SHEET, [CS, '<SheetHandle />'], SP_HANDLE, [CS, "hitSlop={14}\n            accessible={false}"]] }); // a grabber hidden from assistive tech; the header's X closes, and scrolling to the top collapses
add({ id: 'comments.empty', fg: brand.ink, was: color.faint, on: 'sheetPaperRaised', kind: 'text', at: [...CS_SHEET, [CS, "'Comments are unavailable right now.' : 'No comments yet. Start the conversation.'"], SP_MESSAGE] });
add({ id: 'comments.emptyIcon', fg: brand.ink, on: 'sheetSignal', kind: 'decor', at: [[CS, '<SheetMessage icon={failed ? WifiOff : MessageCircle} failed={failed}'], ...SP_MESSAGE_ICON] });
add({ id: 'comments.failedIcon', fg: brand.accent, on: 'sheetInk', kind: 'decor', at: [[CS, '<SheetMessage icon={failed ? WifiOff : MessageCircle} failed={failed}'], ...SP_MESSAGE_ICON] });
add({ id: 'comments.notice', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [[CS, /notice: \{[^}]*backgroundColor: brand\.soft \}/], [CS, /noticeText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'comments.noticeNew', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [[CS, 'noticeNew: { backgroundColor: brand.tint },'], [CS, /noticeText: \{[^}]*color: brand\.ink \}/]] });
// A comment and a reply, on the list ground.
add({ id: 'comments.author', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, [CS, /commentAuthor: \{[^}]*color: brand\.ink,/]] });
add({ id: 'comments.time', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, [CS, /commentTime: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'comments.edited', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, [CS, /editedLabel: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'comments.body', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, [CS, /commentText: \{[^}]*color: brand\.ink \}/]] });
// One needle per call site — a comment's body and a reply's — so reverting either one is caught.
const MENTION: Needle[] = [
  [CS, /content=\{commentTx\.translated(?:(?!\/>)[\s\S])*?style=\{s\.commentText\} mentionColor=\{color\.signalStrong\}\n\s*\/>/],
  [CS, /content=\{reply\.body\}(?:(?!\/>)[\s\S])*?style=\{s\.commentText\} mentionColor=\{color\.signalStrong\}\n\s*\/>/],
  [SF.richText, 'style={[_s.mention, mentionColor ? { color: mentionColor } : null]}'],
];
add({ id: 'comments.mention', fg: color.signalStrong, was: color.signal, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, ...MENTION] });
add({ id: 'comments.hashtag', fg: brand.strong, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, [SF.richText, "hashtag: { color: brand.strong, fontWeight: '700' },"]] });
const TX: Needle = [CS, '<TranslationToggle tx={commentTx} />'];
add({ id: 'comments.translation.label', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', list: true, at: [TX, [SF.translation, /labelText: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'comments.translation.toggle', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', list: true, at: [TX, [SF.translation, /toggleText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'comments.translation.spinner', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'decor', list: true, at: [TX, [SF.translation, '<ActivityIndicator size="small" color={brand.secondary} />\n        <Text style={styles.labelText}> Translating…</Text>']] }); // beside its own "Translating…" label
add({ id: 'comments.replyButton', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', list: true, at: [...CS_SHEET, [CS, /replyBtnText: \{[^}]*color: brand\.secondary \}/], [CS, '<Text style={s.replyBtnText}>Reply</Text>'], [CS, '<Text style={s.replyBtnText}>Edit</Text>']] });
add({ id: 'comments.like.idle', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'ui', list: true, at: [[CS, '<StampIcon size={22} active={likedByMe} color={likedByMe ? brand.orange : brand.secondary} />'], [CS, '<StampIcon size={21} active={likedByMe} color={likedByMe ? brand.orange : brand.secondary} />']] });
add({ id: 'comments.like.active', fg: brand.orange, on: 'sheetPaperRaised', kind: 'ui', list: true, at: [[CS, '<StampIcon size={22} active={likedByMe} color={likedByMe ? brand.orange : brand.secondary} />'], [SF.stampIcon, 'const c = colorProp ?? (active ? tokens.signal : tokens.mute);']] });
add({ id: 'comments.likeCount.idle', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', list: true, at: [[CS, /likeCount: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'comments.likeCount.active', fg: color.signalStrong, was: color.signal, on: 'sheetPaperRaised', kind: 'text', list: true, at: [[CS, 'likeCountActive: { color: color.signalStrong },'], [CS, '<Text style={[s.likeCount, likedByMe && s.likeCountActive]}>{likeCount}</Text>']] });
add({ id: 'comments.delete', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'ui', list: true, at: [[CS, '\n                  <Trash2 size={18} color={brand.secondary} strokeWidth={2.1} />'], [CS, '\n                <Trash2 size={18} color={brand.secondary} strokeWidth={2.1} />']] });
add({ id: 'comments.repliesToggle', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', list: true, at: [[CS, /repliesToggleText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'comments.repliesThread', fg: '#D3D4DA', on: 'sheetPaperRaised', kind: 'decor', list: true, at: [[CS, /thread: \{[^}]*backgroundColor: '#D3D4DA' \}/]] }); // the short line before "View replies"
add({ id: 'comments.repliesLoading', fg: brand.ink, on: 'sheetPaperRaised', kind: 'ui', list: true, at: [[CS, '<ActivityIndicator size="small" color={brand.ink} />']] });
add({ id: 'comments.repliesEmpty', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', list: true, at: [[CS, /repliesEmptyText: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'comments.verified', fg: brand.ink, on: 'sheetPaperRaised', kind: 'ui', list: true, at: [[CS, '{comment.author.verified ? <VerifiedStamp size="sm" /> : null}'], [SF.verified, "const ink = dark ? 'rgba(250,249,246,0.92)' : brand.ink;"]] });
// Grounds a comment row paints itself.
add({ id: 'comments.avatarInitials', fg: '#FFFFFF', on: 'sheetInk', kind: 'text', at: [[CS, 'size={size} bg={brand.ink} thumbnailWidth={size * 3} />'], ['src/components/ui/DisplayMediaImage.tsx', "initials: { color: '#fff', fontWeight: '700' },"]] });
const EDIT_INPUT: Needle = [CS, /inlineEditInput: \{[^}]*backgroundColor: brand\.soft,[^}]*color: brand\.ink,/];
add({ id: 'comments.inlineEdit.text', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [EDIT_INPUT] });
add({ id: 'comments.inlineSave.label', fg: brand.ink, was: color.onInk, on: 'sheetSignal', kind: 'text', at: [[CS, 'small label="Save"'], SP_MAIN, ...SP_BUTTON] });
add({ id: 'comments.inlineSave.spinner', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [[CS, 'busy={editSaving}'], SP_MAIN, ...SP_BUTTON_BUSY] });
add({ id: 'comments.inlineCancel', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [[CS, '<SheetButton small tone="quiet" label="Cancel"'], SP_QUIET, ...SP_BUTTON] });
add({ id: 'comments.disabledBanner', fg: brand.ink, was: MUTE_BEFORE, on: 'sheetSoft', wasOn: 'sheetHaze', kind: 'text', at: [[CS, 'disabledBanner: { backgroundColor: brand.soft,'], [CS, /disabledText: \{[^}]*color: brand\.ink \}/]] });
// The composer: the same one in the sheet and under a post.
add({ id: 'comments.replyContext.text', fg: brand.ink, was: color.faint, on: 'sheetPaper', kind: 'text', at: [...CS_SHEET, [CS, /replyContextText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'comments.replyContext.close', fg: brand.ink, was: color.faint, on: 'sheetSoft', wasOn: 'sheetPaper', kind: 'ui', at: [[CS, /replyCancel: \{[^}]*backgroundColor: brand\.soft,/], [CS, '<X size={17} color={brand.ink} strokeWidth={2.4} />']] });
const BOX: Needle = [CS, /box: \{[^}]*borderColor: 'transparent', backgroundColor: brand\.soft,/];
const BOX_ON: Needle = [CS, 'boxOn: { borderColor: brand.ink, backgroundColor: brand.paper },'];
const INPUT: Needle = [CS, /input: \{[^}]*color: brand\.ink,/];
add({ id: 'comments.input.text', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [BOX_ON, INPUT] });
add({ id: 'comments.input.textIdle', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [BOX, INPUT] });
add({ id: 'comments.input.placeholder', fg: brand.secondary, was: color.faint, on: 'sheetSoft', wasOn: 'sheetPaper', kind: 'text', at: [BOX, INPUT, [CS, "'Add a comment…'}\n                placeholderTextColor={brand.secondary}"]] });
add({ id: 'comments.input.focus', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [BOX_ON, [CS, '<View style={[s.box, focused && s.boxOn]}>']] });
/** The red of every form's mistakes. */
const DANGER = '#B3261E';
const CAP: Needle[] = [[CS, '<MentionInput'], [SF.mentionInput, /capWarning: \{\s*\.\.\.field\.error,/], ...FK_ERROR];
add({ id: 'comments.capWarning', fg: DANGER, was: color.signal, on: 'sheetSoft', wasOn: 'sheetPaperRaised', kind: 'text', at: [BOX, ...CAP] }); // inside the box, above the words
add({ id: 'comments.capWarning.typing', fg: DANGER, was: color.signal, on: 'sheetPaper', wasOn: 'sheetPaperRaised', kind: 'text', at: [BOX_ON, ...CAP] });
add({ id: 'comments.draftError', fg: color.signalStrong, on: 'sheetPaperRaised', kind: 'text', at: [...CS_SHEET, [CS, /draftError: \{[^}]*color: color\.signalStrong,/]] });
add({ id: 'comments.typing', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...CS_SHEET, [CS, /typing: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'comments.discardDraft', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...CS_SHEET, [CS, /discardText: \{[^}]*color: brand\.secondary \}/]] });
const SEND: Needle = [CS, "sendBtn: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },"];
add({ id: 'comments.send.icon', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [SEND, [CS, '<ArrowUp size={22} color={written ? brand.ink : brand.secondary} strokeWidth={2.6} />']] });
add({ id: 'comments.send.disabled', fg: brand.secondary, on: 'sheetSendOff', kind: 'decor', at: [[CS, "sendBtnDisabled: { backgroundColor: '#E6E7EC' },"]] }); // disabled until there is text (1.4.3)
add({ id: 'comments.send.spinner', fg: brand.ink, on: 'sheetSendOff', kind: 'ui', at: [[CS, "sendBtnDisabled: { backgroundColor: '#E6E7EC' },"], [CS, '{submitting ? (\n                <ActivityIndicator size="small" color={brand.ink} />']] });
// MentionSuggestionList, above the input, on a paper panel of its own.
const ML = SF.mentionList;
const ML_PANEL: Needle = [ML, 'container: { backgroundColor: brand.paper,'];
add({ id: 'comments.mentions.name', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [[CS, '<MentionSuggestionList'], ML_PANEL, [ML, '<Text style={rowLook.title} numberOfLines={1}>\n'], [ML, '<Text style={rowLook.title} numberOfLines={1}>#{item.slug}</Text>'], RL_TITLE] });
add({ id: 'comments.mentions.sub', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [ML_PANEL, [ML, '<Text style={rowLook.subtitle} numberOfLines={1}>{item.subtitle}</Text>'], RL_SUBTITLE] });
add({ id: 'comments.mentions.empty', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [ML_PANEL, [ML, '<Text style={rowLook.note}>No results</Text>'], [RL, /  note: \{[^}]*color: color\.mute \}/]] });
add({ id: 'comments.mentions.loading', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [ML_PANEL, [ML, '<ActivityIndicator size="small" color={brand.ink} />']] });
add({ id: 'comments.mentions.type', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [ML_PANEL, [ML, '<Text style={rowLook.subtitle}>{typeLabel(item.type)}</Text>'], RL_SUBTITLE] });
add({ id: 'comments.mentions.hashtag', fg: color.mute, was: color.signal, on: 'sheetPaper', wasOn: 'sheetPrSignal15', kind: 'text', at: [ML_PANEL, [ML, '<Text style={rowLook.subtitle}>Hashtag</Text>'], RL_SUBTITLE] });
add({ id: 'comments.mentions.pressed', fg: color.mute, on: 'sheetSoft', kind: 'text', at: [[ML, 'pressed && rowLook.rowActive'], [RL, 'rowActive: { backgroundColor: brand.soft },'], RL_SUBTITLE] });
add({ id: 'comments.mentions.typeIcon', fg: brand.ink, on: 'sheetPaper', kind: 'decor', at: [ML_PANEL, [ML, 'const iconColor = brand.ink;']] }); // the word for the type stands at the end of the row

// ═══ ShareSheet — Watch's send sheet and the World shell's Telegraph share ═════
const SH = SF.share;
const FC = SF.shareFaces;
const SH_SHEET: Needle[] = [[SF.portavaSheet, 'sheetLook.page,'], SP_PAGE];
const SH_OPENED: Needle = [SH, '<PortavaSheet'];
add({ id: 'share.title', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [SH_OPENED, ...SH_SHEET, [SH, '<SheetHeader title={shareTitle} onClose={handleClose} />'], SP_TITLE] });
add({ id: 'share.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[SH, '<SheetHeader title={shareTitle} onClose={handleClose} />'], ...SP_CLOSE] });
add({ id: 'share.option.label', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, 'label="Copy Link"'], ...SP_ROW] });
add({ id: 'share.option.sub', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, 'sub="Open share menu"'], SP_ROW_SUB] });
add({ id: 'share.option.shareIcon', fg: brand.ink, on: 'sheetPaperRaised', kind: 'decor', at: [[SH, '<ActionShareIcon color={brand.ink} />']] }); // beside "Share Post"
add({ id: 'share.option.linkIcon', fg: brand.ink, on: 'sheetPaperRaised', kind: 'decor', at: [[SH, 'icon={Link}'], SP_ROW_ICON] }); // beside "Copy Link"
add({ id: 'share.sectionHeader', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [[SH, '<SheetLabel>Share in app</SheetLabel>'], SP_LABEL] });
add({ id: 'share.unavailable', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, /unavailable: \{[^}]*color: brand\.ink,/]] });
add({ id: 'share.option.chat', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [[SH, 'label="Send in a chat"'], SP_MAIN, ...SP_BUTTON] });
// The picker.
add({ id: 'share.back', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[SH, '<SheetHeader title="Send to" onBack={closePicker} onClose={handleClose} />'], ...SP_BACK] });
const NOTE: Needle[] = [[SH, '<ShareNote saved="" value={caption} onChangeText={setCaption} />'], [FC, 'note: { ...fieldBox,'], ...FIELD];
add({ id: 'share.caption.text', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: NOTE });
add({ id: 'share.caption.placeholder', fg: brand.secondary, was: color.faint, on: 'sheetPaper', kind: 'text', at: [...NOTE, [FC, 'placeholder="Add a note (optional)…"\n      placeholderTextColor={brand.secondary}']] });
const SEARCH: Needle = [FC, /search: \{[^}]*borderColor: 'transparent', backgroundColor: brand\.soft \}/];
const SEARCH_ON: Needle = [FC, 'searchOn: { borderColor: brand.ink, backgroundColor: brand.paper },'];
add({ id: 'share.search.text', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [SEARCH_ON, [FC, /searchInput: \{[^}]*color: brand\.ink,/]] });
add({ id: 'share.search.placeholder', fg: brand.secondary, was: color.faint, on: 'sheetSoft', wasOn: 'sheetPaper', kind: 'text', at: [SEARCH, [FC, 'placeholder="Search chats or find someone…"\n        placeholderTextColor={brand.secondary}']] });
add({ id: 'share.search.icon', fg: brand.ink, on: 'sheetSoft', kind: 'decor', at: [SEARCH, [FC, '<Search size={20} color={brand.ink} strokeWidth={2.3} />']] }); // beside the placeholder
add({ id: 'share.search.clear', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [SEARCH_ON, [FC, '<X size={18} color={brand.ink} strokeWidth={2.4} />']] });
add({ id: 'share.search.focus', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [SEARCH_ON, [FC, '<View style={[s.search, focused && s.searchOn]}>']] });
add({ id: 'share.newThread.label', fg: brand.ink, was: color.signal, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, '<NewTelegraphRow'], [FC, /name: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'share.newThread.sub', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [FC, /sub: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'share.newThread.icon', fg: brand.paper, on: 'sheetInk', kind: 'decor', at: [[FC, /newFace: \{[^}]*backgroundColor: brand\.ink,/], [FC, '<Plus size={28} color={brand.paper} strokeWidth={2.4} />']] }); // above "New Telegraph"
add({ id: 'share.empty.icon', fg: brand.ink, on: 'sheetSignal', kind: 'decor', at: [[SH, '<SheetMessage icon={MessageCircle} title="No existing chats yet." />'], ...SP_MESSAGE_ICON] }); // above its own label
add({ id: 'share.empty.label', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, '<SheetMessage icon={MessageCircle} title="No existing chats yet." />'], SP_MESSAGE] });
add({ id: 'share.empty.hint', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, 'text="Try another name or @username. Your own account is not included."'], SP_MESSAGE_TEXT] });
add({ id: 'share.failed.retry', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [[SH, "action={{ label: 'Try again', accessibilityLabel: 'Retry loading chats',"], SP_DARK, ...SP_BUTTON] });
// A chat as a portrait, idle and chosen, with its Avatar.
add({ id: 'share.thread.name', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [SH, '<ChatFaces threads={filteredThreads}'], [FC, /faceName: \{[^}]*color: brand\.ink,/]] });
add({ id: 'share.thread.sub', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...SH_SHEET, [FC, /faceKind: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'share.thread.ring', fg: brand.orange, on: 'sheetPaperRaised', kind: 'ui', at: [...SH_SHEET, [FC, /ring: \{[^}]*borderColor: brand\.orange \}/], [FC, '{selected ? <View pointerEvents="none" style={s.ring} /> : null}']] });
add({ id: 'share.thread.check', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [[FC, '<TicketShape width={36} height={26} tilted />'], ['src/components/ui/Ticket.tsx', 'export function TicketShape({ width, height, fill = brand.orange,'], [FC, '<Check size={17} color={brand.ink} strokeWidth={3} />']] });
const AV = SF.avatar;
const AV_FALLBACK: Needle = [AV, /fallback: \{\s*backgroundColor: color\.haze,/];
add({ id: 'share.avatar.initials', fg: color.ink, on: 'sheetHaze', kind: 'text', at: [[FC, "kind={thread.threadType === 'trip' ? 'trip' : thread.threadType === 'circle' ? 'circle' : 'person'}"], AV_FALLBACK, [AV, "initial: { ...t.small, fontWeight: '700', color: color.ink },"]] });
add({ id: 'share.avatar.glyph', fg: color.signal, on: 'sheetHaze', kind: 'decor', at: [AV_FALLBACK, [AV, 'const tint = selected ? color.onInk : color.signal;']] }); // the trip / circle glyph, above the thread's name and its "Trip chat" / "Circle" line
add({ id: 'share.people', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [[SH, '<SheetLabel>People</SheetLabel>'], SP_LABEL] });
add({ id: 'share.nobody', fg: brand.secondary, on: 'sheetPaper', kind: 'text', at: [...SH_SHEET, [SH, /nobody: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'share.startChat', fg: brand.paper, was: color.signal, on: 'sheetInk', wasOn: 'sheetPrSignal15', kind: 'text', at: [[FC, /send: \{[^}]*backgroundColor: brand\.ink \}/], [FC, /sendText: \{[^}]*color: brand\.paper \}/]] });
// Send.
add({ id: 'share.send.label', fg: brand.ink, was: color.onInk, on: 'sheetSignal', kind: 'text', at: [[SH, 'label="Send"'], SP_MAIN, ...SP_BUTTON] });
add({ id: 'share.send.icon', fg: brand.ink, on: 'sheetSignal', kind: 'decor', at: [[SH, 'icon={Send}'], SP_MAIN, SP_INK] }); // beside "Send"
add({ id: 'share.send.spinner', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [[SH, 'busy={sending}'], SP_MAIN, ...SP_BUTTON_BUSY] });
add({ id: 'share.send.disabled', fg: brand.secondary, on: 'sheetSoft', kind: 'text', at: [[SH, 'disabled={!selectedId || sending || !shareUrl}'], ...SP_OFF, ...SP_BUTTON] }); // until a chat is chosen: 1.4.3 asks for nothing here, and it can still be read

// ═══ GlobalPlacePicker — the add-gem sheet's place field ══════════════════════
const PP = SF.placePicker;
const PP_SHEET: Needle = [PP, /sheet: \{[^}]*\n    backgroundColor: color\.paper,/];
const PP_OPENED: Needle = ['src/components/media/AddGemForm.tsx', '<GlobalPlacePicker'];
add({ id: 'placePicker.title', fg: color.ink, on: 'sheetPaper', kind: 'text', at: [PP_OPENED, PP_SHEET, [PP, 'title: { ...voice.section, color: color.ink, flex: 1 },']] });
add({ id: 'placePicker.close', fg: color.ink, on: 'sheetSoft', kind: 'ui', at: [[PP, /closeBtn: \{[^}]*backgroundColor: brand\.soft \}/], [PP, '<X size={22} strokeWidth={2.3} color={color.ink} />']] });
const PP_SEARCH: Needle = [PP, /searchRow: \{[^}]*backgroundColor: color\.paper,/];
add({ id: 'placePicker.search.text', fg: color.ink, on: 'sheetPaper', kind: 'text', at: [PP_SEARCH, [PP, /  input: \{[^}]*color: color\.ink \}/]] });
add({ id: 'placePicker.search.placeholder', fg: color.mute, was: color.faint, on: 'sheetPaper', wasOn: 'sheetPaperRaised', kind: 'text', at: [PP_SEARCH, [PP, "placeholder={placeholder ?? (cityMode ? 'Search cities…' : 'Search cities, hotels, landmarks…')}\n              placeholderTextColor={color.mute}"]] });
add({ id: 'placePicker.search.icon', fg: color.ink, on: 'sheetPaper', kind: 'decor', at: [PP_SEARCH, [PP, '<Search size={21} strokeWidth={2.4} color={color.ink} />']] }); // beside the placeholder
add({ id: 'placePicker.search.loading', fg: color.signal, on: 'sheetPaper', kind: 'ui', at: [PP_SEARCH, [PP, '{(searching || googleLoading || assistLoading) && <ActivityIndicator size="small" color={color.signal} />}']] });
add({ id: 'placePicker.search.clear', fg: color.mute, on: 'sheetPaper', kind: 'ui', at: [PP_SEARCH, [PP, '<X size={18} strokeWidth={2.3} color={color.mute} />']] });
add({ id: 'placePicker.search.outline', fg: color.ink, on: 'sheetPaper', kind: 'ui', at: [PP_SHEET, PP_SEARCH, [PP, 'borderWidth: 2, borderColor: color.ink,']] }); // the field has no fill of its own any more: its outline is what shows it
add({ id: 'placePicker.paste.label', fg: color.signalStrong, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, "pasteText: { ...t.small, color: color.signalStrong, fontWeight: '600' },"], [PP, '<Text style={s.pasteText}>Paste a booking, address or map link</Text>'], [PP, /  pasteRow: \{(?:(?!backgroundColor)[^}])*\}/]] });
add({ id: 'placePicker.paste.icon', fg: color.signal, on: 'sheetPaper', kind: 'decor', at: [PP_SHEET, [PP, '<ClipboardPaste size={18} strokeWidth={2.2} color={color.signal} />']] }); // beside its words
add({ id: 'placePicker.gpsMessage', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, 'gpsMsg: { ...t.small, color: color.mute, paddingHorizontal: space.xl, paddingBottom: space.sm },']] });
add({ id: 'placePicker.section', fg: color.ink, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, /sectionLabel: \{[^}]*color: color\.ink \}/]] });
add({ id: 'placePicker.sectionIcon', fg: color.ink, on: 'sheetPaper', kind: 'decor', at: [[PP, '<TrendingUp size={18} strokeWidth={2.3} color={color.ink} />']] }); // beside "Popular on Portava"
add({ id: 'placePicker.attribution', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, /googleAttribText: \{\s*\.\.\.t\.small,\s*color: color\.mute,/]] });
const PP_ERROR: Needle = [PP, /errorRow: \{[^}]*backgroundColor: color\.paperRaised,/];
add({ id: 'placePicker.error.title', fg: color.ink, on: 'sheetPaperRaised', kind: 'text', at: [PP_ERROR, [PP, "errorTitle: { ...t.body, color: color.ink, fontWeight: '600' },"]] });
add({ id: 'placePicker.error.sub', fg: color.mute, on: 'sheetPaperRaised', kind: 'text', at: [PP_ERROR, [PP, 'rowSub: { ...t.small, color: color.mute, marginTop: 1 },']] });
add({ id: 'placePicker.error.retry', fg: color.signalStrong, was: color.signal, on: 'sheetPaperRaised', kind: 'text', at: [PP_ERROR, [PP, "retryText: { ...t.small, color: color.signalStrong, fontWeight: '700' },"]] });
add({ id: 'placePicker.error.retryIcon', fg: color.signal, on: 'sheetPaperRaised', kind: 'decor', at: [PP_ERROR, [PP, '<RefreshCw size={16} strokeWidth={2.2} color={color.signal} />']] }); // beside "Retry"
add({ id: 'placePicker.error.retryOutline', fg: color.signal, on: 'sheetPaperRaised', kind: 'decor', at: [PP_ERROR, [PP, 'borderRadius: radius.pill, borderWidth: 1, borderColor: color.signal,']] }); // "Retry" names the button
// The rows, on the paper sheet. Their icons stand on it too: the coloured discs behind them are gone.
const PP_ICON: Needle = [PP, /  rowIcon: \{(?:(?!backgroundColor)[^}])*\}/];
add({ id: 'placePicker.gps.name', fg: color.signalStrong, was: color.signal, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, "<Text style={[s.rowName, { color: color.signalStrong }]}>Use my current location</Text>"]] });
add({ id: 'placePicker.row.sub', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, 'rowSub: { ...t.small, color: color.mute, marginTop: 1 },']] });
add({ id: 'placePicker.gps.icon', fg: color.signal, on: 'sheetPaper', kind: 'decor', at: [PP_ICON, [PP, ': <Navigation size={22} strokeWidth={2.2} color={color.signal} />}']] }); // beside "Use my current location"
add({ id: 'placePicker.gps.loading', fg: color.signalStrong, on: 'sheetPaper', kind: 'ui', at: [PP_ICON, [PP, "{gpsState === 'loading'\n                        ? <ActivityIndicator size=\"small\" color={color.signalStrong} />"]] });
add({ id: 'placePicker.row.name', fg: color.ink, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, /  rowName: \{[^}]*color: color\.ink, fontWeight: '700' \}/]] });
add({ id: 'placePicker.custom.icon', fg: color.signal, on: 'sheetPaper', kind: 'decor', at: [PP_ICON, [PP, ': <MapPin size={22} strokeWidth={2.2} color={color.signal} />}']] }); // beside "Use «query»"
add({ id: 'placePicker.custom.loading', fg: color.signalStrong, on: 'sheetPaper', kind: 'ui', at: [PP_ICON, [PP, '{resolvingId != null\n                        ? <ActivityIndicator size="small" color={color.signalStrong} />']] });
add({ id: 'placePicker.row.icon', fg: color.ink, on: 'sheetPaper', kind: 'decor', at: [PP_ICON, [PP, "{icon === 'pin' && <MapPin size={22} strokeWidth={2.1} color={color.ink} />}"], [PP, "{icon === 'clock' && <Clock size={22} strokeWidth={2.1} color={color.ink} />}"]] }); // beside the place's name
add({ id: 'placePicker.row.nearIcon', fg: color.signal, on: 'sheetPaper', kind: 'decor', at: [PP_ICON, [PP, "{icon === 'near' && <Navigation size={22} strokeWidth={2.2} color={color.signal} />}"]] }); // beside the place's name, under "Near You"
add({ id: 'placePicker.row.cityCode', fg: color.paper, on: 'sheetCityCode', kind: 'text', at: [[PP, /  rowCode: \{[^}]*color: color\.paper \}/], [PP, "<CityPhoto city={place.name} shade=\"none\" width={220} height={180} style={s.rowPhoto}"], [PP, "rowPhoto: { width: 58, height: avatar.s46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },"],
  ['src/components/ui/CityPhoto.tsx', "colors={['#2A1D22', '#8E3325', brand.orange]} locations={[0, 0.62, 1]} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }}"]] });
add({ id: 'placePicker.row.resolving', fg: color.signal, on: 'sheetPaper', kind: 'ui', at: [PP_SHEET, [PP, '{resolving && <ActivityIndicator size="small" color={color.signal} />}']] });
add({ id: 'placePicker.empty', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [PP_SHEET, [PP, "emptyText: { ...t.body, color: color.mute, textAlign: 'center' },"]] });

// ═══ PlanPickerController — "Add to Trip Plan" ════════════════════════════════
const PL = SF.planPicker;
const TK = SF.sheetTicket;
const PL_SHEET: Needle[] = [[PL, 'style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}'], SP_PAGE];
const PL_OPENED: Needle = ['src/features/media/components/MediaActionRail.tsx', 'usePlanPicker'];
add({ id: 'planPicker.title', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [PL_OPENED, ...PL_SHEET, [PL, 'title="Add to Trip Plan"'], SP_TITLE] });
add({ id: 'planPicker.subtitle', fg: brand.secondary, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, "subtitle={source ? [source.title, source.city].filter(Boolean).join(', ') : null}"], SP_SUBTITLE] });
add({ id: 'planPicker.back', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[PL, 'backLabel="Back to trip selection"'], ...SP_BACK] });
add({ id: 'planPicker.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[PL, 'closeLabel="Close plan picker"'], ...SP_CLOSE] });
add({ id: 'planPicker.error', fg: brand.strong, was: color.signal, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, /error: \{[^}]*color: brand\.strong,/]] });
add({ id: 'planPicker.empty', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, 'title="No trips with edit access yet."'], SP_MESSAGE] });
add({ id: 'planPicker.emptyHint', fg: brand.secondary, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, 'text="Create a trip or ask the trip owner to grant you edit permission."'], SP_MESSAGE_TEXT] });
add({ id: 'planPicker.retry', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [[PL, "failed title={tripsLoadError} action={{ label: 'Try again',"], SP_DARK, ...SP_BUTTON] });
add({ id: 'planPicker.pickLabel', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, '<SheetLabel style={s.first}>Pick a trip</SheetLabel>'], SP_LABEL] });
const TK_TICKET: Needle[] = [[PL, '<SheetTicket'], [TK, /ticket: \{[^}]*backgroundColor: brand\.tint \}/]];
add({ id: 'planPicker.trip.title', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [...TK_TICKET, [TK, /title: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'planPicker.trip.meta', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [...TK_TICKET, [TK, /sub: \{[^}]*color: brand\.ink,/]] });
add({ id: 'planPicker.trip.mark', fg: brand.paper, on: 'sheetInk', kind: 'decor', at: [[TK, /mark: \{[^}]*backgroundColor: brand\.ink,/], [TK, 'color={done ? brand.ink : brand.paper} strokeWidth={2.6} />']] }); // the arrow at the end of the trip's ticket
add({ id: 'planPicker.create.label', fg: brand.ink, was: color.signal, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, '<SheetNewTicket label="Create new trip"'], [TK, /freshText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'planPicker.create.icon', fg: brand.paper, on: 'sheetInk', kind: 'decor', at: [[TK, '<View style={s.mark}><Plus size={21} color={brand.paper} strokeWidth={2.6} /></View>']] }); // beside "Create new trip"
const PL_CHIP: Needle = [PL, /chosen: \{[^}]*backgroundColor: brand\.tint,/];
add({ id: 'planPicker.selectedTrip', fg: brand.ink, was: color.signal, on: 'sheetTint', wasOn: 'sheetPaper', kind: 'text', at: [PL_CHIP, [PL, /chosenText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'planPicker.selectedTripIcon', fg: brand.ink, on: 'sheetTint', kind: 'decor', at: [PL_CHIP, [PL, '<Ticket size={20} color={brand.ink} strokeWidth={2.2} />']] }); // beside the trip's title
add({ id: 'planPicker.fieldLabel', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, /fieldLabel: \{[^}]*color: brand\.ink,/]] });
add({ id: 'planPicker.fieldOptional', fg: brand.secondary, on: 'sheetPaper', kind: 'text', at: [...PL_SHEET, [PL, "fieldOpt: { fontWeight: '400', color: brand.secondary },"]] });
// DatePickerField — a soft box; white inside a ring of ink while its wheel is open.
const DF = SF.dateField;
const DF_USED: Needle = [PL, '<DatePickerField']; // resolved to DateTimePickerField.tsx by the consumer scan in sharedSheetContrast.consumers.test.ts
const DF_BOX: Needle[] = [[DF, 'style={({ pressed }) => [field.box, field.row, s.field, show && field.on, pressed && choice.pressed]}'], FK_BOX];
const DF_WORDS: Needle = [DF, '<Text style={[field.text, s.fieldText, !value && field.empty]}>'];
const DF_EMPTY: Needle[] = [DF_WORDS, [FK, "  empty: { fontWeight: '500', color: brand.secondary },"]];
const DF_ICON: Needle = [DF, '<Icon size={20} color={value ? brand.ink : brand.secondary} strokeWidth={2.2} />'];
add({ id: 'planPicker.date.value', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [DF_USED, ...DF_BOX, DF_WORDS, [FK, /  text: \{ fontSize: 16,[^}]*color: brand\.ink \}/]] });
add({ id: 'planPicker.date.placeholder', fg: brand.secondary, was: color.faint, on: 'sheetSoft', wasOn: 'sheetPaper', kind: 'text', at: [DF_USED, ...DF_BOX, ...DF_EMPTY] });
add({ id: 'planPicker.date.placeholderOpen', fg: brand.secondary, on: 'sheetPaper', kind: 'text', at: [DF_USED, ...DF_BOX, FK_ON, ...DF_EMPTY] });
add({ id: 'planPicker.date.icon', fg: brand.secondary, was: color.faint, on: 'sheetSoft', wasOn: 'sheetPaper', kind: 'decor', at: [...DF_BOX, DF_ICON] }); // beside the placeholder or the value
add({ id: 'planPicker.date.iconSet', fg: brand.ink, on: 'sheetSoft', kind: 'decor', at: [...DF_BOX, DF_ICON] });
add({ id: 'planPicker.date.clear', fg: brand.ink, on: 'sheetClear', kind: 'ui', at: [[DF, 'style={field.clear}'], [DF, '<X size={16} color={brand.ink} strokeWidth={2.4} />'], [FK, /  clear: \{[^}]*backgroundColor: '#E2E3E8' \}/]] });
add({ id: 'planPicker.date.openOutline', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [...DF_BOX, FK_ON] }); // the open state
add({ id: 'planPicker.date.done', fg: brand.paper, was: color.signal, on: 'sheetInk', wasOn: 'sheetPaper', kind: 'text', at: [[DF, 'done: { backgroundColor: brand.ink },'], [DF, 'doneText: { color: brand.paper },'], [DF, '<Text style={[sheet.secondText, s.doneText]}>Done</Text>']] }); // iOS, below the open wheel
// LockTypeSelector — the chips of every form, and a hint below them.
const LT = SF.lockType;
const LT_USED: Needle = [PL, '<LockTypeSelector value={lockType} onChange={setLockType} />'];
const LT_CHIP: Needle[] = [[LT, 'style={({ pressed }) => [choice.chip, active && choice.on, pressed && choice.pressed]}'], [LT, '<Text style={[choice.text, active && choice.textOn]}>{LOCK_LABEL[lt]}</Text>']];
add({ id: 'planPicker.lock.chip', fg: brand.ink, was: MUTE_BEFORE, on: 'sheetSoft', wasOn: 'sheetHaze', kind: 'text', at: [LT_USED, ...LT_CHIP, FK_CHIP, FK_CHIP_TEXT] });
add({ id: 'planPicker.lock.chipActive', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [LT_USED, ...LT_CHIP, FK_CHIP_ON, FK_CHIP_TEXT_ON] });
add({ id: 'planPicker.lock.selectedFill', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [LT_USED, ...PL_SHEET, ...LT_CHIP, FK_CHIP_ON] });
add({ id: 'planPicker.lock.chipFill', fg: brand.soft, on: 'sheetPaper', kind: 'decor', at: [LT_USED, ...LT_CHIP, FK_CHIP] }); // each chip's label names it
add({ id: 'planPicker.lock.hint', fg: brand.secondary, was: color.faint, on: 'sheetPaper', kind: 'text', at: [LT_USED, ...PL_SHEET, [LT, '<Text style={field.hint}>{LOCK_HINT[value]}</Text>'], FK_HINT] });
// Confirm, and the toast.
const CONFIRM: Needle[] = [[PL, '<SheetButton label="Add to Plan"'], SP_MAIN];
add({ id: 'planPicker.confirm.label', fg: brand.ink, was: color.onInk, on: 'sheetSignal', kind: 'text', at: [...CONFIRM, ...SP_BUTTON] });
add({ id: 'planPicker.confirm.spinner', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [...CONFIRM, [PL, 'busy={submitting}'], ...SP_BUTTON_BUSY] });
add({ id: 'planPicker.toast', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [[PL, /toast: \{[^}]*backgroundColor: brand\.ink,/], [PL, /toastText: \{[^}]*color: brand\.paper \}/]] });
add({ id: 'planPicker.toastIcon', fg: brand.accent, on: 'sheetInk', kind: 'decor', at: [[PL, '<Check size={20} color={brand.accent} strokeWidth={2.6} />']] }); // beside the toast's text

// ═══ DisambiguationSheet — CreationAssist's "See all" in the add-gem sheet ═════
const DS = SF.disambiguation;
const ER = SF.entityRow;
const DS_SHEET: Needle[] = [[DS, '<View style={[sheet.body, styles.sheet]} onAccessibilityEscape={onClose}>'], FK_BODY];
const DS_OPENED: Needle = ['src/platform/input-assistance/creation/CreationAssist.tsx', '<DisambiguationSheet'];
const DS_SECOND: Needle[] = [[DS, 'style={({ pressed }) => [sheet.second, pressed && choice.pressed]}'], FK_SECOND];
add({ id: 'disambiguation.title', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [DS_OPENED, ...DS_SHEET, [DS, '<Text style={[sheet.title, styles.title]} accessibilityRole="header">'], [FK, /  title: \{ \.\.\.voice\.section,[^}]*color: brand\.ink \}/]] });
add({ id: 'disambiguation.row.title', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...DS_SHEET, [ER, '<Text style={rowLook.title} numberOfLines={lines} testID="ia-row-title">'], RL_TITLE] });
add({ id: 'disambiguation.row.subtitle', fg: color.mute, on: 'sheetPaper', kind: 'text', at: [...DS_SHEET, [ER, '<Text style={rowLook.subtitle} numberOfLines={lines} testID="ia-row-subtitle">'], RL_SUBTITLE] });
add({ id: 'disambiguation.row.reason', fg: brand.secondary, was: color.faint, on: 'sheetPaper', wasOn: 'sheetPaperRaised', kind: 'text', at: [...DS_SHEET, [DS, '<EntitySuggestionRow key={c.id} suggestion={c} onPress={onSelect} reasonColor={brand.secondary} />'], [ER, 'reasonColor === undefined ? rowLook.subtitle : [rowLook.subtitle, { color: reasonColor }]']] });
add({ id: 'disambiguation.row.badge', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [[ER, '<View key={b.id} style={rowLook.tag} testID={`ia-badge-${b.id}`}>'], ...RL_TAG] });
add({ id: 'disambiguation.row.fresh', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [[ER, /<View style=\{rowLook\.tag\}>\s*<Text style=\{rowLook\.tagText\} numberOfLines=\{1\}>\s*\{fresh\}/], ...RL_TAG] });
add({ id: 'disambiguation.row.icon', fg: brand.ink, on: 'sheetPaper', kind: 'decor', at: [...DS_SHEET, [ER, '{leading ?? <EntityIcon entityType={suggestion.entityType} />}'], ['src/platform/input-assistance/components/entityIcon.tsx', 'tint = brand.ink,']] }); // beside the row's title
add({ id: 'disambiguation.searchInstead', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [...DS_SECOND, [DS, '<Text style={sheet.secondText} numberOfLines={1}>'], FK_SECOND_TEXT] });
add({ id: 'disambiguation.searchInsteadIcon', fg: brand.ink, on: 'sheetSoft', kind: 'decor', at: [...DS_SECOND, [DS, '<Search size={iconToken.s20} strokeWidth={2.4} color={brand.ink} />']] }); // beside "Search «query» instead"

/** Every pair of the five sheets as they render when opened from Media. */
export const MEDIA_SHEET_PAIRS: readonly SheetPair[] = P;

// ═══ census-media §33.13 — the nested sheets, appended at the TAIL so the lines §33 cites do not move ═══
//
// The owner's H7 ruling reaches every surface a user meets in the Media flow. From the five sheets
// above, these open ON TOP of the flow without leaving it (a navigation to another screen leaves it):
//   - TagPreviewSheet: long-press an @mention or #hashtag in a comment (RichText);
//   - ProfilePreviewCard: tap a comment's author;
//   - EngagementUserListSheet: tap a comment's like count;
//   - ReportSheet: long-press a comment, then Report — its three steps, and for a safety concern the
//     photo button (MediaPickerButton), the source sheet it opens (MediaSourceSheet) and the picked
//     photo's card (MediaAttachmentTray, one image: no cover, reorder or alt text for this policy).
// OS-drawn UI (Alert dialogs, the camera and photo library, Settings, the browser) is not paired.
// The add(...) calls below push into the same array MEDIA_SHEET_PAIRS exports, so both suites read them.

/** Files of the nested sheets and what they draw, relative to the standalone app root. */
export const SF_NESTED = {
  tagPreview: 'src/components/TagPreviewSheet.tsx',
  profilePreview: 'src/components/ProfilePreviewCard.tsx',
  avatarImage: 'src/components/ui/DisplayMediaImage.tsx',
  likers: 'src/components/EngagementUserListSheet.tsx',
  report: 'src/components/ReportSheet.tsx',
  photoButton: 'src/components/ui/MediaPickerButton.tsx',
  sourceSheet: 'src/components/ui/MediaSourceSheet.tsx',
  tray: 'src/components/ui/MediaAttachmentTray.tsx',
} as const;

/** The literal a bottom layer uses for "any photograph": floored over a 16-level grid, as in mediaContrast.test.ts. */
const PHOTO_LAYER = 'PHOTO';

export const NESTED_SURFACES = {
  /** MediaPickerButton while no more photos can be added: the whole tile at opacity 0.4. */
  sheetTileOff: [atOpacity(brand.soft, 0.4, brand.paper)],
  /** MediaAttachmentTray, over the picked photo: the veil while it is sent, its bar, the veil when it failed, a round button. */
  trayVeilPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.6)'],
  trayTrackPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.6)', 'rgba(17,17,15,0.4)'],
  trayTrackPhotoWas: [PHOTO_LAYER, 'rgba(0,0,0,0.55)', 'rgba(255,255,255,0.35)'],
  trayErrorPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.66)'],
  trayButtonPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.72)'],
  trayButtonOnVeilPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.6)', 'rgba(20,20,22,0.72)'],
  trayButtonOnErrorPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.66)', 'rgba(20,20,22,0.72)'],
  trayGripPhoto: [PHOTO_LAYER, 'rgba(20,20,22,0.35)'],
} as const satisfies Record<string, readonly string[]>;

/** Every ground either list names. */
export const ALL_SHEET_SURFACES: Record<SheetSurface, readonly string[]> = { ...SHEET_SURFACES, ...NESTED_SURFACES };

/**
 * The grounds a `was` stood on, in the colours of that day. The redesign made the neutrals cooler (paper, haze and ink are
 * other values now), so what a pair read at e9e0b0404 has to be measured on the paper of e9e0b0404. A ground that is not
 * named here has not changed since.
 */
export const SURFACES_BEFORE: Partial<Record<SheetSurface, readonly string[]>> = {
  sheetPaper: ['#FAF9F6'], sheetHaze: ['#E8E5DE'], sheetInk: ['#11110F'],
};

const AVATAR_FALLBACK: Needle[] = [[SF.avatar, /fallback: \{\s*backgroundColor: color\.haze,/], [SF.avatar, "initial: { ...t.small, fontWeight: '700', color: color.ink },"]];

// ─ TagPreviewSheet — long-press an @mention or #hashtag in a comment ─
const TP = SF_NESTED.tagPreview;
const PASS = 'src/components/interaction/PersonPassport.tsx';
const PASS_PAGE: Needle = [PASS, 'page: { backgroundColor: brand.tint,'];
const TP_SHEET: Needle[] = [[TP, '<View style={[sheetLook.page, sheetLook.pageAtFoot]}>'], SP_PAGE];
const TP_OPENED: Needle[] = [[SF.richText, "onLongPress={() => setPreview({ kind: 'hashtag', hashtag: seg.hashtag })}"], [SF.richText, '<TagPreviewSheet']];
add({ id: 'tagPreview.header', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...TP_OPENED, ...TP_SHEET, [TP, '<SheetHeader'], SP_TITLE] });
add({ id: 'tagPreview.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[TP, '<SheetHeader'], ...SP_CLOSE] });
add({ id: 'tagPreview.error', fg: brand.ink, was: color.faint, on: 'sheetPaperRaised', kind: 'text', at: [...TP_SHEET, [TP, '<SheetMessage icon={WifiOff} failed title={error}'], SP_MESSAGE] });
add({ id: 'tagPreview.error.retry', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [[TP, "action={{ label: 'Try again',"], SP_DARK, ...SP_BUTTON] });
add({ id: 'tagPreview.mark', fg: brand.ink, on: 'sheetSignal', kind: 'decor', at: [[TP, '<TicketShape width={76} height={54} tilted />'], [TP, '<Icon size={28} color={brand.ink} strokeWidth={2.2} />']] }); // over the name of the tag
add({ id: 'tagPreview.name', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...TP_SHEET, [TP, 'name: { color: brand.ink },']] });
add({ id: 'tagPreview.sub', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...TP_SHEET, [TP, /sub: \{[^}]*color: brand\.secondary,/]] });
const TP_FOLLOW: Needle = [TP, "tone={following ? 'quiet' : 'ink'}"];
add({ id: 'tagPreview.follow.label', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [TP_FOLLOW, SP_DARK, ...SP_BUTTON] });
add({ id: 'tagPreview.follow.following', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [TP_FOLLOW, SP_QUIET, ...SP_BUTTON] });
add({ id: 'tagPreview.follow.spinner', fg: brand.paper, on: 'sheetInk', kind: 'ui', at: [TP_FOLLOW, [TP, 'busy={followBusy}'], SP_DARK, ...SP_BUTTON_BUSY] });
add({ id: 'tagPreview.follow.spinnerFollowing', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [TP_FOLLOW, [TP, 'busy={followBusy}'], SP_QUIET, ...SP_BUTTON_BUSY] });
add({ id: 'tagPreview.viewFeed', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [[TP, '<SheetButton label="View feed" onPress={onNavigate} />'], SP_MAIN, ...SP_BUTTON] });
const TP_REPORT: Needle = [TP, 'icon={Flag} label="Report hashtag"'];
add({ id: 'tagPreview.report.label', fg: brand.ink, was: atOpacity(color.faint, 0.6, color.paperRaised), on: 'sheetPaperRaised', kind: 'text', at: [...TP_SHEET, TP_REPORT, ...SP_ROW] });
add({ id: 'tagPreview.report.icon', fg: brand.ink, was: atOpacity(color.faint, 0.6, color.paperRaised), on: 'sheetPaperRaised', kind: 'decor', at: [TP_REPORT, SP_ROW_ICON] }); // beside "Report hashtag"
add({ id: 'tagPreview.report.spinner', fg: brand.ink, was: atOpacity(color.faint, 0.6, color.paperRaised), on: 'sheetPaperRaised', kind: 'ui', at: [TP_REPORT, [TP, 'busy={reportBusy}'], SP_ROW[0]!, [SP, '{busy ? <ActivityIndicator size="small" color={ink} /> : <Icon size={24} color={ink} strokeWidth={2.1} />}']] });
add({ id: 'tagPreview.user.page', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [[TP, '<PersonPassport'], PASS_PAGE, [PASS, /name: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'tagPreview.cta', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [[TP, '<SheetButton label="View profile" onPress={onNavigate} />'], SP_MAIN, ...SP_BUTTON] });
add({ id: 'tagPreview.minimal.cta', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [[TP, '<SheetButton label={ctaLabel} onPress={onNavigate} />'], SP_MAIN, ...SP_BUTTON] });
add({ id: 'tagPreview.minimal.close', fg: brand.ink, was: MUTE_BEFORE, on: 'sheetSoft', wasOn: 'sheetHaze', kind: 'text', at: [[TP, '<SheetButton tone="quiet" label="Close" onPress={onClose} />'], SP_QUIET, ...SP_BUTTON] });

// ─ ProfilePreviewCard — tap a comment's author ─
const PV = SF_NESTED.profilePreview;
const PV_SHEET: Needle[] = [[PV, 'style={[sheetLook.page, s.sheet]}'], SP_PAGE];
add({ id: 'profilePreview.title', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [[SF.comments, '<ProfilePreviewCard'], ...PV_SHEET, [PV, '<SheetHeader title="Passport"'], SP_TITLE] });
add({ id: 'profilePreview.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[PV, 'closeLabel="Close profile preview"'], ...SP_CLOSE] });
add({ id: 'profilePreview.empty', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...PV_SHEET, [PV, 'title="User not found"'], SP_MESSAGE] });
add({ id: 'profilePreview.retry', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [[PV, "action={{ label: 'Retry profile',"], SP_DARK, ...SP_BUTTON] });
// The page of a passport, tint under a fine pattern of its own.
add({ id: 'profilePreview.avatarInitials', fg: '#FFFFFF', on: 'sheetInk', wasOn: 'sheetHaze', kind: 'text', at: [[PASS, 'size={PICTURE} bg={brand.ink}'], [SF_NESTED.avatarImage, "initials: { color: '#fff', fontWeight: '700' },"]] });
add({ id: 'profilePreview.name', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [[PV, '<PersonPassport'], PASS_PAGE, [PASS, /name: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'profilePreview.handle', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [PASS_PAGE, [PASS, /handle: \{[^}]*color: brand\.ink,/]] });
add({ id: 'profilePreview.bio', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [PASS_PAGE, [PASS, /bio: \{[^}]*color: brand\.ink,/]] });
add({ id: 'profilePreview.print', fg: 'rgba(20,20,22,0.72)', on: 'sheetTint', kind: 'decor', at: [PASS_PAGE, [PASS, "mono: { fontFamily: MONO, lineHeight: 19, color: 'rgba(20,20,22,0.72)' },"]] }); // the name again, as a machine reads it; hidden from assistive tech
add({ id: 'profilePreview.statNum', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [PASS_PAGE, [PASS, "figure: { ...voice.code, color: brand.ink,"]] });
add({ id: 'profilePreview.statLabel', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [PASS_PAGE, [PASS, /unit: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'profilePreview.view', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [[PV, '<SheetButton label="View full profile" onPress={handleViewProfile} />'], SP_MAIN, ...SP_BUTTON] });

// ─ EngagementUserListSheet — tap a comment's like count ─
const EU = SF_NESTED.likers;
const EU_SHEET: Needle[] = [[EU, '<View style={[sheetLook.page, s.sheet]}>'], SP_PAGE];
add({ id: 'likers.title', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [[SF.comments, '<EngagementUserListSheet'], ...EU_SHEET, [EU, '<SheetHeader title={titleWithCount}'], SP_TITLE] });
add({ id: 'likers.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[EU, 'closeLabel="Close list"'], ...SP_CLOSE] });
add({ id: 'likers.loadingMore', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [...EU_SHEET, [EU, /color=\{brand\.ink\}\n\s*style=\{\{ paddingVertical: 12 \}\}/]] });
add({ id: 'likers.empty', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...EU_SHEET, [EU, 'title="No results yet."'], SP_MESSAGE] });
add({ id: 'likers.failed', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...EU_SHEET, [EU, 'title="Couldn\'t load. Tap to retry."'], SP_MESSAGE] });
add({ id: 'likers.retry', fg: brand.paper, was: color.onInk, on: 'sheetInk', wasOn: 'sheetSignal', kind: 'text', at: [[EU, "action={{ label: 'Retry', onPress: loadFirst }}"], SP_DARK, ...SP_BUTTON] });
add({ id: 'likers.row.name', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...EU_SHEET, [EU, /name: \{[^}]*color: brand\.ink,/]] });
add({ id: 'likers.row.verified', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [[EU, '{user.verified ? <VerifiedStamp size="sm" /> : null}'], [SF.verified, "const ink = dark ? 'rgba(250,249,246,0.92)' : brand.ink;"]] });
add({ id: 'likers.row.handle', fg: brand.secondary, was: color.faint, on: 'sheetPaper', kind: 'text', at: [...EU_SHEET, [EU, /handle: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'likers.row.avatarInitials', fg: color.ink, on: 'sheetHaze', kind: 'text', at: [[EU, '<Avatar'], ...AVATAR_FALLBACK] });
add({ id: 'likers.row.followsYou', fg: brand.ink, was: MUTE_BEFORE, on: 'sheetPaper', wasOn: 'sheetHaze', kind: 'text', at: [...EU_SHEET, [EU, /followsYouText: \{[^}]*color: brand\.ink \}/]] });
const EU_FOLLOW: Needle = [EU, /followBtn: \{[^}]*backgroundColor: brand\.ink \}/];
const EU_FOLLOWING: Needle = [EU, 'followingBtn: { backgroundColor: brand.soft },'];
add({ id: 'likers.row.follow', fg: brand.paper, was: color.onInk, on: 'sheetInk', wasOn: 'sheetSignal', kind: 'text', at: [EU_FOLLOW, [EU, /followText: \{[^}]*color: brand\.paper \}/]] });
add({ id: 'likers.row.followSpinner', fg: brand.paper, on: 'sheetInk', kind: 'ui', at: [EU_FOLLOW, [EU, 'color={isFollowing ? brand.ink : brand.paper}']] });
add({ id: 'likers.row.following', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [EU_FOLLOWING, [EU, /followingText: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'likers.row.followingSpinner', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [EU_FOLLOWING, [EU, 'color={isFollowing ? brand.ink : brand.paper}']] });

// ─ ReportSheet — long-press a comment, then Report ─
const RS = SF_NESTED.report;
const RS_SHEET: Needle[] = [[RS, '<View style={[sheetLook.page, rs.sheet]}>'], SP_PAGE];
const SETTINGS = 'src/components/settings/SettingsUI.tsx';
add({ id: 'report.title', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [[SF.comments, '<ReportSheet'], ...RS_SHEET, [RS, '<SheetHeader title="Report" subtitle="What\'s the issue?"'], SP_TITLE] });
add({ id: 'report.sub', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...RS_SHEET, [RS, '<SheetHeader title="Report" subtitle="What\'s the issue?"'], SP_SUBTITLE] });
add({ id: 'report.close', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[RS, 'closeLabel="Close report"'], ...SP_CLOSE] });
add({ id: 'report.option.label', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...RS_SHEET, [RS, 'label={MODERATION_CATEGORY_LABELS[cat]}'], ...SP_ROW] });
add({ id: 'report.option.check', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [[RS, 'trailing={<RadioMark on={category === cat} />}'], [SETTINGS, 'radioOn: { backgroundColor: brand.orange, borderColor: brand.orange },'], [SETTINGS, '{on ? <Check size={15} color={brand.ink} strokeWidth={3.2} /> : null}']] });
add({ id: 'report.option.selectedFill', fg: brand.orange, on: 'sheetPaperRaised', kind: 'ui', at: [...RS_SHEET, [SETTINGS, 'radioOn: { backgroundColor: brand.orange, borderColor: brand.orange },']] });
add({ id: 'report.primary.label', fg: brand.ink, was: color.onInk, on: 'sheetSignal', kind: 'text', at: [[RS, 'label="Submit report"'], SP_MAIN, ...SP_BUTTON] });
add({ id: 'report.primary.spinner', fg: brand.ink, on: 'sheetSignal', kind: 'ui', at: [[RS, 'busy={submitting}'], SP_MAIN, ...SP_BUTTON_BUSY] });
add({ id: 'report.primary.disabled', fg: brand.secondary, on: 'sheetSoft', kind: 'text', at: [[RS, 'label="Next" onPress={() => setStep(2)} disabled={!category} />'], ...SP_OFF, ...SP_BUTTON] }); // "Next" before a category is chosen
add({ id: 'report.back', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [[RS, 'onBack={() => setStep(1)} backDisabled={submitting}'], ...SP_BACK] });
const RS_DETAILS: Needle[] = [[RS, 'detailInput: { ...fieldBox,'], ...FIELD];
add({ id: 'report.details.text', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: RS_DETAILS });
add({ id: 'report.details.placeholder', fg: brand.secondary, on: 'sheetPaperRaised', kind: 'text', at: [...RS_DETAILS, [RS, 'placeholder="Describe what happened…"\n                  placeholderTextColor={brand.secondary}']] });
add({ id: 'report.details.count', fg: brand.secondary, was: color.faint, on: 'sheetPaperRaised', kind: 'text', at: [...RS_SHEET, [RS, /charCount: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'report.photoLabel', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...RS_SHEET, [RS, /photoLabel: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'report.done.icon', fg: brand.ink, on: 'sheetSignal', kind: 'decor', at: [[RS, '<SheetMessage icon={Check} title="Thanks. Our team will review this." />'], ...SP_MESSAGE_ICON] }); // above "Thanks. Our team will review this."
add({ id: 'report.done.sub', fg: brand.ink, on: 'sheetPaperRaised', kind: 'text', at: [...RS_SHEET, [RS, '<SheetMessage icon={Check} title="Thanks. Our team will review this." />'], SP_MESSAGE] });
const RS_SAFETY: Needle = [RS, /safetyBanner: \{[^}]*backgroundColor: brand\.tint,/];
add({ id: 'report.safety.title', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [RS_SAFETY, [RS, /safetyTitle: \{[^}]*color: brand\.ink,/]] });
add({ id: 'report.safety.sub', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [RS_SAFETY, [RS, /safetySub: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'report.safety.link', fg: brand.ink, on: 'sheetTint', kind: 'text', at: [RS_SAFETY, [RS, /safetyLink: \{[^}]*color: brand\.ink,/]] });
add({ id: 'report.safety.icon', fg: brand.ink, on: 'sheetTint', kind: 'decor', at: [RS_SAFETY, [RS, '<ShieldAlert size={24} color={brand.ink} strokeWidth={2.2} />']] }); // beside the banner's title
const RS_BLOCK: Needle = [RS, "tone={isBlocked ? 'quiet' : 'danger'}"];
add({ id: 'report.block.label', fg: brand.strong, was: color.signal, on: 'sheetTint', wasOn: 'sheetPaperRaised', kind: 'text', at: [RS_BLOCK, SP_DANGER, ...SP_BUTTON] });
add({ id: 'report.block.busy', fg: brand.strong, on: 'sheetTint', kind: 'ui', at: [RS_BLOCK, [RS, 'busy={blockBusy}'], SP_DANGER, ...SP_BUTTON_BUSY] });
add({ id: 'report.unblock.label', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [RS_BLOCK, SP_QUIET, ...SP_BUTTON] });
add({ id: 'report.done.button', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [[RS, '<SheetButton tone="ink" label="Done" onPress={handleClose} />'], SP_DARK, ...SP_BUTTON] });
// The safety photo: MediaPickerButton's icon button, the sheet it opens, and the picked photo's card.
const PB = SF_NESTED.photoButton;
const PB_TILE: Needle = [PB, /  tile: \{[^}]*backgroundColor: brand\.soft,/];
const PB_ICON: Needle = [PB, '<ImagePlus size={32} strokeWidth={2.1} color={brand.orange} />'];
add({ id: 'report.photoButton.icon', fg: brand.orange, on: 'sheetSoft', kind: 'ui', at: [[RS, '<MediaPickerButton'], PB_TILE, PB_ICON] });
add({ id: 'report.photoButton.label', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [[RS, "label={safetyPhotoComposer.items.length > 0 ? 'Replace photo' : 'Add photo'}"], PB_TILE, [PB, "tileLabel: { ...choice.text, textAlign: 'center' },"], FK_CHIP_TEXT] });
add({ id: 'report.photoButton.disabled', fg: atOpacity(brand.ink, 0.4, brand.paper), on: 'sheetTileOff', kind: 'decor', at: [PB_TILE, [PB, 'disabled: { opacity: 0.4 },'], [PB, 'isDisabled && s.disabled']] }); // after the one photo this policy allows (1.4.3)
// Two tiles: the camera on ink, the library on the soft ground (on the web the library alone, on orange).
const MS = SF_NESTED.sourceSheet;
const MS_SHEET: Needle[] = [[MS, '<View style={[sheet.body, s.sheet]}>'], FK_BODY];
const MS_CAMERA: Needle = [MS, '  camera: { backgroundColor: brand.ink },'];
const MS_LIBRARY: Needle = [MS, /  tile: \{[^}]*backgroundColor: brand\.soft,/];
const MS_WEB: Needle[] = [[MS, '  only: { backgroundColor: brand.orange },'], [MS, "Platform.OS === 'web' && s.only"]];
const MS_SETTINGS: Needle = [MS, /  settings: \{[^}]*backgroundColor: brand\.paper,[^}]*color: brand\.ink,/];
add({ id: 'report.source.title', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [[PB, '<MediaSourceSheet'], ...MS_SHEET, [MS, '<Text accessibilityRole="header" style={s.title}'], [MS, /  title: \{[^}]*sheet\.title/], [FK, /  title: \{ \.\.\.voice\.section,[^}]*color: brand\.ink \}/]] });
add({ id: 'report.source.cameraIcon', fg: brand.orange, on: 'sheetInk', kind: 'decor', at: [MS_CAMERA, [MS, '<Camera size={34} strokeWidth={2.1} color={brand.orange} />']] }); // above "Camera"
add({ id: 'report.source.cameraLoading', fg: brand.paper, on: 'sheetInk', kind: 'ui', at: [MS_CAMERA, [MS, "{busy === 'camera' ? (\n                  <ActivityIndicator size=\"small\" color={brand.paper} />"]] });
add({ id: 'report.source.cameraLabel', fg: brand.paper, on: 'sheetInk', kind: 'text', at: [MS_CAMERA, [MS, '<Text style={[s.label, choice.textOn]}>Camera</Text>'], FK_CHIP_TEXT_ON] });
add({ id: 'report.source.cameraSub', fg: brand.onInk, on: 'sheetInk', kind: 'text', at: [MS_CAMERA, [MS, '<Text style={[choice.small, choice.smallOn]}>'], [MS, "'Camera access denied. Tap to open Settings'"], FK_SMALL_ON] }); // what it does, or that the phone does not allow it
add({ id: 'report.source.libraryIcon', fg: brand.ink, on: 'sheetSoft', kind: 'decor', at: [MS_LIBRARY, [MS, '<Images size={34} strokeWidth={2.1} color={brand.ink} />']] }); // above "Photo Library"
add({ id: 'report.source.libraryLoading', fg: brand.ink, on: 'sheetSoft', kind: 'ui', at: [MS_LIBRARY, [MS, "{busy === 'library' ? (\n                <ActivityIndicator size=\"small\" color={brand.ink} />"]] });
add({ id: 'report.source.label', fg: brand.ink, on: 'sheetSoft', kind: 'text', at: [MS_LIBRARY, [MS, '  label: { ...voice.card, color: brand.ink },'], [MS, "'Choose file' : 'Photo Library'"]] });
add({ id: 'report.source.sub', fg: brand.secondary, was: color.faint, on: 'sheetSoft', wasOn: 'sheetPaperRaised', kind: 'text', at: [MS_LIBRARY, [MS, "<Text style={[choice.small, Platform.OS === 'web' && s.onOrange]}>"], [MS, "'Library access denied. Tap to open Settings'"], FK_SMALL] });
add({ id: 'report.source.deniedSettings', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [MS_SETTINGS, [MS, '{cameraDenied && <Text style={s.settings}>Settings</Text>}'], [MS, '{libraryDenied && <Text style={s.settings}>Settings</Text>}']] });
add({ id: 'report.source.web.label', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [...MS_WEB, [MS, '  label: { ...voice.card, color: brand.ink },']] });
add({ id: 'report.source.web.sub', fg: brand.ink, on: 'sheetSignal', kind: 'text', at: [...MS_WEB, [MS, '  onOrange: { color: brand.ink },']] });
add({ id: 'report.source.cancel', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [...MS_SHEET, [MS, /  cancel: \{(?:(?!backgroundColor)[^}])*\}/], [MS, '<Text style={sheet.secondText}>Cancel</Text>'], FK_SECOND_TEXT] });
// The picked photo: round dark buttons on it, a dark veil with a white button while it is sent and when that failed.
const TR = SF_NESTED.tray;
const TR_VEIL: Needle = [TR, /uploadOverlay: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.6\)',/];
const TR_REMOVE: Needle[] = [[TR, /removeBtn: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.72\)' \}/], [TR, '<X size={17} strokeWidth={2.6} color={brand.paper} />']];
const TR_ERROR: Needle = [TR, /errorOverlay: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.66\)',/];
const TR_CANCEL: Needle = [TR, /cancelBtn: \{[^}]*backgroundColor: brand\.paper \}/];
const TR_RETRY: Needle = [TR, /retryBtn: \{[^}]*backgroundColor: brand\.paper,/];
add({ id: 'report.tray.remove.photoFloor', fg: brand.paper, on: 'trayButtonPhoto', kind: 'ui', at: [[RS, '<MediaAttachmentTray'], ...TR_REMOVE] });
add({ id: 'report.tray.removeOnError.photoFloor', fg: brand.paper, on: 'trayButtonOnErrorPhoto', kind: 'ui', at: [TR_ERROR, ...TR_REMOVE] });
add({ id: 'report.tray.removeWhileSending.photoFloor', fg: brand.paper, on: 'trayButtonOnVeilPhoto', kind: 'ui', at: [TR_VEIL, ...TR_REMOVE] });
add({ id: 'report.tray.uploading.photoFloor', fg: brand.paper, on: 'trayVeilPhoto', kind: 'ui', at: [TR_VEIL, [TR, '<ActivityIndicator size="small" color={brand.paper} testID={`upload-spinner-${item.id}`} />']] });
add({ id: 'report.tray.progress.photoFloor', fg: brand.paper, was: '#FFFFFF', on: 'trayTrackPhoto', wasOn: 'trayTrackPhotoWas', kind: 'ui', at: [TR_VEIL, [TR, /progressBar: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.4\)',/], [TR, /progressFill: \{[^}]*backgroundColor: brand\.paper,/]] });
add({ id: 'report.tray.cancel', fg: brand.ink, on: 'sheetPaper', kind: 'ui', at: [TR_CANCEL, [TR, '<X size={17} strokeWidth={2.6} color={brand.ink} />']] });
add({ id: 'report.tray.cancelButton.photoFloor', fg: brand.paper, on: 'trayVeilPhoto', kind: 'ui', at: [TR_VEIL, TR_CANCEL] });
add({ id: 'report.tray.retry', fg: brand.ink, on: 'sheetPaper', kind: 'text', at: [TR_RETRY, [TR, "retryText: { fontSize: 14, lineHeight: 18, fontWeight: '800', color: brand.ink },"], [TR, '<Text style={s.retryText}>Retry</Text>'], [TR, '<Text style={s.retryText}>Remove</Text>']] });
add({ id: 'report.tray.retryButton.photoFloor', fg: brand.paper, on: 'trayErrorPhoto', kind: 'ui', at: [TR_ERROR, TR_RETRY] });
add({ id: 'report.tray.retryIcon', fg: brand.ink, on: 'sheetPaper', kind: 'decor', at: [TR_RETRY, [TR, '<RefreshCw size={16} strokeWidth={2.4} color={brand.ink} />']] }); // beside "Retry"
add({ id: 'report.tray.errorText', fg: DANGER, was: color.signal, on: 'sheetPaper', wasOn: 'sheetPaperRaised', kind: 'text', at: [...RS_SHEET, [TR, /errorText: \{\s*\.\.\.field\.error,/], ...FK_ERROR] });
