/**
 * Design-system regression guard for census-media §33 (lane T, the owner's H7
 * ruling of 2026-09-27).
 *
 * §33 repaired the contrast of the shared sheets Media opens. The redesign of
 * 2026-12-30 then gave those sheets, and most of the app, other colours: white
 * paper, cooler neutrals, soft and tinted panels, and one kit (ui/SheetParts)
 * for the parts of a sheet. What is guarded stays the same: words that cannot
 * be read must not ship, here or at any OTHER consumer of a shared component.
 * What is measured is the page as it is now:
 *
 *   1. Every token has the value this table was measured with. Five moved with
 *      the redesign. None of them took a pair of tokens below a bar it cleared.
 *   2. `signalStrong` and `muteStrong` are the lightest shades of their hue that
 *      can be read on every ground they are used on, so they stay orange and
 *      quiet and are not darker than reading needs.
 *   3. Every consumer of every changed component, and every file that uses
 *      `signalStrong`, `muteStrong` or its other name `brand.strong`, is found
 *      by scanning app/ and src/ and must match the lists below: a new one turns
 *      this red until its pairs are measured here.
 *   4. Every pair those components form is measured on the ground it really lies
 *      on. The test fails if one ends below WCAG AA (text 4.5:1, state marks and
 *      icon-only controls 3:1), if its line of source is gone, or if the
 *      recorded counts move.
 *   5. A pair that could not be read at e9e0b0404 records what it was (`was`,
 *      measured on the paper of that day) and must not read worse now. Every
 *      other pair is not compared: the redesign may draw it paler than it was
 *      (a hashtag went from ink to the strong orange), as long as it clears its
 *      bar. "Worse: 0" below says nothing about those.
 *
 * Pure TypeScript — no React, no native modules, no network.
 * Print the table: SHEET_CONTRAST_TABLE=1 node --import tsx --test src/theme/__tests__/sharedSheetContrast.consumers.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { color } from '../tokens.ts';
import { brand } from '../brand.ts';
import { appSources } from '../../components/ui/__tests__/appTree.ts';
import { MEDIA_SHEET_PAIRS, MUTE_BEFORE, SF, SHEET_SURFACES, ALL_SHEET_SURFACES, SURFACES_BEFORE, SF_NESTED, type Kind, type Needle, type SheetPair, type SheetSurface } from './sharedSheetContrast.pairs.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
// …/src/theme/__tests__ → the standalone app root.
const APP_ROOT = join(HERE, '..', '..', '..');

// ── WCAG 2.x (the formulas mediaContrast.test.ts uses) ─────────────────────────

interface Rgba { r: number; g: number; b: number; a: number }

function parseColor(value: string): Rgba {
  const v = value.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) return { r: parseInt(hex[1].slice(0, 2), 16), g: parseInt(hex[1].slice(2, 4), 16), b: parseInt(hex[1].slice(4, 6), 16), a: 1 };
  const fn = /^rgba?\(([^)]+)\)$/i.exec(v);
  if (fn) {
    const p = fn[1].split(',').map((x) => Number(x.trim()));
    if (p.length < 3 || p.some((x) => Number.isNaN(x))) throw new Error(`unparseable colour: ${value}`);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  throw new Error(`unparseable colour: ${value}`);
}
const over = (fg: Rgba, bg: Rgba): Rgba => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
const channel = (u8: number) => { const c = u8 / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const luminance = (c: Rgba) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
const contrast = (a: Rgba, b: Rgba) => { const la = luminance(a); const lb = luminance(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
function flatten(layers: readonly string[]): Rgba {
  const [bottom, ...rest] = layers;
  let bg = parseColor(bottom);
  if (bg.a !== 1) throw new Error(`bottom layer must be opaque: ${bottom}`);
  for (const l of rest) bg = over(parseColor(l), bg);
  return bg;
}
function ratioOn(fg: string, layers: readonly string[]): number {
  const bg = flatten(layers);
  return contrast(over(parseColor(fg), bg), bg);
}
/** `hex`'s channels scaled by `k` — a darker shade of the same hue (the method §31 used for #C43B23). */
function scale(hex: string, k: number): string {
  const c = parseColor(hex);
  const h = (x: number) => Math.round(x * k).toString(16).padStart(2, '0').toUpperCase();
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}
const THRESHOLD: Record<Exclude<Kind, 'decor'>, number> = { text: 4.5, ui: 3 };
/** Two ratios within this are "unchanged" (the precision the census prints). */
const EPS = 0.005;

// ── Source helpers ───────────────────────────────────────────────────────────

const sourceCache = new Map<string, string>();
function source(file: string): string {
  let t = sourceCache.get(file);
  if (t === undefined) { t = readFileSync(join(APP_ROOT, file), 'utf8'); sourceCache.set(file, t); }
  return t;
}
function walk(dir: string, out: string[]): void {
  for (const e of readdirSync(join(APP_ROOT, dir), { withFileTypes: true })) {
    const rel = posix.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '__tests__' || e.name === 'node_modules') continue;
      walk(rel, out);
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) {
      out.push(rel);
    }
  }
}
const CLIENT_FILES: readonly string[] = (() => { const f: string[] = []; walk('app', f); walk('src', f); return f; })();

/** The module an import specifier names, extension and platform suffix stripped; null for a package. */
function resolveSpecifier(fromFile: string, spec: string): string | null {
  let p: string;
  if (spec.startsWith('.')) p = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  else if (spec.startsWith('@/')) p = posix.normalize(spec.slice(2));
  else return null;
  return p.replace(/\.(tsx|ts)$/, '').replace(/\.(web|native|ios|android)$/, '');
}
const moduleOf = (file: string) => file.replace(/\.(tsx|ts)$/, '');
/** Files that import (or re-export from) `target`. */
function importersOf(target: string): string[] {
  const want = moduleOf(target);
  return CLIENT_FILES.filter((f) => {
    if (f === target) return false;
    for (const m of source(f).matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) if (resolveSpecifier(f, m[1]) === want) return true;
    return false;
  });
}

// ── 1 and 2. The tokens ──────────────────────────────────────────────────────

/** `color` as it is now. A change here changes every page at once, so the pairs have to be measured again with it. */
const TOKENS: Record<string, string> = {
  ink: '#141416', paper: '#FFFFFF', paperRaised: '#FFFFFF', signal: '#FF4D2E', signalDim: '#E5391C', signalStrong: '#C43B23', deep: '#0A3D4A',
  haze: '#E8E9EC', mute: '#65656C', muteStrong: '#65656C', faint: '#9C988F', scrimTop: 'rgba(17,17,15,0)', scrimBottom: 'rgba(17,17,15,0.78)',
  onInk: '#FAF9F6', onInkMute: 'rgba(250,249,246,0.72)', success: '#2E7D5B', warn: '#C8851A',
};
/**
 * What the redesign of 2026-12-30 moved, and from what. The warm neutrals became cool ones, and paper became the plain
 * white of the owner's palette ruling (docs/architecture/brand-palette-decision.md). The oranges, the teal, `faint`, the
 * light words on ink, `success` and `warn` are what they were at e9e0b0404. `mute` has had the shade of `muteStrong` since
 * before that; at e9e0b0404 it was MUTE_BEFORE.
 */
const TOKENS_MOVED: Record<string, string> = { ink: '#11110F', paper: '#FAF9F6', haze: '#E8E5DE', mute: '#696660', muteStrong: '#696660' };

// Until 2026-12-30 this was test('every token that existed before §33 keeps its value; §33 only adds signalStrong and muteStrong').
// That was how "nothing else on any page changes" was proved then. The redesign moved five tokens on purpose, so what holds
// now is said instead: the values are the measured ones, and no two tokens that could be read on each other stopped being so.
test('every token has the value this table was measured with, and none that moved took a pair below a bar it cleared', () => {
  assert.deepEqual({ ...color }, TOKENS, 'a token changed value: every consumer of it must be re-measured');
  const before: Record<string, string> = { ...TOKENS, ...TOKENS_MOVED };
  for (const [name, was] of Object.entries(TOKENS_MOVED)) assert.notEqual(was, TOKENS[name], `${name} did not move`);
  const lost: string[] = [];
  let kept = 0;
  for (const ground of ['paper', 'paperRaised', 'haze', 'ink']) for (const fg of Object.keys(TOKENS)) {
    if (fg === ground || fg.startsWith('scrim')) continue;
    const [then, now] = [ratioOn(before[fg], [before[ground]]), ratioOn(TOKENS[fg], [TOKENS[ground]])];
    for (const bar of Object.values(THRESHOLD)) if (then >= bar) { if (now >= bar) kept++; else lost.push(`${fg} on ${ground}: ${then.toFixed(2)} → ${now.toFixed(2)} < ${bar}`); }
  }
  assert.deepEqual(lost, []);
  assert.ok(kept >= 60, `${kept} pairs of tokens still clear their bar`);
  // The quiet tone is the one most words are written in: it gained on every light ground.
  for (const ground of ['paper', 'paperRaised', 'haze']) assert.ok(ratioOn(TOKENS.mute, [TOKENS[ground]]) > ratioOn(before.mute, [before[ground]]), ground);
});

// ── 3. Consumers ─────────────────────────────────────────────────────────────

interface Changed {
  file: string;
  /** How a consumer draws what changed: a file that imports the module AND matches this. */
  draws: RegExp;
  consumers: readonly string[];
}
const CHANGED: readonly Changed[] = [
  { file: SF.comments, draws: /<(CommentsSheet|CommentsSection)\b/, consumers: ['app/post/[id].tsx', 'src/components/PostEngagementBar.tsx', 'src/components/media/MediaCommentSheet.tsx'] },
  { file: SF.share, draws: /<ShareSheet\b/, consumers: ['app/media-viewer/[id].tsx', 'app/post/[id].tsx', 'src/components/PostEngagementBar.tsx', 'src/components/media/WatchFeedList.tsx', 'src/components/media/WatchItemOverlay.tsx', 'src/features/media/components/MediaActionPanels.tsx', 'src/features/wall/components/objects/wallItemShared.tsx'] },
  {
    file: SF.placePicker, draws: /<GlobalPlacePicker\b/, consumers: [
      'app/(rent-a-buddy)/become/apply.tsx', 'app/(rent-a-buddy)/buddy-dashboard/requests.tsx', 'app/(rent-a-buddy)/index.tsx', 'app/(rent-a-buddy)/marketplace.tsx',
      'app/(rent-a-buddy)/radar.tsx', 'app/(rent-a-buddy)/request-appointment.tsx', 'app/(rent-a-buddy)/request-buddy.tsx', 'app/(rent-a-buddy)/search.tsx', 'app/(rent-a-buddy)/waitlist.tsx', 'app/events/create/index.tsx', 'app/gems/submit.tsx',
      'app/memory/edit.tsx', 'app/memory/new.tsx', 'app/trip/edit.tsx', 'app/trip/new.tsx', 'src/components/EventComposerSheet.tsx', 'src/components/HighlightComposer.tsx',
      'src/components/ManualCityPicker.tsx', 'src/components/MeetupCreationSheet.tsx', 'src/components/MemoriesTab.tsx', 'src/components/PostcardComposer.tsx',
      'src/components/PulseCreate.tsx', 'src/components/RouteBuilderSheet.tsx', 'src/components/circle/MeetingPointCard.tsx', 'src/components/discovery/DestinationBar.tsx',
      'src/components/itinerary/GeofenceSettingsSheet.tsx', 'src/components/itinerary/PlanItemSheet.tsx', 'src/components/map/MapCityPicker.tsx', 'src/components/media/AddGemForm.tsx', 'src/components/trip/DestinationListEditor.tsx', 'src/components/trip/NeighborhoodMatchSheet.tsx',
    ],
  },
  {
    file: SF.planPicker, draws: /\busePlanPicker\(|<PlanPickerControllerProvider\b/, consumers: [
      'app/(tabs)/ai.tsx', 'app/(tabs)/discovery.tsx', 'app/(tabs)/wall.tsx', 'app/_layout.tsx', 'app/meetup/[id].tsx', 'src/components/DiscoveryWall.tsx', 'src/components/PlaceQuickActions.tsx',
      'src/components/PulseFeedCard.tsx', 'src/components/discovery/PlaceCard.tsx', 'src/components/map/MapEntityActionRow.tsx', 'src/components/media/RouteItPlaceSheet.tsx',
      'src/components/media/WatchFeedList.tsx', 'src/features/media/components/MediaActionRail.tsx',
    ],
  },
  { file: SF.disambiguation, draws: /<DisambiguationSheet\b/, consumers: ['src/platform/input-assistance/creation/CreationAssist.tsx'] },
  {
    file: SF.mentionInput, draws: /<MentionInput\b/, consumers: [
      'app/messages/[id].tsx', 'src/components/CommentsSheet.tsx', 'src/components/GroupChatScreen.tsx', 'src/components/HighlightComposer.tsx',
      'src/components/PostcardComposer.tsx', 'src/components/PulseCreate.tsx',
    ],
  },
  {
    file: SF.mentionList, draws: /<MentionSuggestionList\b/, consumers: [
      'app/messages/[id].tsx', 'src/components/CommentsSheet.tsx', 'src/components/GroupChatScreen.tsx', 'src/components/HighlightComposer.tsx',
      'src/components/PostcardComposer.tsx', 'src/components/PulseCreate.tsx',
    ],
  },
  {
    file: SF.dateField, draws: /<(DatePickerField|TimePickerField)\b/, consumers: [
      'app/(rent-a-buddy)/buddy-dashboard/offer.tsx', 'app/(rent-a-buddy)/buddy-dashboard/requests.tsx', 'app/meetup/[id].tsx', 'app/reminders/[id].tsx', 'app/reminders/new.tsx',
      'src/components/AddToPlanSheet.tsx', 'src/components/MeetupCreationSheet.tsx', 'src/components/PlanPickerController.tsx', 'src/components/PulseCreate.tsx', 'src/components/itinerary/PlanItemSheet.tsx',
      'src/components/layover/LayoverFlightTimeForm.tsx',
    ],
  },
  { file: SF.lockType, draws: /<LockTypeSelector\b/, consumers: ['src/components/AddToPlanSheet.tsx', 'src/components/PlanPickerController.tsx', 'src/components/itinerary/PlanItemSheet.tsx'] },
  // Only the `selected` fallback changed: a consumer is an importer that passes `selected` to an <Avatar … />. The share
  // sheets no longer do: a chosen person there has the ring and the check of ui/ShareFaces (share.avatar.* and share.thread.*).
  { file: SF.avatar, draws: /<Avatar\b(?:(?!\/>)[\s\S])*?\bselected\b(?:(?!\/>)[\s\S])*?\/>/, consumers: ['app/(tabs)/_layout.tsx'] }, ...changedNested(), // §33.13: the nested sheets, declared at the tail
];

test('every consumer of each changed component is enumerated, from a scan of app/ and src/', () => {
  assert.ok(CLIENT_FILES.length >= 800, `scanned ${CLIENT_FILES.length} files`);
  for (const c of CHANGED) {
    const found = importersOf(c.file).filter((f) => c.draws.test(source(f))).sort();
    assert.deepEqual(found, [...c.consumers].sort(), `${c.file}: its consumers changed — measure the new one's pairs here`);
  }
  // Anti-vacuity: the scan does see importers that draw nothing §33 changed.
  assert.ok(importersOf(SF.avatar).length > 20, 'Avatar has many importers; the selected consumers are enumerated');
  assert.ok(importersOf(SF.lockType).some((f) => !/<LockTypeSelector\b/.test(source(f))), 'LOCK_STYLE / LOCK_LABEL importers draw no selector');
});

test('every use of a new token is in a component this guard measures', () => {
  const changed = new Set([...CHANGED.map((c) => c.file), ...tokenAdopters().map((a) => a.file), ...TEXT_ON_HAZE.map(([file]) => file)]); // tokenAdopters(): measured at the tail
  for (const token of ['signalStrong', 'muteStrong']) {
    const users = CLIENT_FILES.filter((f) => f !== SF.tokens && new RegExp(`\\bcolor\\.${token}\\b`).test(source(f)));
    assert.ok(users.length > 0, `color.${token} is unused`);
    assert.deepEqual(users.filter((f) => !changed.has(f)), [], `color.${token} is used outside the measured components`);
  }
});

// ── 4. The pairs, on every consumer's ground ─────────────────────────────────

/** The field of a Telegraph composer (both chat screens): it holds the input, and is `soft` of the scheme. */
const TELEGRAPH_FIELD = /  field: \{ minHeight: 54,[^}]*backgroundColor: p\.soft \},/;

interface ConsumerPair extends SheetPair {
  /** The component whose change the pair belongs to. */
  component: string;
  /** Where the ground comes from: the component's own ground ('intrinsic', the same for every consumer) or one consumer's. */
  consumer: string;
}

/** The component each MEDIA_SHEET_PAIRS id belongs to, by prefix; the embedded components by their own file. */
function componentOf(p: SheetPair): string {
  if (p.id.startsWith('comments.mentions.')) return SF.mentionList;
  if (p.id.startsWith('comments.capWarning')) return SF.mentionInput;
  if (p.id.startsWith('comments.')) return SF.comments;
  if (p.id.startsWith('share.avatar.')) return SF.avatar;
  if (p.id.startsWith('share.')) return SF.share;
  if (p.id.startsWith('placePicker.')) return SF.placePicker;
  if (p.id.startsWith('planPicker.date.')) return SF.dateField;
  if (p.id.startsWith('planPicker.lock.')) return SF.lockType;
  if (p.id.startsWith('planPicker.')) return SF.planPicker;
  if (p.id.startsWith('disambiguation.')) return SF.disambiguation;
  return nestedComponentOf(p); // §33.13: the nested sheets' ids, at the tail (it throws for an unknown id)
}

const CS = SF.comments;
/** Under a post the comments stand on the page: neither the section nor its wrap paints a ground. */
const POST: Needle[] = [
  ['app/post/[id].tsx', '<View style={{ flex: 1, backgroundColor: color.paper }}>'], ['app/post/[id].tsx', '<View style={[st.section, st.talk]}>'],
  ['app/post/[id].tsx', '<CommentsSection'], [CS, '<View style={sec.wrap}>'], [CS, '  wrap: { gap: space.md },'],
];
/** What the section draws on the page beside the comments themselves: the sheet's own parts, so the sheet's own needles hold. */
const ON_THE_PAGE: Record<string, Needle> = {
  'comments.empty': [CS, '<View style={sec.bleed}><NoComments failed={commentsFailed} /></View>'],
  'comments.replyContext.text': [CS, '            <Composer\n              inputRef={mentionRef}\n              inset={0} foot={0}'],
  'comments.draftError': [CS, '              draftError={draftError} draftReady={draftReady}'],
  'comments.typing': [CS, '              typingCount={typingCount}'],
  'comments.discardDraft': [CS, '              draftError={draftError} draftReady={draftReady} onDiscard={() => void discard()}'],
};
const sheetPair = (id: string): SheetPair => {
  const p = MEDIA_SHEET_PAIRS.find((x) => x.id === id);
  if (!p) throw new Error(`${id} is missing from the fixture`);
  return p;
};
const CAP_WARNING = sheetPair('comments.capWarning'), THEME = 'src/features/telegraph/theme/telegraphTheme.ts';
const LOCK_HINT = sheetPair('planPicker.lock.hint');
const FORM_KIT = 'src/components/ui/formKit.tsx';

const CONSUMER_PAIRS: ConsumerPair[] = [
  // Passport navigation uses the same self-painted selected fallback.
  { id: 'passport.avatar.initialsSelected', fg: color.onInk, on: 'sheetSignalStrong', kind: 'text', component: SF.avatar, consumer: 'app/(tabs)/_layout.tsx',
    at: [['app/(tabs)/_layout.tsx', 'selected={selected}'], [SF.avatar, 'fallbackSelected: { backgroundColor: color.signalStrong },'], [SF.avatar, 'selected && { color: color.onInk }']] },
  // As they render when opened from Media — the sheet paints its own ground, so every consumer sees these.
  ...MEDIA_SHEET_PAIRS.map((p) => ({ ...p, component: componentOf(p), consumer: 'intrinsic' })),
  // CommentsSection draws the same comment rows and the same composer inline on the post screen's paper. What has a ground
  // of its own there (the box, the buttons, the notices) is measured above.
  ...MEDIA_SHEET_PAIRS.filter((p) => p.list || p.id in ON_THE_PAGE).map((p): ConsumerPair => ({
    ...p, id: p.id.replace(/^comments\./, 'commentsSection.'), on: 'sheetPaper', wasOn: p.wasOn === undefined ? undefined : 'sheetPaper',
    at: [...p.at, ...POST, ...(p.id in ON_THE_PAGE ? [ON_THE_PAGE[p.id]] : [])], component: SF.comments, consumer: 'app/post/[id].tsx',
  })),
  // MentionInput's hashtag-cap warning sits on whatever holds the input: a chat's own field, or the page of a composer.
  // The chats follow the phone's light or dark scheme (telegraphTheme), so their field has two grounds. The chats
  // give it the `danger` of their scheme, which can be read on both; everywhere else it is DANGER of formKit, made for light grounds.
  ...([
    ['app/messages/[id].tsx', 'light', 'sheetSoft', TELEGRAPH_FIELD, "soft: '#F4F5F7',"],
    ['app/messages/[id].tsx', 'dark', 'sheetChatDark', TELEGRAPH_FIELD, "soft: '#1F1F23',"],
    ['src/components/GroupChatScreen.tsx', 'light', 'sheetSoft', TELEGRAPH_FIELD, "soft: '#F4F5F7',"],
    ['src/components/GroupChatScreen.tsx', 'dark', 'sheetChatDark', TELEGRAPH_FIELD, "soft: '#1F1F23',"],
    ['src/components/HighlightComposer.tsx', '', 'sheetPaper', /sheet: \{\s*backgroundColor: color\.paper,/, ''],
    ['src/components/PostcardComposer.tsx', '', 'sheetPaper', 'root: { flex: 1, backgroundColor: color.paper },', ''],
    ['src/components/PulseCreate.tsx', '', 'sheetPaper', 'page: { flex: 1, backgroundColor: color.paper },', ''],
  ] as const).map(([file, scheme, on, ground, shade]): ConsumerPair => ({
    id: `mentionInput.capWarning.${file}${scheme && `.${scheme}`}`, fg: scheme === 'dark' ? '#FF8A7A' : scheme === 'light' ? '#C42B1C' : CAP_WARNING.fg, on, kind: 'text',
    // On the ground of that day: the white compose bar of the light scheme, the paper of a composer. The dark bar was never in this table before.
    ...(scheme === 'dark' ? {} : { was: CAP_WARNING.was, wasOn: scheme ? 'sheetPaperRaised' as const : 'sheetPaper' as const }),
    at: [[file, scheme ? '<MentionInput warningColor={palette.danger}' : '<MentionInput'], [file, ground], ...(shade ? [[THEME, shade], [THEME, `danger: '${scheme === 'dark' ? '#FF8A7A' : '#C42B1C'}',`], [SF.mentionInput, '!!warningColor && { color: warningColor }']] as const : []), ...CAP_WARNING.at.filter(([f]) => f !== CS)], component: SF.mentionInput, consumer: file,
  })),
  // LockTypeSelector's hint sits on the sheet that holds the selector.
  ...([
    ['src/components/AddToPlanSheet.tsx', '<View style={[sheetLook.page, sh.sheet]}>'],
    ['src/components/itinerary/PlanItemSheet.tsx', '<View style={[sheetLook.page, sh.sheet]}>'],
  ] as const).map(([file, ground]): ConsumerPair => ({
    id: `lockType.hint.${file}`, fg: LOCK_HINT.fg, was: LOCK_HINT.was, on: 'sheetPaper', kind: 'text',
    at: [[file, '<LockTypeSelector value={lockType} onChange={setLockType} />'], [file, ground], ['src/components/ui/SheetParts.tsx', /  page: \{[^}]*backgroundColor: brand\.paper,/], ...LOCK_HINT.at.filter(([f]) => f === SF.lockType || f === FORM_KIT)], component: SF.lockType, consumer: file,
  })), ...nestedConsumerPairs(), // §33.13: the attachment tray on its other consumers' grounds, at the tail
];

/** What a pair read at e9e0b0404: its colour then, on its ground then, in the shade that ground had then. A pair that did not move reads the same. */
function measureBefore(pair: ConsumerPair): number {
  if (pair.was === undefined && pair.wasOn === undefined) return measureRatio(pair.fg, ALL_SHEET_SURFACES[pair.on]);
  const ground = pair.wasOn ?? pair.on;
  return measureRatio(pair.was ?? pair.fg, SURFACES_BEFORE[ground] ?? ALL_SHEET_SURFACES[ground]);
}

interface Measured { pair: ConsumerPair; before: number; after: number; threshold: number | null }
const MEASURED: Measured[] = CONSUMER_PAIRS.map((pair) => ({
  pair,
  before: measureBefore(pair), // §33.13: floors a photo ground
  after: measureRatio(pair.fg, ALL_SHEET_SURFACES[pair.on]),
  threshold: pair.kind === 'decor' ? null : THRESHOLD[pair.kind],
}));
const improved = MEASURED.filter((m) => m.after > m.before + EPS);
const worse = MEASURED.filter((m) => m.after < m.before - EPS);
/** Mostly pairs that record no `was`: they are measured, and compared with nothing. */
const unchanged = MEASURED.filter((m) => Math.abs(m.after - m.before) <= EPS);

test('the new tokens are the lightest same-hue shades that clear AA where they are used', () => {
  // signalStrong: text on a light ground or a tint, and the fill under light text. Every such pair of the sheets, and of the
  // adopters below, where the redesign lays most of them on tint (brand.strong is the same colour).
  const strongText = [...MEASURED.map((m) => m.pair), ...tokenAdopters().flatMap((a) => a.pairs)].filter((p) => p.kind === 'text' && (p.fg === color.signalStrong || p.on === 'sheetSignalStrong'));
  assert.ok(strongText.length >= 60, `${strongText.length} signalStrong text pairs`);
  assert.equal(color.signalStrong, scale(color.signal, 0.77), 'signalStrong is signal ×0.77');
  const worstAt = (k: number) => Math.min(...strongText.map((p) => (p.on === 'sheetSignalStrong'
    ? ratioOn(p.fg, [scale(color.signal, k)])
    : ratioOn(scale(color.signal, k), adopterGround(p.on)))));
  assert.ok(worstAt(0.77) >= 4.5, `×0.77 reads ${worstAt(0.77).toFixed(3)}`);
  assert.ok(worstAt(0.78) < 4.5, `×0.78 would also clear (${worstAt(0.78).toFixed(3)}) — signalStrong is darker than it needs to be`);
  // muteStrong: quiet words on a haze fill, the darkest light ground. `mute` has the same shade, so either may stand there.
  // Until 2026-12-30 it was "the former mute ×0.98"; the redesign took the warmth out of it, so it is measured by itself:
  // the two tones that were tried before fail on the haze of their day, and this one is less than 6 % above the bar.
  const haze = measureRatio(color.muteStrong, SHEET_SURFACES.sheetHaze);
  assert.equal(color.mute, color.muteStrong, 'secondary text can stand on every light ground, haze too');
  assert.ok(haze >= 4.5 && haze < 4.5 * 1.06, `muteStrong reads ${haze.toFixed(2)} on haze`);
  assert.ok(measureRatio(MUTE_BEFORE, SURFACES_BEFORE.sheetHaze!) < 4.5, 'the mute of e9e0b0404 failed there');
  assert.ok(measureRatio(color.faint, SHEET_SURFACES.sheetHaze) < 3, 'and `faint` fails on every light ground');
});

test('every consumer pair is anchored in the source: each needle is found in its file', () => {
  const missing: string[] = [];
  for (const p of CONSUMER_PAIRS) for (const [file, needle] of p.at) {
    const text = source(file);
    if (!(typeof needle === 'string' ? text.includes(needle) : needle.test(text))) missing.push(`${p.id}: ${file} does not contain ${String(needle)}`);
  }
  assert.deepEqual(missing, [], 'a component changed a colour this guard measures — re-measure the pair');
  assert.equal(new Set(CONSUMER_PAIRS.map((p) => p.id)).size, CONSUMER_PAIRS.length, 'pair ids are unique');
});

test('no consumer pair got worse, and none that is asserted ends below WCAG AA', () => {
  // "Worse" can only be asked of a pair that records what it was (point 5 at the top). The bar below is for every pair.
  assert.deepEqual(worse.map((m) => `${m.pair.id}: ${m.before.toFixed(2)} → ${m.after.toFixed(2)}`), []);
  assert.deepEqual(MEASURED.filter((m) => m.threshold !== null && m.after < m.threshold).map((m) => `${m.pair.id}: ${m.after.toFixed(2)} < ${m.threshold}`), []);
});

test('every pair that changed since §33 began was changed for a reason: it was below AA', () => {
  // Until 2026-12-30 some pairs that already passed were let through here, because they were drawn with one that failed (a
  // spinner beside its label). None is left, so none is named any more. A pair the redesign only draws in another colour
  // carries no `was`: it could be read before, and it may read lower now as long as it clears its bar.
  const moved = MEASURED.filter((m) => m.pair.was !== undefined || m.pair.wasOn !== undefined);
  assert.ok(moved.length >= 60, `${moved.length} moved pairs`);
  const unexplained = moved.filter((m) => m.threshold !== null && m.before >= m.threshold);
  assert.deepEqual(unexplained.map((m) => `${m.pair.id}: was ${m.before.toFixed(2)}`), []);
});

test('the counts: consumers, pairs, improved, unchanged, worse', () => {
  const consumers = new Set(CHANGED.flatMap((c) => c.consumers));
  const counts = {
    changedComponents: CHANGED.length,
    consumers: consumers.size,
    pairs: MEASURED.length,
    asserted: MEASURED.filter((m) => m.threshold !== null).length,
    improved: improved.length,
    unchanged: unchanged.length,
    worse: worse.length,
    failingBefore: MEASURED.filter((m) => m.threshold !== null && m.before < m.threshold).length,
    failingAfter: MEASURED.filter((m) => m.threshold !== null && m.after < m.threshold).length,
  };
  assert.equal(counts.improved + counts.unchanged + counts.worse, counts.pairs);
  // A change to any of these is a change to what this table claims. `worse` and `failingAfter` are 0 or a page has to be repaired.
  // 2026-12-30: the redesign drew the sheets anew, so the pairs were measured again on the pages of now. Parts that are gone took
  // their pairs with them, and those of ui/SheetParts, the tray and the chats came in. Radar opens GlobalPlacePicker (+1 consumer);
  // the two share sheets no longer draw a `selected` Avatar (-2). Before it: consumers 77, pairs 311, asserted 246, failingBefore 89.
  // `unchanged` counts the pairs that are compared with nothing too, so it does not say that so many parts look as they did.
  // census-media §33 cites the count before the nested sheets of §33.13, which was: assert.deepEqual(counts, { changedComponents: 10, consumers: 54, pairs: 205, asserted: 160, improved: 74, unchanged: 131, worse: 0, failingBefore: 65, failingAfter: 0 })
  assert.deepEqual(counts, { changedComponents: 16, consumers: 77, pairs: 310, asserted: 266, improved: 76, unchanged: 234, worse: 0, failingBefore: 72, failingAfter: 0 });
});

test('print the before/after table when SHEET_CONTRAST_TABLE=1', () => {
  if (process.env.SHEET_CONTRAST_TABLE !== '1') return;
  const rows = MEASURED.map((m) => {
    const bar = m.threshold ?? '—';
    const verdict = m.threshold === null ? 'decor' : m.after >= m.threshold ? 'PASS' : 'FAIL';
    const delta = m.after > m.before + EPS ? 'improved' : m.after < m.before - EPS ? 'WORSE' : m.pair.was === undefined && m.pair.wasOn === undefined ? 'not compared' : 'unchanged';
    return `| ${m.pair.id} | ${m.pair.consumer} | ${m.pair.was ?? m.pair.fg} on ${m.pair.wasOn ?? m.pair.on} | ${m.before.toFixed(2)} | ${m.pair.fg} on ${m.pair.on} | ${m.after.toFixed(2)} | ${bar} | ${verdict} | ${delta} |`;
  });
  console.log(['| pair | consumer | before | ratio | after | ratio | bar | result | change |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |', ...rows].join('\n'));
});

// ═══ census-media §33.13 — the nested sheets, appended at the TAIL so the lines §33 cites do not move ═══
// Function declarations are hoisted, so the lists above can spread what these return; each reads only
// imports, never a later `const`.

/** A photo ground ('PHOTO' at the bottom) is floored over every underlay on a 16-level grid, as mediaContrast.test.ts does. */
function measureRatio(fg: string, layers: readonly string[]): number {
  if (layers[0] !== 'PHOTO') return ratioOn(fg, layers);
  const levels = Array.from({ length: 16 }, (_, i) => i * 17);
  let min = Infinity;
  for (const r of levels) for (const g of levels) for (const b of levels) {
    let bg: Rgba = { r, g, b, a: 1 };
    for (const l of layers.slice(1)) bg = over(parseColor(l), bg);
    const v = contrast(over(parseColor(fg), bg), bg);
    if (v < min) min = v;
  }
  return min;
}

function nestedComponentOf(p: SheetPair): string {
  if (p.id.startsWith('tagPreview.')) return SF_NESTED.tagPreview;
  if (p.id.startsWith('profilePreview.')) return SF_NESTED.profilePreview;
  if (p.id.startsWith('likers.')) return SF_NESTED.likers;
  if (p.id.startsWith('report.photoButton.')) return SF_NESTED.photoButton;
  if (p.id.startsWith('report.source.')) return SF_NESTED.sourceSheet;
  if (p.id.startsWith('report.tray.')) return SF_NESTED.tray;
  if (p.id.startsWith('report.')) return SF_NESTED.report;
  throw new Error(`no component for ${p.id}`);
}

/** The nested sheets §33.13 changed, and every consumer that draws each (MediaPickerButton and AvatarImage did not change). */
function changedNested(): Changed[] {
  return [
    { file: SF_NESTED.tagPreview, draws: /<TagPreviewSheet\b/, consumers: ['src/components/RichText.tsx'] },
    { file: SF_NESTED.profilePreview, draws: /<ProfilePreviewCard\b/, consumers: ['src/components/CommentsSheet.tsx'] },
    { file: SF_NESTED.likers, draws: /<EngagementUserListSheet\b/, consumers: ['src/components/CommentsSheet.tsx', 'src/components/HighlightViewer.tsx', 'src/components/PostEngagementBar.tsx'] },
    // RESTATED by lane tm-telegraph (WP-08, TM-TEL-D4): app/messages/[id].tsx no longer draws ReportSheet — a
    // per-message report now files through the Telegraph route (MessageReportSheet), which snapshots §22 evidence.
    { file: SF_NESTED.report, draws: /<ReportSheet\b/, consumers: [
      'app/(rent-a-buddy)/buddy/[id].tsx', 'app/event/[id].tsx', 'app/map/index.tsx', 'app/post/[id].tsx', 'app/u/[username].tsx',
      // These callers use the same opaque paperRaised report sheet measured below.
      'src/components/CommentsSheet.tsx', 'src/components/HighlightViewer.tsx', 'src/components/PulseFeedCard.tsx',
      'src/components/ReviewsSection.tsx', 'src/components/StoryViewer.tsx', 'src/components/ThreadSafetySheet.tsx',
      'src/components/map/MapEntityActionRow.tsx', 'src/hooks/usePageReport.tsx',
    ] },
    { file: SF_NESTED.sourceSheet, draws: /<MediaSourceSheet\b/, consumers: ['app/profile/edit/photos.tsx', 'src/components/EventComposerSheet.tsx', 'src/components/MemoriesTab.tsx', 'src/components/ui/MediaPickerButton.tsx'] },
    { file: SF_NESTED.tray, draws: /<MediaAttachmentTray\b/, consumers: ['app/(rent-a-buddy)/become/apply.tsx', 'app/review/[entityType]/[entityId].tsx', 'src/components/ReportSheet.tsx', 'src/components/discovery/SubmitPlaceSheet.tsx'] },
  ];
}

/**
 * MediaAttachmentTray on its other consumers. Its error line sits on their page (ReportSheet's is measured with the sheet).
 * What only these consumers turn on (the mark of a video, the cover star, the words for a photo, the arrows and the grip
 * for the order) paints its own ground, so it is measured once.
 */
function nestedConsumerPairs(): ConsumerPair[] {
  const errorText = MEDIA_SHEET_PAIRS.find((p) => p.id === 'report.tray.errorText');
  if (!errorText) throw new Error('report.tray.errorText is missing from the fixture');
  const tray = SF_NESTED.tray, formKit = 'src/components/ui/formKit.tsx';
  const part = (id: string, fg: string, on: SheetSurface, kind: Kind, at: Needle[]): ConsumerPair =>
    ({ id: `tray.${id}`, fg, on, kind, at: at.map(([f, n]) => [f, n] as const), component: tray, consumer: 'intrinsic' });
  const cover: Needle[] = [[tray, 'style={[s.coverBtn, item.isCover && s.coverBtnActive]}'], [tray, 'color={item.isCover ? brand.ink : brand.paper}']];
  const words: Needle = [tray, /altTextInput: \{[^}]*backgroundColor: brand\.soft,[^}]*color: brand\.ink,/];
  return [...([
    ['src/components/discovery/SubmitPlaceSheet.tsx', /container: \{[^}]*backgroundColor: color\.paper,/],
    ['app/review/[entityType]/[entityId].tsx', /container: +\{ flex: 1, backgroundColor: brand\.paper \},/],
    ['app/(rent-a-buddy)/become/apply.tsx', 'page: { flex: 1, backgroundColor: brand.paper },'],
  ] as const).map(([file, ground]): ConsumerPair => ({
    id: `tray.errorText.${file}`, fg: errorText.fg, was: errorText.was, on: 'sheetPaper', kind: 'text',
    at: [[file, '<MediaAttachmentTray'], [file, ground], ...errorText.at.filter(([f]) => f === tray || f === formKit)], component: tray, consumer: file,
  })),
  part('video.photoFloor', brand.paper, 'trayButtonPhoto', 'ui', [[tray, /videoOverlay: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.72\)' \}/], [tray, '<VideoIcon size={18} strokeWidth={2.3} color={brand.paper} />']]),
  part('cover.idle.photoFloor', brand.paper, 'trayButtonPhoto', 'ui', [...cover, [tray, /coverBtn: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.72\)' \}/]]),
  part('cover.chosen', brand.ink, 'sheetSignal', 'ui', [...cover, [tray, 'coverBtnActive: { backgroundColor: brand.orange },']]),
  part('words.text', brand.ink, 'sheetSoft', 'text', [words]),
  part('words.placeholder', brand.secondary, 'sheetSoft', 'text', [words, [tray, 'placeholder="Alt text…" accessibilityLabel="Alt text"\n          placeholderTextColor={brand.secondary}']]),
  part('reorder.arrow', brand.ink, 'sheetSoft', 'ui', [[tray, /reorderBtn: \{[^}]*backgroundColor: brand\.soft,/], [tray, '<Icon size={20} strokeWidth={2.4} color={brand.ink} />']]),
  // Drawn over the photo that is under the finger, and only while it is held: it says nothing that the hand does not know, and the card lifts too.
  part('grip.photoFloor', brand.paper, 'trayGripPhoto', 'decor', [[tray, /gripOverlay: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.35\)' \}/], [tray, '<GripVertical size={34} strokeWidth={2.3} color={brand.paper} />']]),
  ];
}

// ═══ New-token adopters outside §33, appended at the TAIL ═══
// A component §33 did not change may still adopt `signalStrong` / `muteStrong` — that is what the tokens are
// for. It is NOT folded into §33's recorded counts above (those describe §33's own components), but it is held to
// the same proof: its consumers are enumerated from a scan, every pair the token forms is anchored in the
// source on the ground it is actually drawn on, and every such pair clears WCAG AA. "every use of a new token" above
// accepts one only in a file listed here, in CHANGED or in TEXT_ON_HAZE, so an unmeasured adopter still turns the guard red.
// Since the redesign most pages take the same orange as `brand.strong`; those files are counted in BRAND_STRONG below.

interface TokenAdopter {
  file: string;
  draws: RegExp;
  consumers: readonly string[];
  pairs: readonly AdopterPair[]; // a ConsumerPair that may stand on a trips card's own ground (AdopterPair, below)
}

/** `brand.strong` is `signalStrong` by another name: words in it on the three light grounds of the pages, and light words on a fill of it. */
function brandAdopter(): TokenAdopter {
  const file = 'src/theme/brand.ts', kit = 'src/components/admin/AdminKit.tsx', home = 'app/(rent-a-buddy)/admin/index.tsx';
  const role: Needle = [file, 'strong: color.signalStrong,'];
  const words = (on: AdopterPair['on']): AdopterPair => ({ id: `rumazi.strong.${on}`, fg: brand.strong, on, kind: 'text', at: [role], component: file, consumer: 'intrinsic' });
  /** The fills, all of them in the pages of the staff: what has to be seen first, and the last step before something that cannot be undone. */
  const onFill = (id: string, at: Needle[]): AdopterPair => ({ id: `rumazi.strongFill.${id}`, fg: brand.paper, on: 'sheetSignalStrong', kind: 'text', at: [role, ...at], component: file, consumer: 'intrinsic' });
  const label: Needle = [kit, "const ink = tone === 'primary' || tone === 'destroy' || tone === 'clear' ? brand.paper : tone === 'danger' || tone === 'paper' ? brand.strong : brand.ink;"];
  return {
    file, draws: /\bbrand\.strong\b/, consumers: Object.keys(BRAND_STRONG),
    pairs: [words('sheetPaper'), words('sheetPaperRaised'), words('sheetSoft'), words('sheetTint'),
      onFill('figure', [[kit, 'figureAlert: { backgroundColor: brand.strong },'], [kit, "tone === 'alert' && s.onDark]}>{label}"], [kit, 'onDark: { color: brand.paper },']]),
      onFill('destroy', [[kit, 'destroy: { backgroundColor: brand.strong },'], label]),
      onFill('confirm.words', [[kit, /confirm: \{[^}]*backgroundColor: brand\.strong,/], [kit, /confirmText: \{[^}]*color: brand\.paper \}/]]),
      onFill('confirm.clearButton', [[kit, /confirm: \{[^}]*backgroundColor: brand\.strong,/], [kit, 'clear: { borderWidth: 1.5, borderColor: brand.paper },'], label]),
      onFill('notice', [[kit, 'noticeStop: { backgroundColor: brand.strong },'], [kit, "const ink = tone === 'stop' ? brand.paper"]]),
      onFill('urgentAlerts', [[home, 'urgent: { backgroundColor: brand.strong },'], [home, 'title: { ...voice.section, color: brand.paper },'], [home, /count: \{[^}]*color: brand\.paper,/]]),
    ],
  };
}

test('the brand colours can be read on the grounds the pages lay them on', () => {
  const marks = 3, words = 4.5;
  for (const [fg, minimum, ...grounds] of [
    [brand.ink, words, brand.paper, brand.soft, brand.tint, brand.line, brand.orange],
    [brand.secondary, words, brand.paper, brand.soft, brand.tint, brand.line],
    [brand.strong, words, brand.paper, brand.soft, brand.tint],
    [brand.orange, marks, brand.paper, brand.soft], [brand.orange, words, brand.ink, brand.dark],
    [brand.accent, words, brand.ink, brand.dark],
    [brand.onInk, words, brand.ink, brand.dark, brand.inkLine],
    [brand.paper, words, brand.ink, brand.dark, brand.inkLine, brand.strong, brand.secondary],
  ] as const) for (const bg of grounds) assert.ok(measureRatio(fg, [bg]) >= minimum, `${fg} on ${bg}: ${measureRatio(fg, [bg]).toFixed(2)} < ${minimum}`);
  // What each stronger tone is there for: the plain orange is no colour for words on a light ground, and strong is none on a line-grey one or on ink.
  for (const bg of [brand.paper, brand.soft, brand.tint]) assert.ok(measureRatio(brand.orange, [bg]) < words, bg);
  for (const bg of [brand.line, brand.ink]) assert.ok(measureRatio(brand.strong, [bg]) < words, `strong can be read on ${bg} now: say so where it is counted`);
});

function tokenAdopters(): TokenAdopter[] {
  return [tripShareAdopter(), nearbyAdopter(), engagementBarAdopter(), stampButtonAdopter(), brandAdopter(), itineraryPasteAdopter(), crewSharesAdopter(), tripFlightsAdopter(), flightWarningAdopter(), ...tripsCardAdopters()];
}

test('every new-token adopter outside §33 is enumerated, anchored, and clears AA on its own ground', () => {
  const adopters = tokenAdopters();
  assert.ok(adopters.length > 0);
  const problems: string[] = [];
  for (const a of adopters) {
    assert.ok(!CHANGED.some((c) => c.file === a.file), `${a.file} is a §33 component — measure it there`);
    const found = importersOf(a.file).filter((f) => a.draws.test(source(f))).sort();
    assert.deepEqual(found, [...a.consumers].sort(), `${a.file}: its consumers changed — measure the new one's pairs here`);
    // Every use of the token in the adopter, by either name, is one of its measured pairs (by the style line each pair anchors).
    const tokenLines = source(a.file).split('\n').filter((l) => /\bcolor\.(signalStrong|muteStrong)\b|\bbrand\.strong\b/.test(l)).map((l) => l.trim());
    const anchored = new Set(a.pairs.flatMap((p) => p.at.filter(([f, n]) => f === a.file && typeof n === 'string').map(([, n]) => (n as string).trim())));
    for (const l of tokenLines) if (!anchored.has(l)) problems.push(`${a.file}: a use of the token with no measured pair: ${l}`);
    for (const p of a.pairs) {
      for (const [file, needle] of p.at) {
        const text = source(file);
        if (!(typeof needle === 'string' ? text.includes(needle) : needle.test(text))) problems.push(`${p.id}: ${file} does not contain ${String(needle)}`);
      }
      assert.notEqual(p.kind, 'decor', `${p.id}: a new-token pair is asserted, never decor`);
      const ratio = measureRatio(p.fg, adopterGround(p.on)); // a shared ground, or a trips card's own (tripsGrounds()); an unknown name throws
      const bar = THRESHOLD[p.kind as Exclude<Kind, 'decor'>];
      if (ratio < bar) problems.push(`${p.id}: ${ratio.toFixed(2)} < ${bar}`);
    }
  }
  assert.deepEqual(problems, []);
  const ids = adopters.flatMap((a) => a.pairs.map((p) => p.id));
  assert.equal(new Set(ids).size, ids.length, 'pair ids are unique');
});

/**
 * Every file that draws in `brand.strong`, and how often (counted in code, not in comments). Each use was followed to its
 * ground on 2026-12-30: white paper, `soft` or `tint`, where it reads 5.25, 4.82 and 4.53, or it is itself the fill under
 * white words (brandAdopter above). It must not stand on `line` / `haze` (4.33) or on ink (3.50: words take `accent` there).
 * A new use changes a number here: look what it lies on first. A number says how often, not where: whoever moves a use to
 * another ground, or repaints the ground under one, has to look for himself. Other names of the colour are in STRONG_NAMES.
 */
const BRAND_STRONG: Record<string, number> = {
  'app/(auth)/onboarding.tsx': 5, 'app/(auth)/sign-in.tsx': 4, 'app/(rent-a-buddy)/admin/index.tsx': 1, 'app/(rent-a-buddy)/admin/marketplace.tsx': 1, 'app/(rent-a-buddy)/become/apply.tsx': 1,
  'app/(rent-a-buddy)/booking/[id].tsx': 2, 'app/(rent-a-buddy)/buddy/[id].tsx': 2, 'app/(rent-a-buddy)/checkout.tsx': 2, 'app/(rent-a-buddy)/offers.tsx': 1, 'app/(rent-a-buddy)/saved.tsx': 1,
  'app/(tabs)/discovery.tsx': 1, 'app/(tabs)/events.tsx': 2, 'app/(tabs)/index.tsx': 1, 'app/create-ai.tsx': 1, 'app/featured.tsx': 1, 'app/gems/[id].tsx': 1, 'app/gems/submit.tsx': 2,
  'app/meetup/[id].tsx': 2, 'app/notifications.tsx': 2, 'app/post/[id].tsx': 1, 'app/reminders/index.tsx': 1, 'app/route/[id].tsx': 1, 'app/saved-places.tsx': 2, 'app/search.tsx': 1, 'app/stamp-collections.tsx': 1,
  'app/stories.tsx': 4, 'src/components/AddToEventSheet.tsx': 1, 'src/components/ArchiveWall.tsx': 1, 'src/components/DailyBriefCard.tsx': 6, 'src/components/DiscoveryWall.tsx': 2,
  'src/components/ExploreTodaySection.tsx': 1, 'src/components/HighlightViewersSheet.tsx': 1, 'src/components/IllustratedStamp.tsx': 2, 'src/components/LivePulseRail.tsx': 3,
  'src/components/PassportStamps.tsx': 1, 'src/components/PlanPickerController.tsx': 1, 'src/components/PostSaveDestinationPanel.tsx': 1, 'src/components/PostWrongPlaceSheet.tsx': 1,
  'src/components/PostcardComposer.tsx': 1, 'src/components/PulseCities.tsx': 1, 'src/components/PulseCreate.tsx': 6, 'src/components/RichText.tsx': 2, 'src/components/SaveToCollectionSheet.tsx': 2,
  'src/components/SavedListHead.tsx': 1, 'src/components/StoryComposer.tsx': 2, 'src/components/SuggestedMemoryModal.tsx': 1, 'src/components/TripPage.tsx': 1, 'src/components/admin/AdminKit.tsx': 8,
  'src/components/cards/NotificationCard.tsx': 1, 'src/components/cards/PostCard.tsx': 1, 'src/components/compass/CompassChatBlocks.tsx': 2, 'src/components/compass/CompassLive.tsx': 1,
  'src/components/compass/CompassPage.tsx': 1, 'src/components/compass/TripHeartbeatCard.tsx': 2, 'src/components/discovery/DiscoveryEventPostsRail.tsx': 1, 'src/components/discovery/ForYouTab.tsx': 1,
  'src/components/discovery/PlaceCard.tsx': 4, 'src/components/discovery/SubmitPlaceSheet.tsx': 1, 'src/components/discovery/TravelerPreviewCard.tsx': 1, 'src/components/events/EventPageParts.tsx': 1,
  'src/components/events/ListKit.tsx': 1, 'src/components/events/StepKit.tsx': 1, 'src/components/intel/IntelModalScaffold.tsx': 1, 'src/components/interaction/ReportUserSheet.tsx': 1,
  'src/components/interaction/UserQuestionSheet.tsx': 1, 'src/components/itinerary/TimelineView.tsx': 6, 'src/components/layover/layoverFormat.ts': 1, 'src/components/layover/layoverKit.tsx': 1,
  'src/components/map/MapCarousel.tsx': 1, 'src/components/map/MapEntityActionRow.tsx': 1, 'src/components/media/AddGemForm.tsx': 1, 'src/components/media/RoamMessage.tsx': 1,
  'src/components/media/consentSheetLook.tsx': 1, 'src/components/meetups/MeetupTicket.tsx': 1, 'src/components/passport/PassportStory.tsx': 1, 'src/components/place/FormPage.tsx': 1,
  'src/components/primitives.tsx': 2, 'src/components/pulse/CityCount.tsx': 1, 'src/components/pulse/PlanTiles.tsx': 1, 'src/components/rentBuddy/BuddyPortrait.tsx': 1,
  'src/components/rentabuddy/BookingKit.tsx': 1, 'src/components/rentabuddy/BookingLifecyclePanel.tsx': 1, 'src/components/rentabuddy/BookingPass.tsx': 2, 'src/components/settings/SettingsUI.tsx': 1,
  'src/components/stamps/StampAdmireBlock.tsx': 1, 'src/components/stamps/StampCard.tsx': 1, 'src/components/stamps/StampGrid.tsx': 2, 'src/components/stamps/StampPage.tsx': 1,
  'src/components/trip/NeighborhoodMatchSheet.tsx': 2, 'src/components/trip/TripEntrySection.tsx': 1, 'src/components/trip/TripFsqPlacesSection.tsx': 1, 'src/components/trip/TripReadinessCard.tsx': 3,
  'src/components/trip/TripStageSpineCard.tsx': 3, 'src/components/ui/AppHeader.tsx': 3, 'src/components/ui/SheetParts.tsx': 2, 'src/components/ui/SheetTicket.tsx': 1,
  'src/features/live/PlaceLivePanel.tsx': 1, 'src/features/memories/album.tsx': 2, 'src/features/memories/albumForm.tsx': 1, 'src/features/passport/EventPassportScreen.tsx': 1,
  'src/features/passport/JourneysScreen.tsx': 3, 'src/features/passport/MemoryRecapsScreen.tsx': 2, 'src/features/passport/MyWorldScreen.tsx': 2, 'src/features/passport/PlansScreen.tsx': 1,
  'src/features/passport/TrustScreen.tsx': 2, 'src/features/passport/YearbookScreen.tsx': 2, 'src/features/roam/roamLook.tsx': 1, 'src/features/telegraph/theme/telegraphTheme.ts': 1,
  'src/features/trips/anchors/PrivatePlacesCard.tsx': 1, 'src/features/trips/closeout/TripCloseoutCard.tsx': 1, 'src/features/trips/closeout/TripPostTripCard.tsx': 1,
  'src/features/trips/crew/CrewMapSection.tsx': 2, 'src/features/trips/crew/CrewMemberCard.tsx': 3, 'src/features/trips/crew/LiveShareSheet.tsx': 1, 'src/features/trips/crew/TripRegroupCard.tsx': 2,
  'src/features/trips/disruption/TripRescueEntry.tsx': 2, 'src/features/trips/joinRequests/JoinRequestsList.tsx': 1, 'src/features/trips/lifecycle/TripLifecycleCard.tsx': 5,
  'src/features/trips/map/TripMapLayersCard.tsx': 2, 'src/features/trips/offline/TripOfflineCard.tsx': 3, 'src/features/trips/offline/TripOfflineTiles.tsx': 1,
  'src/features/trips/opportunities/TripFreeTimeCard.tsx': 1, 'src/features/trips/opportunities/TripReplanCard.tsx': 1, 'src/features/trips/planning/TripDecisionsCard.tsx': 1,
  'src/features/trips/planning/TripFeasibilityCard.tsx': 1, 'src/features/trips/planning/TripItineraryPaste.tsx': 1, 'src/features/trips/planning/planKit.tsx': 2,
  'src/features/trips/shared/tripLook.tsx': 1, 'src/features/trips/sharedContent/TripSharedContentSection.tsx': 3, 'src/features/trips/stages/TripStageControls.tsx': 5,
  'src/features/trips/timeline/TripTimelineConflictsCard.tsx': 1, 'src/features/trips/today/TripTodayCard.tsx': 1, 'src/features/wall/components/CaughtUpState.tsx': 1,
};

test('every use of brand.strong is counted, so that a new one is measured on its ground first', () => {
  const count = (file: string, code: string) => {
    let n = 0;
    (function visit(node: ts.Node) {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'strong' && ts.isIdentifier(node.expression) && node.expression.text === 'brand') n++;
      ts.forEachChild(node, visit);
    })(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return n;
  };
  assert.equal(count('x.tsx', "// brand.strong\nconst s = { a: { color: brand.strong }, b: on ? brand.strong : 'x' }; <T color={brand.strong} />"), 3);
  const found = Object.fromEntries([...appSources()].filter(([, code]) => code.includes('brand.strong')).map(([file, code]) => [file, count(file, code)] as const).filter(([, n]) => n > 0));
  assert.deepEqual(found, BRAND_STRONG);
});

/**
 * `brand.strong` by other names: a file that says WARN does not say `brand.strong`, so the count above misses it. Counted in
 * the same way, and each use followed to its ground on the same day. What the kit itself lays under the name is measured.
 */
const LAYOVER = 'src/components/layover/', LAYOVER_KIT = `${LAYOVER}layoverKit.tsx`, CONSENT_LOOK = 'src/components/media/consentSheetLook.tsx', CHAT_THEME = 'src/features/telegraph/theme/telegraphTheme.ts';
const STRONG_NAMES: { name: RegExp; from: string; means: string; uses: Record<string, number>; on: [fg: string, ground: string, needle: string | RegExp][] }[] = [
  {
    name: /^(WARN|lay\.warn)$/, from: LAYOVER_KIT, means: 'export const WARN = brand.strong;',
    uses: Object.fromEntries(([
      ['AirportConditionsCard', 2], ['CanILeaveCard', 5], ['LayoverAirportLayout', 1], ['LayoverCheckpointControl', 1], ['LayoverCompassCard', 1], ['LayoverConstraintsCard', 6], ['LayoverCrewLocationCard', 1],
      ['LayoverCrewPlanCard', 3], ['LayoverCrewSection', 3], ['LayoverExperiencePlanCard', 1], ['LayoverMapBudgetChips', 1], ['LayoverPresenceIntents', 1], ['LayoverRecsSection', 1], ['LayoverReentryCard', 1],
      ['LayoverRoutedMapPanel', 1], ['LayoverSafeReturnCard', 8], ['LayoverSpecialistDeclaration', 1], ['layoverKit', 2],
    ] as const).map(([file, n]) => [`${LAYOVER}${file}.tsx`, n])),
    on: [[brand.strong, brand.soft, '  panel: { backgroundColor: brand.soft,'], [brand.strong, brand.tint, '  tint: { backgroundColor: brand.tint,'], [brand.strong, brand.paper, '  inset: { backgroundColor: brand.paper,'],
      [brand.strong, brand.tint, /  notice: \{[^}]*backgroundColor: brand\.tint \}/]],
  },
  {
    name: /^look\.dangerText$/, from: CONSENT_LOOK, means: 'dangerText: { ...voice.button, color: brand.strong,',
    uses: Object.fromEntries(['CaptionAsrSheet', 'CaptionAuthoringSheet', 'CaptionTranslationSheet', 'ImageUnderstandingSheet', 'MediaDubbingControls', 'MediaDubbingManagement'].map((f) => [`src/components/media/${f}.tsx`, 1])),
    on: [[brand.strong, brand.soft, /  quiet: \{[^}]*backgroundColor: brand\.soft \}/]],
  },
  {
    name: /^\w+\.attentionText$/, from: CHAT_THEME, means: '  attentionText: brand.strong,',
    uses: {
      'src/components/DailyBriefCard.tsx': 1, 'src/components/GroupChatScreen.tsx': 2, 'src/components/MeetupCardMessage.tsx': 2, 'src/features/telegraph/kinds/TypedMessageRenderer.tsx': 1,
      'src/features/telegraph/messageActions/MessageReportSheet.tsx': 1, 'src/features/telegraph/messageActions/sheetStyles.ts': 1, 'src/features/telegraph/safety/SafetyModeBar.tsx': 2,
      'src/features/telegraph/sharedContext/SharedContextRail.tsx': 1, 'src/features/telegraph/voice/VoiceMessagePlayer.tsx': 1, 'src/features/telegraph/voice/VoiceRecorderSheet.tsx': 1,
    },
    // telegraphTheme.component.test.ts measures it on the page and on the ground of a warning. Here: a received message and a soft card, in both schemes.
    on: [[brand.strong, '#F0F1F4', "  recvBubble: '#F0F1F4',"], [brand.strong, '#F4F5F7', "  soft: '#F4F5F7',"],
      ['#FF7954', '#26262B', "  recvBubble: '#26262B',"], ['#FF7954', '#1F1F23', "  soft: '#1F1F23',"], ['#FF7954', '#38211B', "  attentionText: '#FF7954',\n  attentionSoft: '#38211B',"]],
  },
];

test('the other names of brand.strong are counted too, and can be read on the grounds of their kits', () => {
  for (const { name, from, means, uses, on } of STRONG_NAMES) {
    assert.ok(source(from).includes(means), `${from}: ${means}`);
    const found: Record<string, number> = {}, said = new RegExp(name.source.slice(1, -1)); // without its ^ and $: most files need no reading
    for (const [file, code] of appSources()) {
      if (!said.test(code)) continue;
      let n = 0;
      (function visit(node: ts.Node) {
        // A use: not the import, not the line that gives the name, and not a property of another object that happens to have it.
        const own = ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !ts.isVariableDeclaration(node.parent) && !ts.isPropertyAccessExpression(node.parent) && !ts.isPropertyAssignment(node.parent);
        const value = ts.isIdentifier(node) && ts.isPropertyAssignment(node.parent) && node.parent.initializer === node;
        if ((ts.isPropertyAccessExpression(node) || own || value) && name.test(node.getText())) n++;
        ts.forEachChild(node, visit);
      })(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
      if (n) found[file] = n;
    }
    assert.deepEqual(found, uses, `${from}: look what a new use lies on first`);
    for (const [fg, ground, needle] of on) {
      assert.ok(typeof needle === 'string' ? source(from).includes(needle) : needle.test(source(from)), `${from} does not contain ${String(needle)}`);
      assert.ok(measureRatio(fg, [ground]) >= 4.5, `${fg} on ${ground}: ${measureRatio(fg, [ground]).toFixed(2)}`);
    }
  }
});

/** The sheet that shares a trip in a chat. Its error lines are ink since the redesign: they are read out, and say what to do. */
function tripShareAdopter(): TokenAdopter {
  const f = 'src/features/telegraph/composer/PortavaTripShareSheet.tsx', sheet = 'src/components/ui/PortavaSheet.tsx', parts = 'src/components/ui/SheetParts.tsx';
  // PortavaSheet paints its own ground (sheetLook.page, paper), so every consumer sees the same pair.
  const page: Needle[] = [[f, '<PortavaSheet visible='], [sheet, '        sheetLook.page,'], [parts, /  page: \{[^}]*backgroundColor: brand\.paper,/]];
  return { file: f, draws: /<PortavaTripShareSheet\b/, consumers: ['app/messages/[id].tsx'], pairs: [{
    id: 'portavaTripShare.error', fg: brand.ink, on: 'sheetPaper', kind: 'text', component: f, consumer: 'intrinsic',
    at: [...page, [f, "error: { ...say.body, fontWeight: '600', color: brand.ink },"], [f, '<Text accessibilityRole="alert" style={styles.error}>{sendError}</Text>'], [f, '<Text accessibilityRole="alert" style={styles.error}>{loadError}</Text>']],
  }] };
}

/** "Opt in", "Stop" and "Retry" on the card of members nearby: ink on a white button of the card. */
function nearbyAdopter(): TokenAdopter {
  const f = 'src/features/trips/crew/TripNearbyCard.tsx', look = 'src/features/trips/shared/tripLook.tsx';
  return { file: f, draws: /<TripNearbyCard\b/, consumers: ['src/components/map/LocateFriendsPanel.tsx', 'src/features/trips/crew/CrewMapSection.tsx'], pairs: [{
    id: 'tripNearby.action', fg: brand.ink, on: 'sheetPaper', kind: 'text', component: f, consumer: 'intrinsic',
    at: [[f, 'action:tripCard.buttonText,'], [f, 'button:{...tripCard.button,'], [f, '<Text style={s.action}>'], [look, '  button: { ...button, backgroundColor: brand.paper },'], [look, /  buttonText: \{[^}]*color: brand\.ink,/]],
  }] };
}

/**
 * The line of actions under a post. The count of reactions takes the strong orange when the person has reacted; the count
 * paints nothing, so it stands on whatever holds the line: the post's page, or the paper foot of a card in the feed.
 */
function engagementBarAdopter(): TokenAdopter {
  const f = 'src/components/PostEngagementBar.tsx', row = 'src/components/PostActionRow.tsx';
  const post = 'app/post/[id].tsx', gallery = 'app/gems/share-icon-preview.tsx', feed = 'src/components/PulseFeedCard.tsx';
  const count: Needle[] = [[f, 'tint: myReaction ? color.signalStrong : undefined,'], [row, '<Text style={[styles.count, { color: tint }]}>{formatCompactCount(count as number)}</Text>'], [row, 'tint = brand.ink,']];
  const smile: Needle = [f, 'icon: <Smile size={POST_ACTION_ICON_SIZE} color={myReaction ? brand.orange : brand.secondary} strokeWidth={ACTION_STROKE} />,'];
  const grounds: [consumer: string, on: SheetSurface, at: Needle[]][] = [
    [post, 'sheetPaper', [[post, '{takeover ? <PostEngagementBar postId={post.id}'], [post, '<View style={{ flex: 1, backgroundColor: color.paper }}>']]],
    [gallery, 'sheetPaper', [[gallery, '<View style={{ backgroundColor: color.paper, borderRadius: radius.md, padding: space.md }}>\n            <PostEngagementBar']]],
    [feed, 'sheetPaperRaised', [[feed, '<PostEngagementBar'], [feed, /  postFooter: \{[^}]*backgroundColor: color\.paperRaised \},/]]],
  ];
  return { file: f, draws: /<PostEngagementBar\b/, consumers: [post, gallery, feed], pairs: grounds.flatMap(([consumer, on, at]): AdopterPair[] => [
    { id: `engagementBar.reacted.count.${consumer}`, fg: color.signalStrong, on, kind: 'text', at: [...at, ...count], component: f, consumer },
    { id: `engagementBar.idle.count.${consumer}`, fg: brand.ink, on, kind: 'text', at: [...at, ...count], component: f, consumer },
    { id: `engagementBar.reacted.icon.${consumer}`, fg: brand.orange, on, kind: 'ui', at: [...at, smile], component: f, consumer },
    { id: `engagementBar.idle.icon.${consumer}`, fg: brand.secondary, on, kind: 'ui', at: [...at, smile], component: f, consumer },
  ]) };
}

/**
 * The stamp with its number. On a light ground the number turns strong when the person has stamped. With `tone="onDark"` the
 * number and the idle stamp are `onInk`, and only the stamp that was given takes the orange. mediaContrast.test.ts measures
 * that on the four media surfaces. The three pages it does not know are here, each on the palest ground its button can have:
 * a frame of the video on top of an event, which has no shade, the tint of a Buddy without a photograph, and an ink bar.
 */
function stampButtonAdopter(): TokenAdopter {
  const f = 'src/components/stamps/StampButton.tsx', icon = 'src/components/stamps/StampIcon.tsx', bar = 'src/components/PostEngagementBar.tsx';
  const gem = 'app/gems/[id].tsx', memory = 'src/features/memories/social/MemorySocialBar.tsx';
  const count: Needle[] = [[f, 'color: color.signalStrong,'], [f, 'countActive: {\n    color: color.signalStrong,'], [f, "style={tone === 'onDark' ? [s.count, onDark.count] : [s.count, visualIsStamped && s.countActive]}"], [f, /  count: \{[^}]*color: brand\.ink,/]];
  const stamp: Needle[] = [[f, "<StampIcon size={iconSize} active={visualIsStamped} {...(tone === 'onDark' && !visualIsStamped ? { color: color.onInk } : {})} />"], [icon, 'const c = colorProp ?? (active ? tokens.signal : tokens.mute);']];
  const grounds: [consumer: string, on: SheetSurface, at: Needle[]][] = [
    [bar, 'sheetPaper', [[bar, 'style={s.stampBtnWrapper}']]], // paper on all three of its own consumers, measured above
    [gem, 'sheetSoft', [[gem, '<View style={styles.stamp}>\n                <StampButton'], [gem, /  stamp: \{[^}]*backgroundColor: brand\.soft,/]]],
    [memory, 'sheetSoft', [[memory, 'style={[s.round, s.stamp]}'], [memory, /  round: \{[^}]*backgroundColor: brand\.soft,/]]],
  ];
  const event = 'app/event/[id].tsx', buddy = 'app/(rent-a-buddy)/buddy/[id].tsx', person = 'app/u/[username].tsx';
  const hero = 'src/components/events/EventHero.tsx', portrait = 'src/components/rentBuddy/BuddyPortrait.tsx', viewerBar = 'src/components/passport/PassportViewerPages.tsx';
  const given: Needle = [icon, 'const c = colorProp ?? (active ? tokens.signal : tokens.mute);'], onDark: Needle[] = [count[2]!, [f, 'const onDark = StyleSheet.create({\n  count: { color: color.onInk },']];
  const dark: [consumer: string, on: AdopterPair['on'], at: Needle[]][] = [
    [event, 'stampGlassPhoto', [[event, /  stamp: +\{[^}]*backgroundColor: 'rgba\(20,20,22,0\.82\)'/], [event, /<View style=\{styles\.stamp\}>\s*<StampButton/], [hero, '<View>{video}<View style={s.over} pointerEvents="box-none">{buttons}</View></View>']]],
    [buddy, 'stampGlassTint', [[buddy, /  navBtn: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.82\)' \},/], [buddy, /<StampButton[^>]*tone="onDark"\s*style=\{styles\.navBtn\}/], [portrait, '{ ground: brand.tint, letter: brand.strong, words: brand.ink },'], [buddy, '{photo && <PhotoShade shade="hero" />}']]],
    [person, 'sheetInk', [[person, '<PassportViewerBar title={barTitle} onBack={returnFromProfile} right={viewerActions} />'], [viewerBar, '<View style={[s.bar, !clear && s.barInk,'], [viewerBar, 'barInk: { backgroundColor: brand.ink },']]],
  ];
  return {
    file: f, draws: /<StampButton\b/, consumers: [
      bar, gem, memory,
      'src/components/ActionBar.tsx', // drawn by nobody today; it paints nothing and passes no tone
      'app/(rent-a-buddy)/buddy/[id].tsx', 'app/event/[id].tsx', 'app/media-viewer/[id].tsx', 'app/u/[username].tsx', 'src/components/media/GemsItemOverlay.tsx', 'src/components/media/GridTile.tsx', 'src/features/media/screens/MediaPerspectiveViewerScreen.tsx',
    ],
    pairs: grounds.flatMap(([consumer, on, at]): AdopterPair[] => [
      { id: `stampButton.stamped.count.${consumer}`, fg: color.signalStrong, on, kind: 'text', at: [...at, ...count], component: f, consumer },
      { id: `stampButton.idle.count.${consumer}`, fg: brand.ink, on, kind: 'text', at: [...at, ...count], component: f, consumer },
      { id: `stampButton.stamped.icon.${consumer}`, fg: color.signal, on, kind: 'ui', at: [...at, ...stamp], component: f, consumer },
      { id: `stampButton.idle.icon.${consumer}`, fg: color.mute, on, kind: 'ui', at: [...at, ...stamp], component: f, consumer },
    ]).concat(dark.flatMap(([consumer, on, at]): AdopterPair[] => [
      { id: `stampButton.onDark.count.${consumer}`, fg: color.onInk, on, kind: 'text', at: [...at, ...onDark], component: f, consumer },
      { id: `stampButton.onDark.idle.icon.${consumer}`, fg: color.onInk, on, kind: 'ui', at: [...at, stamp[0]!], component: f, consumer },
      { id: `stampButton.onDark.stamped.icon.${consumer}`, fg: color.signal, on, kind: 'ui', at: [...at, stamp[0]!, given], component: f, consumer },
    ])),
  };
}
test('a stamp that passes no tone stands on a light ground: every other consumer says onDark', () => {
  const light = ['src/components/PostEngagementBar.tsx', 'app/gems/[id].tsx', 'src/features/memories/social/MemorySocialBar.tsx', 'src/components/ActionBar.tsx'];
  for (const file of stampButtonAdopter().consumers) {
    const uses = [...source(file).matchAll(/<StampButton\b[\s\S]*?\/>/g)].map(([jsx]) => /\btone="onDark"/.test(jsx));
    assert.ok(uses.length > 0, file);
    assert.deepEqual([...new Set(uses)], [!light.includes(file)], file);
  }
});

/**
 * census-input-intelligence G160: TripItineraryPaste. Its own full-screen Modal paints `s.screen` (paper), and the review
 * list is a ScrollView that paints nothing over it, so the outcome line and a failed reading sit on paper. Each stop is a
 * `s.item` card (soft), and the blocked, refused and unreachable lines and the tick box are drawn inside that card. Every
 * pair is therefore intrinsic: TripStructureComposer, the one consumer, only opens the Modal.
 *
 * Not paired: the buttons while disabled (planKit `off`, an opacity), an inactive control (WCAG 1.4.3), and a stop that is
 * sent or done (`off` too), which cannot be ticked any more.
 */
function itineraryPasteAdopter(): TokenAdopter {
  const f = 'src/features/trips/planning/TripItineraryPaste.tsx', kit = 'src/features/trips/planning/planKit.tsx';
  const paper: Needle[] = [
    [f, '<View style={s.screen} accessibilityViewIsModal testID="itinerary-paste-sheet">'],
    [f, /\bscreen: \{ flex: 1, backgroundColor: brand\.paper,/],
    [f, '<ScrollView style={{ flex: 1 }} contentContainerStyle={s.review}>'],
  ];
  const card: Needle[] = [
    [f, '<View style={s.item} testID={`itinerary-stop-${i}`}>'],
    [f, /\bitem: \{ backgroundColor: brand\.soft,/],
  ];
  const said: Needle[] = [[kit, '<Icon size={20} strokeWidth={2.3} color={kept ? color.success : brand.strong} style={k.outcomeIcon} />'],
    [kit, "<Text testID={testID} accessibilityRole={alert ? 'alert' : undefined} style={[k.outcomeText, { color: kept ? color.success : brand.strong }]}>{children}</Text>"]];
  const box: Needle[] = [[f, '<View style={[s.box, ticked && s.boxOn]}>{ticked ? <Check size={18} strokeWidth={3} color={brand.paper} /> : null}</View>'], [f, 'boxOn: { backgroundColor: brand.ink, borderColor: brand.ink },']];
  const pair = (id: string, fg: string, on: SheetSurface, kind: Kind, at: Needle[]): ConsumerPair =>
    ({ id: `itineraryPaste.${id}`, fg, on, kind, at, component: f, consumer: 'intrinsic' });
  return {
    file: f, draws: /<TripItineraryPaste\b/, consumers: ['src/features/trips/planning/TripStructureComposer.tsx'],
    pairs: [
      pair('outcome.notAllAdded', brand.strong, 'sheetPaper', 'text', [...paper,
        [f, '<Text style={[s.bodyStrong, addedCount < results.length && { color: brand.strong }]} accessibilityRole="alert" testID="itinerary-outcome">']]),
      pair('readingFailed', brand.strong, 'sheetPaper', 'text', [paper[0], paper[1], ...said, [f, '<View testID="itinerary-paste-error"><Outcome alert>{error.message}</Outcome></View>']]),
      pair('stop.blocked', brand.strong, 'sheetSoft', 'text', [...card, ...said, [f, '<Outcome testID={`itinerary-stop-blocked-${i}`}>{blockWords(st)}</Outcome>']]),
      pair('stop.refused', brand.strong, 'sheetSoft', 'text', [...card, ...said, [f, '<Outcome testID={`itinerary-stop-refused-${i}`}>Not added: {send.result.detail}</Outcome>']]),
      pair('stop.unavailable', brand.strong, 'sheetSoft', 'text', [...card, ...said, [f, '<Outcome testID={`itinerary-stop-unavailable-${i}`}>']]),
      pair('stop.added', color.success, 'sheetSoft', 'text', [...card, ...said, [f, "<View testID={`itinerary-stop-added-${i}`}><Outcome kept>Added{send.result.duplicate ? ' (already was)' : ''}</Outcome></View>"]]),
      pair('primary.label', brand.paper, 'sheetInk', 'text', [[kit, 'ink: { backgroundColor: brand.ink },'], [kit, "const ink = tone === 'ink' ? brand.paper : brand.ink;"],
        [f, "tone=\"ink\" wide label={phase === 'error' && error?.retryable ? 'Try again' : 'Read times'}"], [f, 'tone="ink" label={confirmLabel}']]),
      pair('stop.tickedBox', brand.ink, 'sheetSoft', 'ui', [...card, ...box]),
      pair('stop.tick', brand.paper, 'sheetInk', 'ui', [...card, ...box]),
      pair('stop.emptyBox', '#85858D', 'sheetSoft', 'ui', [...card, [f, /\bbox: \{[^}]*borderColor: '#85858D',/]]),
      pair('input.placeholder', brand.secondary, 'sheetPaper', 'text', [[f, "<PlanField\n                value={text} onChangeText={setText}"], [f, "placeholder={'Friday:\\nMadame Lan at 7pm\\nSky36 at 9pm'}"], [f, 'style={s.input} accessibilityLabel="Pasted itinerary" testID="itinerary-paste-input"'],
        [kit, 'return <TextInput placeholderTextColor={brand.secondary} {...input} style={[planCard.input, style]} />;'], [kit, /  input: \{[^}]*backgroundColor: brand\.paper,\n  \},/]]),
    ],
  };
}

// ═══ TripItineraryPaste's sibling trips cards ═══
// Wave-5 follow-up D moved their error, refusal and status words from `signal` to the stronger tone, and their quiet words
// from `faint` to `mute`. The redesign of 2026-12-30 then drew all of them again: the panels are `soft` (or `tint`, when
// something is wrong) instead of white, a card about this moment is ink, buttons are paper or ink, fields are paper, and
// what became of a tap is said by one part (planKit's Outcome). So every pair below has the colours and the ground of now.
// The rule of wave 5, "it was below its bar before", described that one change and cannot be asked of cards that were
// drawn anew. What it was for is asked directly instead, in the test after the table: the lighter tone that each stronger
// one stands in for still could not be read where these words stand.
//
// Not paired, by §33's own grading: an icon beside the words that name it (the icon that stands alone is), a line between
// two rows, a control dimmed by opacity while disabled or busy (1.4.3), ArrivalBoard's dot (counted in quietColourText).

/** Grounds the trips cards, and a few others outside §33, paint that the shared lists do not name. */
type TripsGround = 'settingsCard' | 'tripsLastKnown' | 'tripsVotes' | 'tripsVotesInk' | 'stampGlassPhoto' | 'stampGlassTint';
function tripsGrounds(): Record<TripsGround, readonly string[]> {
  return {
    settingsCard: [brand.soft],
    /** CrewMapSection: the bubble of those whose last place is known. */
    tripsLastKnown: [brand.secondary],
    /** TripBallotsCard: the bar of the votes, behind the words of an answer, and behind one's own. */
    tripsVotes: [brand.line], tripsVotesInk: [brand.inkLine],
    /** StampButton's round glass at the top of an event with a video, and of a Buddy without a photograph. */
    stampGlassPhoto: ['PHOTO', 'rgba(20,20,22,0.82)'], stampGlassTint: [brand.tint, 'rgba(20,20,22,0.82)'],
  };
}

/** A ConsumerPair whose ground may be a trips card's own. */
type AdopterPair = Omit<ConsumerPair, 'on' | 'wasOn'> & { on: SheetSurface | TripsGround; wasOn?: SheetSurface | TripsGround };

function adopterGround(on: SheetSurface | TripsGround): readonly string[] {
  const g = (ALL_SHEET_SURFACES as Partial<Record<string, readonly string[]>>)[on] ?? (tripsGrounds() as Partial<Record<string, readonly string[]>>)[on];
  if (!g) throw new Error(`no ground named ${on}`);
  return g;
}

/**
 * The trips cards, each a measured adopter. A card takes its ground from one of the two kits (tripLook `wrap` / `wrapAlarm`,
 * planKit `panel`), or paints a part itself, so its pairs are intrinsic and the consumer the scan finds (app/trip/[id].tsx
 * for most) only places it. Components that paint no ground are measured on what draws them: StructureDetailFields on
 * TripStructureComposer's panel; ZonedTimeField on each of its holders; CrewMemberCard, the list and the loading of
 * ArrivalBoard on the trip screen's paper (CrewMapSection's wrap and list paint nothing).
 */
function tripsCardAdopters(): TokenAdopter[] {
  const T = 'src/features/trips/';
  const TRIP = 'app/trip/[id].tsx';
  const today = `${T}today/TripTodayCard.tsx`, att = `${T}plans/TripPlanAttendanceCard.tsx`, stg = `${T}stages/TripStageControls.tsx`;
  const bal = `${T}planning/TripBallotsCard.tsx`, tsc = `${T}planning/TripStructureComposer.tsx`, tp = `${T}planning/TripTransportPolicyCard.tsx`;
  const sdf = `${T}planning/StructureDetailFields.tsx`, prop = `${T}planning/TripProposalComposer.tsx`, prv = `${T}planning/TripPlanPrivacyCard.tsx`;
  const dc = `${T}planning/TripDecisionComposer.tsx`, fz = `${T}planning/TripFeasibilityCard.tsx`, lc = `${T}lifecycle/TripLifecycleCard.tsx`;
  const jr = `${T}joinRequests/JoinRequestsList.tsx`, sc = `${T}sharedContent/TripSharedContentSection.tsx`, pt = `${T}closeout/TripPostTripCard.tsx`;
  const co = `${T}closeout/TripCloseoutCard.tsx`, tc = `${T}timeline/TripTimelineConflictsCard.tsx`, rsc = `${T}disruption/TripRescueEntry.tsx`;
  const ztf = `${T}shared/ZonedTimeField.tsx`, cmc = `${T}crew/CrewMemberCard.tsx`, cms = `${T}crew/CrewMapSection.tsx`;
  const lss = `${T}crew/LiveShareSheet.tsx`, ab = `${T}crew/ArrivalBoard.tsx`, tps = `${T}planning/TripPlanSection.tsx`;
  const KIT = `${T}planning/planKit.tsx`, LOOK = `${T}shared/tripLook.tsx`, FORM = 'src/components/ui/formKit.tsx';

  const card = (file: string, draws: RegExp, consumers: string[], pairs: AdopterPair[]): TokenAdopter => ({ file, draws, consumers, pairs });
  const pair = (file: string, id: string, fg: string, on: AdopterPair['on'], kind: 'text' | 'ui', at: readonly Needle[], consumer = 'intrinsic'): AdopterPair =>
    ({ id: `trips.${id}`, fg, on, kind, at, component: file, consumer });

  // The voices of the two kits.
  const TITLE: Needle = [LOOK, /  title: \{[^}]*color: brand\.ink \},/], BODY: Needle = [LOOK, /  body: \{[^}]*color: brand\.ink \},/], QUIET: Needle = [LOOK, /  detail: \{[^}]*color: brand\.secondary, marginTop: 3 \},/];
  const PAPER_BUTTON: Needle[] = [[LOOK, '  button: { ...button, backgroundColor: brand.paper },'], [LOOK, /  buttonText: \{[^}]*color: brand\.ink, flexShrink: 1 \},/]];
  const INK_BUTTON: Needle[] = [[LOOK, '  buttonInk: { backgroundColor: brand.ink },'], [LOOK, '  buttonInkText: { color: brand.paper },']];
  const ON_INK = { title: [LOOK, '  title: { ...tripCard.title, color: brand.paper },'], body: [LOOK, '  body: { ...tripCard.body, color: brand.paper },'], detail: [LOOK, '  detail: { ...tripCard.detail, color: brand.onInk },'] } satisfies Record<string, Needle>;
  /** The card's own soft ground: its `wrap` takes the shared one and paints no other, and the wrapper the pair is drawn inside. */
  const soft = (file: string, wrapper: string): Needle[] => [[file, /\bwrap: (?:tripCard\.wrap|\{ \.\.\.tripCard\.wrap,(?:(?!backgroundColor)[^}])*\}),/], [LOOK, /  wrap: \{[^}]*backgroundColor: brand\.soft \},/], [file, wrapper]];
  /** The same while something is wrong: tint. */
  const tint = (file: string, wrapper: string): Needle[] => [[file, 'wrapAlarm: tripCard.wrapAlarm,'], [LOOK, '  wrapAlarm: { backgroundColor: brand.tint },'], [file, wrapper]];
  const PANEL: Needle = [KIT, /  panel: \{[^}]*backgroundColor: brand\.soft \},/];
  const panel = (file: string, wrapper: string): Needle[] => [PANEL, [file, wrapper]];
  /** planKit's Outcome: a sign and words, strong when it was not kept and green when it was. */
  const SAID: Needle[] = [[KIT, '<Icon size={20} strokeWidth={2.3} color={kept ? color.success : brand.strong} style={k.outcomeIcon} />'],
    [KIT, "<Text testID={testID} accessibilityRole={alert ? 'alert' : undefined} style={[k.outcomeText, { color: kept ? color.success : brand.strong }]}>{children}</Text>"]];
  const not = (file: string, id: string, ground: Needle[], line: string, consumer?: string): AdopterPair => pair(file, id, brand.strong, 'sheetSoft', 'text', [...ground, ...SAID, [file, line]], consumer);
  const kept = (file: string, id: string, ground: Needle[], line: string): AdopterPair => pair(file, id, color.success, 'sheetSoft', 'text', [...ground, ...SAID, [file, line]]);
  /** Words written in strong by the card itself. */
  const err = (file: string, id: string, ground: Needle[], line: string, on: AdopterPair['on'] = 'sheetSoft'): AdopterPair => pair(file, id, brand.strong, on, 'text', [...ground, [file, line]]);
  /** planKit's button that sends: paper on ink. */
  const SEND: Needle[] = [[KIT, '  ink: { backgroundColor: brand.ink },'], [KIT, "const ink = tone === 'ink' ? brand.paper : brand.ink;"], [KIT, '<Text style={[k.buttonText, { color: ink }]}>{label}</Text>']];
  const send = (file: string, id: string, line: string): AdopterPair => pair(file, id, brand.paper, 'sheetInk', 'text', [...SEND, [file, line]]);
  /** planKit's field, white on the soft panel. */
  const FIELD: Needle[] = [[KIT, 'return <TextInput placeholderTextColor={brand.secondary} {...input} style={[planCard.input, style]} />;'], [KIT, /  input: \{[^}]*backgroundColor: brand\.paper,\n  \},/]];
  const hint = (file: string, id: string, line: string, consumer?: string): AdopterPair => pair(file, id, brand.secondary, 'sheetPaper', 'text', [...FIELD, [file, line]], consumer);

  const todayInk: Needle[] = [[today, '<View style={s.wrap} testID="trip-today-card">'], [today, 'wrap: { ...tripCardInk.wrap, paddingVertical: 22 },'], [LOOK, '  wrap: { ...tripCard.wrap, backgroundColor: brand.ink },']];
  const todayBanner: Needle[] = [[today, '<View style={s.banner} testID="trip-today-attention">'], [today, /  banner: \{[^}]*backgroundColor: brand\.tint \},/]];
  const attPanel = panel(att, '<View style={planCard.panel} testID="plan-attendance-card">');
  const stgCard = soft(stg, '<View style={s.wrap} testID="stage-controls">');
  const stgForm: Needle[] = [[stg, '<View style={s.form} testID={`stage-control-form-${st.id}`}>'], [stg, /  form: \{[^}]*backgroundColor: brand\.paper \},/]];
  const balPanel = panel(bal, '<View key={p.id} style={planCard.panel} testID={`ballot-${p.id}`}>');
  const tscPanel = panel(tsc, '<View style={planCard.panel} testID="trip-structure-composer">');
  const tpPanel = panel(tp, '<View style={planCard.panel} testID="trip-transport-card">');
  const propPanel = panel(prop, '<View style={open ? planCard.panel : s.closed} testID="proposal-composer">');
  const prvPanel = panel(prv, '<View style={planCard.panel} testID="trip-plan-privacy-card">');
  const dcPanel = panel(dc, '<View style={planCard.panel} testID="trip-decision-composer">');
  const lcCard = soft(lc, '<View style={s.wrap} testID="trip-lifecycle-card">');
  const jrCard = soft(jr, '<View style={s.wrap} testID="join-requests-card">');
  const scCard = soft(sc, '<View style={s.wrap} testID="trip-shared-content">');
  const ptCard = soft(pt, '<View style={s.wrap} testID="trip-posttrip-card">');
  const coQuestion: Needle[] = [[co, '<View key={q.planId} style={s.question} testID={`trip-closeout-question-${q.planId}`}>'], [co, /  question: \{[^}]*backgroundColor: brand\.paper \},/]];
  const tcCard = tint(tc, '<View style={[s.wrap, s.wrapAlarm]} testID="trip-conflicts-card">');
  const rscCard = tint(rsc, '<View style={[s.wrap, s.wrapAlarm]} testID="trip-rescue-entry">');
  const fzAlarm: Needle[] = [[fz, '<View style={[planCard.panel, (infeasible || inconsistent) && planCard.wrapAlarm]} testID="trip-feasibility-card">'], [LOOK, '  wrapAlarm: { backgroundColor: brand.tint },'], [KIT, '  ...tripCard,'],
    [fz, 'const iconColor = infeasible ? brand.strong : unknown ? brand.ink : color.success;'], [fz, '<PanelLead icon={Icon} tone={iconColor} title={feasibilityHeadline(report)} header={false} />'], [KIT, '{Icon ? <Icon size={25} strokeWidth={2.1} color={tone} /> : null}']];

  const boundsInComposer: Needle[] = [[tsc, '<StageBoundsFields value={bounds}'], ...tscPanel, [sdf, '<View testID="stage-bounds-fields">']];
  const detailsInComposer: Needle[] = [[tsc, '<CommitmentDetailsFields value={details}'], ...tscPanel, [sdf, '<View testID="commitment-details-fields">']];

  // ZonedTimeField: its fields are formKit's, soft until they are written in or wrong, and white then. Its label and its
  // mistake stand on the holder, so those are measured on every one. In its other forms (the offers and the outings of
  // hosts) WhenInput stands on paper or soft as well.
  const TIME_FIELD: Needle[] = [[FORM, '<Input placeholderTextColor={brand.secondary} {...props} ref={ref}'], [FORM, 'style={[field.box, field.typed, multiline && field.many, wrong && field.wrong, on && field.on, editable === false && field.off, style]} />']];
  const TIME_HINTS: Needle[] = [[ztf, 'placeholder="YYYY-MM-DD" maxLength={10} autoCorrect={false}'], [ztf, 'placeholder="HH:MM" maxLength={5} autoCorrect={false}']];
  const ev = 'src/features/eventMenu/EventSession.tsx', evc = 'src/features/eventMenu/controls.tsx';
  const wtr = `${T}planning/WholeTrailReviews.tsx`, dss = 'src/features/discovery/shared/discoveryStyles.ts', pl = `${T}shared/PlainInputs.tsx`;
  const zonedInStages: Needle[] = [[stg, '<ZonedTimeField label="Starts" zone={st.timezone}'], ...stgForm];
  const zonedInFields: Needle[] = [[sdf, '<ZonedTimeField onSoft label="Starts" zone={zone}'], ...boundsInComposer];
  const zonedInEvent: Needle[] = [[ev, 'testID="event-menu-start"'], [ev, 'ui.card'], [evc, /\bcard: \{[^}]*backgroundColor: brand\.soft,/]];
  const zonedInTrail: Needle[] = [[wtr, '<ZonedTimeField label="My earliest start" zone={zone}'], [wtr, '{!!review.version && <PrivateFacts review={review}'],
    [wtr, '  return <Stack style={ds.card}>\n    <Text style={ds.heading}>Whole-Trail reviews</Text>'], [dss, /\bcard: \{[^}]*backgroundColor: color\.paperRaised,/]];
  const zonedInPlain: Needle[] = [[pl, 'return <ZonedTimeField label={label} zone={zone}'], [sc, '<View style={s.when}><WhenInput label="When" value={when}'], [sc, /  when: \{[^}]*backgroundColor: brand\.paper \},/]];
  const zoned = (consumer: string, on: AdopterPair['on'], ground: Needle[]): AdopterPair[] => [
    pair(ztf, `zonedTime.zone.${consumer}`, brand.secondary, on, 'text', [...ground, [ztf, '<View testID={testID} style={s.field}>'], [ztf, '  field: { gap: space.sm, marginTop: space.sm },'], [ztf, "zone: { fontWeight: '500', color: brand.secondary },"]], consumer),
    pair(ztf, `zonedTime.problem.${consumer}`, '#B3261E', on, 'text', [...ground, [ztf, '<Text style={field.error} testID={`${testID}-problem`}>{problem}</Text>'], [FORM, /  error: \{[^}]*color: DANGER \},/], [FORM, "export const DANGER = '#B3261E';"]], consumer),
  ];

  const inList: Needle[] = [
    [cms, '<CrewMemberCard'], [cms, '<View style={s.listCard}>'], [cms, 'listCard: { marginTop: 10 },'], [cms, 'wrap: { gap: 14, paddingHorizontal: SIDE, paddingTop: 18 },'],
    [cmc, /\bcard: \{(?:(?!backgroundColor)[^}])*\}/], // the member row paints nothing
    ['src/components/TripPage.tsx', 'export { CrewMapSection as TripCrewSection }'], [TRIP, '<TripCrewSection tripId={trip.id} refreshKey={crewRefreshKey} />'], [TRIP, '<View style={{ flex: 1, backgroundColor: color.paper }}>'],
  ];
  const badge: Needle[] = [...inList, [cmc, "badge: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },"], [cmc, '<Text accessible={false} style={[s.badgeText, { color: status.color }]}>{status.label}</Text>']];
  const density: Needle[] = [[cms, '  wrap: { borderRadius: corner.card, overflow: \'hidden\', backgroundColor: brand.ink },'], [cms, '{visibleMembers.length > 0 && !notMember && <DensityMap members={visibleMembers} />}']];
  const crewControls: Needle[] = [[cms, '<View style={s.controlsCard}>'], [cms, 'controlsCard: { padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },']];
  const lssSheet: Needle[] = [[lss, '<View style={s.sheet}>'], [lss, /  sheet: \{ \.\.\.sheetKit\.body,(?:(?!backgroundColor)[^}])*\},/], [FORM, /  body: \{[^}]*backgroundColor: brand\.paper,/]];
  const scButton: Needle[] = [[sc, '  primary: tripCard.buttonInk,'], [sc, '  primaryText: tripCard.buttonInkText,'], ...INK_BUTTON];
  const scLabel = (id: string, line: string): AdopterPair => pair(sc, id, brand.paper, 'sheetInk', 'text', [...scButton, [sc, line]]);

  return [
    card(today, /<TripTodayCard\b/, [TRIP], [
      pair(today, 'today.attention.icon', brand.strong, 'sheetTint', 'ui', [...todayBanner, [today, '<AlertTriangle size={24} strokeWidth={2.2} color={brand.strong} />']]),
      pair(today, 'today.attention.title', brand.ink, 'sheetTint', 'text', [...todayBanner, TITLE, [today, '<Text style={tripCard.title}>{banner.title}</Text>']]),
      pair(today, 'today.help.label', brand.paper, 'sheetInk', 'text', [[today, /  help: \{[^}]*backgroundColor: brand\.ink \},/], [today, /  helpText: \{[^}]*color: brand\.paper \},/]]),
      pair(today, 'today.headline', brand.paper, 'sheetInk', 'text', [...todayInk, [today, 'headline: { ...displayText(32), color: brand.paper, flex: 1 },']]),
      pair(today, 'today.why', brand.onInk, 'sheetInk', 'text', [...todayInk, [today, 'why: { ...tripCardInk.body, color: brand.onInk, paddingHorizontal: 22, marginTop: 8 },']]),
      pair(today, 'today.alarmDot', brand.orange, 'sheetInk', 'ui', [...todayInk, [today, '<View style={[s.state, alarm && s.stateAlarm]} />'], [today, 'stateAlarm: { backgroundColor: brand.orange },']]),
      pair(today, 'today.action.critical', brand.paper, 'sheetInk', 'text', [...todayInk, ON_INK.body, [today, '<Text style={[s.openText, u.urgent && s.urgent]}>{u.text}</Text>'], [today, 'openText: { ...tripCardInk.body, flex: 1 },']]),
      pair(today, 'today.action.criticalDot', brand.orange, 'sheetInk', 'ui', [...todayInk, [today, '<View style={[s.openDot, u.urgent && s.stateAlarm]} />']]),
      pair(today, 'today.navigate.label', brand.ink, 'sheetSignal', 'text', [[today, /  navButton: \{[^}]*backgroundColor: brand\.orange,\n  \},/], [today, "navText: { ...tripCard.title, flexShrink: 1, textAlign: 'center' },"], TITLE, [today, '<Text style={s.navText}>Navigate to {today.currentPlan.locationName}</Text>']]),
      pair(today, 'today.answer.question', brand.onInk, 'sheetInk', 'text', [...todayInk, [today, /  question: \{[^}]*color: brand\.onInk \},/], [today, '<Text style={s.question}>{a.question}</Text>']]),
      pair(today, 'today.answer', brand.paper, 'sheetInk', 'text', [...todayInk, [today, /  answer: \{[^}]*color: brand\.paper, marginTop: 1 \},/], [today, '<Text style={s.answer}>{a.answer}</Text>']]),
      pair(today, 'today.zone', brand.onInk, 'sheetInk', 'text', [...todayInk, [today, /  zone: \{[^}]*color: brand\.onInk,/], [today, '<Text style={s.zone} testID="trip-today-zone">{tripZoneNote(today.timezone)}</Text>']]),
    ]),
    card(att, /<TripPlanAttendanceCard\b/, [TRIP], [
      // A card that could not be read is said in ink on the same panel, by one part for all cards (planKit's PlanOutage).
      pair(att, 'attendance.readFailed', brand.ink, 'sheetSoft', 'text', [PANEL, BODY, [KIT, '{detail ? <Text style={[planCard.body, k.outageText]}>{detail}</Text> : null}'], [att, '<PlanOutage testID="plan-attendance-read-failed"']]),
      not(att, 'attendance.refused', attPanel, '<Outcome alert testID={`plan-attendance-refused-${plan.id}`}>Not changed: {res.detail}</Outcome>'),
      not(att, 'attendance.unreached', attPanel, '<Outcome alert>We could not confirm this change. Trying again is safe: it is never made twice. {errorCopy(res.detail, \'\')}</Outcome>'),
      kept(att, 'attendance.recorded', attPanel, "<Outcome kept>{a!.target === 'leave' ? 'You left this plan' : 'Answer saved'}{res.duplicate ? ' (already was)' : ''}</Outcome>"),
    ]),
    card(stg, /<TripStageControls\b/, [TRIP], [
      err(stg, 'stages.readFailed', soft(stg, '<View style={s.wrap} testID="stage-controls-read-failed">'),
        '<Text style={[s.detail, { color: brand.strong }]}>Couldn&apos;t read this trip&apos;s stages. That isn&apos;t the same as it having none. {errorCopy(read.detail, \'\')}</Text>'),
      err(stg, 'stages.datesProblem', stgForm, "{draft && draft.where === 'group' ? <Text style={[s.detail, { color: brand.strong }]} testID={`stage-control-problem-${st.id}`}>{draft.problem}</Text> : null}", 'sheetPaper'),
      err(stg, 'stages.refused', stgCard, '<Text style={[s.detail, { color: brand.strong }]} testID={`stage-control-refused-${st.id}`}>Not changed: {res.detail}</Text>'),
      err(stg, 'stages.unreached', stgCard, '<Text style={[s.detail, { color: brand.strong }]}>We could not confirm this change. Trying again is safe: it is never made twice. {errorCopy(res.detail, \'\')}</Text>'),
      err(stg, 'stages.hoursShown', stgCard, '{a?.note ? <Text style={[s.detail, { color: brand.strong }]} testID={`stage-control-hours-${st.id}`} accessibilityRole="alert">{a.note}</Text> : null}'),
      pair(stg, 'stages.recorded', color.success, 'sheetSoft', 'text', [...stgCard, [stg, "<Text style={[s.detail, { color: color.success, marginTop: 0 }]}>{DONE_LABEL[a!.sent.kind]}{res.duplicate ? ' (already was)' : ''}</Text>"]]),
      pair(stg, 'stages.now', brand.ink, 'sheetSignal', 'text', [[stg, "style={[s.state, st.state === 'active' && s.stateNow]}"], [stg, 'stateNow: { backgroundColor: brand.orange },'], [stg, /  stateText: \{[^}]*color: brand\.ink \},/]]),
    ]),
    card(bal, /<TripBallotsCard\b/, [TRIP], [
      not(bal, 'ballots.refused', balPanel, '<Outcome alert testID={`ballot-refused-${p.id}`}>Not recorded: {res.detail}</Outcome>'),
      not(bal, 'ballots.unreached', balPanel, '<Outcome alert>We could not confirm your vote. Trying again is safe: it is never counted twice. {errorCopy(res.detail, \'\')}</Outcome>'),
      // An answer is white and one's own is ink; the bar of its votes runs behind its words.
      pair(bal, 'ballots.answer.onVotes', brand.ink, 'tripsVotes', 'text', [[bal, /  share: \{[^}]*backgroundColor: brand\.line \},/], [bal, 'ballotText: { ...voice.card, flex: 1, color: brand.ink },']]),
      pair(bal, 'ballots.mine.onVotes', brand.paper, 'tripsVotesInk', 'text', [[bal, 'shareOn: { backgroundColor: brand.inkLine },'], [bal, 'onInk: { color: brand.paper },'], [bal, '<Text style={[s.ballotText, mine && s.onInk]}>{BALLOT_LABEL[b]}</Text>']]),
      pair(bal, 'ballots.mine.check', brand.accent, 'tripsVotesInk', 'ui', [[bal, 'shareOn: { backgroundColor: brand.inkLine },'], [bal, '{mine ? <Check size={22} strokeWidth={2.8} color={brand.accent} /> : null}']]),
    ]),
    card(tsc, /<TripStructureComposer\b/, [TRIP], [
      not(tsc, 'structure.readFailed', tscPanel, "<Outcome>\n              Couldn&apos;t read this trip&apos;s stages: {structure.state === 'off' ? 'not signed in' : errorCopy(structure.detail, 'the server gave no usable answer')}"),
      not(tsc, 'structure.cityUnmatched', tscPanel, '<Outcome testID="stage-city-unmatched">That city couldn&apos;t be matched to a known city. Choose it again.</Outcome>'),
      not(tsc, 'structure.zoneMissing', tscPanel, '<Outcome>No time zone is known for that city.</Outcome>'),
      not(tsc, 'structure.legSameStage', tscPanel, '<Outcome testID="leg-same-stage">A leg needs two different stages.</Outcome>'),
      not(tsc, 'structure.goalsFailed', tscPanel, '<Outcome testID="goal-list-failed">'),
      not(tsc, 'structure.hoursShown', tscPanel, '{attempt?.note ? <Outcome testID="structure-compose-hours" alert>{attempt.note}</Outcome> : null}'),
      not(tsc, 'structure.refused', tscPanel, '<Outcome testID="structure-compose-refused">Not added: {res.detail}</Outcome>'),
      not(tsc, 'structure.unreached', tscPanel, '<Outcome>We could not confirm this. Trying again is safe: nothing is added twice. {errorCopy(res.detail, \'\')}</Outcome>'),
    ]),
    card(tp, /<TripTransportPolicyCard\b/, [TRIP], [
      not(tp, 'transport.notSaved', tpPanel, '<Outcome alert testID="trip-transport-not-saved">{writeFailureText(result)}</Outcome>'),
      kept(tp, 'transport.saved', tpPanel, '<Outcome kept>Saved. The schedule check now uses these rules.</Outcome>'),
      // While it is sent the label stays beside its spinner, at full strength (planKit: `disabled && !busy && k.off`).
      send(tp, 'transport.save.label', '<PlanButton tone="ink" wide label="Save transport rules" accessibilityLabel="Save transport rules" busy={saving} disabled={saving}'),
    ]),
    card(sdf, /<(StageBoundsFields|CommitmentDetailsFields)\b/, [tsc], [
      not(sdf, 'fields.boundsProblem', boundsInComposer, '<Outcome testID="stage-bounds-problem">{draft.problem}</Outcome>', tsc),
      not(sdf, 'fields.zoneMissing', detailsInComposer, '<Outcome>No time zone is known for this trip or stage, so times can&apos;t be set yet.</Outcome>', tsc),
      not(sdf, 'fields.detailsProblem', detailsInComposer, "{draft.where === 'group' ? <Outcome testID=\"commitment-details-problem\">{draft.problem}</Outcome> : null}", tsc),
      hint(sdf, 'fields.minutes.placeholder', 'value={value} onChangeText={onChange} keyboardType="number-pad" maxLength={5} placeholder="min"', tsc),
    ]),
    card(prop, /<TripProposalComposer\b/, [bal], [
      hint(prop, 'proposal.title.placeholder', 'placeholder="What are you proposing?"'),
      hint(prop, 'proposal.rationale.placeholder', 'placeholder="Why? (optional)" style={s.first}'),
      hint(prop, 'proposal.impact.placeholder', 'placeholder="What would it change? (optional)"'),
      not(prop, 'proposal.refused', propPanel, '<Outcome alert testID="proposal-compose-refused">Not proposed: {res.detail}</Outcome>'),
      not(prop, 'proposal.unreached', propPanel, '<Outcome alert>We could not confirm this. Trying again is safe: nothing is proposed twice. {errorCopy(res.detail, \'\')}</Outcome>'),
    ]),
    card(prv, /<TripPlanPrivacyCard\b/, [TRIP], [
      not(prv, 'privacy.readFailed', prvPanel, "<View testID=\"plan-privacy-read-failed\">\n          <Outcome>\n            Couldn&apos;t read this trip&apos;s plan: {read.state === 'off' ? 'not signed in' : errorCopy(read.detail, 'the server gave no usable answer')}"),
      not(prv, 'privacy.refused', prvPanel, '<Outcome alert testID={`plan-privacy-refused-${item.id}`}>Not changed: {res.detail}</Outcome>'),
      not(prv, 'privacy.unreached', prvPanel, "<Outcome alert>\n          {settling && !lastLost ? 'We could not confirm an earlier change.' : 'We could not confirm your change.'}"),
      kept(prv, 'privacy.saved', prvPanel, '<Outcome kept testID={`plan-privacy-saved-${item.id}`}>Saved</Outcome>'),
    ]),
    card(dc, /<TripDecisionComposer\b/, [TRIP], [
      hint(dc, 'decision.consequence.placeholder', 'placeholder="If nothing is decided… (optional)"'),
      hint(dc, 'decision.riskNote.placeholder', 'placeholder="What would set it off? (optional)"'),
      not(dc, 'decision.refused', dcPanel, '<Outcome alert testID="decision-compose-refused">Not added: {res.detail}</Outcome>'),
      not(dc, 'decision.unreached', dcPanel, '<Outcome alert>We could not confirm this. Trying again is safe: nothing is added twice. {errorCopy(res.detail, \'\')}</Outcome>'),
    ]),
    card(fz, /<TripFeasibilityCard\b/, [TRIP], [
      // The headline is ink now, so the sign beside it is what says "this does not work" in a colour. The green one stands on tint when only a detail disagrees.
      pair(fz, 'feasibility.infeasible.icon', brand.strong, 'sheetTint', 'ui', fzAlarm),
      pair(fz, 'feasibility.inconsistent.icon', color.success, 'sheetTint', 'ui', fzAlarm),
      pair(fz, 'feasibility.infeasible.headline', brand.ink, 'sheetTint', 'text', [...fzAlarm, [KIT, '  lead: { ...voice.card, color: brand.ink },']]),
    ]),
    card(lc, /<TripLifecycleCard\b/, [TRIP], [
      // Cancel and Delete are white buttons on the card. Busy dims the others (opacity) — a control that cannot be used.
      pair(lc, 'lifecycle.dangerLabel', brand.strong, 'sheetPaper', 'text', [...PAPER_BUTTON, [lc, '  button: tripCard.button,'], [lc, "<Text style={[s.buttonText, (a === 'delete' || a === 'cancel') && { color: brand.strong }]}>{ACTION_COPY[a].label}</Text>"]]),
      pair(lc, 'lifecycle.dangerIcon', brand.strong, 'sheetPaper', 'ui', [...PAPER_BUTTON, [lc, "{busy === a ? <ActivityIndicator size=\"small\" color={brand.ink} /> : <Icon size={19} strokeWidth={2.2} color={a === 'delete' || a === 'cancel' ? brand.strong : brand.ink} />}"]]),
      err(lc, 'lifecycle.refused', lcCard, '<Text style={[s.detail, { color: brand.strong }]} testID={`trip-lifecycle-refused-${last.action}`}>'),
      err(lc, 'lifecycle.unreached', lcCard, '<Text style={[s.detail, { color: brand.strong }]}>{writeFailureText(last.result)}</Text>'),
      err(lc, 'lifecycle.payment', lcCard, '{last.result.payment ? <Text style={[s.detail, { color: brand.strong, marginTop: 0, flex: 1 }]} testID="trip-lifecycle-payment">{TRAIL_PAYMENT_TEXT[last.result.payment]}</Text> : null}'),
      pair(lc, 'lifecycle.done', color.success, 'sheetSoft', 'text', [...lcCard, [lc, '<Text style={[s.detail, { color: color.success, marginTop: 0 }]}>{ACTION_COPY[last.action].done}</Text>']]),
      pair(lc, 'lifecycle.retryLink', brand.ink, 'sheetSoft', 'text', [...lcCard, [lc, "link: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },"], [lc, 'testID="trip-lifecycle-retry" accessibilityRole="button"><Text style={s.link}>Retry</Text></Pressable>']]),
    ]),
    card(jr, /<JoinRequestsList\b/, [TRIP, 'app/trip/join-requests.tsx'], [
      err(jr, 'joinRequests.failed', jrCard, '<Text style={[s.detail, { color: brand.strong }]} testID={`join-request-failed-${r.id}`}>{writeFailureText(res)}</Text>'),
      pair(jr, 'joinRequests.approved', color.success, 'sheetSoft', 'text', [...jrCard, [jr, "<Text style={[s.detail, { marginTop: 0, color: o!.decision === 'approve' ? color.success : brand.secondary }]}>"]]),
      pair(jr, 'joinRequests.declined', brand.secondary, 'sheetSoft', 'text', [...jrCard, [jr, "<Text style={[s.detail, { marginTop: 0, color: o!.decision === 'approve' ? color.success : brand.secondary }]}>"]]),
      pair(jr, 'joinRequests.reviewAllLink', brand.ink, 'sheetSoft', 'text', [...jrCard, [jr, "link: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },"], [jr, 'testID="join-requests-open-all" accessibilityRole="link"><Text style={s.link}>Review all</Text></Pressable>']]),
    ]),
    card(sc, /<TripSharedContentSection\b/, [TRIP], [
      err(sc, 'shared.writeError', scCard, 'return <Text style={[s.detail, s.pad, { color: brand.strong }]} testID="shared-write-error">{writeFailureText(w)}</Text>;'),
      err(sc, 'shared.documentOpenFailed', scCard, ": o?.state === 'unavailable' ? <Text style={[s.detail, { color: brand.strong }]}>{errorCopy(o.detail, \"Couldn't open it.\")}</Text>"),
      err(sc, 'shared.reminderFormError', scCard, '{formErr ? <Text style={[s.detail, { color: brand.strong }]}>{formErr}</Text> : null}'),
      // The buttons that add are ink with paper words. Busy or empty, a button is dimmed (opacity 0.5) — a control that cannot be used.
      scLabel('shared.addNote.label', "<Text style={[s.smallBtnText, s.primaryText]}>{busy ? 'Saving…' : 'Add note'}</Text>"),
      scLabel('shared.addDocument.label', "<Text style={[s.smallBtnText, s.primaryText]}>{busy ? 'Saving…' : 'Add document'}</Text>"),
      scLabel('shared.addReminder.label', 'testID="shared-reminder-add" accessibilityRole="button"><Text style={[s.smallBtnText, s.primaryText]}>Add</Text></Pressable>'),
      pair(sc, 'shared.addChecklist.icon', brand.paper, 'sheetInk', 'ui', [...scButton, [sc, 'testID="shared-checklist-add" accessibilityRole="button"><Plus size={22} strokeWidth={2.4} color={brand.paper} /></Pressable>']]),
      pair(sc, 'shared.input.placeholder', brand.secondary, 'sheetPaper', 'text', [[sc, '  input: field,'], [sc, /const field = \{[^}]*backgroundColor: brand\.paper/], [sc, 'placeholder="Add an item" placeholderTextColor={brand.secondary}']]),
    ]),
    card(pt, /<TripPostTripCard\b/, [TRIP], [
      err(pt, 'postTrip.notSaved', ptCard, '{k && !k.ok ? <Text accessibilityRole="alert" style={[s.detail, { color: brand.strong }]}>{notKept(k.message)}</Text> : null}'),
      pair(pt, 'postTrip.saved', color.success, 'sheetSoft', 'text', [...ptCard, [pt, '<Text style={[s.detail, { marginTop: 0, color: color.success }]}>Saved as a draft memory</Text>']]),
      pair(pt, 'postTrip.memoryLink', brand.ink, 'sheetSoft', 'text', [...ptCard, [pt, 'link: { ...tripCard.link, color: brand.ink },'], [pt, '<Text style={s.link}>Kept as a memory'], [pt, '<Text style={s.link}>Open</Text>']]),
    ]),
    card(co, /<TripCloseoutCard\b/, [TRIP], [
      err(co, 'closeout.notRecorded', coQuestion, '<Text style={[s.detail, { color: brand.strong }]} testID={`trip-closeout-not-recorded-${q.planId}`}>', 'sheetPaper'),
      pair(co, 'closeout.recorded', color.success, 'sheetPaper', 'text', [...coQuestion, [co, "<Text style={[s.detail, { color: color.success }]}>{ANSWER_LABEL[o.answer]}. Recorded{o.result.duplicate ? ' (already was)' : ''}</Text>"]]),
    ]),
    card(tc, /<TripTimelineConflictsCard\b/, [TRIP], [
      pair(tc, 'conflicts.icon', brand.strong, 'sheetTint', 'ui', [...tcCard, [tc, '<AlertTriangle size={22} strokeWidth={2.2} color={brand.strong} />']]),
      pair(tc, 'conflicts.headline', brand.ink, 'sheetTint', 'text', [...tcCard, [tc, "<Text style={s.title}>\n            {days.length === 1 ? '1 day has a conflict' : `${days.length} days have conflicts`}"], [tc, 'title: { ...voice.card, color: brand.ink },']]),
      pair(tc, 'conflicts.reading', brand.ink, 'sheetTint', 'text', [...tcCard, BODY, [tc, 'reading: { ...tripCard.body, marginTop: 12 },'], [tc, '<Text style={s.reading}>Open one of them in the plan below to change its time.</Text>']]),
    ]),
    card(rsc, /<TripRescueEntry\b/, [TRIP], [
      pair(rsc, 'rescue.icon', brand.strong, 'sheetTint', 'ui', [...rscCard, [rsc, '<LifeBuoy size={26} strokeWidth={2.2} color={brand.strong} />']]),
      pair(rsc, 'rescue.headline', brand.ink, 'sheetTint', 'text', [...rscCard, [rsc, '<Text accessibilityRole="header" style={s.title}>Need help right now?</Text>'], [rsc, 'title: { ...voice.card, color: brand.ink },']]),
      pair(rsc, 'rescue.step.who', brand.ink, 'sheetTint', 'text', [...rscCard, BODY, [rsc, 'plan: { paddingHorizontal: 20, paddingVertical: 10, gap: 12 },'], [rsc, 'who: { ...tripCard.body, marginTop: 2 },'], [rsc, '<Text style={s.who}>{st.detail}</Text>']]),
      pair(rsc, 'rescue.notNoted', brand.strong, 'sheetTint', 'text', [...rscCard, [rsc, 'plan: { paddingHorizontal: 20, paddingVertical: 10, gap: 12 },'], [rsc, 'notNoted: { color: brand.strong },'], [rsc, '<Text style={[s.detail, !result.response.declared.ok && s.notNoted]} testID="trip-rescue-declared">']]),
      pair(rsc, 'rescue.numbers.label', brand.paper, 'sheetInk', 'text', [[rsc, 'buttonMain: { backgroundColor: brand.ink },'], [rsc, 'buttonMainText: { color: brand.paper },'],
        [rsc, 'style={({ pressed }) => [s.button, main && s.buttonMain, pressed && s.pressed]}'], [rsc, '<Text style={[s.buttonText, main && s.buttonMainText]}>{label}</Text>']]),
    ]),
    card(ztf, /<ZonedTimeField\b/, [ev, pl, sdf, wtr, stg], [
      pair(ztf, 'zonedTime.placeholder', brand.secondary, 'sheetSoft', 'text', [...TIME_FIELD, ...TIME_HINTS, [FORM, /  box: \{[^}]*backgroundColor: brand\.soft,/]]),
      pair(ztf, 'zonedTime.placeholder.writing', brand.secondary, 'sheetPaper', 'text', [...TIME_FIELD, ...TIME_HINTS, [FORM, '  on: { borderColor: brand.ink, backgroundColor: brand.paper },'], [FORM, '  wrong: { borderColor: DANGER, backgroundColor: brand.paper },'], [ztf, 'paper: { backgroundColor: brand.paper }']]), // and always on a soft card (`onSoft`)
      ...zoned(stg, 'sheetPaper', zonedInStages), ...zoned(sdf, 'sheetSoft', zonedInFields), ...zoned(ev, 'sheetSoft', zonedInEvent), ...zoned(wtr, 'sheetPaperRaised', zonedInTrail), ...zoned(pl, 'sheetPaper', zonedInPlain),
    ]),
    card(cmc, /<CrewMemberCard\b/, [cms], [
      // The badge has no chip of its own any more: a small sign and words, on the page like the row.
      pair(cmc, 'crewMember.badge.notSharing', brand.secondary, 'sheetPaper', 'text', [...badge, [cmc, "return { label: 'Not sharing', color: brand.secondary, icon: <EyeOff size={17} strokeWidth={2.3} color={brand.secondary} /> };"]], cms),
      pair(cmc, 'crewMember.badge.live', brand.strong, 'sheetPaper', 'text', [...badge, [cmc, 'color: brand.strong,'], [cmc, 'icon: <Navigation size={17} strokeWidth={2.3} color={brand.strong} />,'], [cmc, "label: expiry ? `Live · ${expiry}` : 'Live sharing',\n        color: brand.strong,"]], cms),
      pair(cmc, 'crewMember.badge.arrived', color.success, 'sheetPaper', 'text', [...badge, [cmc, "return { label: 'Arrived', color: color.success, icon: <CheckCircle2 size={17} strokeWidth={2.3} color={color.success} /> };"]], cms),
      pair(cmc, 'crewMember.badge.unknown', brand.secondary, 'sheetPaper', 'text', [...badge, [cmc, "return { label: 'Unknown', color: brand.secondary, icon: <MapPin size={17} strokeWidth={2.3} color={brand.secondary} /> };"]], cms),
      pair(cmc, 'crewMember.presence.live', brand.strong, 'sheetPaper', 'text', [...inList,
        [cmc, "const lineColor = !positionIsCurrent ? brand.secondary : member.freshnessClass === 'LIVE' ? brand.strong : brand.ink;"],
        [cmc, '<Text style={[s.areaLabel, { color: lineColor }]} testID="crew-member-presence-line">{line}</Text>']], cms),
    ]),
    // CrewMapSection reaches the trip screen as TripPage's re-export `TripCrewSection`: TripPage is the importer the scan sees.
    card(cms, /<CrewMapSection\b|\bCrewMapSection as TripCrewSection\b/, ['src/components/TripPage.tsx'], [
      pair(cms, 'crewMap.cluster.live.count', brand.ink, 'sheetSignal', 'text', [
        [cms, "<View style={[dm.clusterDot, { top: '34%', left: '28%', backgroundColor: brand.orange }]} testID=\"crew-density-live\">"],
        [cms, '<Text style={dm.clusterText}>{live.length}</Text>'], [cms, /  clusterText: \{[^}]*color: brand\.ink \},/]]),
      pair(cms, 'crewMap.cluster.lastKnown.count', brand.paper, 'tripsLastKnown', 'text', [
        [cms, "<View style={[dm.clusterDot, { top: '62%', left: '70%', backgroundColor: brand.secondary }]} testID=\"crew-density-last-known\">"],
        [cms, '<Text style={[dm.clusterText, dm.onDark]}>{lastKnown.length}</Text>'], [cms, 'onDark: { color: brand.paper },']]),
      pair(cms, 'crewMap.legend.live', brand.orange, 'sheetInk', 'ui', [...density, [cms, '<View style={[dm.dot, { backgroundColor: brand.orange }]} />\n          <Text style={dm.legendText}>Live</Text>']]),
      pair(cms, 'crewMap.legend.lastKnown', brand.secondary, 'sheetInk', 'ui', [...density, [cms, '<View style={[dm.dot, { backgroundColor: brand.secondary }]} />\n          <Text style={dm.legendText}>Last known</Text>']]),
      pair(cms, 'crewMap.legend.words', brand.paper, 'sheetInk', 'text', [...density, ON_INK.body, [cms, 'legendText: { ...tripCardInk.body, fontSize: 15, lineHeight: 20 },']]),
      pair(cms, 'crewMap.note', brand.onInk, 'sheetInk', 'text', [...density, ON_INK.detail, [cms, 'note: { ...tripCardInk.detail, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 },']]),
      pair(cms, 'crewMap.shareButton.label', brand.paper, 'sheetInk', 'text', [[cms, /  shareBtn: \{[^}]*backgroundColor: brand\.ink,\n  \},/], [cms, "shareBtnText: { ...voice.button, color: brand.paper, flexShrink: 1, textAlign: 'center' },"], [cms, '<Text style={s.shareBtnText}>Share location temporarily</Text>']]),
      pair(cms, 'crewMap.visibility.chosen', brand.paper, 'sheetInk', 'text', [
        [cms, 'chipActive: { backgroundColor: brand.ink },'], [cms, 'chipLabelActive: { color: brand.paper },'], [cms, '<Text style={[vs.chipLabel, value === opt.value && vs.chipLabelActive]}>{opt.label}</Text>']]),
      pair(cms, 'crewMap.visibility.other', brand.ink, 'sheetPaper', 'text', [...PAPER_BUTTON, [cms, '  chip: { ...tripCard.button, paddingHorizontal: 15 },'], [cms, '  chipLabel: tripCard.buttonText,']]),
      err(cms, 'crewMap.alert', crewControls, 'alert: { ...tripCard.body, color: brand.strong, marginVertical: 8 },'),
      err(cms, 'crewMap.listFailed', inList.filter(([f]) => f !== cmc), 'errorText: { ...tripCard.body, color: brand.strong },', 'sheetPaper'),
    ]),
    card(lss, /<LiveShareSheet\b/, [cms], [
      pair(lss, 'liveShare.option.chosen', brand.paper, 'sheetInk', 'text', [
        [lss, 'optionActive: { backgroundColor: brand.ink },'], [lss, 'optionTextActive: { color: brand.paper },'],
        [lss, '<Text style={[s.optionText, duration === d.value && s.optionTextActive]}>'], [lss, '<Text style={[s.optionText, visibility === v.value && s.optionTextActive]}>']]),
      pair(lss, 'liveShare.option.other', brand.ink, 'sheetSoft', 'text', [PAPER_BUTTON[1], [lss, 'option: { ...tripCard.button, backgroundColor: brand.soft },'], [lss, 'optionText: tripCard.buttonText,']]),
      pair(lss, 'liveShare.member.checkMark', brand.paper, 'sheetInk', 'ui', [[lss, 'memberCheckOn: { backgroundColor: brand.ink, borderColor: brand.ink },'], [lss, '{on ? <Check size={19} strokeWidth={3} color={brand.paper} /> : null}']]),
      pair(lss, 'liveShare.member.checkedBox', brand.ink, 'sheetPaper', 'ui', [...lssSheet, [lss, '<View style={[s.memberCheck, on && s.memberCheckOn]}>'], [lss, 'memberCheckOn: { backgroundColor: brand.ink, borderColor: brand.ink },']]),
      pair(lss, 'liveShare.member.emptyBox', brand.secondary, 'sheetPaper', 'ui', [...lssSheet, [lss, /  memberCheck: \{[^}]*borderColor: brand\.secondary,/]]),
      pair(lss, 'liveShare.start.label', brand.ink, 'sheetSignal', 'text', [[lss, 'cta: { ...sheetKit.main, marginHorizontal: 20, marginTop: 18 },'], [lss, 'ctaText: sheetKit.mainText,'], [lss, '<Text style={s.ctaText}>Start sharing</Text>'],
        [FORM, /  main: \{[^}]*backgroundColor: brand\.orange,/], [FORM, "mainText: { ...voice.button, color: brand.ink, textAlign: 'center', flexShrink: 1 },"]]),
      err(lss, 'liveShare.failed', lssSheet, 'error: { ...tripCard.body, color: brand.strong, marginTop: 12, marginHorizontal: 20 },', 'sheetPaper'),
    ]),
    card(ab, /<ArrivalBoard\b/, [cms], [
      // The loading spinner, a state mark. It sits in CrewMapSection's unfilled wrap, so on the trip screen's paper.
      pair(ab, 'arrival.loading', brand.ink, 'sheetPaper', 'ui', [
        [ab, '<View style={s.loadingWrap}>'], [ab, /\bloadingWrap: \{(?:(?!backgroundColor)[^}])*\}/], [ab, '<ActivityIndicator size="small" color={brand.ink} />'],
        [cms, '<ArrivalBoard tripId={tripId} members={members} />'], ...inList.filter(([f, n]) => f !== cmc && n !== '<CrewMemberCard' && n !== '<View style={s.listCard}>')], cms),
    ]),
    card(tps, /<TripPlanSection\b/, [TRIP], [
      // The note has no banner behind it any more: quiet words on the page.
      pair(tps, 'planSection.readOnly.note', brand.secondary, 'sheetPaper', 'text', [
        [tps, '<View style={ps.readOnlyBanner}>'], [tps, /\breadOnlyBanner: \{(?:(?!backgroundColor)[^}])*\}/], [TRIP, '<View style={{ flex: 1, backgroundColor: color.paper }}>'],
        [tps, 'readOnlyText:   { ...planCard.body, color: brand.secondary, flex: 1 },'], [tps, '<Text style={ps.readOnlyText}>Only the organizer can edit this plan</Text>']]),
      // The Timeline / Map toggle: an unchosen segment paints nothing, so its label sits on the toggle's soft track.
      pair(tps, 'planSection.viewToggle.unchosen', brand.ink, 'sheetSoft', 'text', [
        [tps, '<View style={vt.wrap}>'], [tps, /  wrap: +\{ flexGrow: 1, flexDirection: 'row', backgroundColor: brand\.soft,/], [tps, /  btn: +\{(?:(?!backgroundColor)[^}])*\},/],
        [tps, 'btnText:      { ...voice.button, fontSize: 15, color: brand.ink },'],
        [tps, "<Text style={[vt.btnText, mode === 'timeline' && vt.btnTextActive]}>Timeline</Text>"], [tps, "<Text style={[vt.btnText, mode === 'map' && vt.btnTextActive]}>Map</Text>"]]),
      pair(tps, 'planSection.viewToggle.chosen', brand.paper, 'sheetInk', 'text', [[tps, 'btnActive:    { backgroundColor: brand.ink },'], [tps, 'btnTextActive:{ color: brand.paper },']]),
    ]),
  ];
}

test('the trips cards: every pair is anchored and clears its bar, and no lighter tone would do for its words', () => {
  const adopters = tripsCardAdopters();
  const pairs = adopters.flatMap((a) => a.pairs);
  assert.ok(adopters.length >= 24 && pairs.length >= 120, `${adopters.length} cards, ${pairs.length} pairs`);
  const problems: string[] = [];
  /** The lighter tone each strong or quiet one stands in for: with it, wave 5 found these words below their bar. */
  const LIGHTER: Record<string, string> = { [brand.strong]: brand.orange, [brand.secondary]: color.faint };
  let needed = 0;
  for (const p of pairs) {
    const ground = adopterGround(p.on), bar = THRESHOLD[p.kind as Exclude<Kind, 'decor'>];
    const ratio = measureRatio(p.fg, ground);
    if (ratio < bar) problems.push(`${p.id}: ${ratio.toFixed(2)} < ${bar}`);
    if (p.kind === 'text' && LIGHTER[p.fg]) {
      needed++;
      const lighter = measureRatio(LIGHTER[p.fg], ground);
      if (lighter >= bar) problems.push(`${p.id}: ${LIGHTER[p.fg]} reads ${lighter.toFixed(2)} there, so these words need no stronger tone`);
    }
    for (const [file, needle] of p.at) {
      if (!(typeof needle === 'string' ? source(file).includes(needle) : needle.test(source(file)))) problems.push(`${p.id}: ${file} does not contain ${String(needle)}`);
    }
  }
  assert.deepEqual(problems, []);
  assert.ok(needed >= 60, `${needed} pairs written in a strong or a quiet tone`);
  assert.equal(new Set(pairs.map((p) => p.id)).size, pairs.length, 'pair ids are unique');
});

test('print the table of the adopters and the trips cards when SHEET_CONTRAST_TABLE=1', () => {
  if (process.env.SHEET_CONTRAST_TABLE !== '1') return;
  const rows = tokenAdopters().flatMap((a) => a.pairs).map((p) => {
    const bar = THRESHOLD[p.kind as Exclude<Kind, 'decor'>], ratio = measureRatio(p.fg, adopterGround(p.on));
    return `| ${p.id} | ${p.consumer} | ${p.fg} on ${p.on} | ${ratio.toFixed(2)} | ${bar} | ${ratio >= bar ? 'PASS' : 'FAIL'} |`;
  });
  console.log(['| pair | consumer | colour | ratio | bar | result |', '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n'));
});

// Independent verification pass 9, C3: a ground the shared lists do not name must be one tripsGrounds() names. A misspelled ground
// on a future pair would otherwise be measured on some default in silence.
test('wave-5 D: an adopter ground the shared lists do not name must be one tripsGrounds() names', () => {
  assert.throws(() => adopterGround('sheetNoSuchGround' as SheetSurface), /no ground named sheetNoSuchGround/);
  assert.deepEqual(adopterGround('sheetPaperRaised'), ALL_SHEET_SURFACES.sheetPaperRaised);
  assert.deepEqual(adopterGround('tripsLastKnown'), [brand.secondary]);
});

/** The crew shares that are in view again after a pause (CrewSharesInView): words on the settings card, and a button of ink. */
function crewSharesAdopter(): TokenAdopter {
  const f = 'src/features/trips/crew/CrewSharesInView.tsx', screen = 'app/profile/edit/location.tsx', card = 'src/components/settings/SettingsUI.tsx', look = 'src/features/trips/shared/tripLook.tsx';
  return { file: f, draws: /<CrewSharesInView\b/, consumers: [screen], pairs: [{
    id: 'crewSharesInView.stop', fg: brand.paper, on: 'sheetInk', kind: 'text', component: f, consumer: 'intrinsic',
    at: [[f, /  button: \{[^}]*backgroundColor: brand\.ink \},/], [f, 'buttonText: { ...voice.button, color: brand.paper },'], [f, '<Text style={s.buttonText}>']],
  }, {
    id: 'crewSharesInView.words', fg: brand.ink, on: 'settingsCard', kind: 'text', component: f, consumer: screen,
    at: [[f, 'text: { ...tripCard.body, paddingHorizontal: INSET, paddingBottom: 10 },'], [look, /  body: \{[^}]*color: brand\.ink \},/], [screen, /<CrewSharesInView shares=\{sharesInView\} \/>\s*<\/SettingsSection>/],
      [card, '<View style={st.sectionCard}>{children}</View>'], [card, /sectionCard: \{\s*backgroundColor: brand\.soft,/]],
  }] };
}

/** The flights of the trip (TripFlightsList): each is a soft panel. "Remove" is underlined ink; what became of a change is planKit's Outcome. */
function tripFlightsAdopter(): TokenAdopter {
  const f = 'src/features/trips/layover/TripFlightsList.tsx', card = 'src/features/trips/layover/TripLayoverConnectionsCard.tsx', kit = 'src/features/trips/planning/planKit.tsx';
  const flight: Needle[] = [[f, '  flight: { padding: 20, borderRadius: corner.tile, backgroundColor: brand.soft },']];
  const said: Needle = [kit, "<Text testID={testID} accessibilityRole={alert ? 'alert' : undefined} style={[k.outcomeText, { color: kept ? color.success : brand.strong }]}>{children}</Text>"];
  const pair = (id: string, fg: string, on: SheetSurface, at: Needle[]): AdopterPair => ({ id: `tripFlights.${id}`, fg, on, kind: 'text', component: f, consumer: 'intrinsic', at });
  const notice: Needle = [f, '{notice?.id === f.id ? <Outcome kept={notice.kept} alert testID={`trip-flight-notice-${f.id}`}>{notice.text}</Outcome> : null}'];
  return { file: f, draws: /<TripFlightsList\b/, consumers: [card], pairs: [
    pair('remove', brand.ink, 'sheetSoft', [...flight, [f, '{sending ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={s.removeText}>Remove</Text>}'], [f, /  removeText: \{[^}]*color: brand\.ink, textDecorationLine: 'underline' \},/]]),
    pair('notKept', brand.strong, 'sheetSoft', [...flight, said, notice]),
    pair('kept', color.success, 'sheetSoft', [...flight, said, notice]),
    // The newer time of a flight stands out on tint.
    pair('newer', brand.ink, 'sheetTint', [[f, '  newer: { padding: 14, borderRadius: 18, backgroundColor: brand.tint },'], [f, /  timeText: \{[^}]*color: brand\.ink,/]]),
    pair('newer.name', brand.secondary, 'sheetTint', [[f, '  newer: { padding: 14, borderRadius: 18, backgroundColor: brand.tint },'], [f, /  timeName: \{[^}]*color: brand\.secondary,/]]),
  ] };
}

/** The warning at the top of a layover's page (LayoverFlightWarning): ink on orange when the next flight leaves earlier or not at all, on tint otherwise. */
function flightWarningAdopter(): TokenAdopter {
  const f = 'src/components/layover/LayoverFlightWarning.tsx', page = 'app/layover/[id].tsx';
  const at: Needle[] = [[f, 'urgent: { backgroundColor: brand.orange },'], [f, 'calm:   { backgroundColor: brand.tint },'], [f, 'style={[styles.card, news.urgent ? styles.urgent : styles.calm]}']];
  const said: Needle[] = [...at, [f, /  said: +\{[^}]*color: brand\.ink \},/], [f, "<Text style={styles.said} accessibilityRole={alert ? 'alert' : undefined}>{news.said}</Text>"]];
  const below: Needle[] = [...at, [f, /  below: +\{[^}]*color: brand\.ink, marginTop: 4 \},/], [f, '{below ? <Text style={styles.below}>{below}</Text> : null}']];
  return { file: f, draws: /\buseFlightWarning\(/, consumers: [page], pairs: ([['urgent', 'sheetSignal'], ['calm', 'sheetTint']] as const).flatMap(([kind, on]): AdopterPair[] => [
    { id: `flightWarning.${kind}.said`, fg: brand.ink, on, kind: 'text', component: f, consumer: 'intrinsic', at: said },
    { id: `flightWarning.${kind}.below`, fg: brand.ink, on, kind: 'text', component: f, consumer: 'intrinsic', at: below },
  ]) };
}

test('the city field of the full map: every pair it shows is the sheet\'s own, and clears WCAG AA', () => {
  const picker = 'src/components/map/MapCityPicker.tsx', sheet = source(SF.placePicker);
  // It opens over a dark map, but hands the sheet no colour, style or row of its own, so nothing is drawn on another ground.
  assert.doesNotMatch(source(picker), /\bcolor\.|\bstyle\w*=|#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(source(picker), /allowGPS=\{false\}/);
  const shown = MEASURED.filter((m) => m.pair.component === SF.placePicker && !m.pair.id.startsWith('placePicker.gps.'));
  assert.ok(shown.length >= 20, `${shown.length} pairs`);
  assert.deepEqual([...new Set(shown.map((m) => m.pair.consumer))], ['intrinsic']);
  assert.deepEqual(shown.filter((m) => m.threshold !== null && m.after < m.threshold).map((m) => `${m.pair.id}: ${m.after.toFixed(2)}`), []);
  // The clock of an earlier city is drawn like the pin of the other rows, which is measured above (placePicker.row.icon).
  assert.ok(sheet.includes("{icon === 'clock' && <Clock size={22} strokeWidth={2.1} color={color.ink} />}") && sheet.includes("{icon === 'pin' && <MapPin size={22} strokeWidth={2.1} color={color.ink} />}"));
});

/**
 * Quiet words and hints where `mute` once stopped at 4.41:1: the file, every line that uses the stronger tone, what it lies
 * on and the line that paints that. Most stand on haze, the darkest light ground. The page header's search is soft now.
 */
const TEXT_ON_HAZE: [file: string, lines: string[], on: SheetSurface, ground: RegExp][] = [
  ['app/event/[id].tsx', ["archived:  { label: 'Archived',       bg: color.haze, fg: color.muteStrong },"], 'sheetHaze', /archived: [^}]*bg: color\.haze/],
  ['app/events/list.tsx', ['placeholderTextColor={color.muteStrong}'], 'sheetHaze', /searchBox: [^}]*backgroundColor: color\.haze/],
  ['src/components/passport/DestinationsTab.tsx', ['color: color.muteStrong,'], 'sheetHaze', /chip: \{[^}]*backgroundColor: color\.haze,/],
  ['src/components/passport/DestinationsTab.web.tsx', ['color: color.muteStrong,'], 'sheetHaze', /chip: \{[^}]*backgroundColor: color\.haze,/],
  ['src/components/ui/AppHeader.tsx', ['placeholderTextColor={color.muteStrong}'], 'sheetSoft', /searchInput: \{[^}]*backgroundColor: brand\.soft,/],
];
test('quiet words on a haze fill take the stronger tone and clear AA there', () => {
  assert.ok(measureRatio(MUTE_BEFORE, SURFACES_BEFORE.sheetHaze!) < 4.5, 'the tone they had, on the haze of that day');
  for (const [file, lines, on, ground] of TEXT_ON_HAZE) {
    assert.match(source(file), ground, file);
    assert.ok(measureRatio(color.muteStrong, adopterGround(on)) >= 4.5, `${file}: ${measureRatio(color.muteStrong, adopterGround(on)).toFixed(2)}`);
    assert.deepEqual(source(file).split('\n').map((l) => l.trim()).filter((l) => /\bcolor\.muteStrong\b/.test(l)), lines, `${file}: a use on a ground nobody measured`);
  }
});
