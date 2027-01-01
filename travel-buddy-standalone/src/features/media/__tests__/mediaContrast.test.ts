/**
 * features/media — §46 "Dark/night-friendly primary foundation with HIGH
 * CONTRAST and clear state labels", measured from the source (census-media
 * MD403, §27).
 *
 * WHAT THIS MEASURES
 * ------------------
 * Every text-colour / background-colour pair the Media World surfaces paint,
 * and every state indicator (dot, bar, border, glyph, selected fill, marker)
 * that carries a state, computed with the WCAG 2.x relative-luminance contrast
 * formula after alpha-compositing each translucent layer onto what is really
 * beneath it.
 *
 *   - Colours come FROM THE SOURCE: tokens, the state maps, the gem accent and
 *     contours, and the dark map palette are imported; component-local
 *     literals (washes, scrims, fallbacks, sheet fills) are listed here AND
 *     checked against the component file by a needle, so a component that
 *     changes a colour turns this file red until the pair is re-measured.
 *   - Scope: MediaWorldShell.tsx and every lens screen it renders; the Media
 *     routes that paint the same ink ground (/media-map, /media-search,
 *     /media-timeline, /media-contribute, /media-perspective); every
 *     component under src/features/media those render (World header, lens
 *     tabs, mode bar, state views, NOW dashboard, Places, Experiences, Hidden
 *     Gems cards, People, My World, the Media Map list and canvas, Search, the
 *     §17 Timeline, the contribution sheet, the perspective viewer and its
 *     "what this is part of" context sheet, the offline/cached labels); the
 *     "Why this?" sheet the shell renders; MediaActionRail and its panels
 *     (the media viewer's action sheet); and RequestAViewPrompt, a
 *     features/media component rendered on the light place page.
 *     ContributorViewOptInToggle paints no colour of its own (SettingsUI
 *     does), and GemContributeSection (inside a rail panel) belongs to the
 *     gems components, not this directory.
 *
 * THRESHOLDS (WCAG 2.x AA)
 *   text  >= 4.5:1 — applied to ALL text, placeholder text included, and to
 *                    large text too. No large-text relief is claimed, not even
 *                    for the hanging word of a headline: its size follows the
 *                    length of a name, so it is not always large.
 *   ui    >= 3.0:1 — non-text state indicators, markers and actionable icons
 *                    (1.4.11).
 *   decor  measured and printed, never asserted — marks whose state is carried
 *                    by an adjacent text label (the gem contour, the neutral
 *                    pulse bar), a disclosure chevron, or a disabled control
 *                    (1.4.3 exempts inactive components).
 *
 * TEXT OVER PHOTOGRAPHY, AND MARKERS OVER THE MAP
 * -----------------------------------------------
 * Where text sits on a scrim over a photo, the colour beneath the scrim is the
 * photo, which no file can know. Two numbers are measured instead:
 *   - the FALLBACK — the fill the component paints when there is no image,
 *     asserted like any solid pair;
 *   - the FLOOR — the lowest ratio over every underlay on a 16-level-per-
 *     channel grid spanning the sRGB cube (4096 colours). That is the contrast
 *     the scrim GUARANTEES. The repository's own standard for a scrim is that it
 *     protects text over a bright photo (src/components/__tests__/
 *     postScrim.contrast.test.ts uses a white fixture), so a floor below
 *     threshold is a finding, not a device question.
 * The Media Map is different: its style IS in the tree (PORTAVA_DARK_MAP_STYLE
 * paints only the `mapBase` palette in src/theme/mapChrome.ts), so map
 * markers are floored over every colour that style paints, not over a photo.
 * The two remote fallback styles it switches to on a load failure are not in
 * the tree and are not measured.
 *
 * FINDINGS ARE PINNED, NOT HIDDEN
 * -------------------------------
 * A pair measured below its threshold carries `finding: <ratio>`. The test
 * asserts it is STILL below threshold and still measures that ratio, so a fix
 * turns this file red with an instruction to promote the pair — the list can
 * only shrink on purpose. Print the full measured table with
 *   MEDIA_CONTRAST_TABLE=1 node --import tsx --test src/features/media/__tests__/mediaContrast.test.ts
 *
 * DYNAMIC TYPE
 * ------------
 * The code-checkable half: no Text in these surfaces opts out of OS font
 * scaling (`allowFontScaling={false}`), none caps it (`maxFontSizeMultiplier`),
 * and no global `Text.defaultProps` override exists in app/ or src/. How the
 * layout behaves at 200% type on a device is not measured here.
 *
 * Pure TypeScript — no React, no native modules, no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { color } from '../../../theme/tokens.ts'; import { brand } from '../../../theme/brand.ts';
import { mapBase } from '../../../theme/mapChrome.ts'; import { readableOn } from '../../../theme/readableOn.ts';
import { FRESHNESS_COLOR, OBSERVATION_COLOR, ZONE_COLOR } from '../state/stateColors.ts';
import { RENDER_CLASS_OBSERVATION } from '../state/timeBands.ts';
import { GEM_ACCENT, gemContourTreatment } from '../state/gemLens.ts';
import type { HiddenGemState } from '../types/hiddenGemMedia.ts';

// `dirname(fileURLToPath(import.meta.url))` — the string form; see
// src/platform/input-assistance/services/__tests__/selectionWriterCoverage.test.ts
// for why `new URL()` is avoided in this workspace.
const HERE = dirname(fileURLToPath(import.meta.url));
// …/src/features/media/__tests__ → the standalone app root.
const APP_ROOT = join(HERE, '..', '..', '..', '..');

// ── WCAG 2.x helpers ─────────────────────────────────────────────────────────

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(value: string): Rgba {
  const v = value.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const n = hex[1];
    return {
      r: parseInt(n.slice(0, 2), 16),
      g: parseInt(n.slice(2, 4), 16),
      b: parseInt(n.slice(4, 6), 16),
      a: 1,
    };
  }
  const fn = /^rgba?\(([^)]+)\)$/i.exec(v);
  if (fn) {
    const parts = fn[1].split(',').map((p) => Number(p.trim()));
    if (parts.length < 3 || parts.some((p) => Number.isNaN(p))) {
      throw new Error(`unparseable colour: ${value}`);
    }
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  }
  throw new Error(`unparseable colour: ${value}`);
}

/** Source-over compositing of `fg` onto an OPAQUE `bg`. */
function over(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function channel(u8: number): number {
  const c = u8 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luminance(c: Rgba): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The photograph beneath a scrim — resolved by `floorRatio`, never by a file. */
const PHOTO = 'PHOTO';
/** The in-tree dark map beneath a marker — resolved over MAP_PAINTS. */
const MAP = 'MAP';

/** Flatten a bottom-first layer stack. The bottom layer must be opaque. */
function flatten(layers: readonly string[], under?: Rgba): Rgba {
  const [bottom, ...rest] = layers;
  let bg: Rgba;
  if (bottom === PHOTO || bottom === MAP) {
    if (!under) throw new Error(`${bottom} layer needs an underlay`);
    bg = under;
  } else {
    bg = parseColor(bottom);
    if (bg.a !== 1) throw new Error(`bottom layer must be opaque: ${bottom}`);
  }
  for (const layer of rest) bg = over(parseColor(layer), bg);
  return bg;
}

/** Contrast of `fg` (itself possibly translucent) painted on the flattened stack. */
function ratioOn(fg: string, layers: readonly string[], under?: Rgba): number {
  const bg = flatten(layers, under);
  return contrast(over(parseColor(fg), bg), bg);
}

/** 16 levels per channel, black and white included: 4096 photo underlays. */
const GRID_LEVELS = Array.from({ length: 16 }, (_, i) => i * 17);

/**
 * Every AREA and LINE colour PORTAVA_DARK_MAP_STYLE paints, flattened onto its
 * ground — the translucent fills at the opacities the style gives them — plus
 * the §46.1 gem-zone wash MediaMapCanvas draws on top. The four `label*`
 * colours are text glyphs placed by collision detection; a marker is never
 * wholly over one, so they are not a marker's underlay. (With them included
 * the gem marker's floor is ~1.0:1 against `label`, which is reported in the
 * census rather than hidden.)
 */
const MAP_GROUND = parseColor(mapBase.ground);
const MAP_AREA_KEYS = Object.keys(mapBase).filter((k) => !k.startsWith('label')) as Array<keyof typeof mapBase>;
const MAP_PAINTS: Rgba[] = [
  ...MAP_AREA_KEYS.map((k) => over(parseColor(mapBase[k]), MAP_GROUND)),
  over({ ...parseColor(mapBase.land), a: 0.6 }, MAP_GROUND),
  over({ ...parseColor(mapBase.green), a: 0.9 }, MAP_GROUND),
  over({ ...parseColor(mapBase.green), a: 0.7 }, MAP_GROUND),
  over({ ...parseColor(GEM_ACCENT), a: 0.12 }, MAP_GROUND),
];

/** The lowest ratio over every underlay the surface can have. */
function floorRatio(fg: string, layers: readonly string[]): number {
  let min = Infinity;
  if (layers[0] === MAP) {
    for (const under of MAP_PAINTS) min = Math.min(min, ratioOn(fg, layers, under));
    return min;
  }
  for (const r of GRID_LEVELS) {
    for (const g of GRID_LEVELS) {
      for (const b of GRID_LEVELS) {
        const v = ratioOn(fg, layers, { r, g, b, a: 1 });
        if (v < min) min = v;
      }
    }
  }
  return min;
}

// ── Surfaces (bottom-first). Literals are needle-checked in the pairs below ───

const WASH = (alpha: string) => `rgba(250,249,246,${alpha})`;

/** The first colour of PHOTO_WORDS (components/worldKit.tsx), the thinnest part behind a word. */
const PHOTO_WORDS_TOP = 'rgba(20,20,22,0.86)';

const S = {
  /** The shell and every Media route ground (`safe: … color.ink`). */
  ink: [color.ink],
  /** Card / row wash (ChangingNowCard, pulse, mosaics, chain cards, place/map/search rows, memory). */
  card: [color.ink, WASH('0.05')],
  /** The contribution note field. */
  chip06: [color.ink, WASH('0.06')],
  /** The contribution's picture slot and audience tiles. */
  chip08: [color.ink, WASH('0.08')],
  /** A selected Media Map row. */
  rowSelected: [color.ink, WASH('0.12')],
  /** Chips, round buttons, the search fields and bar tracks on the ground. */
  pill10: [color.ink, WASH('0.10')],
  /** FreshnessBadge / private pill / bar track on a card. */
  pill10OnCard: [color.ink, WASH('0.05'), WASH('0.10')],
  /** FreshnessBadge on a selected Media Map row. */
  pill10OnRowSelected: [color.ink, WASH('0.12'), WASH('0.10')],
  /** Selected tab / segment / chip / primary button fill. */
  selected: [color.onInk],
  /** The orange that marks what is live now: the NOW lens, the crowd-flow band, the button that shares. */
  orange: [brand.orange],
  /** HiddenGemCard: its body without a picture. */
  gemTile: ['#15201C'],
  /** MediaContextSheet ("What this is part of"), and its round Close. */
  contextSheet: ['#161614'],
  contextSheetButton: ['#161614', WASH('0.1')],
  /** Light sheets and cards: MediaActionRail + panels, WhyThisSheet, RequestAViewPrompt chips. */
  paper: [color.paper],
  /** A soft block or field on paper. */
  brandSoft: [brand.soft],
  /** MediaActionRail's active "I want this" row. */
  paperSignalTint: [color.paper, 'rgba(255,77,46,0.08)'],
  paperRaised: [color.paperRaised],
  haze: [color.haze],
  /** Where a picture is missing, and the disc of a person without one. */
  photoFallback: ['#22221E'],
  avatarFallback: ['#2C2C27'],

  // Over photography: `…Fallback` is the painted no-image fill, `…Photo` the scrim over a photo.
  // worldKit: PHOTO_WORDS and PHOTO_STATES run from the alpha measured here to a darker one, and `glass` is under buttons and chips.
  wordsFallback: ['#22221E', PHOTO_WORDS_TOP],
  wordsPhoto: [PHOTO, PHOTO_WORDS_TOP],
  /** MediaWorldHeader and the last page of a contribution have a shade of their own. */
  headerShadePhoto: [PHOTO, 'rgba(20,20,22,0.74)'],
  doneShadePhoto: [PHOTO, 'rgba(20,20,22,0.74)'],
  statesFallback: ['#22221E', 'rgba(20,20,22,0.90)'],
  statesPhoto: [PHOTO, 'rgba(20,20,22,0.90)'],
  glassPhoto: [PHOTO, 'rgba(20,20,22,0.62)'],
  /** The shade of a gem's arch (components/media/WordsShade.tsx). */
  gemPhoto: [PHOTO, 'rgba(20,20,22,0.88)'],
  /** FreshnessBadge's own pill on the orange crowd-flow band. */
  freshPillOnOrange: [brand.orange, 'rgba(20,20,22,0.88)'],
  viewerOverlayFallback: ['#1B1B18', 'rgba(20,20,22,0.95)'],
  viewerOverlayPhoto: [PHOTO, 'rgba(20,20,22,0.95)'],
  viewerPillFallback: ['#1B1B18', 'rgba(20,20,22,0.95)', WASH('0.14')],
  viewerPillPhoto: [PHOTO, 'rgba(20,20,22,0.95)', WASH('0.14')],
  viewerBufferingFallback: ['#1B1B18', 'rgba(17,17,15,0.74)'],
  viewerBufferingPhoto: [PHOTO, 'rgba(17,17,15,0.74)'],
  viewerControlPhoto: [PHOTO, 'rgba(17,17,15,0.7)'],
  viewerPlayBadgePhoto: [PHOTO, 'rgba(17,17,15,0.62)'],
  viewerCaptionPhoto: [PHOTO, 'rgba(17,17,15,0.74)'],
  viewerProgressTrackPhoto: [PHOTO, 'rgba(17,17,15,0.80)'], // census-media §31: a dark track; was WASH('0.26')

  // Over the in-tree dark map.
  map: [MAP],
  mapBubble: [MAP, 'rgba(20,20,22,0.92)'],
  mapBubbleFallback: ['#1A1A17', 'rgba(20,20,22,0.92)'],
  mapGemMarker: [MAP, 'rgba(16,185,129,0.12)'],
} as const satisfies Record<string, readonly string[]>;

type SurfaceId = keyof typeof S | keyof typeof S_TAIL; // census-media §31.12: plus the surfaces the tail measures
type Kind = 'text' | 'ui' | 'decor';

const THRESHOLD: Record<Exclude<Kind, 'decor'>, number> = { text: 4.5, ui: 3 };

/** [file relative to the app root, literal substring or pattern that must be in it]. */
type Needle = readonly [file: string, needle: string | RegExp];

interface Pair {
  id: string;
  fg: string;
  on: SurfaceId;
  kind: Kind;
  at: readonly Needle[];
  /** Pinned finding: the measured ratio (2 dp) of a pair that is below threshold. */
  finding?: number;
}

// ── Files ────────────────────────────────────────────────────────────────────

const F = {
  kit: 'src/features/media/components/worldKit.tsx',
  stateMark: 'src/features/media/components/StateMark.tsx',
  cityLead: 'src/features/media/components/CityLead.tsx',
  worldBack: 'src/features/media/components/WorldBack.tsx',
  failedUploads: 'src/features/media/components/FailedUploadsSection.tsx',
  shell: 'src/features/media/screens/MediaWorldShell.tsx',
  routeMap: 'app/media-map/index.tsx',
  routeSearch: 'app/media-search/index.tsx',
  routeTimeline: 'app/media-timeline/index.tsx',
  routeContribute: 'app/media-contribute/index.tsx',
  header: 'src/features/media/components/MediaWorldHeader.tsx',
  tabs: 'src/features/media/components/LensTabBar.tsx',
  modes: 'src/features/media/components/PresentationModeBar.tsx',
  lensState: 'src/features/media/components/LensStateView.tsx',
  freshness: 'src/features/media/components/FreshnessBadge.tsx',
  picture: 'src/features/media/components/CurrentPictureBadge.tsx',
  changing: 'src/features/media/components/ChangingNowCard.tsx',
  pulse: 'src/features/media/components/CityVisualPulse.tsx',
  trust: 'src/features/media/components/ContributorTrustChips.tsx',
  expMosaic: 'src/features/media/components/ExperienceMosaic.tsx',
  forYou: 'src/features/media/components/ForYouNowStrip.tsx',
  gemCard: 'src/features/media/components/HiddenGemCard.tsx',
  intel: 'src/features/media/components/IntelligenceStrip.tsx',
  actionRail: 'src/features/media/components/MediaActionRail.tsx',
  actionPanels: 'src/features/media/components/MediaActionPanels.tsx',
  contextSheet: 'src/features/media/components/MediaContextSheet.tsx',
  contribution: 'src/features/media/components/MediaContributionSheet.tsx',
  mapCanvas: 'src/features/media/components/MediaMapCanvas.tsx',
  timeRail: 'src/features/media/components/MediaTimeRail.tsx',
  memory: 'src/features/media/components/MyWorldMemorySection.tsx',
  mosaic: 'src/features/media/components/PerspectiveMosaic.tsx',
  tile: 'src/features/media/components/PerspectiveTile.tsx',
  requestView: 'src/features/media/components/RequestAViewPrompt.tsx',
  gems: 'src/features/media/screens/HiddenGemsMediaScreen.tsx',
  contributionScreen: 'src/features/media/screens/MediaContributionScreen.tsx',
  world: 'src/features/media/screens/MediaWorldScreen.tsx',
  experiences: 'src/features/media/screens/MediaExperiencesScreen.tsx',
  mapScreen: 'src/features/media/screens/MediaMapScreen.tsx',
  people: 'src/features/media/screens/MediaPeopleScreen.tsx',
  myWorld: 'src/features/media/screens/MyWorldMediaScreen.tsx',
  places: 'src/features/media/screens/MediaPlacesScreen.tsx',
  search: 'src/features/media/screens/MediaSearchScreen.tsx',
  timeline: 'src/features/media/screens/MediaTimelineScreen.tsx',
  viewer: 'src/features/media/screens/MediaPerspectiveViewerScreen.tsx',
  whyThis: 'src/components/media/WhyThisSheet.tsx',
} as const;

// Recurring surface needles.
const GROUND: Needle = [F.shell, 'safe: { flex: 1, backgroundColor: color.ink }'];
const ROUTE_GROUND = (file: string): Needle => [file, 'safe: { flex: 1, backgroundColor: color.ink }'];
const VIEWER_OVERLAY: Needle = [F.viewer, /overlay: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.95\)'/]; // the least that `generated` needs is 0.91
const VIEWER_FALLBACK: Needle = [F.viewer, "frameFallback: { backgroundColor: '#1B1B18' }"];

// ── The pairs ────────────────────────────────────────────────────────────────

const PAIRS: Pair[] = [];
const add = (p: Pair) => PAIRS.push(p);

// ─ Grounds: the shell and every Media route paint the same ink ─
for (const [id, file] of [['map', F.routeMap], ['search', F.routeSearch], ['timeline', F.routeTimeline], ['contribute', F.routeContribute]] as const) {
  add({ id: `route.${id}.ground`, fg: color.onInk, on: 'ink', kind: 'text', at: [ROUTE_GROUND(file)] });
}

// ─ worldKit — what every page is set with: headline, part headings, sentences, round buttons, chips, the white action ─
const KIT_CHIP: Needle = [F.kit, "borderRadius: radius.pill, backgroundColor: 'rgba(250,249,246,0.10)' },"];
const GLASS: Needle = [F.kit, "glass: { backgroundColor: 'rgba(20,20,22,0.62)' }"];
const PHOTO_WORDS_SHADE: Needle = [F.kit, `PHOTO_WORDS = ['${PHOTO_WORDS_TOP}', 'rgba(20,20,22,0.94)'] as const`];
const PHOTO_STATES_SHADE: Needle = [F.kit, "PHOTO_STATES = ['rgba(20,20,22,0.90)', 'rgba(20,20,22,0.96)'] as const"];
const KIT_LINE: Needle = [F.kit, 'line: { color: color.onInkMute, fontSize: 16'], KIT_SMALL: Needle = [F.kit, 'small: { color: color.onInkMute, fontSize: 14'], KIT_PART: Needle = [F.kit, 'partTitle: { ...voice.section, color: color.onInk }'];
const KIT_HEAD: Needle = [F.kit, 'size={headlineSize(lines, room - 2 * EDGE, max, fontScale)} color={color.onInk} />'];
const TILT: Needle = ['src/components/ui/TiltHeading.tsx', 'accentColor = brand.accent'];
add({ id: 'kit.headline', fg: color.onInk, on: 'ink', kind: 'text', at: [GROUND, KIT_HEAD] });
add({ id: 'kit.headline.hangingWord', fg: brand.accent, on: 'ink', kind: 'text', at: [GROUND, KIT_HEAD, TILT] });
add({ id: 'kit.partTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [GROUND, KIT_PART] });
add({ id: 'kit.line', fg: color.onInkMute, on: 'ink', kind: 'text', at: [GROUND, KIT_LINE] });
add({ id: 'kit.small', fg: color.onInkMute, on: 'ink', kind: 'text', at: [GROUND, KIT_SMALL] });
add({ id: 'kit.round.icon', fg: color.onInk, on: 'pill10', kind: 'ui', at: [[F.kit, '<Icon size={21} color={color.onInk}'], [F.kit, /round: \{[^}]*backgroundColor: 'rgba\(250,249,246,0\.10\)'/]] });
add({ id: 'kit.round.icon.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'ui', at: [[F.kit, '<Icon size={21} color={color.onInk}'], GLASS] });
add({ id: 'kit.chip', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.kit, 'const ink = selected ? color.ink : color.onInk;'], KIT_CHIP] });
add({ id: 'kit.chip.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'text', at: [[F.kit, 'const ink = selected ? color.ink : color.onInk;'], GLASS] });
add({ id: 'kit.chip.selected', fg: color.ink, on: 'selected', kind: 'text', at: [[F.kit, 'const ink = selected ? color.ink : color.onInk;'], [F.kit, 'chipOn: { backgroundColor: color.onInk }']] });
add({ id: 'kit.chip.selectedFill', fg: color.onInk, on: 'ink', kind: 'ui', at: [GROUND, [F.kit, 'chipOn: { backgroundColor: color.onInk }']] });
add({ id: 'kit.action', fg: color.ink, on: 'selected', kind: 'text', at: [[F.kit, 'actionText: { ...voice.button, color: color.ink }'], [F.kit, /action: \{[^}]*backgroundColor: color\.onInk/]] });
add({ id: 'kit.waitingShape', fg: brand.inkLine, on: 'ink', kind: 'decor', at: [[F.kit, 'blank: { backgroundColor: brand.inkLine']] });
// Headlines and sentences over a picture: NOW's lead, the newest of My World, the hero of a place. Every word on that shade
// is held to 4.5:1, the hanging one too.
for (const [id, file, needle] of [['cityLead', F.cityLead, '<WordsShade colors={PHOTO_WORDS}'], ['myWorld.newest', F.myWorld, '<WordsShade colors={PHOTO_WORDS}'], ['places.hero', F.places, '<WordsShade colors={PHOTO_WORDS}']] as const) {
  add({ id: `${id}.headline.photoFloor`, fg: color.onInk, on: 'wordsPhoto', kind: 'text', at: [[file, needle], PHOTO_WORDS_SHADE, KIT_HEAD] });
  add({ id: `${id}.hangingWord.photoFloor`, fg: brand.accent, on: 'wordsPhoto', kind: 'text', at: [[file, needle], PHOTO_WORDS_SHADE, TILT] });
  add({ id: `${id}.line.photoFloor`, fg: color.onInkMute, on: 'wordsPhoto', kind: 'text', at: [[file, needle], PHOTO_WORDS_SHADE, KIT_LINE] });
}
add({ id: 'cityLead.source.photoFloor', fg: color.onInkMute, on: 'wordsPhoto', kind: 'text', at: [[F.cityLead, "source: { ...kit.small, fontWeight: '600'"], KIT_SMALL, [F.cityLead, 'Illustrative photo of the city, not a live view'], PHOTO_WORDS_SHADE] });

// ─ MediaWorldHeader, LensTabBar, PresentationModeBar — over NOW's picture they stand on the header's own shade ─
// Its second colour lies at the lower edge of the last control, and it only fades below that.
const HEADER_SHADE: Needle[] = [
  [F.header, "colors={['rgba(20,20,22,0.88)', 'rgba(20,20,22,0.74)', 'rgba(20,20,22,0.30)', 'rgba(20,20,22,0)']}"],
  [F.header, 'const end = height / (height + FADE);'], [F.header, 'locations={[0, end, end + (1 - end) * 0.5, 1]}'], [F.header, 'style={[styles.shade, { height: height + FADE }]}'],
];
add({ id: 'header.icons', fg: color.onInk, on: 'pill10', kind: 'ui', at: [[F.header, 'solid: { backgroundColor: color.ink }'], [F.header, '<RoundIcon icon={Search} onPhoto={onPhoto}'], [F.header, '<RoundIcon icon={Compass} onPhoto={onPhoto}']] });
add({ id: 'header.asOf', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.header, '<Text style={[kit.small, styles.asOf]}'], KIT_SMALL] });
add({ id: 'tabs.label', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.tabs, 'color: isActive ? color.ink : color.onInk'], [F.header, 'solid: { backgroundColor: color.ink }']] });
add({ id: 'tabs.label.photoFloor', fg: color.onInk, on: 'headerShadePhoto', kind: 'text', at: [[F.tabs, 'color: isActive ? color.ink : color.onInk'], ...HEADER_SHADE] });
add({ id: 'tabs.label.active', fg: color.ink, on: 'selected', kind: 'text', at: [[F.tabs, 'color: isActive ? color.ink : color.onInk'], [F.tabs, 'tabActive: { backgroundColor: color.onInk }']] });
add({ id: 'tabs.label.activeNow', fg: color.ink, on: 'orange', kind: 'text', at: [[F.tabs, 'color: isActive ? color.ink : color.onInk'], [F.tabs, 'tabNow: { backgroundColor: brand.orange }']] });
add({ id: 'tabs.selectedFill', fg: color.onInk, on: 'ink', kind: 'ui', at: [GROUND, [F.tabs, 'tabActive: { backgroundColor: color.onInk }']] });
add({ id: 'tabs.selectedFill.now', fg: brand.orange, on: 'ink', kind: 'ui', at: [GROUND, [F.tabs, 'tabNow: { backgroundColor: brand.orange }']] });
add({ id: 'modes.word', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.modes, 'word: { color: color.onInk }'], [F.modes, 'kit.chip, onPhoto && kit.glass'], KIT_CHIP] });
add({ id: 'modes.word.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'text', at: [[F.modes, 'word: { color: color.onInk }'], [F.modes, 'kit.chip, onPhoto && kit.glass'], GLASS] });
add({ id: 'modes.chevron.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'ui', at: [[F.modes, '<Chevron size={17} color={color.onInk}'], GLASS] });
add({ id: 'worldBar.title', fg: color.onInk, on: 'ink', kind: 'text', at: [ROUTE_GROUND(F.routeSearch), [F.worldBack, 'title: { ...voice.card, flex: 1, color: color.onInk }']] });

// ─ LensStateView — empty and failed are Roam's page on ink ─
const ROAM_INK: Needle[] = [GROUND, [F.lensState, '<RoamMessage compact title={heading} line={body}'], ['src/components/media/RoamMessage.tsx', 'color={onInk ? brand.paper : brand.ink} accentColor={onInk ? brand.accent : brand.strong}']];
add({ id: 'lensState.heading', fg: brand.paper, on: 'ink', kind: 'text', at: ROAM_INK });
add({ id: 'lensState.heading.hangingWord', fg: brand.accent, on: 'ink', kind: 'text', at: ROAM_INK });

// ─ FreshnessBadge — words and a dot straight on the ground, on a selected map row, on the viewer's ink; on a dark pill on the orange band ─
const FRESH_TEXT: Needle = [F.freshness, 'text: { color: color.onInk, fontSize: 14'];
const FRESH_PILL: Needle = [F.freshness, "backgroundColor: 'rgba(20,20,22,0.88)' }"];
const FRESH_DOT: Needle[] = [[F.freshness, 'const dotColor = FRESHNESS_COLOR[freshness];'], [F.freshness, '{ backgroundColor: dotColor }']];
const MAP_ROW_BADGE: Needle[] = [[F.mapScreen, '{c.freshness ? <FreshnessBadge freshness={c.freshness} /> : null}'], [F.mapScreen, "rowSelected: { backgroundColor: 'rgba(250,249,246,0.12)' }"]];
add({ id: 'freshness.text.onGround', fg: color.onInk, on: 'ink', kind: 'text', at: [FRESH_TEXT, GROUND] });
add({ id: 'freshness.text.onSelectedMapRow', fg: color.onInk, on: 'rowSelected', kind: 'text', at: [FRESH_TEXT, ...MAP_ROW_BADGE] });
add({ id: 'freshness.text.onPhotoShade.photoFloor', fg: color.onInk, on: 'statesPhoto', kind: 'text', at: [FRESH_TEXT, PHOTO_STATES_SHADE, [F.changing, '<WordsShade colors={PHOTO_STATES}']] });
for (const [k, v] of Object.entries(FRESHNESS_COLOR)) {
  add({ id: `freshness.dot.${k}.onGround`, fg: v, on: 'ink', kind: 'ui', at: [...FRESH_DOT, GROUND] });
  add({ id: `freshness.dot.${k}.onSelectedMapRow`, fg: v, on: 'rowSelected', kind: 'ui', at: [...FRESH_DOT, ...MAP_ROW_BADGE] });
  add({ id: `freshness.dot.${k}.photoFloor`, fg: v, on: 'statesPhoto', kind: 'ui', at: [...FRESH_DOT, PHOTO_STATES_SHADE, [F.changing, '<WordsShade colors={PHOTO_STATES}']] });
}

// ─ CurrentPictureBadge — Places detail, tone 'dark', on the ground ─
add({ id: 'picture.label', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.picture, "const textColor = tone === 'dark' ? color.onInk : color.ink;"], [F.places, '<CurrentPictureBadge']] });
add({ id: 'picture.sub', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.picture, "const subColor = tone === 'dark' ? color.onInkMute : color.mute;"]] });
for (const [k, v] of [['strong', '#3DD6C4'], ['moderate', '#8B9DFF'], ['low', '#9C988F']] as const) {
  add({ id: `picture.bar.${k}`, fg: v, on: 'ink', kind: 'ui', at: [[F.picture, `${k}: '${v}',`], [F.picture, 'backgroundColor: i < filled ? accent']] });
}

// ─ StateMark — a crowd state in its own colour: on the ground, and over a picture on the darker shade ─
const STATE_WORD: Needle = [F.stateMark, '<Text style={[styles.stateText, { color: accent }]}>{zoneStateLabel(state)}</Text>'];
const CHANGING_SHADE: Needle[] = [[F.changing, '<WordsShade colors={PHOTO_STATES}'], PHOTO_STATES_SHADE, [F.changing, "heroFallback: { backgroundColor: '#22221E' }"]];
for (const [k, v] of Object.entries(ZONE_COLOR)) {
  add({ id: `state.${k}.onGround`, fg: v, on: 'ink', kind: 'text', at: [STATE_WORD, GROUND] });
  add({ id: `changing.state.${k}.fallback`, fg: v, on: 'statesFallback', kind: 'text', at: [STATE_WORD, ...CHANGING_SHADE] });
  add({ id: `changing.state.${k}.photoFloor`, fg: v, on: 'statesPhoto', kind: 'text', at: [STATE_WORD, ...CHANGING_SHADE] });
  add({ id: `places.state.${k}.photoFloor`, fg: v, on: 'statesPhoto', kind: 'text', at: [STATE_WORD, [F.places, '<WordsShade colors={PHOTO_STATES}'], PHOTO_STATES_SHADE] });
}

// ─ ChangingNowCard — every word on the darker shade over the picture ─
for (const [id, fg, needle] of [
  ['title', color.onInk, 'title: { color: color.onInk }'],
  ['subtitle', color.onInkMute, 'subtitle: { color: color.onInkMute, fontSize: 15'],
  ['taken', color.onInkMute, 'taken: { color: color.onInkMute, fontSize: 13'],
  ['uncertainty', color.warn, 'uncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn'],
] as const) {
  add({ id: `changing.${id}.fallback`, fg, on: 'statesFallback', kind: 'text', at: [...CHANGING_SHADE, [F.changing, needle]] });
  add({ id: `changing.${id}.photoFloor`, fg, on: 'statesPhoto', kind: 'text', at: [...CHANGING_SHADE, [F.changing, needle]] });
}
const WHY: Needle = [F.changing, /whyBtn: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)'/];
add({ id: 'changing.whyThis.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'text', at: [WHY, [F.changing, 'whyText: { color: color.onInk, fontSize: 14']] });
add({ id: 'changing.whyThisIcon.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'ui', at: [WHY, [F.changing, '<HelpCircle size={17} color={color.onInk}']] });

// ─ CityVisualPulse — on the ground ─
add({ id: 'pulse.count', fg: color.onInk, on: 'ink', kind: 'text', at: [GROUND, [F.pulse, 'count: { ...displayText(42), minWidth: 56, color: color.onInk']] });
add({ id: 'pulse.zoneName', fg: color.onInk, on: 'ink', kind: 'text', at: [GROUND, [F.pulse, 'zoneName: { color: color.onInk, fontSize: 20']] });
add({ id: 'pulse.coverage', fg: color.faint, on: 'ink', kind: 'text', at: [GROUND, [F.pulse, 'coverageLabel: { color: color.faint, fontSize: 15']] });
add({ id: 'pulse.uncertainty', fg: color.warn, on: 'ink', kind: 'text', at: [GROUND, [F.pulse, 'uncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn']] });
for (const [k, v] of Object.entries(ZONE_COLOR)) {
  add({ id: `pulse.bar.${k}`, fg: v, on: 'pill10', kind: 'ui', at: [[F.pulse, /barTrack: \{[^}]*backgroundColor: 'rgba\(250,249,246,0\.10\)'/], [F.pulse, 'backgroundColor: accent }]}']] });
}
add({ id: 'pulse.bar.neutral', fg: 'rgba(250,249,246,0.45)', on: 'pill10', kind: 'decor', at: [[F.pulse, "const NEUTRAL_ACCENT = 'rgba(250,249,246,0.45)';"]] });

// ─ ContributorTrustChips — on the ink of the perspective viewer ─
for (const [id, fg, needle] of [
  ['percent', color.onInk, 'figure: { ...displayText(27), color: color.onInk'],
  ['label', color.onInkMute, 'label: { color: color.onInkMute, fontSize: 13'],
  ['caption', color.onInkMute, 'caption: { color: color.onInkMute, fontSize: 14'],
  ['description', color.onInkMute, 'desc: { color: color.onInkMute, fontSize: 15'],
  ['descriptionName', color.onInk, "descName: { color: color.onInk, fontWeight: '700' }"],
] as const) {
  add({ id: `trust.${id}.fallback`, fg, on: 'viewerOverlayFallback', kind: 'text', at: [[F.trust, needle], [F.viewer, '<ContributorTrustChips'], VIEWER_OVERLAY, VIEWER_FALLBACK] });
  add({ id: `trust.${id}.photoFloor`, fg, on: 'viewerOverlayPhoto', kind: 'text', at: [[F.trust, needle], [F.viewer, '<ContributorTrustChips'], VIEWER_OVERLAY] });
}
add({ id: 'trust.chevron.photoFloor', fg: color.onInkMute, on: 'viewerOverlayPhoto', kind: 'ui', at: [[F.trust, '<Chevron size={18} color={color.onInkMute}'], VIEWER_OVERLAY] });

// ─ ExperienceMosaic — words on the darker shade over its pictures ─
const EXP_SHADE: Needle[] = [[F.expMosaic, '<WordsShade colors={PHOTO_STATES}'], PHOTO_STATES_SHADE, [F.expMosaic, "heroFallback: { backgroundColor: '#22221E' }"]];
for (const [id, fg, needle] of [['title', color.onInk, "title: { color: color.onInk, fontWeight: '900' }"], ['coverage', color.onInkMute, 'coverage: { color: color.onInkMute, fontSize: 15'], ['stateWithoutColour', color.onInk, '?? color.onInk;']] as const) {
  add({ id: `expMosaic.${id}.fallback`, fg, on: 'statesFallback', kind: 'text', at: [...EXP_SHADE, [F.expMosaic, needle]] });
  add({ id: `expMosaic.${id}.photoFloor`, fg, on: 'statesPhoto', kind: 'text', at: [...EXP_SHADE, [F.expMosaic, needle]] });
}
for (const [k, v] of Object.entries(ZONE_COLOR)) add({ id: `expMosaic.state.${k}.photoFloor`, fg: v, on: 'statesPhoto', kind: 'text', at: [...EXP_SHADE, [F.expMosaic, '{ color: stateColor(exp.currentState) }']] });

// ─ ForYouNowStrip — ink on white tiles ─
const FOR_YOU_TILE: Needle = [F.forYou, 'borderRadius: corner.tile, backgroundColor: color.onInk }'];
add({ id: 'forYou.figure', fg: brand.ink, on: 'selected', kind: 'text', at: [FOR_YOU_TILE, [F.forYou, 'figure: { ...displayText(76), color: brand.ink']] });
add({ id: 'forYou.category', fg: brand.ink, on: 'selected', kind: 'text', at: [FOR_YOU_TILE, [F.forYou, 'category: { color: brand.ink, fontSize: 19']] });
add({ id: 'forYou.count', fg: brand.secondary, on: 'selected', kind: 'text', at: [FOR_YOU_TILE, [F.forYou, 'count: { color: brand.secondary, fontSize: 15']] });

// ─ HiddenGemCard — the arch: words on the darker shade over its picture, or on its opaque body without one ─
const GEM_BODY: Needle = [F.gemCard, "backgroundColor: '#15201C'"];
const GEM_SHADE: Needle[] = [[F.gemCard, '<WordsShade colors={GEM_SHADE}'], ['src/components/media/WordsShade.tsx', "GEM_SHADE = ['rgba(20,20,22,0.88)', 'rgba(20,20,22,0.96)'] as const"]];
const GEM_TEXT: ReadonlyArray<readonly [id: string, fg: string, needle: Needle]> = [
  ['title', color.onInk, [F.gemCard, 'title: { flexShrink: 1, color: color.onInk, fontSize: 19']],
  ['area', color.onInkMute, [F.gemCard, 'area: { color: color.onInkMute, fontSize: 14']],
  ['stateLabel', GEM_ACCENT, [F.gemCard, 'state: { color: GEM_ACCENT, fontSize: 15']],
  ['stateLabelMuted', color.onInkMute, [F.gemCard, 'stateMuted: { color: color.onInkMute }']],
  ['observation', color.onInk, [F.gemCard, 'observation: { color: color.onInk, fontSize: 15']],
  ['confidence', color.onInkMute, [F.gemCard, 'confidence: { color: color.onInkMute, fontSize: 14']],
  ['note', color.onInkMute, [F.gemCard, 'note: { color: color.onInkMute, fontSize: 14']],
];
for (const [id, fg, needle] of GEM_TEXT) {
  add({ id: `gemCard.${id}.body`, fg, on: 'gemTile', kind: 'text', at: [needle, GEM_BODY] });
  add({ id: `gemCard.${id}.photoFloor`, fg, on: 'gemPhoto', kind: 'text', at: [needle, ...GEM_SHADE] });
}
add({ id: 'gemCard.marker.body', fg: GEM_ACCENT, on: 'gemTile', kind: 'ui', at: [[F.gemCard, 'backgroundColor: GEM_ACCENT },'], GEM_BODY] });
add({ id: 'gemCard.marker.photoFloor', fg: GEM_ACCENT, on: 'gemPhoto', kind: 'ui', at: [[F.gemCard, 'backgroundColor: GEM_ACCENT },'], ...GEM_SHADE] });
// The §46.1 contour: its state is ALSO the card's text label, so it is measured, not asserted.
const GEM_STATES: HiddenGemState[] = [
  'recently_confirmed', 'still_hidden', 'quiet_now', 'getting_discovered', 'seasonal',
  'hard_to_find', 'access_changed', 'temporarily_unavailable', 'overcrowding_risk', 'no_longer_hidden',
];
const contourKinds = new Map<string, string>();
for (const st of GEM_STATES) {
  const c = gemContourTreatment(st);
  contourKinds.set(c.kind, c.borderColor);
}
for (const [kind, border] of contourKinds) {
  add({ id: `gemCard.contour.${kind}`, fg: border, on: 'ink', kind: 'decor', at: [[F.gemCard, 'borderColor: contour.borderColor,']] });
}
add({ id: 'gems.headline', fg: color.onInk, on: 'ink', kind: 'text', at: [GROUND, [F.gems, '<PageHead title="Hidden gems"'], KIT_HEAD] });
add({ id: 'gems.partialAndCachedLabel', fg: color.warn, on: 'ink', kind: 'text', at: [[F.gems, 'partial: { color: color.warn, fontSize: 15'], [F.gems, '{cachedLabel ? <Text style={styles.partial} testID="gem-lens-cached">{cachedLabel}</Text> : null}']] });
add({ id: 'gems.heading', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.gems, '<PartHead title={section.label} />'], KIT_PART] });

// ─ IntelligenceStrip — on the ground in Places; on the ink of the viewer, over its picture ─
const INTEL_CLASS: Needle[] = [[F.intel, 'const accent = OBSERVATION_COLOR[observationClass];'], [F.intel, '<Text style={[styles.classText, { color: accent }]}>']];
for (const [k, v] of Object.entries(OBSERVATION_COLOR)) {
  // The class chip's dot and border share this colour on the same ground. `generated` alone needs 0.91.
  add({ id: `intel.class.${k}.onGround`, fg: v, on: 'ink', kind: 'text', at: [...INTEL_CLASS, [F.places, '<IntelligenceStrip']] });
  add({ id: `intel.class.${k}.viewerFallback`, fg: v, on: 'viewerOverlayFallback', kind: 'text', at: [...INTEL_CLASS, VIEWER_OVERLAY, VIEWER_FALLBACK] });
  add({ id: `intel.class.${k}.viewerPhotoFloor`, fg: v, on: 'viewerOverlayPhoto', kind: 'text', at: [...INTEL_CLASS, VIEWER_OVERLAY] });
}
add({ id: 'intel.perspective.onGround', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.intel, 'perspective: { color: color.onInkMute, fontSize: 14']] });

// ─ MediaTimeRail — on the ground; band hues come from the §17 render classes ─
add({ id: 'time.label', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.timeRail, 'label: { ...voice.card, color: color.onInkMute }']] });
add({ id: 'time.labelNow', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.timeRail, 'labelNow: { ...voice.section, color: color.onInk }']] });
for (const [rc, cls] of Object.entries(RENDER_CLASS_OBSERVATION)) {
  // Stop label, segment note, confidence chip, node border, node dot and the line between two stops all paint this hue on the ground.
  add({ id: `time.band.${rc}`, fg: OBSERVATION_COLOR[cls], on: 'ink', kind: 'text', at: [[F.timeRail, '<Text style={[styles.label, isNow && styles.labelNow, !isNow && { color: accent }]}>'], [F.timeRail, "justifyContent: 'center', backgroundColor: color.ink }"]] });
}
add({ id: 'time.neutral', fg: color.faint, on: 'ink', kind: 'text', at: [[F.timeRail, 'neutral: { color: color.faint, fontSize: 16']] });
add({ id: 'time.pattern', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.timeRail, 'patternLine: { color: color.onInk, fontSize: 16']] });
add({ id: 'time.forecastLabel', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.timeRail, 'forecastLabel: { color: color.onInk, fontSize: 16']] });
add({ id: 'time.forecastNote', fg: color.faint, on: 'ink', kind: 'text', at: [[F.timeRail, 'forecastNote: { color: color.faint, fontSize: 14']] });
add({ id: 'time.staleNote', fg: color.warn, on: 'ink', kind: 'text', at: [[F.timeRail, 'staleNote: { color: color.warn, fontSize: 15']] });

// ─ MediaTimelineScreen — the §17 Time lens and /media-timeline ─
add({ id: 'timeline.headline', fg: color.onInk, on: 'ink', kind: 'text', at: [ROUTE_GROUND(F.routeTimeline), [F.timeline, '<PageHead title={label ? '], KIT_HEAD] });
add({ id: 'timeline.heading', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.timeline, '<PartHead title="Earlier perspectives" />'], KIT_PART] });

// ─ MyWorldMemorySection — on the ground ─
add({ id: 'memory.title', fg: color.onInk, on: 'ink', kind: 'text', at: [GROUND, [F.memory, 'title: { ...kit.partTitle'], KIT_PART] });
add({ id: 'memory.private', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.memory, 'privatePillText: { color: color.onInk, fontSize: 15']] });
add({ id: 'memory.privateLock', fg: color.onInk, on: 'ink', kind: 'ui', at: [[F.memory, '<Lock size={15} color={color.onInk}']] });
add({ id: 'memory.subtitle', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.memory, 'subtitle: { ...kit.line'], KIT_LINE] });
add({ id: 'memory.groupLabel', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.memory, 'groupLabel: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'memory.groupDesc', fg: color.faint, on: 'ink', kind: 'text', at: [[F.memory, 'groupDesc: { color: color.faint, fontSize: 14']] });
add({ id: 'memory.entry', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.memory, 'entryText: { ...voice.card, color: color.onInk }']] });
add({ id: 'memory.gemName', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.memory, 'gemName: { color: color.onInkMute }']] });
add({ id: 'memory.footer', fg: color.faint, on: 'ink', kind: 'text', at: [[F.memory, 'footer: { color: color.faint, fontSize: 14']] });

// ─ FailedUploadsSection — on the ground of My World ─
add({ id: 'failedUploads.row', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.failedUploads, 'rowText: { color: color.onInk, fontSize: 17']] });
add({ id: 'failedUploads.body', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.failedUploads, 'body: { ...kit.line }'], KIT_LINE] });
add({ id: 'failedUploads.notice', fg: color.warn, on: 'ink', kind: 'text', at: [[F.failedUploads, 'notice: { color: color.warn, fontSize: 15']] });

// ─ PerspectiveMosaic — its chips are the kit's ─
add({ id: 'mosaic.chip', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.mosaic, '<WorldChip key={g.key} title={g.label}'], KIT_CHIP] });
add({ id: 'mosaic.empty', fg: color.faint, on: 'ink', kind: 'text', at: [[F.mosaic, 'empty: { ...kit.inset, color: color.faint, fontSize: 16']] });

// ─ PerspectiveTile — words on the shade over the tile photo ─
const TILE_SHADE: Needle[] = [[F.tile, '<WordsShade colors={PHOTO_WORDS}'], PHOTO_WORDS_SHADE, [F.tile, "fallback: { backgroundColor: '#22221E' }"]];
for (const [id, fg, needle] of [['perspective', color.onInk, 'perspective: { color: color.onInk, fontSize: 16'], ['age', color.onInkMute, 'age: { color: color.onInkMute, fontSize: 13']] as const) {
  add({ id: `tile.${id}.fallback`, fg, on: 'wordsFallback', kind: 'text', at: [...TILE_SHADE, [F.tile, needle]] });
  add({ id: `tile.${id}.photoFloor`, fg, on: 'wordsPhoto', kind: 'text', at: [...TILE_SHADE, [F.tile, needle]] });
}
add({ id: 'tile.playIcon.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'ui', at: [[F.tile, "backgroundColor: 'rgba(20,20,22,0.62)'"], [F.tile, '<Play size={14} color={color.onInk}']] });

// ─ NOW, Experiences, People, My World, Places — on the ground ─
add({ id: 'world.heading', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.world, "<PartHead title={leads ? 'Also changing now' : 'Changing now'} />"], KIT_PART] });
add({ id: 'world.asOf', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.world, 'line={asOfLabel ?? undefined}'], KIT_LINE] });

add({ id: 'experiences.cachedLabel', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.experiences, '{cachedLabel ? <Text style={kit.line}>{cachedLabel}</Text> : null}'], KIT_LINE] });
add({ id: 'experiences.chainHeading', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.experiences, '<PartHead title="Experience routes" />'], KIT_PART] });
add({ id: 'experiences.chainTitle', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.experiences, 'chainTitle: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'experiences.chainStep', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.experiences, 'chainStep: { ...voice.section, color: color.onInk']] });
add({ id: 'experiences.chainArrow', fg: color.faint, on: 'ink', kind: 'ui', at: [[F.experiences, '<ArrowRight size={20} color={color.faint}']] });

add({ id: 'people.cachedLabel', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.people, '{cachedLabel ? <Text style={kit.line}>{cachedLabel}'], KIT_LINE] });
add({ id: 'people.name', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.people, 'name: { ...voice.section, color: color.onInk']] });
add({ id: 'people.meta', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.people, 'meta: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'people.initial', fg: color.onInk, on: 'avatarFallback', kind: 'text', at: [[F.people, 'initial: { ...voice.section, color: color.onInk }'], [F.people, "avatarFallback: { backgroundColor: '#2C2C27'"]] });
add({ id: 'people.verifiedIcon', fg: color.onInk, on: 'ink', kind: 'ui', at: [[F.people, '<BadgeCheck size={20} color={color.onInk}']] });

const MY_SEARCH: Needle = [F.myWorld, "borderRadius: 28, backgroundColor: 'rgba(250,249,246,0.10)' }"];
add({ id: 'myWorld.chip', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.myWorld, '<WorldChip key={b.key} title={b.label}'], KIT_CHIP] });
add({ id: 'myWorld.search', fg: color.onInk, on: 'pill10', kind: 'text', at: [MY_SEARCH, [F.myWorld, 'searchText: { color: color.onInk, fontSize: 17']] });
add({ id: 'myWorld.searchIcon', fg: color.onInk, on: 'pill10', kind: 'ui', at: [MY_SEARCH, [F.myWorld, '<Search size={20} color={color.onInk}']] });
add({ id: 'myWorld.searchTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.myWorld, 'searchTitle: { ...voice.section, color: color.onInk']] });
add({ id: 'myWorld.libraryLine', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.myWorld, '<PartHead title="Your library" line='], KIT_LINE] });
add({ id: 'myWorld.placeholderTitle', fg: color.faint, on: 'ink', kind: 'text', at: [[F.myWorld, 'placeholderTitle: { ...voice.card, color: color.faint }']] });
add({ id: 'myWorld.placeholderBody', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.myWorld, '<Text style={kit.line}>'], KIT_LINE] });

const PLACES_SHADE: Needle[] = [[F.places, '<WordsShade colors={PHOTO_STATES}'], PHOTO_STATES_SHADE];
add({ id: 'places.largeName.photoFloor', fg: color.onInk, on: 'statesPhoto', kind: 'text', at: [...PLACES_SHADE, [F.places, "largeName: { fontWeight: '900', letterSpacing: -1.6, color: color.onInk }"]] });
add({ id: 'places.placeState.photoFloor', fg: color.onInkMute, on: 'statesPhoto', kind: 'text', at: [...PLACES_SHADE, [F.places, 'placeState: { color: color.onInkMute, fontSize: 15']] });
add({ id: 'places.taken.photoFloor', fg: color.onInkMute, on: 'statesPhoto', kind: 'text', at: [...PLACES_SHADE, [F.places, '{facts.taken ? <Text style={kit.small}>{facts.taken}</Text> : null}'], KIT_SMALL] });
add({ id: 'places.zoneUncertainty.photoFloor', fg: color.warn, on: 'statesPhoto', kind: 'text', at: [...PLACES_SHADE, [F.places, 'zoneUncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn']] });
add({ id: 'places.placeName', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.places, 'placeName: { ...voice.card, color: color.onInk }']] });
add({ id: 'places.placeState', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.places, 'placeState: { color: color.onInkMute, fontSize: 15']] });
add({ id: 'places.zoneUncertainty', fg: color.warn, on: 'ink', kind: 'text', at: [[F.places, 'zoneUncertainty: { ...typography.label, fontSize: 14, lineHeight: 19, color: color.warn']] });
add({ id: 'places.initial', fg: color.faint, on: 'photoFallback', kind: 'text', at: [[F.places, 'initial: { ...displayText(44), color: color.faint }'], [F.places, "backgroundColor: '#22221E' }"]] });
add({ id: 'places.detailTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.places, 'detailTitle: { ...voice.section, flex: 1, color: color.onInk }']] });
add({ id: 'places.stateLabel', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.places, 'stateLabel: { ...voice.section, color: color.onInk }']] });
add({ id: 'places.areaLabelAndCaveats', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.places, 'areaLabel: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'places.figure', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.places, 'figure: { ...displayText(64), color: color.onInk']] });
add({ id: 'places.figureWords', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.places, 'figureWords: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'places.coverage', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.places, 'coverage: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'places.playIcon.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'ui', at: [[F.places, '<Play size={20} color={color.onInk}'], [F.places, "backgroundColor: 'rgba(20,20,22,0.62)' }"]] });
add({ id: 'places.askCompass', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.places, 'askText: { color: color.onInk, ...voice.button }']] });

// ─ Media Map — the list screen (on the ground) and the canvas (over the in-tree dark map) ─
add({ id: 'mapScreen.headline', fg: color.onInk, on: 'ink', kind: 'text', at: [ROUTE_GROUND(F.routeMap), [F.mapScreen, '<PageHead title={title ==='], KIT_HEAD] });
add({ id: 'mapScreen.note', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.mapScreen, 'note: { ...kit.inset, ...kit.line }'], KIT_LINE] });
add({ id: 'mapScreen.cached', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.mapScreen, 'cached: { color: color.onInkMute, fontSize: 16']] });
add({ id: 'mapScreen.selectedTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.mapScreen, 'selected: { ...kit.inset, backgroundColor: color.ink'], [F.mapScreen, 'selectedTitle: { ...voice.section, color: color.onInk }']] });
add({ id: 'mapScreen.selectedMeta', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.mapScreen, '<Text style={kit.line}>{count(selected.perspectiveCount)} here</Text>'], KIT_LINE] });
add({ id: 'mapScreen.openButton', fg: color.ink, on: 'selected', kind: 'text', at: [[F.mapScreen, '<WorldAction title="See these perspectives"'], [F.kit, 'actionText: { ...voice.button, color: color.ink }']] });
add({ id: 'mapScreen.subhead', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.mapScreen, 'subhead: { ...kit.partTitle'], KIT_PART] });
const MAP_ROW_SELECTED: Needle = [F.mapScreen, "rowSelected: { backgroundColor: 'rgba(250,249,246,0.12)' }"];
for (const [id, fg, needle] of [['rowLabel', color.onInk, 'rowLabel: { ...voice.card, color: color.onInk }'], ['rowFigure', color.onInk, 'figure: { ...displayText(34), color: color.onInk'], ['rowUnit', color.onInkMute, 'unit: { color: color.onInkMute, fontSize: 13']] as const) {
  add({ id: `mapScreen.${id}`, fg, on: 'ink', kind: 'text', at: [[F.mapScreen, needle]] });
  add({ id: `mapScreen.${id}.selected`, fg, on: 'rowSelected', kind: 'text', at: [[F.mapScreen, needle], MAP_ROW_SELECTED] });
}
const MAP_MARK: Needle = [F.mapScreen, "justifyContent: 'center', backgroundColor: '#22221E' }"];
add({ id: 'mapScreen.rowPin', fg: color.onInkMute, on: 'photoFallback', kind: 'ui', at: [MAP_MARK, [F.mapScreen, '<MapPin size={26} color={color.onInkMute}']] });
add({ id: 'mapScreen.gemDot', fg: '#10B981', on: 'photoFallback', kind: 'ui', at: [MAP_MARK, [F.mapScreen, "backgroundColor: '#10B981' }"]] });
const BUBBLE: Needle[] = [[F.mapCanvas, /bubble: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.92\)',/], [F.mapCanvas, "bubbleText: { color: color.onInk, fontSize: 17, fontWeight: '900'"]];
add({ id: 'mapCanvas.bubbleCount.fallback', fg: color.onInk, on: 'mapBubbleFallback', kind: 'text', at: [...BUBBLE, [F.mapCanvas, "backgroundColor: '#1A1A17' }"]] });
add({ id: 'mapCanvas.bubbleCount.mapFloor', fg: color.onInk, on: 'mapBubble', kind: 'text', at: BUBBLE });
add({ id: 'mapCanvas.bubbleCount.selected', fg: color.ink, on: 'selected', kind: 'text', at: [[F.mapCanvas, 'bubbleSelected: { backgroundColor: color.onInk },'], [F.mapCanvas, 'bubbleTextSelected: { color: color.ink },'], [F.mapCanvas, '<Text style={[styles.bubbleText, selected && tailStyles.bubbleTextSelected]}']] }); // FIXED by lane I (census-media §29.8): the selected count is `ink` on the `onInk` fill (was onInk on onInk, 1.00:1).
// The outline is not the bubble's only cue: its count text passes over the map (above).
add({ id: 'mapCanvas.bubbleOutline.mapFloor', fg: color.onInk, on: 'map', kind: 'decor', at: [[F.mapCanvas, 'borderColor: color.onInk,']] });
add({ id: 'mapCanvas.gemMarkerRing.mapFloor', fg: GEM_ACCENT, on: 'map', kind: 'ui', at: [[F.mapCanvas, 'borderColor: GEM_ACCENT,']] });
add({ id: 'mapCanvas.gemMarkerCore.mapFloor', fg: GEM_ACCENT, on: 'mapGemMarker', kind: 'ui', at: [[F.mapCanvas, "backgroundColor: 'rgba(16,185,129,0.12)',"], [F.mapCanvas, 'backgroundColor: GEM_ACCENT,']] });
// At 0.7 opacity it fell to 2.65 over a major-road casing (mapBase.roadCasing); drawn opaque, its floor is the casing's 3.87.
add({ id: 'mapCanvas.gemZoneContour.mapFloor', fg: GEM_ACCENT, on: 'map', kind: 'ui', at: [[F.mapCanvas, "paint={{ 'line-color': GEM_ACCENT, 'line-width': 1.5, 'line-opacity': 1,"]] }); // FIXED by lane K (census-media §31): 'line-opacity' 0.7 -> 1

// ─ Search (the Search lens entry, /media-search and My World search) ─
const SEARCH_FIELD: Needle = [F.search, "borderRadius: 32, backgroundColor: 'rgba(250,249,246,0.10)' }"];
add({ id: 'search.input', fg: color.onInk, on: 'pill10', kind: 'text', at: [ROUTE_GROUND(F.routeSearch), SEARCH_FIELD, [F.search, 'input: { flex: 1, minWidth: 0, color: color.onInk, fontSize: 21']] });
add({ id: 'search.cityInput', fg: color.onInk, on: 'pill10', kind: 'text', at: [SEARCH_FIELD, [F.search, 'cityInput: { flex: 1, minWidth: 0, color: color.onInk, fontSize: 17']] });
add({ id: 'search.placeholder', fg: color.faint, on: 'pill10', kind: 'text', at: [SEARCH_FIELD, [F.search, /'Places, moments, nights'\}\s+placeholderTextColor=\{color\.faint\}/], [F.search, /placeholder="In a city \(optional\)"\s+placeholderTextColor=\{color\.faint\}/]] });
add({ id: 'search.clear', fg: color.onInk, on: 'pill10', kind: 'text', at: [SEARCH_FIELD, [F.search, 'clear: { color: color.onInk, fontSize: 15']] });
add({ id: 'search.fieldIcon', fg: color.onInk, on: 'pill10', kind: 'ui', at: [SEARCH_FIELD, [F.search, '<Search size={24} color={color.onInk}']] });
add({ id: 'search.cityIcon', fg: color.onInkMute, on: 'pill10', kind: 'ui', at: [SEARCH_FIELD, [F.search, '<MapPin size={18} color={color.onInkMute}']] });
add({ id: 'search.within', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.search, 'withinText: { color: color.onInk, fontSize: 15']] });
add({ id: 'search.chip', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.search, '<WorldChip title={label} selected={active}'], KIT_CHIP] });
add({ id: 'search.example', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.search, 'exampleText: { ...displayText(44), color: color.onInk']] });
add({ id: 'search.exampleArrow', fg: color.onInkMute, on: 'ink', kind: 'ui', at: [[F.search, '<ArrowUpRight size={28} color={color.onInkMute}']] });
add({ id: 'search.answer', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.search, 'answer: { ...kit.inset, ...voice.section, color: color.onInk }']] });
add({ id: 'search.heading', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.search, '<PartHead title={title} style={styles.heading} />'], KIT_PART] });
add({ id: 'search.rowTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.search, 'rowTitle: { ...voice.card, color: color.onInk }']] });
add({ id: 'search.rowMeta', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.search, 'rowMeta: { color: color.onInkMute, fontSize: 15']] });
add({ id: 'search.rowIcons', fg: color.onInk, on: 'ink', kind: 'ui', at: [[F.search, 'icon={<MapPin size={24} color={color.onInk}']] });
add({ id: 'search.gemMark', fg: '#10B981', on: 'ink', kind: 'ui', at: [[F.search, "backgroundColor: '#10B981' }"]] });
add({ id: 'search.undetermined', fg: color.warn, on: 'ink', kind: 'text', at: [[F.search, 'undetermined: { ...kit.inset, color: color.warn, fontSize: 15']] });
add({ id: 'search.unsupported', fg: color.faint, on: 'ink', kind: 'text', at: [[F.search, 'unsupported: { ...kit.inset, color: color.faint, fontSize: 15']] });

// ─ Contribution — the sheet and /media-contribute ─
const PICTURE_SLOT: Needle = [F.contribution, /mediaSlot: \{[^}]*backgroundColor: 'rgba\(250,249,246,0\.08\)'/];
add({ id: 'contribution.slot.headline', fg: color.onInk, on: 'chip08', kind: 'text', at: [PICTURE_SLOT, [F.contribution, '<TiltHeading lead="Your" accent="view"']] });
add({ id: 'contribution.slot.hangingWord', fg: brand.accent, on: 'chip08', kind: 'text', at: [PICTURE_SLOT, TILT] });
add({ id: 'contribution.slot.add', fg: color.ink, on: 'selected', kind: 'text', at: [[F.contribution, 'addText: { ...voice.button, color: color.ink'], [F.contribution, "backgroundColor: color.onInk, maxWidth: '100%' }"]] });
add({ id: 'contribution.slot.clip', fg: color.onInk, on: 'chip08', kind: 'text', at: [PICTURE_SLOT, [F.contribution, 'clipText: { ...voice.card, color: color.onInk }']] });
add({ id: 'contribution.change.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'text', at: [[F.contribution, "backgroundColor: 'rgba(20,20,22,0.62)' }"], [F.contribution, 'changeText: { ...voice.button, color: color.onInk }']] });
add({ id: 'contribution.title', fg: color.onInk, on: 'ink', kind: 'text', at: [ROUTE_GROUND(F.routeContribute), [F.contribution, 'title: { color: color.onInk }']] });
add({ id: 'contribution.sub', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.contribution, '<Text style={kit.line}>A current photo or clip'], KIT_LINE] });
add({ id: 'contribution.label', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.contribution, '<PartHead title="Who can see it?" />'], KIT_PART] });
add({ id: 'contribution.chip', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.contribution, '<WorldChip'], KIT_CHIP] });
const AUDIENCE: Needle = [F.contribution, /function Audience\([^)]*\) \{\s*const ink = active \? color\.ink : color\.onInk;/], PRECISION: Needle = [F.contribution, /function Precision\([^)]*\) \{\s*const ink = active \? color\.ink : color\.onInk;/];
add({ id: 'contribution.audience', fg: color.onInk, on: 'chip08', kind: 'text', at: [AUDIENCE, [F.contribution, /audience: \{[^}]*backgroundColor: 'rgba\(250,249,246,0\.08\)'/]] });
add({ id: 'contribution.precision', fg: color.onInk, on: 'ink', kind: 'text', at: [PRECISION, [F.contribution, 'precision: { minHeight: 58']] });
add({ id: 'contribution.choice.selected', fg: color.ink, on: 'selected', kind: 'text', at: [AUDIENCE, PRECISION, [F.contribution, 'chosen: { backgroundColor: color.onInk }']] });
add({ id: 'contribution.noteText', fg: color.onInk, on: 'chip06', kind: 'text', at: [[F.contribution, /note: \{[^}]*color: color\.onInk,[^}]*backgroundColor: 'rgba\(250,249,246,0\.06\)'/]] });
add({ id: 'contribution.notePlaceholder', fg: color.faint, on: 'chip06', kind: 'text', at: [[F.contribution, 'placeholderTextColor={color.faint}']] });
add({ id: 'contribution.blocker', fg: color.onInkMute, on: 'ink', kind: 'text', at: [[F.contribution, 'blocker: { color: color.onInkMute, fontSize: 15']] });
add({ id: 'contribution.failed', fg: color.warn, on: 'ink', kind: 'text', at: [[F.contribution, 'failed: { color: color.warn, fontSize: 16']] });
add({ id: 'contribution.submit', fg: color.ink, on: 'orange', kind: 'text', at: [[F.contribution, 'backgroundColor: brand.orange }'], [F.contribution, 'submitText: { ...voice.button, fontSize: 18, lineHeight: 23, color: color.ink }']] });
add({ id: 'contribution.submitSpinner', fg: color.ink, on: 'orange', kind: 'ui', at: [[F.contribution, '<ActivityIndicator color={color.ink} />']] });
add({ id: 'contribution.submitDisabled', fg: color.onInkMute, on: 'pill10', kind: 'text', at: [[F.contribution, "submitDisabled: { backgroundColor: 'rgba(250,249,246,0.10)' }"], [F.contribution, 'submitTextOff: { color: color.onInkMute }']] });
add({ id: 'contributionScreen.doneTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.contributionScreen, 'letterSpacing: -1.2, color: color.onInk }']] });
add({ id: 'contributionScreen.doneTitle.photoFloor', fg: color.onInk, on: 'doneShadePhoto', kind: 'text', at: [[F.contributionScreen, "doneShade: { backgroundColor: 'rgba(20,20,22,0.74)' }"], [F.contributionScreen, 'letterSpacing: -1.2, color: color.onInk }']] });
add({ id: 'contributionScreen.doneButton', fg: color.ink, on: 'selected', kind: 'text', at: [[F.contributionScreen, '<WorldAction title={`Back to'], [F.kit, 'actionText: { ...voice.button, color: color.ink }']] });

// ─ MediaPerspectiveViewerScreen — glass over the photo at the top, the words on ink that the photo runs into ─
add({ id: 'viewer.emptyHeading', fg: brand.paper, on: 'ink', kind: 'text', at: [[F.viewer, 'screen: { flex: 1, backgroundColor: color.ink }'], [F.viewer, '<LensStateView status="empty" title="Nothing to show here"']] });
add({ id: 'viewer.topTitle', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.viewer, 'topTitle: { ...voice.card, flex: 1, color: color.onInk }'], [F.viewer, '<TopBar entityLabel={null}']] });
add({ id: 'viewer.topBarIcons.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'ui', at: [[F.viewer, '<RoundIcon icon={ChevronLeft} onPhoto'], [F.viewer, '<RoundIcon icon={MoreHorizontal} onPhoto'], GLASS] });
add({ id: 'viewer.relatedChip.photoFloor', fg: color.onInk, on: 'glassPhoto', kind: 'text', at: [[F.viewer, /<WorldChip\s+key=\{r\.key\}[\s\S]{0,200}?onPhoto/], GLASS] });
const OVERLAY_TEXT: ReadonlyArray<readonly [id: string, fg: string, needle: Needle]> = [
  ['name', color.onInk, [F.viewer, 'name: { color: color.onInk }']],
  ['headline', color.onInk, [F.viewer, 'headline: { flex: 1, color: color.onInk, fontSize: 16']],
  ['position', color.faint, [F.viewer, 'position: { color: color.faint, fontSize: 15']],
  ['contributorName', color.onInk, [F.viewer, 'contributorName: { color: color.onInk, fontSize: 17']],
  ['trustLabel', color.onInkMute, [F.viewer, 'trustLabel: { color: color.onInkMute, fontSize: 14']],
  ['note', color.onInk, [F.viewer, 'note: { color: color.onInk, fontSize: 19']],
  ['notice', color.onInk, [F.viewer, 'notice: { color: color.onInk, fontSize: 15']],
  ['freshnessText', color.onInk, FRESH_TEXT],
];
for (const [id, fg, needle] of OVERLAY_TEXT) {
  add({ id: `viewer.${id}.fallback`, fg, on: 'viewerOverlayFallback', kind: 'text', at: [needle, VIEWER_OVERLAY, VIEWER_FALLBACK] });
  add({ id: `viewer.${id}.photoFloor`, fg, on: 'viewerOverlayPhoto', kind: 'text', at: [needle, VIEWER_OVERLAY] });
}
for (const [k, v] of Object.entries(FRESHNESS_COLOR)) {
  add({ id: `viewer.freshnessDot.${k}.photoFloor`, fg: v, on: 'viewerOverlayPhoto', kind: 'ui', at: [...FRESH_DOT, VIEWER_OVERLAY] });
}
const VIEWER_PILL: Needle[] = [[F.viewer, 'pillText: { ...voice.button, color: color.onInk }'], [F.viewer, "backgroundColor: 'rgba(250,249,246,0.14)'"]];
add({ id: 'viewer.pill.fallback', fg: color.onInk, on: 'viewerPillFallback', kind: 'text', at: [...VIEWER_PILL, VIEWER_OVERLAY, VIEWER_FALLBACK] });
add({ id: 'viewer.pill.photoFloor', fg: color.onInk, on: 'viewerPillPhoto', kind: 'text', at: [...VIEWER_PILL, VIEWER_OVERLAY] });
add({ id: 'viewer.viewPlace', fg: color.ink, on: 'selected', kind: 'text', at: [[F.viewer, '<WorldAction title="View Place"'], [F.kit, 'actionText: { ...voice.button, color: color.ink }']] });
add({ id: 'viewer.verifiedIcon.photoFloor', fg: color.onInk, on: 'viewerOverlayPhoto', kind: 'ui', at: [[F.viewer, '<BadgeCheck size={18} color={color.onInk}'], VIEWER_OVERLAY] });
add({ id: 'viewer.caption.photoFloor', fg: color.onInk, on: 'viewerCaptionPhoto', kind: 'text', at: [[F.viewer, 'captionText: { color: color.onInk, fontSize: 17'], [F.viewer, /captionBox: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.74\)'/]] });
const PLAY_BADGE: Needle = [F.viewer, /playBadge: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.62\)'/];
add({ id: 'viewer.retryLabel.photoFloor', fg: color.onInk, on: 'viewerPlayBadgePhoto', kind: 'text', at: [[F.viewer, 'controlLabel: { ...voice.button, color: color.onInk }'], PLAY_BADGE] });
add({ id: 'viewer.playIcons.photoFloor', fg: color.onInk, on: 'viewerPlayBadgePhoto', kind: 'ui', at: [[F.viewer, '<Play size={30} color={color.onInk}'], [F.viewer, '<RotateCcw size={20} color={color.onInk}'], PLAY_BADGE] });
add({ id: 'viewer.controlIcons.photoFloor', fg: color.onInk, on: 'viewerControlPhoto', kind: 'ui', at: [[F.viewer, '<Rewind size={20} color={color.onInk}'], [F.viewer, "backgroundColor: 'rgba(17,17,15,0.7)'"]] });
const BUFFERING: Needle = [F.viewer, /bufferingLabel: \{ color: color\.onInkMute,[^}]*backgroundColor: 'rgba\(17,17,15,0\.74\)'/];
add({ id: 'viewer.buffering.fallback', fg: color.onInkMute, on: 'viewerBufferingFallback', kind: 'text', at: [BUFFERING, VIEWER_FALLBACK] });
add({ id: 'viewer.buffering.photoFloor', fg: color.onInkMute, on: 'viewerBufferingPhoto', kind: 'text', at: [BUFFERING] });
add({ id: 'viewer.progressFill.photoFloor', fg: color.signal, on: 'viewerProgressTrackPhoto', kind: 'ui', at: [[F.viewer, "backgroundColor: 'rgba(17,17,15,0.80)'"], [F.viewer, 'backgroundColor: color.signal }']] }); // FIXED by lane K (census-media §31): was 1.00 on a 0.26 light track

// ─ MediaContextSheet — "What this is part of" ─
const CONTEXT_SHEET: Needle = [F.contextSheet, "backgroundColor: '#161614',"];
add({ id: 'context.title', fg: color.onInk, on: 'contextSheet', kind: 'text', at: [CONTEXT_SHEET, [F.contextSheet, 'title: { ...voice.section, color: color.onInk']] });
add({ id: 'context.edgeKind', fg: color.onInkMute, on: 'contextSheet', kind: 'text', at: [[F.contextSheet, 'edgeKind: { color: color.onInkMute, fontSize: 14']] });
add({ id: 'context.edgeLabel', fg: color.onInk, on: 'contextSheet', kind: 'text', at: [[F.contextSheet, 'edgeLabel: { ...voice.card, color: color.onInk }']] });
add({ id: 'context.unreadable', fg: color.warn, on: 'contextSheet', kind: 'text', at: [[F.contextSheet, 'note: { color: color.warn, fontSize: 15']] });
add({ id: 'context.whereTaken', fg: color.ink, on: 'selected', kind: 'text', at: [[F.contextSheet, '<WorldAction title="Where was this taken?"'], [F.kit, 'actionText: { ...voice.button, color: color.ink }']] });
add({ id: 'context.footer', fg: color.faint, on: 'contextSheet', kind: 'text', at: [[F.contextSheet, 'footer: { color: color.faint, fontSize: 14']] });
add({ id: 'context.edgeChevron', fg: color.faint, on: 'contextSheet', kind: 'ui', at: [[F.contextSheet, '<ChevronRight size={22} color={color.faint}']] });
add({ id: 'context.close', fg: color.onInk, on: 'contextSheetButton', kind: 'ui', at: [[F.contextSheet, '<RoundIcon icon={X}']] });

// ─ MediaActionRail — the media viewer's action sheet, on paper — and its panels ─
const RAIL_SHEET: Needle = [F.actionRail, 'backgroundColor: color.paper,'];
const ON_PAPER: Needle = [F.actionRail, "const ACTIVE_ON_PAPER = '#C43B23';"], ACTIVE_ROW: Needle = [F.actionRail, "backgroundColor: 'rgba(255,77,46,0.08)'"];
add({ id: 'rail.title', fg: color.ink, on: 'paper', kind: 'text', at: [RAIL_SHEET, [F.actionRail, 'title: { ...voice.section, color: color.ink']] });
add({ id: 'rail.notice', fg: color.mute, on: 'paper', kind: 'text', at: [RAIL_SHEET, [F.actionRail, 'notice: { ...t.body, color: color.mute, fontSize: 16']] });
add({ id: 'rail.empty', fg: color.mute, on: 'paper', kind: 'text', at: [RAIL_SHEET, [F.actionRail, 'empty: { ...t.body, color: color.mute, fontSize: 17']] });
add({ id: 'rail.retry', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.actionRail, 'retryText: { ...voice.button, color: color.onInk }'], [F.actionRail, /retry: \{[^}]*backgroundColor: color\.ink/]] });
add({ id: 'rail.rowLabel', fg: color.ink, on: 'paper', kind: 'text', at: [RAIL_SHEET, [F.actionRail, 'rowLabel: { ...t.body, color: color.ink, fontSize: 19']] });
add({ id: 'rail.rowLabel.active', fg: '#C43B23', on: 'paperSignalTint', kind: 'text', at: [[F.actionRail, 'rowLabelActive: { color: ACTIVE_ON_PAPER }'], ON_PAPER, ACTIVE_ROW] }); // FIXED by lane K (census-media §31): was `signal`, 2.85:1
add({ id: 'rail.rowIcon', fg: color.ink, on: 'paper', kind: 'ui', at: [[F.actionRail, 'color={active ? ACTIVE_ON_PAPER : color.ink}']] });
add({ id: 'rail.rowIcon.active', fg: '#C43B23', on: 'paperSignalTint', kind: 'ui', at: [[F.actionRail, 'color={active ? ACTIVE_ON_PAPER : color.ink}'], [F.actionRail, "fill={active ? ACTIVE_ON_PAPER : 'transparent'}"], [F.actionRail, '<Check size={iconToken.s22} color={ACTIVE_ON_PAPER}'], ON_PAPER, ACTIVE_ROW] }); // FIXED by lane K (census-media §31): was `signal`, 2.85:1
add({ id: 'rail.closeIcon', fg: color.ink, on: 'paper', kind: 'ui', at: [[F.actionRail, '<X size={iconToken.s22} color={color.ink}']] });
add({ id: 'rail.spinner', fg: color.mute, on: 'paper', kind: 'ui', at: [[F.actionRail, '<ActivityIndicator size="small" color={color.mute} />']] });
add({ id: 'panels.backLabel', fg: color.ink, on: 'paper', kind: 'text', at: [RAIL_SHEET, [F.actionPanels, 'backLabel: { ...voice.card, color: color.ink']] });
add({ id: 'panels.backIcon', fg: color.ink, on: 'paper', kind: 'ui', at: [[F.actionPanels, '<ChevronLeft size={iconToken.s24} color={color.ink}']] });
add({ id: 'panels.stopTime', fg: color.ink, on: 'paper', kind: 'text', at: [[F.actionPanels, 'stopTime: { ...displayText(22), color: color.ink']] });
add({ id: 'panels.stopTitle', fg: color.ink, on: 'paper', kind: 'text', at: [[F.actionPanels, 'stopTitle: { ...t.body, color: color.ink']] });
add({ id: 'panels.section', fg: color.ink, on: 'paper', kind: 'text', at: [[F.actionPanels, 'section: { ...voice.card, color: color.ink']] });
add({ id: 'panels.caption', fg: color.mute, on: 'paper', kind: 'text', at: [[F.actionPanels, 'caption: { ...t.body, color: color.mute, fontSize: 15']] });
add({ id: 'panels.rowLabel', fg: color.ink, on: 'paper', kind: 'text', at: [[F.actionPanels, 'rowLabel: { ...t.body, color: color.ink']] });
add({ id: 'panels.act', fg: color.onInk, on: 'ink', kind: 'text', at: [[F.actionPanels, 'actText: { ...voice.button, color: color.onInk }'], [F.actionPanels, /act: \{[^}]*backgroundColor: color\.ink/]] });
const PANEL_FIELD: Needle = [F.actionPanels, /input: \{ \.\.\.t\.body, lineHeight: undefined, minHeight: 58, color: color\.ink,[^}]*backgroundColor: brand\.soft/];
add({ id: 'panels.inputText', fg: color.ink, on: 'brandSoft', kind: 'text', at: [PANEL_FIELD] });
add({ id: 'panels.inputPlaceholder', fg: color.mute, on: 'brandSoft', kind: 'text', at: [PANEL_FIELD, [F.actionPanels, 'placeholderTextColor={color.mute}']] });
add({ id: 'panels.invitedCheck', fg: color.ink, on: 'paper', kind: 'ui', at: [[F.actionPanels, '<Check size={iconToken.s24} color={color.ink}']] });

// ─ WhyThisSheet — rendered by the shell itself ─
const WHY_KIT = 'src/components/ui/SheetParts.tsx', WHY_SHEET: Needle[] = [[F.shell, '<WhyThisSheet'], [F.whyThis, '<View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>'], [WHY_KIT, /page: \{[^}]*backgroundColor: brand\.paper,/]], WHY_HEAD: Needle = [F.whyThis, '<SheetHeader title="Why am I seeing this?" onClose={onClose} />']; // the page and the header of the sheet kit
add({ id: 'whyThis.title', fg: brand.ink, on: 'paper', kind: 'text', at: [...WHY_SHEET, WHY_HEAD, [WHY_KIT, 'title: { ...voice.section, color: brand.ink },']] }); add({ id: 'whyThis.body', fg: brand.ink, on: 'paper', kind: 'text', at: [...WHY_SHEET, [F.whyThis, /why: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'whyThis.footnote', fg: brand.secondary, on: 'paper', kind: 'text', at: [...WHY_SHEET, [F.whyThis, /footnote: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'whyThis.icons', fg: brand.ink, on: 'brandSoft', kind: 'ui', at: [WHY_HEAD, [WHY_KIT, /round: \{[^}]*backgroundColor: brand\.soft,/], [WHY_KIT, '<X size={21} color={brand.ink} strokeWidth={2.3} />']] });

// ─ RequestAViewPrompt — a soft block on the light place page, and without a box on the dark ground of the shell ─
const RAV_CARD: Needle = [F.requestView, 'card: { backgroundColor: brand.soft, borderRadius: corner.card'];
const RAV_INK_GROUND: Needle = [F.places, '<RequestAViewPrompt'];
add({ id: 'requestView.freshness', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [RAV_CARD, [F.requestView, 'freshness: { ...words.freshness, color: brand.ink }']] });
add({ id: 'requestView.title', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [RAV_CARD, [F.requestView, 'title: { ...words.title, color: brand.ink }']] });
add({ id: 'requestView.prompt', fg: brand.secondary, on: 'brandSoft', kind: 'text', at: [RAV_CARD, [F.requestView, 'prompt: { ...words.prompt, color: brand.secondary }']] });
add({ id: 'requestView.chip', fg: brand.ink, on: 'paper', kind: 'text', at: [[F.requestView, 'chipText: { ...words.chipText, color: brand.ink }'], [F.requestView, 'chip: { ...words.chip, backgroundColor: brand.paper }']] });
add({ id: 'requestView.chipFirst', fg: brand.paper, on: 'ink', kind: 'text', at: [[F.requestView, 'chipFirstText: { color: brand.paper }'], [F.requestView, 'chipFirst: { backgroundColor: brand.ink }']] });
add({ id: 'requestView.resultOk', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [RAV_CARD, [F.requestView, "resultOk: { ...words.prompt, fontWeight: '700', color: brand.ink }"]] });
add({ id: 'requestView.resultMuted', fg: brand.secondary, on: 'brandSoft', kind: 'text', at: [RAV_CARD, [F.requestView, 'resultMuted: { ...words.prompt, color: brand.secondary }']] });
const RAV_EYE: Needle = [F.requestView, "<Eye size={20} color={tone === 'ink' ? color.onInk : brand.ink}"];
add({ id: 'requestView.eyeIcon', fg: brand.ink, on: 'brandSoft', kind: 'ui', at: [RAV_CARD, RAV_EYE] });
add({ id: 'requestView.ink.freshness', fg: color.onInk, on: 'ink', kind: 'text', at: [RAV_INK_GROUND, [F.requestView, 'freshness: { ...words.freshness, color: color.onInk }']] });
add({ id: 'requestView.ink.title', fg: color.onInk, on: 'ink', kind: 'text', at: [RAV_INK_GROUND, [F.requestView, 'title: { ...words.title, color: color.onInk }']] });
add({ id: 'requestView.ink.prompt', fg: color.onInkMute, on: 'ink', kind: 'text', at: [RAV_INK_GROUND, [F.requestView, 'prompt: { ...words.prompt, color: color.onInkMute }']] });
add({ id: 'requestView.ink.chip', fg: color.onInk, on: 'pill10', kind: 'text', at: [[F.requestView, 'chipText: { ...words.chipText, color: color.onInk }'], [F.requestView, "chip: { ...words.chip, backgroundColor: 'rgba(250,249,246,0.10)' }"]] });
add({ id: 'requestView.ink.chipFirst', fg: brand.ink, on: 'selected', kind: 'text', at: [[F.requestView, 'chipFirstText: { color: brand.ink }'], [F.requestView, 'chipFirst: { backgroundColor: color.onInk }']] });
add({ id: 'requestView.ink.resultOk', fg: color.onInk, on: 'ink', kind: 'text', at: [RAV_INK_GROUND, [F.requestView, "resultOk: { ...words.prompt, fontWeight: '700', color: color.onInk }"]] });
add({ id: 'requestView.ink.resultMuted', fg: color.onInkMute, on: 'ink', kind: 'text', at: [RAV_INK_GROUND, [F.requestView, 'resultMuted: { ...words.prompt, color: color.onInkMute }']] });
add({ id: 'requestView.ink.eyeIcon', fg: color.onInk, on: 'ink', kind: 'ui', at: [RAV_INK_GROUND, RAV_EYE] });

// ── Measurement ──────────────────────────────────────────────────────────────

interface Measured {
  pair: Pair;
  ratio: number;
  threshold: number | null;
  floor: boolean;
}

const MEASURED: Measured[] = PAIRS.map(measurePair); function measurePair(pair: Pair): Measured { // census-media §31.12: named, so the tail can measure the pairs it adds
  const layers = surfaceLayers(pair.on);
  const floor = layers[0] === PHOTO || layers[0] === MAP;
  const ratio = floor ? floorRatio(pair.fg, layers) : ratioOn(pair.fg, layers);
  const threshold = pair.kind === 'decor' ? null : THRESHOLD[pair.kind];
  return { pair, ratio, threshold, floor };
}

const sourceCache = new Map<string, string>();
function source(file: string): string {
  let text = sourceCache.get(file);
  if (text === undefined) {
    text = readFileSync(join(APP_ROOT, file), 'utf8');
    sourceCache.set(file, text);
  }
  return text;
}

// ── Tests ────────────────────────────────────────────────────────────────────

test('the pair list is not vacuous', () => {
  assert.ok(PAIRS.length >= 300, `expected >= 300 pairs, got ${PAIRS.length}`);
  const ids = new Set(PAIRS.map((p) => p.id));
  assert.equal(ids.size, PAIRS.length, 'pair ids must be unique');
  // Every file listed is actually cited by some pair.
  const cited = new Set(PAIRS.flatMap((p) => p.at.map(([file]) => file)));
  for (const file of Object.values(F)) assert.ok(cited.has(file), `${file} is listed but no pair cites it`);
  // The gem contour enumeration found all three §46.1 treatments.
  assert.deepEqual([...contourKinds.keys()].sort(), ['glow', 'muted', 'protective']);
});

test('every pair is anchored in the source: each needle is found in its file', () => {
  const missing: string[] = [];
  for (const p of PAIRS) {
    for (const [file, needle] of p.at) {
      const text = source(file);
      const hit = typeof needle === 'string' ? text.includes(needle) : needle.test(text);
      if (!hit) missing.push(`${p.id}: ${file} does not contain ${String(needle)}`);
    }
  }
  assert.deepEqual(missing, [], 'a component changed a colour or a style this file measures — re-measure the pair');
});

test('WCAG helpers reproduce known reference values', () => {
  assert.equal(contrast(parseColor('#000000'), parseColor('#FFFFFF')).toFixed(2), '21.00');
  assert.equal(contrast(parseColor('#777777'), parseColor('#FFFFFF')).toFixed(2), '4.48');
  // Alpha is composited, not ignored: 50% white over black is mid-grey.
  const mid = over(parseColor('rgba(255,255,255,0.5)'), parseColor('#000000'));
  assert.equal(Math.round(mid.r), 128);
  // The floor over any photo can never exceed the ratio over its own lightest underlay.
  const f = floorRatio(color.onInk, [PHOTO, 'rgba(17,17,15,0.55)']);
  assert.ok(f <= ratioOn(color.onInk, [PHOTO, 'rgba(17,17,15,0.55)'], parseColor('#FFFFFF')) + 1e-9);
  // The map palette is the style's: every mapBase entry plus the three translucent fills and the gem wash.
  assert.equal(MAP_PAINTS.length, MAP_AREA_KEYS.length + 4);
  assert.equal(MAP_AREA_KEYS.length, Object.keys(mapBase).length - 4, 'exactly the four label colours are excluded');
  assert.ok(MAP_PAINTS.some((p) => contrast(p, MAP_GROUND) === 1), 'the ground itself is an underlay');
});

test('every solid-ground and fallback pair meets WCAG AA (text 4.5:1, state indicators 3:1)', () => {
  const failures = MEASURED.filter((m) => m.threshold !== null && m.pair.finding === undefined && m.ratio < m.threshold)
    .map((m) => `${m.pair.id}: ${m.ratio.toFixed(2)} < ${m.threshold}`);
  assert.deepEqual(failures, []);
});

test('pinned findings are still below threshold and still measure what the census records', () => {
  const drift: string[] = [];
  for (const m of MEASURED) {
    const pinned = m.pair.finding;
    if (pinned === undefined) continue;
    assert.notEqual(m.threshold, null, `${m.pair.id}: a decorative pair cannot carry a finding`);
    if (m.threshold !== null && m.ratio >= m.threshold) {
      drift.push(`${m.pair.id}: now ${m.ratio.toFixed(2)} >= ${m.threshold} — FIXED; delete its \`finding\` so it is asserted as a pass`);
    } else if (Math.abs(m.ratio - pinned) > 0.005) {
      drift.push(`${m.pair.id}: measures ${m.ratio.toFixed(2)}, pinned ${pinned.toFixed(2)} — re-measure and update the census`);
    }
  }
  assert.deepEqual(drift, []);
});

test('the shell ground is dark and every state map clears its bar on every ground it is painted on', () => {
  // "Dark/night-friendly": the ground the shell paints is near-black.
  assert.ok(luminance(parseColor(color.ink)) < 0.01);
  for (const [k, v] of Object.entries(OBSERVATION_COLOR)) {
    for (const ground of ['ink', 'viewerOverlayFallback'] as const) {
      assert.ok(ratioOn(v, S[ground]) >= 4.5, `OBSERVATION_COLOR.${k} ${v} is a text colour on ${ground}`);
    }
  }
  for (const [k, v] of Object.entries(ZONE_COLOR)) {
    assert.ok(ratioOn(v, S.card) >= 4.5, `ZONE_COLOR.${k} ${v} is a text colour on the pulse card`);
  }
  for (const [k, v] of Object.entries(FRESHNESS_COLOR)) {
    for (const ground of ['pill10', 'pill10OnCard', 'pill10OnRowSelected'] as const) {
      assert.ok(ratioOn(v, S[ground]) >= 3, `FRESHNESS_COLOR.${k} ${v} is a state dot on ${ground}`);
    }
  }
});

// ── Dynamic type (the code-checkable half) ───────────────────────────────────

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(join(APP_ROOT, dir), { withFileTypes: true })) {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walk(rel, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(rel);
    }
  }
}

const MEDIA_TEXT_FILES = (() => {
  const files: string[] = [];
  walk('src/features/media', files);
  files.push(
    F.whyThis,
    'app/media-world/index.tsx',
    'app/media-perspective/[id].tsx',
    F.routeMap,
    F.routeSearch,
    F.routeTimeline,
    F.routeContribute,
  );
  return files;
})();

test('dynamic type: no Media Text opts out of, or caps, OS font scaling', () => {
  let textElements = 0;
  const offenders: string[] = [];
  for (const file of MEDIA_TEXT_FILES) {
    const text = source(file);
    textElements += (text.match(/<Text\b/g) ?? []).length;
    if (/allowFontScaling\s*=\s*\{\s*false\s*\}/.test(text)) offenders.push(`${file}: allowFontScaling={false}`);
    if (/maxFontSizeMultiplier/.test(text)) offenders.push(`${file}: maxFontSizeMultiplier`);
  }
  // Anti-vacuity: the scan read the real surfaces, not an empty directory.
  assert.ok(MEDIA_TEXT_FILES.length >= 70, `scanned ${MEDIA_TEXT_FILES.length} files`);
  assert.ok(textElements >= 150, `found ${textElements} <Text elements`);
  assert.deepEqual(offenders, []);
});

test('dynamic type: no global Text default overrides font scaling for the whole app', () => {
  const files: string[] = [];
  walk('app', files);
  walk('src', files);
  const offenders = files.filter((file) => /Text\.defaultProps|setCustomText|react-native-global-props/.test(source(file)));
  assert.ok(files.length >= 500, `scanned ${files.length} files`);
  assert.deepEqual(offenders, []);
});

// ── The table, on request ────────────────────────────────────────────────────

test('print the measured table when MEDIA_CONTRAST_TABLE=1', () => {
  if (process.env.MEDIA_CONTRAST_TABLE !== '1') return;
  const rows = MEASURED.map((m) => {
    const verdict = m.threshold === null ? 'decor' : m.ratio >= m.threshold ? 'PASS' : 'FAIL';
    return `| ${m.pair.id} | ${m.pair.fg} | ${m.pair.on}${m.floor ? ' (floor)' : ''} | ${m.ratio.toFixed(2)} | ${m.threshold ?? '—'} | ${verdict} |`;
  });
  console.log(['| pair | fg | surface | ratio | threshold | result |', '| --- | --- | --- | --- | --- | --- |', ...rows].join('\n'));
});

// ═══ census-media §31.12 — appended at the TAIL so no line cited above moves ═══
// (census-media cites :197, :808, :835, :841, :856 and :903 of this file.)
//
// Lane K's second pass measures three things the pairs above did not:
//   1. Two World-shell state marks over photographs that had no floor (the
//      perspective tile's evidence-class edge; the viewer's captions toggle when
//      it is on), lane I's cover-count badge on the Media Map, and the shared
//      StampButton the viewer renders.
//   2. The shipped Media tab: every component under src/components/media, the
//      tab route app/(tabs)/media.tsx, and the add-gem route's sheet.
//   3. The shared components those surfaces render on a photograph or a Media
//      sheet (PlaceQuickActions, FeaturedBadge, VerifiedStamp, StampIcon,
//      StampButton, GemStateBadge, AppHeader's overlay, EmptyState). They are
//      read here, and edited only to add an optional prop (§31.13): a pair that only a change to one of them can fix
//      is PINNED, and the guard at the end requires every pinned pair to cite
//      the shared file that blocks it.
//
// Same rules as above: WCAG 2.x AA, text 4.5:1, state indicators 3:1, photo
// floors over the 16-level grid, no large-text relief, every colour tied to its
// file by a needle. `decor` is used for an icon whose meaning a visible text
// label beside it already carries, an outline, a backdrop, a disabled control,
// and the transient stamp-burst animation (1.4.3: pure decoration; the stamped
// state is the rail's button, measured here).
//
// The pairs below are added at module evaluation and measured into MEASURED by
// the last statement of this block. node:test runs every test() above only after
// this module has finished evaluating, so the tests above see them; the first
// test below fails if any pair was left unmeasured.

const FT = {
  watchOverlay: 'src/components/media/WatchItemOverlay.tsx',
  videoCell: 'src/components/media/WatchVideoCell.tsx',
  feedList: 'src/components/media/WatchFeedList.tsx', timedCaption: 'src/components/media/TimedCaptionOverlay.tsx', watchControls: 'src/components/media/WatchVideoControls.tsx',
  watchFeed: 'src/components/media/WatchFeed.tsx',
  modeSelector: 'src/components/media/MediaModeSelector.tsx',
  gemsOverlay: 'src/components/media/GemsItemOverlay.tsx',
  gemsFilter: 'src/components/media/GemsFilterBar.tsx',
  gemsFeed: 'src/components/media/GemsFeed.tsx',
  gridTile: 'src/components/media/GridTile.tsx',
  gridFilter: 'src/components/media/GridFilterBar.tsx',
  masonry: 'src/components/media/MasonryGrid.tsx',
  gridFeed: 'src/components/media/GridFeed.tsx',
  locationStamp: 'src/components/media/VerifiedLocationStamp.tsx',
  wordsShade: 'src/components/media/WordsShade.tsx', railGlass: 'src/components/media/railGlass.ts', placeTitle: 'src/components/media/PlaceTitle.tsx', roamExtra: 'src/components/media/RoamExtraTile.tsx', roamNow: 'src/components/media/RoamNowLine.tsx',
  radial: 'src/components/media/WatchRadialMenu.tsx',
  burst: 'src/components/media/StampItBurst.tsx',
  moreMenu: 'src/components/media/MediaMoreMenu.tsx',
  quickCreate: 'src/components/media/MediaQuickCreateSheet.tsx',
  routeIt: 'src/components/media/RouteItPlaceSheet.tsx',
  addGem: 'src/components/media/AddGemForm.tsx', creationAssist: 'src/platform/input-assistance/creation/CreationAssist.tsx', correctionBanner: 'src/platform/input-assistance/components/CorrectionBanner.tsx', entityRow: 'src/platform/input-assistance/components/EntitySuggestionRow.tsx', rowLook: 'src/platform/input-assistance/components/rowLook.ts', entityIcon: 'src/platform/input-assistance/components/entityIcon.tsx', // §31.13 (pass 4): CreationAssist, inline in the add-gem sheet
  addGemRoute: 'app/media/add-gem.tsx',
  tab: 'app/(tabs)/media.tsx', mediaViewer: 'app/media-viewer/[id].tsx', // the Grid's full-screen viewer (§31.13)
  // Shared components the Media surfaces render — read here; §31.13 adds an optional prop to StampButton, AppHeader and EmptyState.
  placeQuickActions: 'src/components/PlaceQuickActions.tsx',
  featuredBadge: 'src/components/FeaturedBadge.tsx',
  verifiedBadge: 'src/components/ui/VerifiedStamp.tsx',
  stampIcon: 'src/components/stamps/StampIcon.tsx',
  stampButton: 'src/components/stamps/StampButton.tsx',
  gemStateBadge: 'src/components/gems/GemStateBadge.tsx',
  appHeader: 'src/components/ui/AppHeader.tsx',
  roamMessage: 'src/components/media/RoamMessage.tsx', roamPage: 'src/components/media/RoamPage.tsx', postcardFan: 'src/components/media/PostcardFan.tsx', roundButton: 'src/components/auth/RoundButton.tsx', cachedImage: 'src/components/CachedImage.tsx', mediaFallback: 'src/components/ui/DisplayMediaImage.tsx', avatar: 'src/components/ui/Avatar.tsx', gemContribute: 'src/components/gems/GemContributeSection.tsx', formPage: 'src/components/place/FormPage.tsx', photoPage: 'src/components/place/PhotoPage.tsx', formKit: 'src/components/ui/formKit.tsx', // §31.13
} as const;

/** The shared files a pinned pair may name as its blocker. */
const SHARED_BLOCKERS: readonly string[] = [FT.stampButton, FT.stampIcon, FT.appHeader];

const W_ = (alpha: string) => `rgba(255,255,255,${alpha})`;
/** The first colour of WORDS_ON_CITY (components/media/RouteItPlaceSheet.tsx). */
const ROUTE_WORDS_TOP = 'rgba(20,20,22,0.65)';
const S_TAIL = {
  // World shell.
  tileEdgePhoto: [PHOTO, 'rgba(17,17,15,0.80)'],
  tileEdgeFallback: ['#22221E', 'rgba(17,17,15,0.80)'],
  coverCountPhoto: [PHOTO, 'rgba(20,20,22,0.92)'],
  coverCountMap: [MAP, 'rgba(20,20,22,0.92)'],
  // Watch: the shade behind the words, the glass of the rail, the create button, the cell, the list, the feed toggle.
  watchWordsPhoto: [PHOTO, 'rgba(20,20,22,0.74)'],
  watchWordsChip: [PHOTO, 'rgba(20,20,22,0.74)', W_('0.12')],
  watchWordsFeatured: [PHOTO, 'rgba(20,20,22,0.74)', 'rgba(212, 160, 23, 0.22)'],
  locationStampPhoto: [PHOTO, 'rgba(20,20,22,0.76)'],
  railGlassPhoto: [PHOTO, 'rgba(20,20,22,0.62)'],
  railGlassOnPhoto: [PHOTO, 'rgba(20,20,22,0.82)'],
  watchCreatePhoto: [PHOTO, 'rgba(20,20,22,0.62)'],
  videoFailurePhoto: [PHOTO, 'rgba(20,20,22,0.71)'],
  videoFailureFallback: [color.ink, 'rgba(20,20,22,0.71)'],
  videoSpinnerPhoto: [PHOTO, 'rgba(17,17,15,0.52)'],
  feedTrackPhoto: [PHOTO, 'rgba(17,17,15,0.80)'],
  feedPausePhoto: [PHOTO, 'rgba(17,17,15,0.57)'],
  feedMutePhoto: [PHOTO, 'rgba(20,20,22,0.62)'], timedCaptionPhoto: [PHOTO, 'rgba(20,20,22,0.88)'],
  feedHintPhoto: [PHOTO, 'rgba(0,0,0,0.59)'],
  feedTogglePhoto: [PHOTO, 'rgba(20,20,22,0.82)'],
  feedToggleEmpty: [color.ink, 'rgba(20,20,22,0.82)'],
  modeRowPhoto: [PHOTO, 'rgba(20,20,22,0.82)'],
  // Gems.
  gemsWordsPhoto: [PHOTO, 'rgba(20,20,22,0.88)'],
  gemsQuickActions: [PHOTO, 'rgba(20,20,22,0.88)', W_('0.12')],
  gemsBannerPhoto: [PHOTO, 'rgba(0,0,0,0.83)'],
  gemsFilterChip: [PHOTO, 'rgba(20,20,22,0.82)'],
  signalFill: [color.signal],
  // Grid.
  gridLinePhoto: [PHOTO, 'rgba(20,20,22,0.64)'],
  gridLineFallback: [color.haze, 'rgba(20,20,22,0.64)'],
  gridDurationPhoto: [PHOTO, 'rgba(20,20,22,0.62)'],
  gemArchPhoto: [PHOTO, 'rgba(20,20,22,0.76)'],
  gridProcessingPhoto: [PHOTO, 'rgba(17,17,15,0.65)'],
  gridStampPhoto: [PHOTO, 'rgba(17,17,15,0.80)'], // §31.13: was 0.95, for the idle `mute` icon
  // Sheets and forms, and the tab's own buttons.
  brandTint: [brand.tint], dangerGround: ['#FCEEED'],
  blankOnInk: [brand.inkLine],
  routeItPhoto: [PHOTO, 'rgba(20,20,22,0.6)'], routeItWords: [PHOTO, 'rgba(20,20,22,0.6)', ROUTE_WORDS_TOP],
  mediaFallbackGround: [color.mute], brandInk: [brand.ink], brandInkLine: [brand.inkLine], // §31.13
  worldPillPhoto: [PHOTO, 'rgba(17,17,15,0.58)'],
  mvTopButtonPhoto: [PHOTO, 'rgba(17,17,15,0.55)'], mvSpinnerPhoto: [PHOTO, 'rgba(17,17,15,0.47)'], mvDotsPhoto: [PHOTO, 'rgba(17,17,15,0.87)'], mvCloseOnInk: [brand.dark], // §31.13: the Grid's full-screen viewer. Then shared components on a photograph.
  appHeaderOverlayPhoto: [PHOTO, 'rgba(20,20,22,0.62)'], // §31.13: the tab's own shade under the header; the header's own default is 0.28 black
  radialBackdropPhoto: [PHOTO, 'rgba(20,20,22,0.66)'], ...SHEET_SURFACES, ...NESTED_SURFACES, // census-media §33 and §33.13: the grounds of the shared sheets Media opens (imported at the tail)
} as const satisfies Record<string, readonly string[]>;

/** Layers for a surface id — the tail's surfaces as well as the ones above. Hoisted; S_TAIL is read only for tail ids. */
function surfaceLayers(id: SurfaceId): readonly string[] {
  return Object.prototype.hasOwnProperty.call(S, id) ? S[id as keyof typeof S] : S_TAIL[id as keyof typeof S_TAIL];
}

const WHITE = '#FFFFFF'; // the source writes '#fff'; parseColor reads six digits

// ─ 1. World shell ─
// The perspective tile's evidence-class edge, now on a 0.80 ink casing (was straight on the photo: 1.00).
const TILE_EDGE: Needle[] = [
  [F.tile, 'const accent = OBSERVATION_COLOR[media.observationClass];'],
  [F.tile, '<View style={tailStyles.edgeCasing} /><View style={[styles.edge, { backgroundColor: accent }]} />'],
  [F.tile, "edgeCasing: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, backgroundColor: 'rgba(17,17,15,0.80)' },"],
];
for (const [k, v] of Object.entries(OBSERVATION_COLOR)) {
  add({ id: `tile.edge.${k}.photoFloor`, fg: v, on: 'tileEdgePhoto', kind: 'ui', at: TILE_EDGE });
  add({ id: `tile.edge.${k}.fallback`, fg: v, on: 'tileEdgeFallback', kind: 'ui', at: [...TILE_EDGE, [F.tile, "fallback: { backgroundColor: '#22221E' }"]] });
}
// The viewer's captions toggle: ON is an opaque onInk badge under an ink icon (was onInk on a 0.32 light wash: 1.00).
const CAPTIONS_ICON: Needle = [F.viewer, '<Captions size={20} color={showCaptions ? color.ink : color.onInk} strokeWidth={2.2} />'];
add({ id: 'viewer.captionsToggle.on', fg: color.ink, on: 'selected', kind: 'ui', at: [CAPTIONS_ICON, [F.viewer, 'controlButtonActive: { backgroundColor: color.onInk },']] });
add({ id: 'viewer.captionsToggle.off.photoFloor', fg: color.onInk, on: 'viewerControlPhoto', kind: 'ui', at: [CAPTIONS_ICON, [F.viewer, "backgroundColor: 'rgba(17,17,15,0.7)'"]] });
// Lane I's cover-count badge and the selected cover ring on the Media Map.
const COVER_COUNT: Needle[] = [[F.mapCanvas, "coverCountText: { color: color.onInk, fontSize: 14, fontWeight: '800'"], [F.mapCanvas, /coverCount: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.92\)',/]];
add({ id: 'mapCanvas.coverCount.photoFloor', fg: color.onInk, on: 'coverCountPhoto', kind: 'text', at: COVER_COUNT });
add({ id: 'mapCanvas.coverCount.mapFloor', fg: color.onInk, on: 'coverCountMap', kind: 'text', at: COVER_COUNT });
add({ id: 'mapCanvas.coverRing.selected.mapFloor', fg: color.onInk, on: 'map', kind: 'ui', at: [[F.mapCanvas, /coverBubble: \{[^}]*borderColor: color\.onInk,/], [F.mapCanvas, 'coverBubbleSelected: { borderWidth: 4, transform: [{ scale: 1.15 }] },']] });
// The shared StampButton beside the name in the viewer, on its ink.
const STAMP_ICON_COLOUR: Needle = [FT.stampIcon, 'const c = colorProp ?? (active ? tokens.signal : tokens.mute);'];
const STAMP_BUTTON_ICON: Needle = [FT.stampButton, "<StampIcon size={iconSize} active={visualIsStamped} {...(tone === 'onDark' && !visualIsStamped ? { color: color.onInk } : {})} />"];
const STAMP_COUNT_TONE: Needle = [FT.stampButton, "style={tone === 'onDark' ? [s.count, onDark.count] : [s.count, visualIsStamped && s.countActive]}"]; // §31.13: under tone="onDark" the count is onDark.count, idle or stamped
const STAMP_COUNT_ON_DARK: Needle = [FT.stampButton, /const onDark = StyleSheet\.create\(\{\s*count: \{ color: color\.onInk \},/];
const VIEWER_STAMP: Needle = [F.viewer, /<StampButton[^>]*tone="onDark"/];
add({ id: 'viewer.stampButton.icon.idle.photoFloor', fg: color.onInk, on: 'viewerOverlayPhoto', kind: 'ui', at: [VIEWER_STAMP, STAMP_BUTTON_ICON, VIEWER_OVERLAY] });
add({ id: 'viewer.stampButton.icon.active.photoFloor', fg: color.signal, on: 'viewerOverlayPhoto', kind: 'ui', at: [VIEWER_STAMP, STAMP_BUTTON_ICON, STAMP_ICON_COLOUR, VIEWER_OVERLAY] });
add({ id: 'viewer.stampButton.count.active.photoFloor', fg: color.onInk, on: 'viewerOverlayPhoto', kind: 'text', at: [VIEWER_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK, VIEWER_OVERLAY] });
// FIXED by lane K (census-media §31.13): was pinned at 3.12 — `mute` can never reach 4.5:1 on a dark ground (3.79 on black). The viewer now passes StampButton's optional tone="onDark", so the count is onInk.
add({ id: 'viewer.stampButton.count.idle.photoFloor', fg: color.onInk, on: 'viewerOverlayPhoto', kind: 'text', at: [VIEWER_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK, VIEWER_OVERLAY] });

// ─ 2. The shipped Media tab ─
// WatchItemOverlay — the words on one shade that rises from the bottom edge (WordsShade), the rail on a piece of glass per button (railGlass).
// The shade is measured at its thinnest behind a word: its first colour, which it has reached 6 pt above the first line and never goes under below it.
const SHADE_GROWS: Needle[] = [
  [FT.wordsShade, '({ colors = WORDS_SHADE,'], [FT.wordsShade, 'const fade = Math.min(0.9, above / height);'],
  [FT.wordsShade, 'locations={[...EASE.map(([at]) => at * fade), fade, 1]'], [FT.wordsShade, '{ top: -(above + HEAD), left: 0 - left, right: 0 - right, bottom: 0 - under }'],
];
const WATCH_WORDS: Needle[] = [[FT.wordsShade, "export const WORDS_SHADE = ['rgba(20,20,22,0.74)', 'rgba(20,20,22,0.94)'] as const;"], ...SHADE_GROWS, [FT.watchOverlay, /<WordsShade(?![^>]*colors=)[^>]*>/]];
const PLACE_TITLE: Needle = [FT.placeTitle, '{ color: brand.paper }, style]'];
add({ id: 'watch.placeTitle', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, PLACE_TITLE, [FT.watchOverlay, '<PlaceTitle name={place.name} width={width} room={name} />']] });
add({ id: 'watch.city', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /city: \{ \.\.\.voice\.button, color: brand\.paper,/]] });
add({ id: 'watch.chevrons', fg: brand.paper, on: 'watchWordsPhoto', kind: 'decor', at: [[FT.watchOverlay, '<ChevronRight size={18} color={brand.paper} strokeWidth={2.6} />'], [FT.watchOverlay, '<ChevronRight size={16} color={brand.paper} strokeWidth={2.4} />']] });
add({ id: 'watch.displayName', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /displayName: \{[^}]*color: brand\.paper,/]] });
add({ id: 'watch.username', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /username: \{[^}]*color: color\.onInkMute,/]] });
add({ id: 'watch.follow', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /followBtnText: \{[^}]*color: brand\.paper,/]] });
add({ id: 'watch.follow.icon', fg: brand.paper, on: 'watchWordsPhoto', kind: 'decor', at: [[FT.watchOverlay, '<UserPlus size={14} color={brand.paper} strokeWidth={2.6} />']] });
add({ id: 'watch.caption', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /caption: \{[^}]*color: brand\.paper,/]] });
add({ id: 'watch.captionMore', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /captionMore: \{[^}]*color: color\.onInkMute,/]] });
add({ id: 'watch.hashtags', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /hashtags: \{[^}]*color: color\.onInkMute,/]] });
add({ id: 'watch.entity', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /entityText: \{[^}]*color: brand\.paper,/]] });
add({ id: 'watch.audio', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /audioText: \{[^}]*color: color\.onInkMute,/]] });
add({ id: 'watch.audio.icon', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'ui', at: [...WATCH_WORDS, [FT.watchOverlay, '<Music2 size={14} color={color.onInkMute} strokeWidth={2.2} />']] });
add({ id: 'watch.featuredBadge', fg: '#FDE68A', on: 'watchWordsFeatured', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, '<FeaturedBadge category={item.featuredByPortava} size="sm" dark />'], [FT.featuredBadge, "const bg = dark ? 'rgba(212, 160, 23, 0.22)' : '#FEF3C7';"], [FT.featuredBadge, "const textColor = dark ? '#FDE68A' : '#92400E';"]] });
add({ id: 'watch.verifiedCreator', fg: 'rgba(250,249,246,0.92)', on: 'watchWordsPhoto', kind: 'ui', at: [...WATCH_WORDS, [FT.watchOverlay, '<VerifiedStamp size="sm" dark />'], [FT.verifiedBadge, "const ink = dark ? 'rgba(250,249,246,0.92)' : brand.ink;"]] });
// PlaceQuickActions on a picture: two round pills, and the third of them as a link on the shade itself. On paper (Pulse, Discovery) all three are soft pills.
const QUICK_ICONS: Needle = [FT.placeQuickActions, 'color: light ? brand.ink : brand.paper, strokeWidth: 2.4 }'];
const QUICK_ACTIONS_DARK: Needle[] = [[FT.placeQuickActions, /chipDark: \{[^}]*backgroundColor: 'rgba\(255,255,255,0\.12\)'/], [FT.placeQuickActions, /chipTextDark: \{[^}]*color: brand\.paper,/], QUICK_ICONS];
const QUICK_LINK: Needle[] = [[FT.placeQuickActions, 'link: { ...chipBase, gap: 6, minHeight: 44, paddingHorizontal: 6 },'], [FT.placeQuickActions, 'light ? s.chipLight : s.link'], [FT.placeQuickActions, /chipTextDark: \{[^}]*color: brand\.paper,/]];
add({ id: 'watch.placeQuickActions', fg: brand.paper, on: 'watchWordsChip', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, 'variant="dark"'], ...QUICK_ACTIONS_DARK] });
add({ id: 'watch.placeQuickActions.link', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, 'variant="dark"'], ...QUICK_LINK] });
add({ id: 'placeQuickActions.light', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [[FT.placeQuickActions, /chipLight: \{[^}]*backgroundColor: brand\.soft,/], [FT.placeQuickActions, /chipTextLight: \{[^}]*color: brand\.ink,/], QUICK_ICONS] });
// VerifiedLocationStamp — a ticket with its own 0.76 ink ground, so it holds wherever it hangs: on the shade, on a tile, in the viewer.
const LOCATION_STAMP: Needle[] = [[FT.locationStamp, /stamp: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.76\)',/], [FT.locationStamp, /words: \{[^}]*color: brand\.paper,/]];
const LOCATION_PIN: Needle = [FT.locationStamp, '<MapPinCheckInside size={wordless ? 16 : small ? 12 : 15} color={brand.accent} strokeWidth={2.4} />'];
add({ id: 'locationStamp.words.photoFloor', fg: brand.paper, on: 'locationStampPhoto', kind: 'text', at: [...LOCATION_STAMP, [FT.watchOverlay, '<VerifiedLocationStamp locationName={item.place.name} style={s.verified} />']] });
add({ id: 'locationStamp.pin.photoFloor', fg: brand.accent, on: 'locationStampPhoto', kind: 'ui', at: [...LOCATION_STAMP, LOCATION_PIN] });
add({ id: 'gridTile.locationStamp.words.photoFloor', fg: brand.paper, on: 'locationStampPhoto', kind: 'text', at: [...LOCATION_STAMP, [FT.gridTile, /<VerifiedLocationStamp\s+small wordless=\{[^}]*\} locationName=\{item\.locationLabel\}/]] });
// The rail: each button on its own glass, a darker one under what is stamped or saved.
const RAIL_GLASS: Needle = [FT.railGlass, /button: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)',/];
const RAIL_GLASS_ON: Needle = [FT.railGlass, "buttonOn: { backgroundColor: 'rgba(20,20,22,0.82)' },"];
const RAIL_COUNT: Needle = [FT.railGlass, /count: \{[^}]*color: brand\.paper \}/];
const WATCH_RAIL: Needle[] = [RAIL_GLASS, [FT.watchOverlay, 'style={[railGlass.button, active && railGlass.buttonOn, counted && railGlass.counted]}']];
add({ id: 'watch.rail.counts', fg: brand.paper, on: 'railGlassPhoto', kind: 'text', at: [...WATCH_RAIL, RAIL_COUNT, [FT.watchOverlay, '<Text style={[railGlass.count, { fontSize: countPrint(formatCompactCount(count), fontScale) }]}>{formatCompactCount(count)}</Text>']] });
add({ id: 'watch.rail.icons', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [...WATCH_RAIL, [FT.watchOverlay, '<MessageCircle size={23} color="#fff"'], [FT.watchOverlay, '<ShareGlyph size={22} color="#fff"'], [FT.watchOverlay, '<Send size={21} color="#fff"'], [FT.watchOverlay, '<Ellipsis size={24} color="#fff"']] });
add({ id: 'watch.rail.saved', fg: color.signal, on: 'railGlassOnPhoto', kind: 'ui', at: [...WATCH_RAIL, RAIL_GLASS_ON, [FT.watchOverlay, "color={isSaved ? color.signal : '#fff'}"], [FT.watchOverlay, 'active={isSaved}']] });
const WATCH_STAMP: Needle = [FT.watchOverlay, "<StampIcon size={34} active={stampVisualIsStamped} color={stampVisualIsStamped ? color.signal : '#fff'} />} active={stampVisualIsStamped}"];
add({ id: 'watch.rail.stamp.idle', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [...WATCH_RAIL, WATCH_STAMP] });
add({ id: 'watch.rail.stamp.active', fg: color.signal, on: 'railGlassOnPhoto', kind: 'ui', at: [...WATCH_RAIL, RAIL_GLASS_ON, WATCH_STAMP] });
add({ id: 'watch.rail.stampItCount', fg: brand.paper, on: 'railGlassPhoto', kind: 'text', at: [[FT.watchOverlay, /stampRow: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)',/], RAIL_COUNT, [FT.watchOverlay, '<Text style={[railGlass.count, { fontSize: countPrint(formatCompactCount(item.stampItCount!), fontScale) }]}>{formatCompactCount(item.stampItCount!)}</Text>']] });
const WATCH_CREATE: Needle = [FT.watchOverlay, /createBtn: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)',/];
add({ id: 'watch.create.label', fg: WHITE, on: 'watchCreatePhoto', kind: 'text', at: [WATCH_CREATE, [FT.watchOverlay, /createBtnText: \{[^}]*color: '#fff',/]] });
add({ id: 'watch.create.icon', fg: WHITE, on: 'watchCreatePhoto', kind: 'ui', at: [WATCH_CREATE, [FT.watchOverlay, /<Camera size=\{\d+\} color="#fff"/]] });
// WatchVideoCell — the failure badge (over the poster, or the ink cell) and the buffering spinner's badge.
const VIDEO_FAILURE: Needle[] = [[FT.videoCell, /failureBadge: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.71\)',/], [FT.videoCell, /failureText: \{[^}]*color: '#fff',/]];
add({ id: 'videoCell.failure.photoFloor', fg: WHITE, on: 'videoFailurePhoto', kind: 'text', at: VIDEO_FAILURE });
add({ id: 'videoCell.failure.fallback', fg: WHITE, on: 'videoFailureFallback', kind: 'text', at: [...VIDEO_FAILURE, [FT.videoCell, /cell: \{[^}]*backgroundColor: color\.ink,/]] });
add({ id: 'videoCell.failureIcon', fg: WHITE, on: 'videoFailurePhoto', kind: 'decor', at: [[FT.videoCell, '<PlayCircle size={20} color="#fff" strokeWidth={2.2} />']] });
add({ id: 'videoCell.spinner.photoFloor', fg: W_('0.8'), on: 'videoSpinnerPhoto', kind: 'ui', at: [[FT.videoCell, '<View style={tailStyles.spinnerBadge}><ActivityIndicator size="large" color="rgba(255,255,255,0.8)" /></View>'], [FT.videoCell, "spinnerBadge: { padding: 10, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.52)' },"]] });
// WatchFeedList — the progress bar, the pause mark, the mute button, the swipe hint.
const FEED_TRACK: Needle = [FT.feedList, "backgroundColor: 'rgba(17,17,15,0.80)',"];
add({ id: 'feedList.progressFill.photoFloor', fg: color.signal, on: 'feedTrackPhoto', kind: 'ui', at: [FEED_TRACK, [FT.feedList, /progressFill: \{[^}]*backgroundColor: color\.signal,/]] });
add({ id: 'feedList.scrubHandle.photoFloor', fg: WHITE, on: 'feedTrackPhoto', kind: 'ui', at: [FEED_TRACK, [FT.feedList, /scrubHandle: \{[^}]*backgroundColor: '#fff',/]] });
add({ id: 'feedList.pauseBars.photoFloor', fg: W_('0.7'), on: 'feedPausePhoto', kind: 'ui', at: [[FT.feedList, "width: 44, borderRadius: radius.md, backgroundColor: 'rgba(17,17,15,0.57)',"], [FT.feedList, /pauseBar: \{[^}]*backgroundColor: 'rgba\(255,255,255,0\.7\)'/]] });
add({ id: 'feedList.muteIcon.photoFloor', fg: WHITE, on: 'feedMutePhoto', kind: 'ui', at: [[FT.feedList, /muteBtn: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)'/], [FT.feedList, '<VolumeX size={18} color="#fff" strokeWidth={2.2} />'], [FT.feedList, '<Volume2 size={18} color="#fff" strokeWidth={2.2} />']] }); add({ id: 'timedCaption.words.photoFloor', fg: WHITE, on: 'timedCaptionPhoto', kind: 'text', at: [[FT.timedCaption, /panel: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.88\)' \}/], [FT.timedCaption, /text: \{ color: '#fff',/]] }); add({ id: 'watch.paused.word', fg: brand.ink, on: 'paper', kind: 'text', at: [[FT.watchControls, /paused: \{[^}]*backgroundColor: brand\.paper \}/], [FT.watchControls, /pausedText: \{[^}]*color: brand\.ink \}/]] });
const FEED_HINT: Needle = [FT.feedList, "backgroundColor: 'rgba(0,0,0,0.59)',"];
add({ id: 'feedList.swipeHint.arrow.photoFloor', fg: W_('0.85'), on: 'feedHintPhoto', kind: 'text', at: [FEED_HINT, [FT.feedList, /swipeHintArrow: \{[^}]*color: 'rgba\(255,255,255,0\.85\)'/]] });
add({ id: 'feedList.swipeHint.label.photoFloor', fg: W_('0.85'), on: 'feedHintPhoto', kind: 'text', at: [FEED_HINT, [FT.feedList, /swipeHintLabel: \{[^}]*color: 'rgba\(255,255,255,0\.85\)'/]] });
// WatchFeed — the For You / Following toggle (over the feed, and on the empty feed), the empty and error states.
const FEED_TOGGLE: Needle = [FT.watchFeed, "minHeight: 44, padding: TOGGLE_EDGE, borderRadius: 32, backgroundColor: 'rgba(20,20,22,0.82)',"];
for (const [where, on] of [['photoFloor', 'feedTogglePhoto'], ['emptyFeed', 'feedToggleEmpty']] as const) {
  add({ id: `watchFeed.toggle.label.${where}`, fg: brand.onInk, on, kind: 'text', at: [FEED_TOGGLE, [FT.watchFeed, /label: \{\s*\.\.\.voice\.button, fontSize: 15,\s*color: brand\.onInk,/]] });
  add({ id: `watchFeed.toggle.labelActive.${where}`, fg: brand.ink, on: 'paper', kind: 'text', at: [FEED_TOGGLE, [FT.watchFeed, /tabActive: \{\s*backgroundColor: brand\.paper,/], [FT.watchFeed, /labelActive: \{\s*color: brand\.ink,/]] });
  add({ id: `watchFeed.toggle.selectedFill.${where}`, fg: brand.paper, on, kind: 'ui', at: [FEED_TOGGLE, [FT.watchFeed, /tabActive: \{\s*backgroundColor: brand\.paper,/]] });
}
const FEED_EMPTY: Needle[] = [[FT.watchFeed, '<RoamPage'], [FT.roamPage, /page: \{ flex: 1, backgroundColor: brand\.ink \}/]]; const ROAM_WORDS: Needle = [FT.roamMessage, 'color={onInk ? brand.paper : brand.ink} accentColor={onInk ? brand.accent : brand.strong}']; const ROAM_LINE: Needle = [FT.roamMessage, 'color: onInk ? brand.onInk : brand.secondary']; const ROAM_ASIDE: Needle = [FT.roamMessage, "look={action.main ? 'main' : onInk ? 'light' : 'ink'}"]; const POSTCARD_ICON: Needle = [FT.postcardFan, "<Icon size={44} strokeWidth={2} color={brand.orange} />"]; const ROAM_BUTTON_WORDS: Needle = [FT.roundButton, '{ color: words }']; // the message of every mode: the headline, its hanging last word, one line and one button
add({ id: 'watchFeed.empty.title', fg: brand.paper, on: 'ink', kind: 'text', at: [...FEED_EMPTY, ROAM_WORDS] }); add({ id: 'watchFeed.empty.title.hangingWord', fg: brand.accent, on: 'ink', kind: 'text', at: [...FEED_EMPTY, ROAM_WORDS] });
add({ id: 'watchFeed.empty.subtitle', fg: brand.onInk, on: 'ink', kind: 'text', at: [...FEED_EMPTY, ROAM_LINE] });
add({ id: 'watchFeed.empty.retry', fg: brand.ink, on: 'paper', kind: 'text', at: [ROAM_ASIDE, [FT.roundButton, 'light: { ground: brand.paper, words: brand.ink }'], ROAM_BUTTON_WORDS] }); add({ id: 'watchFeed.empty.create', fg: brand.ink, on: 'signalFill', kind: 'text', at: [ROAM_ASIDE, [FT.watchFeed, "label: 'Create a post', onPress: onCreate, icon: Camera, main: true"], [FT.roundButton, 'main: { ground: brand.orange, words: brand.ink }'], ROAM_BUTTON_WORDS] });
add({ id: 'watchFeed.empty.icon', fg: brand.orange, on: 'blankOnInk', kind: 'ui', at: [[FT.watchFeed, 'missing={isOffline ? WifiOff : RefreshCw}'], [FT.postcardFan, 'blankOnInk: { backgroundColor: brand.inkLine,'], POSTCARD_ICON] });
add({ id: 'watchFeed.loading', fg: brand.orange, on: 'blankOnInk', kind: 'ui', at: [[FT.watchFeed, '<RoamPage loading="Loading videos" />'], [FT.roamMessage, '<ActivityIndicator size="large" accessible accessibilityLabel={loading} color={brand.orange} />'], [FT.postcardFan, 'blankOnInk: { backgroundColor: brand.inkLine,']] });
// MediaModeSelector — an ink pill on both grounds: immersive (Watch/Gems, over the frame) and solid (Grid, on paper). The selected fill is orange.
const MODE_ROW: Needle = [FT.modeSelector, "backgroundColor: 'rgba(20,20,22,0.82)',"]; const MODE_LABEL: Needle = [FT.modeSelector, /label: \{\s*\.\.\.voice\.button, fontSize: 15,\s*color: brand\.onInk,/]; const MODE_FILL: Needle = [FT.modeSelector, /selected: \{[^}]*backgroundColor: brand\.orange,/]; const MODE_ACTIVE: Needle = [FT.modeSelector, /labelActive: \{\s*color: brand\.ink,/]; const MODE_SOLID: Needle = [FT.modeSelector, /rowSolid: \{\s*backgroundColor: brand\.ink,/];
add({ id: 'modeSelector.label.photoFloor', fg: brand.onInk, on: 'modeRowPhoto', kind: 'text', at: [MODE_ROW, MODE_LABEL] });
add({ id: 'modeSelector.selectedFill.photoFloor', fg: brand.orange, on: 'modeRowPhoto', kind: 'ui', at: [MODE_ROW, MODE_FILL] });
add({ id: 'modeSelector.labelActive', fg: brand.ink, on: 'signalFill', kind: 'text', at: [MODE_FILL, MODE_ACTIVE] });
add({ id: 'modeSelector.solid.label', fg: brand.onInk, on: 'ink', kind: 'text', at: [MODE_SOLID, MODE_LABEL] });
add({ id: 'modeSelector.solid.selectedFill', fg: brand.orange, on: 'ink', kind: 'ui', at: [MODE_SOLID, MODE_FILL] });
add({ id: 'modeSelector.solid.labelActive', fg: brand.ink, on: 'signalFill', kind: 'text', at: [MODE_FILL, MODE_ACTIVE] });
// GemsItemOverlay — the same shade, darker for the quiet colours of a gem's state, and the same glass; the illustrative banner.
const GEMS_WORDS: Needle[] = [[FT.wordsShade, "export const GEM_SHADE = ['rgba(20,20,22,0.88)', 'rgba(20,20,22,0.96)'] as const;"], ...SHADE_GROWS, [FT.gemsOverlay, '<WordsShade colors={GEM_SHADE} />']];
add({ id: 'gems.placeType', fg: brand.accent, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, /placeKind: \{[^}]*color: brand\.accent,/]] });
add({ id: 'gems.verifiedPlaceMark', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'ui', at: [...GEMS_WORDS, [FT.gemsOverlay, '<BadgeCheck size={17} color={brand.paper} strokeWidth={2.3} accessible accessibilityLabel="Verified place" />']] });
add({ id: 'gems.placeName', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, PLACE_TITLE, [FT.gemsOverlay, '<PlaceTitle name={name}']] });
add({ id: 'gems.placeArea', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, /placeArea: \{[^}]*color: brand\.paper,/]] });
const GEMS_LINK: Needle = [FT.gemsOverlay, /linkText: \{[^}]*color: brand\.paper,/];
add({ id: 'gems.viewPlace', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, GEMS_LINK, [FT.gemsOverlay, '<Text style={styles.linkText}>View Place</Text>']] });
add({ id: 'gems.placeQuickActions', fg: brand.paper, on: 'gemsQuickActions', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, 'variant="dark"'], ...QUICK_ACTIONS_DARK] });
add({ id: 'gems.placeQuickActions.link', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, 'variant="dark"'], ...QUICK_LINK] });
add({ id: 'gems.creatorName', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, /creatorName: \{[^}]*color: brand\.paper,/]] });
add({ id: 'gems.creatorUsername', fg: color.onInkMute, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, /creatorUsername: \{[^}]*color: color\.onInkMute,/]] });
add({ id: 'gems.follow', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, GEMS_LINK, [FT.gemsOverlay, "<Text style={styles.linkText}>{followedAs ?? 'Follow'}</Text>"]] });
add({ id: 'gems.caption', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, /caption: \{[^}]*color: brand\.paper,/]] }); add({ id: 'gems.captionMore', fg: color.onInkMute, on: 'gemsWordsPhoto', kind: 'text', at: [...GEMS_WORDS, [FT.gemsOverlay, /captionMore: \{[^}]*color: color\.onInkMute /]] });
// The state of a gem is one white line with a mark beside it, whatever the state is: no tone of its own, and no pill.
const GEM_STATE: Needle[] = [...GEMS_WORDS, [FT.gemsOverlay, '<GemStateBadge'], [FT.gemStateBadge, "ground = 'dark',"]];
add({ id: 'gems.gemState.label', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEM_STATE, [FT.gemStateBadge, "strong = ground === 'paper' ? brand.ink : brand.paper"], [FT.gemStateBadge, '<Text style={[text, styles.strong, { color: strong }]}>{treatment.label}</Text>']] });
add({ id: 'gems.gemState.mark', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'decor', at: [...GEM_STATE, [FT.gemStateBadge, '<Mark size={full ? 22 : 15} color={strong} strokeWidth={2.3} />']] });
add({ id: 'gems.confidence', fg: brand.paper, on: 'gemsWordsPhoto', kind: 'text', at: [...GEM_STATE, [FT.gemsOverlay, 'showConfidence'], [FT.gemStateBadge, "quiet = ground === 'paper' ? brand.secondary : brand.paper"], [FT.gemStateBadge, '<Text style={[text, { color: quiet }]} accessibilityLabel={`Confidence: ${confInd.label}`}>']] });
const GEMS_RAIL: Needle[] = [RAIL_GLASS, [FT.gemsOverlay, 'style={({ pressed }) => [railGlass.button, active && railGlass.buttonOn, !!sublabel && railGlass.counted, pressed && styles.pressed]}']];
add({ id: 'gems.rail.icons', fg: brand.paper, on: 'railGlassPhoto', kind: 'ui', at: [...GEMS_RAIL, [FT.gemsOverlay, '<MessageCircle size={23} color={brand.paper}'], [FT.gemsOverlay, '<ShareGlyph size={22} color={brand.paper}'], [FT.gemsOverlay, '<Ellipsis size={24} color={brand.paper}']] });
add({ id: 'gems.rail.saved', fg: color.signal, on: 'railGlassOnPhoto', kind: 'ui', at: [...GEMS_RAIL, RAIL_GLASS_ON, [FT.gemsOverlay, '<Bookmark size={23} color={saved ? color.signal : brand.paper}'], [FT.gemsOverlay, 'active={saved}']] });
add({ id: 'gems.rail.counts', fg: brand.paper, on: 'railGlassPhoto', kind: 'text', at: [...GEMS_RAIL, RAIL_COUNT, [FT.gemsOverlay, '<Text style={railGlass.count}>{sublabel}</Text>']] });
const GEMS_STAMP: Needle[] = [RAIL_GLASS, [FT.gemsOverlay, /<StampButton[^>]*tone="onDark"/], [FT.gemsOverlay, 'style={[railGlass.button, stamp.isStamped && railGlass.buttonOn, styles.stampGlass]}']];
add({ id: 'gems.rail.stampButton.icon.idle', fg: color.onInk, on: 'railGlassPhoto', kind: 'ui', at: [...GEMS_STAMP, STAMP_BUTTON_ICON] });
add({ id: 'gems.rail.stampButton.icon.active', fg: color.signal, on: 'railGlassOnPhoto', kind: 'ui', at: [...GEMS_STAMP, RAIL_GLASS_ON, STAMP_BUTTON_ICON, STAMP_ICON_COLOUR] });
add({ id: 'gems.rail.stampButton.count.active', fg: color.onInk, on: 'railGlassOnPhoto', kind: 'text', at: [...GEMS_STAMP, RAIL_GLASS_ON, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK] });
// FIXED by lane K (census-media §31.13): was pinned at 3.07, as viewer.stampButton.count.idle; the gems rail passes tone="onDark".
add({ id: 'gems.rail.stampButton.count.idle', fg: color.onInk, on: 'railGlassPhoto', kind: 'text', at: [...GEMS_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK] });
add({ id: 'gems.illustrativeBanner', fg: color.warn, on: 'gemsBannerPhoto', kind: 'text', at: [[FT.gemsOverlay, "backgroundColor: 'rgba(0,0,0,0.83)',"], [FT.gemsOverlay, /illustrativeBannerText: \{\s*\.\.\.t\.stamp,\s*color: color\.warn,/]] });
const GEMS_MENU: Needle = [FT.gemsOverlay, /moreMenu: \{[^}]*backgroundColor: color\.paperRaised,/];
add({ id: 'gems.moreMenu.item', fg: color.ink, on: 'paperRaised', kind: 'text', at: [GEMS_MENU, [FT.gemsOverlay, /moreMenuItemText: \{\s*\.\.\.t\.body,\s*color: color\.ink,/]] });
add({ id: 'gems.moreMenu.cancel', fg: color.mute, on: 'paperRaised', kind: 'text', at: [GEMS_MENU, [FT.gemsOverlay, /moreMenuItemCancel: \{\s*color: color\.mute,/]] });
// GemsFilterBar — floats over the gem image: each chip on its own ink ground, and no bar behind them.
const AREA_CHIP: Needle = [FT.gemsFilter, /areaChip: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.82\)',/]; const CAT_CHIP: Needle = [FT.gemsFilter, /catChip: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.82\)',/];
add({ id: 'gemsFilter.area.label', fg: brand.paper, on: 'gemsFilterChip', kind: 'text', at: [AREA_CHIP, [FT.gemsFilter, /areaChipLabel: \{\s*\.\.\.voice\.button, fontSize: 14,\s*color: brand\.paper,/]] });
// The chosen chip is told by its fill from the chips beside it, so it is measured on the ground of those.
add({ id: 'gemsFilter.area.selectedFill', fg: brand.paper, on: 'gemsFilterChip', kind: 'ui', at: [AREA_CHIP, [FT.gemsFilter, /areaChipActive: \{\s*backgroundColor: brand\.paper,/]] });
add({ id: 'gemsFilter.area.labelActive', fg: brand.ink, on: 'paper', kind: 'text', at: [[FT.gemsFilter, /areaChipActive: \{\s*backgroundColor: brand\.paper,/], [FT.gemsFilter, /areaChipLabelActive: \{\s*color: brand\.ink,/]] });
add({ id: 'gemsFilter.area.spinner', fg: color.onInk, on: 'gemsFilterChip', kind: 'ui', at: [AREA_CHIP, [FT.gemsFilter, '<ActivityIndicator size="small" color={color.onInk} style={styles.chipSpinner} />']] });
add({ id: 'gemsFilter.category.label', fg: brand.paper, on: 'gemsFilterChip', kind: 'text', at: [CAT_CHIP, [FT.gemsFilter, /catChipLabel: \{\s*\.\.\.voice\.button, fontSize: 14,\s*color: brand\.paper,/]] }); add({ id: 'gemsFilter.category.icon', fg: brand.accent, on: 'gemsFilterChip', kind: 'ui', at: [CAT_CHIP, [FT.gemsFilter, 'color={active ? brand.ink : brand.accent}']] });
add({ id: 'gemsFilter.category.selectedFill', fg: brand.orange, on: 'gemsFilterChip', kind: 'ui', at: [CAT_CHIP, [FT.gemsFilter, /catChipActive: \{\s*backgroundColor: brand\.orange,/]] });
add({ id: 'gemsFilter.category.labelActive', fg: brand.ink, on: 'signalFill', kind: 'text', at: [[FT.gemsFilter, /catChipActive: \{\s*backgroundColor: brand\.orange,/], [FT.gemsFilter, /catChipLabelActive: \{\s*color: brand\.ink,/]] });
// GemsFeed — its loaders and empty/error copy sit on the ink ground.
const GEMS_EMPTY: Needle[] = [[FT.gemsFeed, '<RoamMessage compact'], [FT.gemsFeed, /emptyState: \{[^}]*backgroundColor: color\.ink,/]];
add({ id: 'gemsFeed.empty.title', fg: brand.paper, on: 'ink', kind: 'text', at: [...GEMS_EMPTY, ROAM_WORDS] }); add({ id: 'gemsFeed.empty.title.hangingWord', fg: brand.accent, on: 'ink', kind: 'text', at: [...GEMS_EMPTY, ROAM_WORDS] });
add({ id: 'gemsFeed.empty.body', fg: brand.onInk, on: 'ink', kind: 'text', at: [...GEMS_EMPTY, ROAM_LINE] });
add({ id: 'gemsFeed.loading', fg: color.onInk, on: 'ink', kind: 'ui', at: [[FT.gemsFeed, '<ActivityIndicator size="large" color={color.onInk} />'], [FT.gemsFeed, /container: \{\s*flex: 1,\s*backgroundColor: color\.ink,/]] });
// GridTile — one line of words on a shade as tall as that line (0.64 at its top edge and more below), the length of a video on its own ground.
const GRID_LINE: Needle[] = [
  [FT.gridTile, "const LINE_SHADE = ['rgba(20,20,22,0)', 'rgba(20,20,22,0.64)', 'rgba(20,20,22,0.80)'] as const;"], [FT.gridTile, 'pointerEvents="none" colors={LINE_SHADE}'],
  [FT.gridTile, 'locations={[0, LINE_FADE / (LINE_FADE + LINE_TALL * fontScale + LINE_PAD), 1]}'], [FT.gridTile, 'height: LINE_FADE + LINE_TALL * fontScale + LINE_PAD'],
];
const GRID_PLACE: Needle = [FT.gridTile, /place: \{[^}]*color: brand\.paper \}/], GRID_META: Needle = [FT.gridTile, /metaText: \{[^}]*color: brand\.paper \}/], GRID_CELL: Needle = [FT.gridTile, /cell: \{[^}]*backgroundColor: color\.haze,/];
add({ id: 'gridTile.place.photoFloor', fg: brand.paper, on: 'gridLinePhoto', kind: 'text', at: [...GRID_LINE, GRID_PLACE] });
add({ id: 'gridTile.place.fallback', fg: brand.paper, on: 'gridLineFallback', kind: 'text', at: [...GRID_LINE, GRID_PLACE, GRID_CELL] });
add({ id: 'gridTile.meta.photoFloor', fg: brand.paper, on: 'gridLinePhoto', kind: 'text', at: [...GRID_LINE, GRID_META] });
add({ id: 'gridTile.meta.fallback', fg: brand.paper, on: 'gridLineFallback', kind: 'text', at: [...GRID_LINE, GRID_META, GRID_CELL] });
add({ id: 'gridTile.viewsIcon.photoFloor', fg: brand.paper, on: 'gridLinePhoto', kind: 'ui', at: [...GRID_LINE, [FT.gridTile, '<Eye size={12} color={brand.paper} strokeWidth={2.4} />']] });
add({ id: 'gridTile.duration.photoFloor', fg: brand.paper, on: 'gridDurationPhoto', kind: 'text', at: [[FT.gridTile, /duration: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)',/], GRID_META] });
const GRID_PROCESSING: Needle = [FT.gridTile, /processingOverlay: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.65\)'/];
add({ id: 'gridTile.processing.photoFloor', fg: brand.paper, on: 'gridProcessingPhoto', kind: 'text', at: [GRID_PROCESSING, [FT.gridTile, /processingText: \{[^}]*color: brand\.paper,/]] });
add({ id: 'gridTile.processingSpinner.photoFloor', fg: color.onInk, on: 'gridProcessingPhoto', kind: 'ui', at: [GRID_PROCESSING, [FT.gridTile, '<ActivityIndicator size="small" color={color.onInk} />']] });
const GRID_STAMP: Needle[] = [[FT.gridTile, /stampGlass: \{[^}]*borderRadius: 999, backgroundColor: 'rgba\(17,17,15,0\.80\)',/], [FT.gridTile, /<StampButton[^>]*tone="onDark"/]];
add({ id: 'gridTile.stampButton.icon.idle.photoFloor', fg: color.onInk, on: 'gridStampPhoto', kind: 'ui', at: [...GRID_STAMP, STAMP_BUTTON_ICON] });
add({ id: 'gridTile.stampButton.icon.active.photoFloor', fg: color.signal, on: 'gridStampPhoto', kind: 'ui', at: [...GRID_STAMP, STAMP_BUTTON_ICON, STAMP_ICON_COLOUR] });
add({ id: 'gridTile.stampButton.count.active.photoFloor', fg: color.onInk, on: 'gridStampPhoto', kind: 'text', at: [...GRID_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK] });
// FIXED by lane K (census-media §31.13): was pinned at 3.04, as viewer.stampButton.count.idle; the tile passes tone="onDark", and its disc drops from 0.95 to 0.80.
add({ id: 'gridTile.stampButton.count.idle.photoFloor', fg: color.onInk, on: 'gridStampPhoto', kind: 'text', at: [...GRID_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK] });
// RoamExtraTile — what is on in the city between the posts: a ticket on plain paper of one colour, and the arch of a gem on the same kind of shade.
const TICKET_WORDS: Needle[] = [[FT.roamExtra, 'color: paper.words'], [FT.roamExtra, 'color: paper.big'], [FT.roamExtra, 'color: paper.quiet'], [FT.roamExtra, '{ backgroundColor: paper.ground }']];
const TICKETS = [
  ['running', 'signalFill', [brand.ink, brand.ink, brand.ink], 'running: { ground: brand.orange, words: brand.ink, big: brand.ink, quiet: brand.ink,'],
  ['soon', 'ink', [brand.paper, brand.accent, brand.onInk], 'soon: { ground: brand.ink, words: brand.paper, big: brand.accent, quiet: brand.onInk,'],
  ['later', 'ink', [brand.paper, brand.paper, brand.onInk], 'later: { ground: brand.ink, words: brand.paper, big: brand.paper, quiet: brand.onInk,'],
  ['gone', 'brandSoft', [brand.ink, brand.ink, '#5D5D64'], "gone: { ground: brand.soft, words: brand.ink, big: brand.ink, quiet: '#5D5D64',"],
] as const;
for (const [phase, on, inks, needle] of TICKETS) {
  (['words', 'big', 'quiet'] as const).forEach((part, i) => add({ id: `roamExtra.ticket.${phase}.${part}`, fg: inks[i]!, on, kind: 'text', at: [[FT.roamExtra, needle], ...TICKET_WORDS] }));
}
const GEM_ARCH: Needle[] = [[FT.wordsShade, "export const ARCH_SHADE = ['rgba(20,20,22,0.76)', 'rgba(20,20,22,0.92)'] as const;"], ...SHADE_GROWS, [FT.roamExtra, '<WordsShade colors={ARCH_SHADE} fade={72} />']];
add({ id: 'roamExtra.gem.words.photoFloor', fg: brand.paper, on: 'gemArchPhoto', kind: 'text', at: [...GEM_ARCH, [FT.roamExtra, 'light: { color: brand.paper },'], [FT.roamExtra, '<Text style={[displayText(size), s.light, s.name]}']] });
add({ id: 'roamExtra.gem.icon.photoFloor', fg: brand.accent, on: 'gemArchPhoto', kind: 'ui', at: [...GEM_ARCH, [FT.roamExtra, '<Gem size={14} color={brand.accent} strokeWidth={2.4} />']] });
// RoamNowLine — above the grid, on paper.
const NOW_LINE: Needle = [FT.gridFeed, '<RoamNowLine {...weave.words} />'];
add({ id: 'roamNow.words', fg: brand.ink, on: 'paper', kind: 'text', at: [NOW_LINE, [FT.roamNow, /words: \{[^}]*color: brand\.ink \}/], [FT.roamNow, /count: \{ color: brand\.ink,/]] });
add({ id: 'roamNow.arrow', fg: brand.ink, on: 'paper', kind: 'ui', at: [NOW_LINE, [FT.roamNow, '<ArrowRight size={22} strokeWidth={2.4} color={brand.ink} />']] });
add({ id: 'roamNow.liveDot', fg: brand.orange, on: 'paper', kind: 'ui', at: [NOW_LINE, [FT.roamNow, /dot: \{[^}]*backgroundColor: brand\.orange \}/]] });
// GridFilterBar, MasonryGrid, GridFeed — on paper.
add({ id: 'gridFilter.chip', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [[FT.gridFilter, /chip: \{[^}]*backgroundColor: brand\.soft,/], [FT.gridFilter, /chipText: \{\s*\.\.\.voice\.button, fontSize: 15,\s*color: brand\.ink,/]] });
add({ id: 'gridFilter.chipActive', fg: brand.paper, on: 'ink', kind: 'text', at: [[FT.gridFilter, /chipActive: \{\s*backgroundColor: brand\.ink,/], [FT.gridFilter, /chipTextActive: \{\s*color: brand\.paper,/]] });
add({ id: 'gridFilter.selectedFill', fg: brand.ink, on: 'paper', kind: 'ui', at: [[FT.gridFilter, /wrapper: \{\s*backgroundColor: color\.paper,/], [FT.gridFilter, /chipActive: \{\s*backgroundColor: brand\.ink,/]] });
add({ id: 'gridFilter.nearbyIcon', fg: brand.ink, on: 'brandSoft', kind: 'decor', at: [[FT.gridFilter, 'color={active ? brand.accent : brand.ink}']] });
add({ id: 'gridFilter.locationError', fg: brand.secondary, on: 'paper', kind: 'text', at: [[FT.gridFilter, /locationErrorText: \{\s*fontSize: 14, lineHeight: 20, letterSpacing: -0\.15,\s*color: brand\.secondary,/]] });
add({ id: 'masonry.refresh', fg: color.signal, on: 'paper', kind: 'ui', at: [[FT.masonry, 'tintColor={color.signal}'], [FT.masonry, /scroll: \{\s*flex: 1,\s*backgroundColor: color\.paper,/]] });
const EMPTY_STATE: Needle[] = [[FT.gridFeed, '<RoamMessage ground="paper"'], [FT.gridFeed, /container: \{\s*flex: 1,\s*backgroundColor: color\.paper,/]];
add({ id: 'gridFeed.emptyState.title', fg: brand.ink, on: 'paper', kind: 'text', at: [...EMPTY_STATE, ROAM_WORDS] }); add({ id: 'gridFeed.emptyState.title.hangingWord', fg: brand.strong, on: 'paper', kind: 'text', at: [...EMPTY_STATE, ROAM_WORDS] });
add({ id: 'gridFeed.emptyState.description', fg: brand.secondary, on: 'paper', kind: 'text', at: [...EMPTY_STATE, ROAM_LINE] });
// FIXED by lane K (census-media §31.13): was pinned at 3.14 (onInk on `signal`). Since 2026-12-30 the Grid's messages are RoamMessage and no longer the shared EmptyState: their button is ink with white words.
add({ id: 'gridFeed.emptyState.retryButton', fg: brand.paper, on: 'ink', kind: 'text', at: [...EMPTY_STATE, [FT.gridFeed, "action={{ label: 'Try again', onPress: handlePageAction, icon: RotateCw }}"], ROAM_ASIDE, [FT.roundButton, 'ink: { ground: brand.ink, words: brand.paper }'], ROAM_BUTTON_WORDS] });
// WatchRadialMenu — an ink icon in a white circle, and its name below it on the dimmed picture.
const RADIAL_GROUND: Needle = [FT.radial, /container: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.66\)',/];
add({ id: 'radial.label.photoFloor', fg: brand.paper, on: 'radialBackdropPhoto', kind: 'text', at: [RADIAL_GROUND, [FT.radial, /label: \{[^}]*color: brand\.paper \}/]] });
add({ id: 'radial.icon', fg: brand.ink, on: 'paper', kind: 'ui', at: [[FT.radial, /circle: \{[^}]*backgroundColor: brand\.paper,/], [FT.radial, '<Icon size={24} color={brand.ink} strokeWidth={2.2} />']] });
add({ id: 'radial.circle.photoFloor', fg: brand.paper, on: 'radialBackdropPhoto', kind: 'ui', at: [RADIAL_GROUND, [FT.radial, /circle: \{[^}]*backgroundColor: brand\.paper,/]] });
// StampItBurst — ink on the orange ticket.
add({ id: 'burst.word', fg: brand.ink, on: 'signalFill', kind: 'text', at: [[FT.burst, 'word: { color: brand.ink },'], [FT.burst, '<TicketShape width={WIDTH} height={HEIGHT} />']] });
add({ id: 'burst.icon', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.burst, '<StampIcon size={44} color={brand.ink} active />']] });
// MediaMoreMenu, MediaQuickCreateSheet, RouteItPlaceSheet — paper sheets. The header, the rows and the messages of the first and the last come from ui/SheetParts.
const KIT = 'src/components/ui/SheetParts.tsx';
const KIT_PAGE: Needle = [KIT, /page: \{[^}]*backgroundColor: brand\.paper,/];
const KIT_TITLE: Needle = [KIT, 'title: { ...voice.section, color: brand.ink },'];
const KIT_CLOSE: Needle[] = [[KIT, /round: \{[^}]*backgroundColor: brand\.soft,/], [KIT, '<X size={21} color={brand.ink} strokeWidth={2.3} />']];
const KIT_ROW: Needle[] = [[KIT, 'const ink = danger ? brand.strong : brand.ink;'], [KIT, '<Text style={[s.rowLabel, { color: ink }]} numberOfLines={labelLines}>{label}</Text>']];
const MORE_SHEET: Needle[] = [[FT.moreMenu, '<View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>'], KIT_PAGE];
const MORE_TILE: Needle = [FT.moreMenu, /tile: \{[^}]*backgroundColor: brand\.soft,/];
add({ id: 'moreMenu.title', fg: brand.ink, on: 'paper', kind: 'text', at: [...MORE_SHEET, [FT.moreMenu, "<SheetHeader title={choosing && !isOwner ? 'Mute a topic' : 'Options'} onClose={onClose} />"], KIT_TITLE] });
add({ id: 'moreMenu.row', fg: brand.ink, on: 'paper', kind: 'text', at: [...MORE_SHEET, [FT.moreMenu, '<SheetRow icon={Flag} label="Report"'], ...KIT_ROW] });
add({ id: 'moreMenu.rowDestructive', fg: brand.strong, on: 'paper', kind: 'text', at: [...MORE_SHEET, [FT.moreMenu, '<SheetRow danger icon={Ban} label="Block creator"'], ...KIT_ROW] });
add({ id: 'moreMenu.close', fg: brand.ink, on: 'brandSoft', kind: 'ui', at: [...MORE_SHEET, ...KIT_CLOSE] });
add({ id: 'moreMenu.rowIcons', fg: brand.ink, on: 'paper', kind: 'decor', at: [[KIT, '<Icon size={24} color={ink} strokeWidth={2.1} />']] });
add({ id: 'moreMenu.tile', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [MORE_TILE, [FT.moreMenu, /tileLabel: \{[^}]*color: brand\.ink \}/]] });
add({ id: 'moreMenu.tileIcon', fg: brand.ink, on: 'brandSoft', kind: 'decor', at: [MORE_TILE, [FT.moreMenu, '<Icon size={27} color={brand.ink} strokeWidth={2.1} />']] });
add({ id: 'moreMenu.note', fg: brand.secondary, on: 'paper', kind: 'text', at: [...MORE_SHEET, [FT.moreMenu, /note: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'moreMenu.pending', fg: brand.ink, on: 'paper', kind: 'text', at: [...MORE_SHEET, [FT.moreMenu, /waitingText: \{[^}]*color: brand\.ink \}/]] });
const QC_SHEET: Needle = [FT.quickCreate, /sheet: \{\s*backgroundColor: color\.paper,/];
add({ id: 'quickCreate.title', fg: brand.ink, on: 'paper', kind: 'text', at: [QC_SHEET, [FT.quickCreate, /headerTitle: \{\s*\.\.\.voice\.section,\s*color: brand\.ink,/]] });
add({ id: 'quickCreate.rowLabel', fg: brand.ink, on: 'paper', kind: 'text', at: [QC_SHEET, [FT.quickCreate, /rowLabel: \{\s*\.\.\.voice\.button, fontSize: 18, lineHeight: 23,\s*color: brand\.ink,/]] });
add({ id: 'quickCreate.rowSub', fg: brand.secondary, on: 'paper', kind: 'text', at: [QC_SHEET, [FT.quickCreate, /rowSub: \{\s*fontSize: 14, lineHeight: 19, letterSpacing: -0\.15,\s*color: brand\.secondary,/]] });
add({ id: 'quickCreate.gemLabel', fg: brand.paper, on: 'ink', kind: 'text', at: [[FT.quickCreate, /rowHighlight: \{\s*backgroundColor: brand\.ink,/], [FT.quickCreate, /rowLabelHighlight: \{\s*color: brand\.paper,/]] });
add({ id: 'quickCreate.gemSub', fg: brand.onInk, on: 'ink', kind: 'text', at: [[FT.quickCreate, /rowHighlight: \{\s*backgroundColor: brand\.ink,/], [FT.quickCreate, /rowSubHighlight: \{\s*color: brand\.onInk,/]] });
add({ id: 'quickCreate.close', fg: brand.ink, on: 'brandSoft', kind: 'ui', at: [[FT.quickCreate, '<X size={20} strokeWidth={2.3} color={brand.ink} />'], [FT.quickCreate, /closeBtn: \{[^}]*backgroundColor: brand\.soft,/]] });
add({ id: 'quickCreate.entryIcons', fg: brand.ink, on: 'paper', kind: 'decor', at: [[FT.quickCreate, '<IconComponent size={highlight ? 20 : 25} color={brand.ink} strokeWidth={2.1} />']] }); add({ id: 'quickCreate.gemIcon', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.quickCreate, '<TicketShape width={50} height={36} tilted />'], [FT.quickCreate, '<IconComponent size={highlight ? 20 : 25} color={brand.ink} strokeWidth={2.1} />']] });
const ROUTE_PHOTO: Needle = [FT.routeIt, '<CityPhoto city={where} shade="even"']; const ROUTE_EVEN: Needle = ['src/components/ui/CityPhoto.tsx', "even: { colors: ['rgba(20,20,22,0.6)', 'rgba(20,20,22,0.66)'], locations: [0, 1] },"];
const ROUTE_WORDS: Needle[] = [ROUTE_PHOTO, ROUTE_EVEN, [FT.routeIt, `const WORDS_ON_CITY = ['${ROUTE_WORDS_TOP}', 'rgba(20,20,22,0.7)'] as const;`], [FT.routeIt, '<WordsShade colors={WORDS_ON_CITY}'], ...SHADE_GROWS];
add({ id: 'routeIt.title.photoFloor', fg: brand.paper, on: 'routeItPhoto', kind: 'text', at: [ROUTE_PHOTO, ROUTE_EVEN, [FT.routeIt, /title: \{[^}]*color: brand\.paper \}/]] });
add({ id: 'routeIt.placeName.photoFloor', fg: brand.paper, on: 'routeItWords', kind: 'text', at: [...ROUTE_WORDS, [FT.routeIt, /<TiltHeading key=\{place\.name\}[^>]*color=\{brand\.paper\} \/>/]] });
add({ id: 'routeIt.placeNameTilted.photoFloor', fg: brand.accent, on: 'routeItWords', kind: 'text', at: [...ROUTE_WORDS, [FT.routeIt, /<TiltHeading key=\{place\.name\}/], [FT.routeIt, 'nameSize(place.name, room / scale, 56, 3)']] }); // 56 points at the most, and 17 for a long name
add({ id: 'routeIt.placeMeta.photoFloor', fg: brand.paper, on: 'routeItWords', kind: 'text', at: [...ROUTE_WORDS, [FT.routeIt, /whereText: \{[^}]*color: brand\.paper \}/]] });
add({ id: 'routeIt.mapPin', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.routeIt, '<TicketShape width={48} height={36} tilted />'], [FT.routeIt, '<MapPin size={20} strokeWidth={2.4} color={brand.ink} />']] });
add({ id: 'routeIt.addToTrip', fg: brand.ink, on: 'signalFill', kind: 'text', at: [[FT.routeIt, '<SheetButton icon={Navigation} label="Add to Trip" onPress={handleAddToTrip} />'], [KIT, 'main: { backgroundColor: brand.orange, minHeight: 56 },'], [KIT, '<Text style={[s.buttonText, small && s.buttonTextSmall, { color: ink }]}>{label}</Text>']] });
add({ id: 'routeIt.emptyTitle', fg: brand.ink, on: 'paper', kind: 'text', at: [KIT_PAGE, [FT.routeIt, 'title="No location on this video"'], [KIT, 'messageTitle: { ...voice.card, color: brand.ink },']] });
add({ id: 'routeIt.emptyBody', fg: brand.secondary, on: 'paper', kind: 'text', at: [KIT_PAGE, [FT.routeIt, 'text="The creator hasn\'t added a place to this video yet."'], [KIT, /messageText: \{[^}]*color: brand\.secondary \}/]] });
add({ id: 'routeIt.close', fg: brand.ink, on: 'paper', kind: 'ui', at: [[FT.routeIt, '<X size={21} strokeWidth={2.3} color={brand.ink} />'], [FT.routeIt, /closeBtn: \{[^}]*backgroundColor: brand\.paper,/]] });
// AddGemForm: a page to fill in (components/place/FormPage.tsx, with the fields of ui/formKit.tsx) on the add-gem route's white sheet.
const ADD_GEM_SHEET: Needle[] = [[FT.addGemRoute, /sheet: \{[^}]*backgroundColor: brand\.paper,/], [FT.addGem, '<FormPage'], [FT.formPage, 'page: { backgroundColor: brand.paper },']];
const FORM_BOX: Needle = [FT.formKit, /box: \{[^}]*backgroundColor: brand\.soft,/];
const GO_ON: Needle[] = [[FT.addGem, '<GoOn label="Publish Gem"'], [FT.formPage, /go: \{[^}]*backgroundColor: brand\.orange \},/]];
const GEM_DANGER = '#B3261E';
const ADD_GEM_TEXT: ReadonlyArray<readonly [id: string, fg: string, on: SurfaceId, ...needles: Needle[]]> = [
  ['title', brand.ink, 'paper', [FT.addGem, 'title="What makes it special?"'], [FT.formPage, '<TiltHeading key={title}'], ['src/components/ui/TiltHeading.tsx', 'color = brand.ink']],
  ['title.hangingWord', brand.strong, 'paper', [FT.formPage, 'accentColor={brand.strong} />']],
  ['intro', brand.secondary, 'paper', [FT.addGem, 'intro="Add a photo or video'], [FT.formPage, /intro: \{[^}]*color: brand\.secondary,/]],
  ['label', brand.ink, 'paper', [FT.formPage, /label: \{[^}]*color: brand\.ink \},/]],
  ['label.note', brand.secondary, 'paper', [FT.addGem, 'note="optional"'], [FT.formPage, /note: \{[^}]*color: brand\.secondary \},/]],
  ['label.hint', brand.secondary, 'paper', [FT.formKit, /hint: \{[^}]*color: brand\.secondary \},/]],
  ['fieldError', GEM_DANGER, 'paper', [FT.formKit, `export const DANGER = '${GEM_DANGER}';`], [FT.formKit, /error: \{[^}]*color: DANGER \},/]],
  ['mediaPicker', brand.ink, 'brandSoft', [FT.addGem, 'dropTitle: { ...voice.section, color: brand.ink },'], [FT.addGem, /photo: \{[^}]*backgroundColor: brand\.soft \},/]],
  ['mediaHint', brand.secondary, 'paper', [FT.addGem, /hint: \{[^}]*color: brand\.secondary,/]],
  ['input', brand.ink, 'brandSoft', FORM_BOX, [FT.formKit, /typed: \{[^}]*color: brand\.ink,/]],
  ['placeholder', brand.secondary, 'brandSoft', FORM_BOX, [FT.addGem, '<FieldInput'], [FT.formKit, '<Input placeholderTextColor={brand.secondary} {...props}']],
  ['placeholder.writing', brand.secondary, 'paper', [FT.addGem, '<FieldInput'], [FT.formKit, '<Input placeholderTextColor={brand.secondary} {...props}'], [FT.formKit, 'on: { borderColor: brand.ink, backgroundColor: brand.paper },']], // and in a field that is wrong, which is white too
  ['input.wrong', brand.ink, 'paper', [FT.addGem, 'wrong={!!errors.caption}'], [FT.formKit, 'wrong: { borderColor: DANGER, backgroundColor: brand.paper },']],
  ['placeButton', brand.secondary, 'brandSoft', FORM_BOX, [FT.addGem, 'selectedPlace ? s.placeTextLinked : field.empty'], [FT.formKit, "empty: { fontWeight: '500', color: brand.secondary },"]],
  ['placeButton.linked', brand.paper, 'brandInk', [FT.addGem, 'placeLinked: { backgroundColor: brand.ink,'], [FT.addGem, 'placeTextLinked: { color: brand.paper,']],
  ['chip', brand.ink, 'brandSoft', [FT.addGem, '<PickChip'], [FT.formKit, /chip: \{[^}]*backgroundColor: brand\.soft,/], [FT.formKit, /  text: \{ fontSize: 15,[^}]*color: brand\.ink \},/]],
  ['chip.on', brand.paper, 'brandInk', [FT.addGem, '<PickChip'], [FT.formKit, 'on: { backgroundColor: brand.ink },'], [FT.formKit, 'textOn: { color: brand.paper },']],
  ['quietWords', brand.secondary, 'paper', [FT.addGem, '<Words quiet>'], [FT.photoPage, /quietWords: \{[^}]*color: brand\.secondary/]],
  ['moreDetails', brand.ink, 'brandSoft', [FT.addGem, '<PillButton tone="soft"'], [FT.photoPage, 'soft: { backgroundColor: brand.soft },'], [FT.photoPage, '<Text style={[s.pillText, { color: words }]}>{label}</Text>']],
  ['confirm', brand.ink, 'brandSoft', [FT.addGem, /confirm: \{[^}]*backgroundColor: brand\.soft \},/], [FT.addGem, /confirmText: \{[^}]*color: brand\.ink \},/]],
  ['confirm.wrong', brand.ink, 'paper', [FT.addGem, 'errors.confirms && field.wrong'], [FT.formKit, 'wrong: { borderColor: DANGER, backgroundColor: brand.paper },']],
  ['failed', brand.ink, 'brandTint', [FT.addGem, /failed: \{[^}]*backgroundColor: brand\.tint \},/], [FT.addGem, /failedText: \{[^}]*color: brand\.ink \},/]],
  ['failed.retry', brand.ink, 'paper', [FT.addGem, '<PillButton tone="paper" label="Retry"'], [FT.photoPage, 'pillPaper: { backgroundColor: brand.paper },']],
  ['goOn', brand.ink, 'signalFill', ...GO_ON, [FT.formPage, /goText: \{[^}]*color: brand\.ink,/]],
  ['goOn.notYet', brand.secondary, 'brandSoft', [FT.addGem, 'disabled={composer.items.length === 0}'], [FT.formPage, 'goOff: { backgroundColor: brand.soft },'], [FT.formPage, 'goTextOff: { color: brand.secondary },']],
  ['wholeSheet.close', brand.paper, 'brandInk', [FT.addGem, '<PillButton tone="ink" label="Close"'], [FT.photoPage, 'ink: { backgroundColor: brand.ink },'], [FT.photoPage, "const words = tone === 'ink' ? brand.paper : brand.ink;"]],
  ['wholeSheet.done', brand.ink, 'signalFill', [FT.addGem, '<PillButton tone="main" label="Done"'], [FT.photoPage, 'pillMain: { backgroundColor: brand.orange },']],
  ['duration', brand.paper, 'brandInk', [FT.addGem, /seconds: \{[^}]*backgroundColor: brand\.ink \},/], [FT.addGem, /secondsText: \{[^}]*color: brand\.paper,/]],
];
for (const [id, fg, on, ...needles] of ADD_GEM_TEXT) add({ id: `addGem.${id}`, fg, on, kind: 'text', at: [...ADD_GEM_SHEET, ...needles] });
add({ id: 'addGem.chip.selectedFill', fg: brand.ink, on: 'paper', kind: 'ui', at: [...ADD_GEM_SHEET, [FT.addGem, '<PickChip'], [FT.formPage, 'style={({ pressed }) => [choice.chip, on && choice.on,'], [FT.formKit, 'on: { backgroundColor: brand.ink },']] });
add({ id: 'addGem.field.wrongEdge', fg: GEM_DANGER, on: 'paper', kind: 'ui', at: [...ADD_GEM_SHEET, [FT.formKit, 'wrong: { borderColor: DANGER, backgroundColor: brand.paper },']] });
add({ id: 'addGem.placeButton.icons', fg: brand.ink, on: 'brandSoft', kind: 'ui', at: [FORM_BOX, [FT.addGem, '<MapPin size={21} strokeWidth={2.2} color={selectedPlace ? brand.orange : brand.ink} />'], [FT.addGem, '<ChevronDown size={20} strokeWidth={2.2} color={brand.ink} />']] });
add({ id: 'addGem.placeButton.linkedPin', fg: brand.orange, on: 'brandInk', kind: 'ui', at: [[FT.addGem, '<MapPin size={21} strokeWidth={2.2} color={selectedPlace ? brand.orange : brand.ink} />'], [FT.addGem, 'placeLinked: { backgroundColor: brand.ink,']] });
add({ id: 'addGem.placeButton.clear', fg: brand.paper, on: 'brandInk', kind: 'ui', at: [[FT.addGem, '<X size={20} strokeWidth={2.4} color={brand.paper} />'], [FT.addGem, 'placeLinked: { backgroundColor: brand.ink,']] });
add({ id: 'addGem.confirm.tick', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.addGem, '<Check size={18} strokeWidth={3} color={brand.ink} />'], [FT.addGem, 'tickOn: { backgroundColor: brand.orange, borderColor: brand.orange },']] });
add({ id: 'addGem.confirm.unticked', fg: brand.secondary, on: 'brandSoft', kind: 'ui', at: [[FT.addGem, /tick: \{[^}]*borderColor: brand\.secondary,/]] });
add({ id: 'addGem.confirm.untickedWrong', fg: GEM_DANGER, on: 'paper', kind: 'ui', at: [[FT.addGem, 'errors.confirms && !confirmedDepicts && { borderColor: DANGER }']] });
add({ id: 'addGem.goOn.spinner', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [...GO_ON, [FT.formPage, '<ActivityIndicator size="small" color={brand.ink} />']] });
add({ id: 'addGem.wholeSheet.mark', fg: brand.ink, on: 'signalFill', kind: 'decor', at: [[FT.addGem, '<Icon size={38} strokeWidth={2.1} color={brand.ink} />'], [FT.addGem, '<ActivityIndicator size="large" color={brand.ink} />']] });
add({ id: 'addGem.step.done', fg: brand.orange, on: 'paper', kind: 'ui', at: [[FT.addGem, 'at={2} of={2}'], [FT.formPage, 'stepDone: { backgroundColor: brand.orange },']] });
add({ id: 'addGem.close', fg: brand.ink, on: 'brandSoft', kind: 'ui', at: [[FT.formPage, '<PhotoButton soft icon={backIcon}'], [FT.formPage, '<PhotoButton soft icon={X}'], [FT.photoPage, 'roundOnPaper: { backgroundColor: brand.soft },']] });
add({ id: 'addGem.removeMedia', fg: brand.ink, on: 'paper', kind: 'ui', at: [[FT.addGem, '<X size={21} strokeWidth={2.4} color={brand.ink} />'], [FT.addGem, /remove: \{[^}]*backgroundColor: brand\.paper \},/]] });
// The tab route — its floating buttons and the World pill.
add({ id: 'tab.fab.icon', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.tab, /fab: \{[^}]*backgroundColor: brand\.orange,/], [FT.tab, '<Camera size={24} color={brand.ink} strokeWidth={2.2} />']] });
add({ id: 'tab.fabGems.icon', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.tab, /fab: \{[^}]*backgroundColor: brand\.orange,/], [FT.tab, '<Gem size={24} color={brand.ink} strokeWidth={2.2} />']] });
// The header itself is transparent: one shade from the top edge carries it, the mode selector and what lies between them. At the lower edge of the bar it is 0.62, and more above.
const TAB_TOP: Needle[] = [[FT.tab, "const TOP_SHADE = ['rgba(20,20,22,0.70)', 'rgba(20,20,22,0.62)', 'rgba(20,20,22,0)'] as const;"], [FT.tab, 'colors={TOP_SHADE} locations={[0, headerTall / topShadeTall, 1]} style={[styles.topShade, { height: topShadeTall }]}'], [FT.tab, 'const headerTall = getOverlayHeaderTotalHeight(insets.top), topShadeTall = headerTall + 110;'], [FT.tab, 'variant="overlay" transparent']];
add({ id: 'tab.worldEntry.headerIcon.photoFloor', fg: WHITE, on: 'appHeaderOverlayPhoto', kind: 'ui', at: [...TAB_TOP, [FT.tab, '<Globe size={22} color="#fff" strokeWidth={2.2} />']] }); // 2026-10-22: in Watch / Gems the World entry is a white Globe action IN the overlay header (as a white-on-dark pill over the frame it was drawn under that header's tint), so it is measured on the tint the header title is
add({ id: 'tab.headerIcons.photoFloor', fg: WHITE, on: 'appHeaderOverlayPhoto', kind: 'ui', at: [...TAB_TOP, [FT.tab, '<Users size={22} color="#fff" strokeWidth={2.2} />'], [FT.tab, '<CalendarDays size={22} color="#fff" strokeWidth={2.2} />']] });
add({ id: 'tab.worldPill', fg: brand.paper, on: 'ink', kind: 'text', at: [[FT.tab, /worldEntryBtn: \{[^}]*backgroundColor: brand\.ink,/], [FT.tab, /worldEntryText: \{[^}]*color: brand\.paper,/]] }); add({ id: 'tab.worldPill.icon', fg: brand.accent, on: 'ink', kind: 'ui', at: [[FT.tab, /worldEntryBtn: \{[^}]*backgroundColor: brand\.ink,/], [FT.tab, '<Globe size={16} color={brand.accent} strokeWidth={2.2} />'], [FT.tab, '<Globe size={20} color={brand.accent} strokeWidth={2.2} />']] }); // only in Grid since 2026-10-22; an ink pill, as the mode selector beside it, since 2026-12-30
// tab.gridCreate.icon retired 2026-11-04 (PR #818): Grid's top-right create button is gone; the FAB (tab.fab.icon) is Grid's create button.
// FIXED by lane K (census-media §31.13): was pinned at 1.99 (#fff on the header's 0.28 black tint over the frame). The tab lays its own shade under the header.
add({ id: 'tab.appHeaderOverlay.title.photoFloor', fg: WHITE, on: 'appHeaderOverlayPhoto', kind: 'text', at: [...TAB_TOP, [FT.appHeader, /overlayTitle: \{[^}]*color: '#fff' \}/], [FT.appHeader, "const overlayBg = transparent ? 'transparent' : 'rgba(0,0,0,0.28)';"]] });

// Measure every pair added since MEASURED was first built.
MEASURED.push(...PAIRS.slice(MEASURED.length).map(measurePair));

test('census-media §31.12: every pair, the tail\'s included, is measured', () => {
  assert.equal(MEASURED.length, PAIRS.length);
  assert.deepEqual(MEASURED.map((m) => m.pair.id), PAIRS.map((p) => p.id));
  assert.ok(PAIRS.length >= 500, `expected >= 500 pairs, got ${PAIRS.length}`);
});

test('census-media §31.12: every file the tail lists is cited by a pair', () => {
  const cited = new Set(PAIRS.flatMap((p) => p.at.map(([file]) => file)));
  for (const file of Object.values(FT)) assert.ok(cited.has(file), `${file} is listed but no pair cites it`);
});

test('census-media §31.12: a pinned pair names the shared file that blocks its fix', () => {
  const unblocked = PAIRS.filter((p) => p.finding !== undefined && !p.at.some(([file]) => SHARED_BLOCKERS.includes(file))).map((p) => p.id);
  assert.deepEqual(unblocked, [], 'a failure inside Media\'s own files must be fixed, not pinned');
});

test('dynamic type (the shipped Media tab): no Text opts out of, or caps, OS font scaling', () => {
  const files: string[] = [];
  walk('src/components/media', files);
  files.push(FT.tab, FT.addGemRoute, FT.mediaViewer); // §31.13: the Grid's full-screen viewer too
  let textElements = 0;
  const offenders: string[] = [];
  for (const file of files) {
    const text = source(file);
    textElements += (text.match(/<Text\b/g) ?? []).length;
    if (/allowFontScaling\s*=\s*\{\s*false\s*\}/.test(text)) offenders.push(`${file}: allowFontScaling={false}`);
    if (/maxFontSizeMultiplier/.test(text)) offenders.push(`${file}: maxFontSizeMultiplier`);
  }
  assert.ok(files.length >= 20, `scanned ${files.length} files`);
  assert.ok(textElements >= 80, `found ${textElements} <Text elements`);
  assert.deepEqual(offenders, []);
});

// ═══ census-media §31.13 — appended at the TAIL so no line cited above moves ═══
//
// Lane K's third pass:
//   1. Unpins the five pairs above (StampButton ×3, EmptyState, AppHeader). Each
//      shared component gains an OPTIONAL prop that Media passes; with the prop
//      absent it renders exactly as before, so no other caller changes.
//   2. Measures the Grid's full-screen viewer, app/media-viewer/[id].tsx, under
//      the same rules, and fixes it in that file (backings and badges) and
//      through StampButton's tone.
//   3. Measures the icon of a message (the title beside it names it).
// The shared sheets opened from Media (CommentsSheet, ShareSheet, — SUPERSEDED by census-media §33: the owner ruled H7 YES on 2026-09-27, and they are measured at the tail —
// GlobalPlacePicker, CreationAssist, PlanPickerController) are not pairs here:
// census-media §31.13 records their measurement and the ruling that §46 does
// not govern them, with the spec text. (That was the case §31.13.6 put to the owner, not a ruling; the owner ruled the other way.)

const MV = FT.mediaViewer;
add({ id: 'gridFeed.emptyState.icon', fg: brand.orange, on: 'ink', kind: 'ui', at: [...EMPTY_STATE, [FT.postcardFan, 'frontOnPaper: { backgroundColor: brand.ink }'], POSTCARD_ICON] });

// ─ The Grid's full-screen viewer ─
// Top bar: the back and mute buttons sit on their own 0.55 ink discs (unchanged; they clear).
const MV_TOP: Needle = [MV, /iconBtn: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.55\)'/];
add({ id: 'mediaViewer.back.photoFloor', fg: WHITE, on: 'mvTopButtonPhoto', kind: 'ui', at: [MV_TOP, [MV, '<ChevronLeft size={25} color="#fff" strokeWidth={2.4} />']] });
add({ id: 'mediaViewer.mute.photoFloor', fg: WHITE, on: 'mvTopButtonPhoto', kind: 'ui', at: [MV_TOP, [MV, '? <VolumeX size={21} color="#fff" strokeWidth={2.2} />'], [MV, ': <Volume2 size={21} color="#fff" strokeWidth={2.2} />']] });
// The words: on the shared shade that rises from the bottom edge (WordsShade), as in Watch. It was a box of 0.71 ink.
const MV_WORDS: Needle[] = [[FT.wordsShade, "export const WORDS_SHADE = ['rgba(20,20,22,0.74)', 'rgba(20,20,22,0.94)'] as const;"], ...SHADE_GROWS, [MV, /<WordsShade(?![^>]*colors=)[^>]*>/]];
add({ id: 'mediaViewer.authorName.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...MV_WORDS, [MV, /authorName: \{[^}]*color: brand\.paper/]] });
add({ id: 'mediaViewer.authorHandle.photoFloor', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'text', at: [...MV_WORDS, [MV, /authorHandle: \{[^}]*color: color\.onInkMute/]] });
add({ id: 'mediaViewer.caption.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...MV_WORDS, [MV, /caption: \{[^}]*color: brand\.paper/]] });
add({ id: 'mediaViewer.placeText.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...MV_WORDS, PLACE_TITLE, [MV, '<PlaceTitle name={post.locationName} width={wordsWidth} />']] });
add({ id: 'mediaViewer.city.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...MV_WORDS, [MV, 'city: { ...voice.button, color: brand.paper },']] });
add({ id: 'mediaViewer.placeQuickActions.link.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...MV_WORDS, [MV, 'variant="dark"'], ...QUICK_LINK] });
add({ id: 'mediaViewer.placeQuickActions.photoFloor', fg: brand.paper, on: 'watchWordsChip', kind: 'text', at: [...MV_WORDS, [MV, 'variant="dark"'], ...QUICK_ACTIONS_DARK] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.locationStamp.words.photoFloor', fg: brand.paper, on: 'locationStampPhoto', kind: 'text', at: [...LOCATION_STAMP, [MV, '<VerifiedLocationStamp locationName={locationName} style={ov.verified} />']] });
add({ id: 'mediaViewer.loading.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'ui', at: [...MV_WORDS, [MV, '<ActivityIndicator accessible accessibilityLabel="Loading" size="small" color={brand.paper} />']] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.avatarRing', fg: W_('0.85'), on: 'watchWordsPhoto', kind: 'decor', at: [[MV, /avatarRing: \{[^}]*borderColor: 'rgba\(255,255,255,0\.85\)'/]] });
// The actions: each on its own dark glass (railGlass), as in Watch, in one row below the words.
const MV_GLASS: Needle[] = [RAIL_GLASS, [MV, 'style={({ pressed }) => [railGlass.button,']];
const MV_STAMP: Needle[] = [RAIL_GLASS_ON, [MV, /<StampButton[^>]*tone="onDark"\s*style=\{\[railGlass\.button, railGlass\.buttonOn,/]]; // stamped or not, the darker glass: the button keeps its own state
add({ id: 'mediaViewer.stampButton.icon.idle.photoFloor', fg: color.onInk, on: 'railGlassOnPhoto', kind: 'ui', at: [...MV_STAMP, STAMP_BUTTON_ICON] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.stampButton.icon.active.photoFloor', fg: color.signal, on: 'railGlassOnPhoto', kind: 'ui', at: [...MV_STAMP, STAMP_BUTTON_ICON, STAMP_ICON_COLOUR] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.stampButton.count.idle.photoFloor', fg: color.onInk, on: 'railGlassOnPhoto', kind: 'text', at: [...MV_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.stampButton.count.active.photoFloor', fg: color.onInk, on: 'railGlassOnPhoto', kind: 'text', at: [...MV_STAMP, STAMP_COUNT_TONE, STAMP_COUNT_ON_DARK] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.comment.photoFloor', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [...MV_GLASS, [MV, '<MessageCircle size={23} color="#fff" strokeWidth={2.1} />']] }); // FIXED by lane K (census-media §31.13)
const MV_BOOKMARK: Needle = [MV, "<Bookmark size={23} color={isSaved ? color.signal : '#fff'} fill={isSaved ? color.signal : 'transparent'}"];
add({ id: 'mediaViewer.save.idle.photoFloor', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [...MV_GLASS, MV_BOOKMARK] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.save.saved.photoFloor', fg: color.signal, on: 'railGlassOnPhoto', kind: 'ui', at: [RAIL_GLASS_ON, [MV, 'isSaved && railGlass.buttonOn'], MV_BOOKMARK] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.counts.photoFloor', fg: brand.paper, on: 'railGlassPhoto', kind: 'text', at: [...MV_GLASS, RAIL_COUNT, [MV, '<Text style={railGlass.count}>{fmtCount(commentCount)}</Text>']] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.creatorStamps.photoFloor', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [RAIL_GLASS, [MV, '<Zap size={19} color="#fff"']] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.share.photoFloor', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [...MV_GLASS, [MV, '<PortavaShareIcon size={30} color="#fff" />']] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.actions.photoFloor', fg: WHITE, on: 'railGlassPhoto', kind: 'ui', at: [...MV_GLASS, [MV, '<Compass size={23} color="#fff" strokeWidth={2.1} />']] }); // FIXED by lane K (census-media §31.13)
// The page: the loading spinner on a badge over the poster, the page dots on a pill over the frame.
add({ id: 'mediaViewer.pageSpinner.photoFloor', fg: color.onInk, on: 'mvSpinnerPhoto', kind: 'ui', at: [[MV, '<View style={tailStyles.spinnerBadge}><ActivityIndicator size="large" color={color.onInk} /></View>'], [MV, "spinnerBadge: { padding: 10, borderRadius: 999, backgroundColor: 'rgba(17,17,15,0.47)' },"]] }); // FIXED by lane K (census-media §31.13)
const MV_DOTS: Needle[] = [[MV, '<View style={tailStyles.dotsPill}>{items.map((_, i) => ('], [MV, /dotsPill: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.87\)'/]];
add({ id: 'mediaViewer.pageDot.active.photoFloor', fg: WHITE, on: 'mvDotsPhoto', kind: 'ui', at: [...MV_DOTS, [MV, /dotActive: \{\s*backgroundColor: '#fff',/]] }); // FIXED by lane K (census-media §31.13)
add({ id: 'mediaViewer.pageDot.inactive.photoFloor', fg: W_('0.35'), on: 'mvDotsPhoto', kind: 'ui', at: [...MV_DOTS, [MV, /dot: \{[^}]*backgroundColor: 'rgba\(255,255,255,0\.35\)'/]] }); // FIXED by lane K (census-media §31.13)
// The "Media not available" state, on the ink screen.
add({ id: 'mediaViewer.unavailable.text', fg: brand.paper, on: 'ink', kind: 'text', at: [[MV, /errText: \{\s*\.\.\.voice\.section, color: brand\.paper,/], [MV, /screen: \{\s*flex: 1,\s*backgroundColor: color\.ink,/]] });
add({ id: 'mediaViewer.unavailable.close', fg: color.onInk, on: 'mvCloseOnInk', kind: 'ui', at: [[MV, '<X size={22} color={color.onInk} strokeWidth={2.4} />'], [MV, /closeBtnInner: \{[^}]*backgroundColor: brand\.dark/]] });

// ─ Shared components drawn inside Media's own layouts that no pass had measured ─
// The image-error fallback. CachedImage and DisplayMediaImage draw MediaFallback when an image
// fails: a box with the caption "Image unavailable" in paper on `haze` (1.19:1). Each Media site
// that shows the caption now passes a `mute` ground (CachedImage's optional fallbackBg, §31.13;
// DisplayMediaImage already had one). Sites that pass fallbackLabel="" show no caption.
const FALLBACK_CAPTION: Needle[] = [[FT.mediaFallback, '[fb.label, { color: caption }]'], [FT.mediaFallback, 'caption = readableOn(typeof ground ==='], [FT.mediaFallback, 'bg ? { backgroundColor: bg } : undefined']]; // paper or ink, whichever reads better on the ground
const CACHED_BG: Needle = [FT.cachedImage, '{...(fallbackBg !== undefined ? { bg: fallbackBg } : {})}'];
for (const [id, file, line] of [
  ['world.gemCard', F.gemCard, '<CachedImage source={{ uri: gem.imageUrl }} style={styles.img} resizeMode="cover" fallbackBg={color.mute} />'],
  ['world.changingNow', F.changing, '<CachedImage source={{ uri: picture }} style={styles.heroImg} resizeMode="cover" fallbackBg={color.mute} />'],
  ['world.contribution', F.contribution, '<CachedImage source={{ uri: draft.media.uri }} style={styles.preview} resizeMode="cover" fallbackBg={color.mute} />'],
  ['world.perspectiveTile', F.tile, '<CachedImage source={{ uri: media.thumbnailUrl }} style={styles.img} resizeMode="cover" fallbackBg={color.mute} />'],
  ['world.experienceMosaic', F.expMosaic, '<CachedImage source={{ uri }} style={styles.heroImg} resizeMode="cover" fallbackBg={color.mute} />'],
  ['world.people', F.people, '<CachedImage source={{ uri: avatarImageUri(c.avatarUrl) ?? undefined }} style={styles.avatar} resizeMode="cover" fallbackBg={color.mute} />'], // PRIV-FIX-3: the avatar source goes through avatarImageUri; the measured style and fallback ground are unchanged
] as const) {
  add({ id: `${id}.imageFallback.caption`, fg: readableOn(color.mute), on: 'mediaFallbackGround', kind: 'text', at: [[file, line], CACHED_BG, ...FALLBACK_CAPTION] }); // FIXED by lane K (census-media §31.13): was 1.19 (paper on haze)
}
add({ id: 'mediaViewer.imageFallback.caption', fg: readableOn(color.ink), on: 'ink', kind: 'text', at: [[MV, '<CachedImage source={{ uri: mediaUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" fallbackBg={color.ink} />'], CACHED_BG, ...FALLBACK_CAPTION] });
add({ id: 'gridTile.imageFallback.caption', fg: readableOn(color.mute), on: 'mediaFallbackGround', kind: 'text', at: [[FT.gridTile, 'resizeMode="cover" fallbackBg={color.mute}'], [FT.mediaFallback, 'bg={fallbackBg}'], ...FALLBACK_CAPTION] }); // FIXED by lane K (census-media §31.13): was 1.19
add({ id: 'imageFallback.dot', fg: 'rgba(250,249,246,0.6)', on: 'mediaFallbackGround', kind: 'decor', at: [[FT.mediaFallback, 'backgroundColor: color.paper, opacity: 0.6 }']] });
// Avatar: with no photo, initials in ink on a `haze` disc (its own ground). The name beside it is the label.
const AVATAR_INITIALS: Needle[] = [[FT.avatar, "initial: { ...t.small, fontWeight: '700', color: color.ink },"], [FT.avatar, /fallback: \{\s*backgroundColor: color\.haze,/]];
for (const [id, file] of [['watch', FT.watchOverlay], ['gems', FT.gemsOverlay], ['viewer', F.viewer], ['mediaViewer', MV]] as const) {
  add({ id: `${id}.avatar.initials`, fg: color.ink, on: 'haze', kind: 'text', at: [[file, '<Avatar'], ...AVATAR_INITIALS] });
}
// GemContributeSection, inside the action rail's "Update this gem" panel: its own ink card.
const GEM_CARD: Needle[] = [[F.actionPanels, '<GemContributeSection'], [FT.gemContribute, 'card: { backgroundColor: brand.ink,']];
const GEM_CHIP: Needle[] = [...GEM_CARD, [FT.gemContribute, /chip: \{[^}]*backgroundColor: brand\.inkLine \},/], [FT.gemContribute, 'fg = isDoneThis ? brand.ink : brand.paper;']];
const GEM_CHIP_DONE: Needle[] = [...GEM_CARD, [FT.gemContribute, 'chipDone: { backgroundColor: brand.orange },'], [FT.gemContribute, 'fg = isDoneThis ? brand.ink : brand.paper;']];
add({ id: 'railPanel.gemContribute.title', fg: brand.paper, on: 'brandInk', kind: 'text', at: [...GEM_CARD, [FT.gemContribute, 'title: { ...voice.section, color: brand.paper },']] });
add({ id: 'railPanel.gemContribute.subtitle', fg: brand.onInk, on: 'brandInk', kind: 'text', at: [...GEM_CARD, [FT.gemContribute, /subtitle: \{[^}]*color: brand\.onInk,/]] });
add({ id: 'railPanel.gemContribute.signedOut', fg: brand.paper, on: 'brandInk', kind: 'text', at: [...GEM_CARD, [FT.gemContribute, '<Text style={styles.feedback}>Sign in to share an update.</Text>'], [FT.gemContribute, '<Lock size={18} strokeWidth={2.3} color={brand.paper} />']] });
add({ id: 'railPanel.gemContribute.chip', fg: brand.paper, on: 'brandInkLine', kind: 'text', at: [...GEM_CHIP, [FT.gemContribute, '<Text style={[styles.chipText, { color: fg }]}>']] });
add({ id: 'railPanel.gemContribute.chip.mark', fg: brand.paper, on: 'brandInkLine', kind: 'ui', at: [...GEM_CHIP, [FT.gemContribute, '<Mark size={18} strokeWidth={2.3} color={fg} />']] });
add({ id: 'railPanel.gemContribute.chip.done', fg: brand.ink, on: 'signalFill', kind: 'text', at: [...GEM_CHIP_DONE, [FT.gemContribute, '<Text style={[styles.chipText, { color: fg }]}>']] });
add({ id: 'railPanel.gemContribute.chip.doneFill', fg: brand.orange, on: 'brandInk', kind: 'ui', at: GEM_CHIP_DONE });
add({ id: 'railPanel.gemContribute.spinner', fg: brand.paper, on: 'brandInkLine', kind: 'ui', at: [...GEM_CHIP, [FT.gemContribute, '<ActivityIndicator size="small" color={fg} />']] });
add({ id: 'railPanel.gemContribute.feedback', fg: brand.paper, on: 'brandInk', kind: 'text', at: [...GEM_CARD, [FT.gemContribute, /feedback: \{[^}]*color: brand\.paper,/]] });
add({ id: 'railPanel.gemContribute.error', fg: brand.accent, on: 'brandInk', kind: 'text', at: [...GEM_CARD, [FT.gemContribute, 'feedbackError: { color: brand.accent },']] });

// ─ Lane K pass 4 (census-media §31.13) ─
// The gems rail's comment and save controls were colour emoji (💬, 🔖/🏷), whose colours come from
// the platform font and could not be measured. They are now lucide glyphs in source colours, as on
// the Watch rail and the Grid viewer: gems.rail.icons and gems.rail.saved above.
// CreationAssist, inline in the add-gem sheet: a soft block with its matches on white, and a soft or pale red notice. The
// sheet passes quietColor={brand.secondary}; CreationAssist hands it to CorrectionBanner (dismissColor) and to
// EntitySuggestionRow (reasonColor). The banner's accept button is not drawn here (no accept handler).
const ASSIST: Needle = [FT.addGem, 'onPickExisting={pickExistingGem} quietColor={brand.secondary}'];
const ASSIST_CARD: Needle = [FT.creationAssist, /dupCard: \{[^}]*backgroundColor: brand\.soft,/], ASSIST_LIST: Needle[] = [ASSIST, [FT.creationAssist, 'dupList: { backgroundColor: brand.paper,'], [FT.creationAssist, '<EntitySuggestionRow']];
const BANNER_ACCENT: Needle = [FT.correctionBanner, "const accent = tone === 'error' ? DANGER : brand.ink;"], BANNER_ICON: Needle = [FT.correctionBanner, '<AlertCircle size={iconToken.s22} strokeWidth={2.3} color={accent} />'];
// What is only advice stands on soft, what is wrong on pale red. The banner has no outline any more: its ground and the colour of its icon tell the two apart, so the icon is a state mark now.
for (const [tone, on, accent, ...ground] of [
  ['warning', 'brandSoft', brand.ink, [FT.correctionBanner, /banner: \{[^}]*backgroundColor: brand\.soft \}/]],
  ['error', 'dangerGround', GEM_DANGER, [FT.correctionBanner, "[styles.banner, tone === 'error' && styles.wrong]"], [FT.correctionBanner, 'wrong: { backgroundColor: DANGER_GROUND },'], [FT.formKit, `export const DANGER = '${GEM_DANGER}';`], [FT.formKit, "export const DANGER_GROUND = '#FCEEED';"]],
] as ReadonlyArray<readonly [tone: string, on: SurfaceId, accent: string, ...ground: Needle[]]>) {
  add({ id: `addGem.creationAssist.bannerMessage.${tone}`, fg: brand.ink, on, kind: 'text', at: [ASSIST, ...ground, [FT.correctionBanner, /message: \{[^}]*color: brand\.ink,/]] });
  add({ id: `addGem.creationAssist.bannerIcon.${tone}`, fg: accent, on, kind: 'ui', at: [ASSIST, ...ground, BANNER_ACCENT, BANNER_ICON] });
  add({ id: `addGem.creationAssist.bannerDismiss.${tone}`, fg: brand.secondary, on, kind: 'ui', at: [ASSIST, ...ground, [FT.creationAssist, '{...(quietColor !== undefined ? { dismissColor: quietColor } : {})}'], [FT.correctionBanner, 'color={dismissColor ?? color.mute}']] }); // FIXED by lane K (census-media §31.13): was `faint`, 2.88
}
add({ id: 'addGem.creationAssist.header', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [ASSIST, ASSIST_CARD, [FT.creationAssist, /dupHeaderText: \{[^}]*color: brand\.ink,/]] }); add({ id: 'addGem.creationAssist.headerIcon', fg: brand.ink, on: 'brandSoft', kind: 'decor', at: [ASSIST_CARD, [FT.creationAssist, '<Copy size={iconToken.s22} strokeWidth={2.3} color={brand.ink} />']] });
add({ id: 'addGem.creationAssist.seeAll', fg: brand.ink, on: 'paper', kind: 'text', at: [ASSIST, [FT.creationAssist, '<Text style={[people.actText, styles.secondText]}>'], [FT.creationAssist, 'second: { backgroundColor: brand.paper },'], [FT.creationAssist, 'secondText: { color: brand.ink },']] });
add({ id: 'addGem.creationAssist.keepCreating', fg: brand.paper, on: 'brandInk', kind: 'text', at: [ASSIST, [FT.creationAssist, '<Text style={people.actText}>Keep creating</Text>'], [FT.formKit, /act: \{[^}]*backgroundColor: brand\.ink,/], [FT.formKit, /actText: \{[^}]*color: brand\.paper \}/]] });
// The rows on white, and on soft while one is pressed.
const ROW_PRESSED: Needle[] = [...ASSIST_LIST, [FT.entityRow, '(active || pressed) && rowLook.rowActive'], [FT.rowLook, 'rowActive: { backgroundColor: brand.soft },']];
for (const [state, on, ground] of [['', 'paper', ASSIST_LIST], ['.pressed', 'brandSoft', ROW_PRESSED]] as const) {
  add({ id: `addGem.creationAssist.rowTitle${state}`, fg: brand.ink, on, kind: 'text', at: [...ground, [FT.entityRow, '<Text style={rowLook.title}'], [FT.rowLook, /title: \{[^}]*color: brand\.ink,/]] });
  add({ id: `addGem.creationAssist.rowSubtitle${state}`, fg: color.mute, on, kind: 'text', at: [...ground, [FT.entityRow, '<Text style={rowLook.subtitle}'], [FT.rowLook, /subtitle: \{[^}]*color: color\.mute,/]] });
  add({ id: `addGem.creationAssist.duplicateReason${state}`, fg: brand.secondary, on, kind: 'text', at: [...ground, [FT.creationAssist, '{...(quietColor !== undefined ? { reasonColor: quietColor } : {})}'], [FT.entityRow, '[rowLook.subtitle, { color: reasonColor }]']] }); // FIXED by lane K (census-media §31.13): was `faint`, 2.88
}
const ROW_TAG: Needle[] = [[FT.rowLook, /tag: \{[^}]*backgroundColor: brand\.soft \}/], [FT.rowLook, /tagText: \{[^}]*color: brand\.ink \}/]];
add({ id: 'addGem.creationAssist.rowBadge', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [ASSIST, [FT.entityRow, '<View key={b.id} style={rowLook.tag}'], ...ROW_TAG] });
add({ id: 'addGem.creationAssist.rowFresh', fg: brand.ink, on: 'brandSoft', kind: 'text', at: [ASSIST, [FT.entityRow, /<View style=\{rowLook\.tag\}>\s*<Text style=\{rowLook\.tagText\}[^>]*>\s*\{fresh\}/], ...ROW_TAG] });
add({ id: 'addGem.creationAssist.rowIcon', fg: brand.ink, on: 'paper', kind: 'decor', at: [...ASSIST_LIST, [FT.entityRow, '<EntityIcon entityType={suggestion.entityType} />'], [FT.entityIcon, 'tint = brand.ink,']] });

// Measure every pair added since the last push.
MEASURED.push(...PAIRS.slice(MEASURED.length).map(measurePair));

test('census-media §31.13: no pair is pinned, and every StampButton on a Media surface passes the dark tone', () => {
  assert.deepEqual(PAIRS.filter((p) => p.finding !== undefined).map((p) => p.id), []);
  // All four sit on a dark backing, where the default `mute` count cannot reach 4.5:1.
  const callers: string[] = [F.viewer, FT.gemsOverlay, FT.gridTile, MV];
  for (const file of callers) {
    const calls = source(file).match(/<StampButton\b[^>]*/g) ?? [];
    assert.equal(calls.length, 1, `${file}: expected one StampButton`);
    assert.match(calls[0], /tone="onDark"/, `${file}: a StampButton on a dark backing must pass tone="onDark"`);
  }
  const shipped: string[] = [];
  walk('src/components/media', shipped);
  const unlisted = shipped.filter((f) => /<StampButton\b/.test(source(f)) && !callers.includes(f));
  assert.deepEqual(unlisted, [], 'a new StampButton on a Media surface must be measured and given the tone its ground needs');
});

// ═══ census-media §33 (lane T, H7) — appended at the TAIL so no line cited above moves ═══
//
// The owner ruled H7 YES on 2026-09-27: "Include comments, share, place picker,
// and plan picker in Media's contrast requirement." The four shared sheets, and
// the DisambiguationSheet that CreationAssist opens from the add-gem sheet, are
// now MEASURED surfaces: every text and state pair they paint as they render
// when opened from Media, including the shared components drawn inside their
// own layouts, asserted like every pair above (same helpers, thresholds,
// needles and `decor` rules; no large-text relief).
//
// The pairs live in src/theme/__tests__/sharedSheetContrast.pairs.ts, because
// the design-system regression guard reads the same list: the fix is in the
// design system (tokens.signalStrong and tokens.muteStrong, and the shared
// components moved onto them or onto mute), not in Media's files, and that
// guard measures every other consumer of each change before and after.
// OS-drawn UI the sheets hand off to (Alert dialogs, the OS share sheet, the
// native date and time picker) is not in the source and is not paired.
import { MEDIA_SHEET_PAIRS, SF, SHEET_SURFACES, NESTED_SURFACES, SF_NESTED } from '../../../theme/__tests__/sharedSheetContrast.pairs.ts';

for (const p of MEDIA_SHEET_PAIRS) add({ id: `sheets.${p.id}`, fg: p.fg, on: p.on, kind: p.kind, at: p.at });

// Measure every pair added since the last push.
MEASURED.push(...PAIRS.slice(MEASURED.length).map(measurePair));

/** The five sheets and every file they draw from, less the token module (read through `color`). */
const SHEET_FILES: readonly string[] = Object.values(SF).filter((f) => f !== SF.tokens);

test('census-media §33: the shared sheets Media opens are measured surfaces, and every file they draw from is cited', () => {
  const sheet = MEASURED.filter((m) => m.pair.id.startsWith('sheets.'));
  assert.equal(sheet.length, MEDIA_SHEET_PAIRS.length, 'every sheet pair is measured');
  assert.ok(sheet.length >= 150, `expected >= 150 sheet pairs, got ${sheet.length}`);
  // Each of the five is reached from a Media surface, and the needle says where.
  for (const opener of ['src/components/media/MediaCommentSheet.tsx', 'src/components/media/AddGemForm.tsx', 'src/features/media/components/MediaActionRail.tsx', 'src/platform/input-assistance/creation/CreationAssist.tsx']) {
    assert.ok(sheet.some((m) => m.pair.at.some(([file]) => file === opener)), `${opener}: no pair says the sheet is opened from here`);
  }
  assert.ok(source('src/components/media/WatchItemOverlay.tsx').includes('<ShareSheet'), 'Watch opens the ShareSheet');
  assert.ok(source('src/features/media/components/MediaActionPanels.tsx').includes('<ShareSheet'), 'the World shell opens the ShareSheet');
  const cited = new Set(sheet.flatMap((m) => m.pair.at.map(([file]) => file)));
  for (const file of SHEET_FILES) assert.ok(cited.has(file), `${file} is listed but no pair cites it`);
  // Asserted, not pinned: every non-decor sheet pair meets its bar (the AA test above covers them too).
  assert.deepEqual(sheet.filter((m) => m.pair.finding !== undefined).map((m) => m.pair.id), []);
  assert.deepEqual(sheet.filter((m) => m.threshold !== null && m.ratio < m.threshold).map((m) => `${m.pair.id}: ${m.ratio.toFixed(2)}`), []);
});

test('census-media §33: dynamic type — no Text in the shared sheets opts out of, or caps, OS font scaling', () => {
  // Avatar's monogram opts out of scaling so it cannot overflow its disc: Avatar's own app-wide
  // choice, recorded in §31.13.5 item 2; the name beside it scales. It is the only exception.
  const files = SHEET_FILES.filter((f) => f !== SF.avatar);
  let textElements = 0;
  const offenders: string[] = [];
  for (const file of files) {
    const text = source(file);
    textElements += (text.match(/<Text\b/g) ?? []).length;
    if (/allowFontScaling\s*=\s*\{\s*false\s*\}/.test(text)) offenders.push(`${file}: allowFontScaling={false}`);
    if (/maxFontSizeMultiplier/.test(text)) offenders.push(`${file}: maxFontSizeMultiplier`);
  }
  assert.ok(files.length >= 15, `scanned ${files.length} files`);
  assert.ok(textElements >= 100, `found ${textElements} <Text elements`);
  assert.deepEqual(offenders, []);
});

// ═══ census-media §34 — the flag-ON Watch surfaces (owner decision F2) ═══════
// Appended at the TAIL so no line cited above moves. MEDIA_WATCH_CONTEXT_OVERLAY_ENABLED
// (3341) and MEDIA_WATCH_TAP_TO_PLAY_ENABLED (3342) paint seven new things over a
// frame; each is measured, under the same rules, on the backing it sits on. Both
// flags are seeded OFF, so none of these is on a surface anyone sees until an
// owner flips it — which is why they are measured now, before that decision.
// The tap-to-play mark sits on a 0.71 ink badge over the frame: the same layers
// as `videoFailurePhoto`, so that surface is reused rather than duplicated.
// The Compass pill is opaque paper, the only one of the rail; the place header is the place title of Watch (PlaceWords) with a hint below it.
const TAP_BADGE: Needle = [FT.feedList, "paddingVertical: 12, borderRadius: radius.md, backgroundColor: 'rgba(20,20,22,0.71)' },"];
const COMPASS_PILL: Needle = [FT.watchOverlay, /compassBtn: \{[^}]*backgroundColor: brand\.paper \}/];
add({ id: 'watch.context.compass.icon', fg: color.ink, on: 'paper', kind: 'ui', at: [COMPASS_PILL, [FT.watchOverlay, '<Compass size={24} color={color.ink} strokeWidth={2.2} />']] });
add({ id: 'watch.context.compass.label', fg: brand.ink, on: 'paper', kind: 'text', at: [COMPASS_PILL, [FT.watchOverlay, /compassLabel: \{[^}]*color: brand\.ink,/]] });
add({ id: 'watch.context.placeName.photoFloor', fg: brand.paper, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, PLACE_TITLE, [FT.watchOverlay, /const body = <PlaceWords place=\{place\} width=\{width\} hint=/]] });
add({ id: 'watch.context.placeHint.photoFloor', fg: color.onInkMute, on: 'watchWordsPhoto', kind: 'text', at: [...WATCH_WORDS, [FT.watchOverlay, /placeHint: \{[^}]*color: color\.onInkMute,/]] });
add({ id: 'watch.tapToPlay.label.photoFloor', fg: WHITE, on: 'videoFailurePhoto', kind: 'text', at: [TAP_BADGE, [FT.feedList, "label: { fontSize: 13, fontWeight: '700', color: '#fff' },"]] });
add({ id: 'watch.tapToPlay.icon.photoFloor', fg: WHITE, on: 'videoFailurePhoto', kind: 'ui', at: [TAP_BADGE, [FT.feedList, '<Play size={26} color="#fff" fill="#fff" />']] });
MEASURED.push(...PAIRS.slice(MEASURED.length).map(measurePair));

// ═══ census-media §33.13 — the nested sheets, appended at the TAIL ═══
// The four sheets the comment sheet opens from inside itself, and what ReportSheet opens for a
// safety photo, are Media-flow surfaces under H7 (the owner: "Shared ownership does not exclude a
// surface users encounter in the Media flow"). Their pairs are in the same fixture and were added
// to MEDIA_SHEET_PAIRS before this module evaluated, so the loop above measured them; this block
// checks that they are there, that their files are cited, and that none of their Text caps scaling.
const NESTED_PREFIXES = ['sheets.tagPreview.', 'sheets.profilePreview.', 'sheets.likers.', 'sheets.report.'] as const;
const NESTED_FILES: readonly string[] = Object.values(SF_NESTED);

test('census-media §33.13: the nested sheets the comment sheet opens are measured surfaces, and every file they draw from is cited', () => {
  const nested = MEASURED.filter((m) => NESTED_PREFIXES.some((p) => m.pair.id.startsWith(p)));
  for (const p of NESTED_PREFIXES) assert.ok(nested.some((m) => m.pair.id.startsWith(p)), `no pair measures ${p}`);
  assert.ok(nested.length >= 90, `expected >= 90 nested-sheet pairs, got ${nested.length}`);
  // Each is opened from inside the comment sheet, and the needle says where.
  for (const [opener, needle] of [
    ['src/components/CommentsSheet.tsx', '<ProfilePreviewCard'],
    ['src/components/CommentsSheet.tsx', '<EngagementUserListSheet'],
    ['src/components/CommentsSheet.tsx', '<ReportSheet'],
    ['src/components/RichText.tsx', '<TagPreviewSheet'],
    ['src/components/ReportSheet.tsx', '<MediaPickerButton'],
    ['src/components/ReportSheet.tsx', '<MediaAttachmentTray'],
    ['src/components/ui/MediaPickerButton.tsx', '<MediaSourceSheet'],
  ] as const) {
    assert.ok(nested.some((m) => m.pair.at.some(([file, n]) => file === opener && n === needle)), `${opener}: no pair anchors ${needle}`);
  }
  const cited = new Set(nested.flatMap((m) => m.pair.at.map(([file]) => file)));
  for (const file of NESTED_FILES) assert.ok(cited.has(file), `${file} is listed but no pair cites it`);
  // Over the picked photo, the tray's marks are floors, as every photo pair above is.
  assert.ok(nested.filter((m) => m.floor).length >= 7, 'the attachment tray is floored over any photo');
  assert.ok(Object.keys(NESTED_SURFACES).every((k) => Object.prototype.hasOwnProperty.call(S_TAIL, k)), 'every nested ground is a surface here');
  assert.deepEqual(nested.filter((m) => m.pair.finding !== undefined).map((m) => m.pair.id), []);
  assert.deepEqual(nested.filter((m) => m.threshold !== null && m.ratio < m.threshold).map((m) => `${m.pair.id}: ${m.ratio.toFixed(2)}`), []);
});

/** The header, the rows, the buttons and the messages of these sheets, and the passport page of a person, are written once and drawn by all of them: their words are scanned there. */
const NESTED_PARTS = ['src/components/ui/SheetParts.tsx', 'src/components/interaction/PersonPassport.tsx'] as const;
/** The one exception: the two machine-readable lines of the passport page. They are a pattern of 34 columns as wide as the page, no words, and a screen reader does not see them. */
const PASSPORT_PATTERN = /<View aria-hidden [^>]*>\s*\{machineReadable\([^)]*\)\.map\(line => \([\s\S]*?<\/View>/;

test('census-media §33.13: dynamic type — no Text in the nested sheets opts out of, or caps, OS font scaling', () => {
  let textElements = 0;
  const offenders: string[] = [];
  for (const part of NESTED_PARTS) assert.ok(NESTED_FILES.some((file) => source(file).includes(`${part.split('/').pop()}'`)), `${part} is drawn by no nested sheet`);
  assert.match(source(NESTED_PARTS[1]), PASSPORT_PATTERN, 'the pattern this test leaves out is still hidden from a screen reader');
  for (const file of [...NESTED_FILES, ...NESTED_PARTS]) {
    const text = source(file).replace(PASSPORT_PATTERN, '');
    // A line of words is a Text of the sheet's own, or a part of the kit that draws it.
    textElements += (text.match(/<(?:Text|Sheet(?:Header|Row|Button|Label|Message)|PersonPassport)\b/g) ?? []).length;
    if (/allowFontScaling\s*=\s*\{\s*false\s*\}/.test(text)) offenders.push(`${file}: allowFontScaling={false}`);
    if (/maxFontSizeMultiplier/.test(text)) offenders.push(`${file}: maxFontSizeMultiplier`);
  }
  assert.ok(textElements >= 60, `found ${textElements} <Text elements`);
  assert.deepEqual(offenders, []);
});

// ═══ census-media §51 (MD162) — appended at the TAIL so no line cited above moves ═══
// The NOW dashboard's crowd-flow band (components/CrowdFlowCard.tsx): ink on the orange of what is live now, and its
// FreshnessBadge on a dark pill of its own. Each pair is tied to the band's source by a needle, so a colour change there
// turns this file red.
const F_FLOW = 'src/features/media/components/CrowdFlowCard.tsx';
const FLOW_BAND: Needle = [F_FLOW, 'card: { backgroundColor: brand.orange'];
add({ id: 'nightFlow.heading', fg: brand.ink, on: 'orange', kind: 'text', at: [FLOW_BAND, [F_FLOW, 'heading: { ...voice.section, color: brand.ink']] });
add({ id: 'nightFlow.zoneName', fg: brand.ink, on: 'orange', kind: 'text', at: [FLOW_BAND, [F_FLOW, 'zoneName: { color: brand.ink']] });
add({ id: 'nightFlow.count', fg: brand.ink, on: 'orange', kind: 'text', at: [FLOW_BAND, [F_FLOW, 'count: { color: brand.ink, fontSize: 17']] });
add({ id: 'nightFlow.toward', fg: brand.ink, on: 'orange', kind: 'ui', at: [FLOW_BAND, [F_FLOW, '<ArrowDown size={34} color={brand.ink}']] });
add({ id: 'nightFlow.sentence', fg: brand.ink, on: 'orange', kind: 'text', at: [FLOW_BAND, [F_FLOW, 'sentence: { color: brand.ink, fontSize: 17']] });
add({ id: 'nightFlow.freshness.text', fg: color.onInk, on: 'freshPillOnOrange', kind: 'text', at: [FRESH_TEXT, FRESH_PILL, FLOW_BAND, [F_FLOW, '<FreshnessBadge onPhoto freshness={end.freshness}']] });
for (const [k, v] of Object.entries(FRESHNESS_COLOR)) {
  add({ id: `nightFlow.freshness.dot.${k}`, fg: v, on: 'freshPillOnOrange', kind: 'ui', at: [...FRESH_DOT, FRESH_PILL, FLOW_BAND] });
}
MEASURED.push(...PAIRS.slice(MEASURED.length).map(measurePair));

test('census-media §51: the night-flow band is a measured surface, and every pair on it clears AA', () => {
  const flow = MEASURED.filter((m) => m.pair.id.startsWith('nightFlow.'));
  assert.ok(flow.length >= 6 + Object.keys(FRESHNESS_COLOR).length, `expected the card's pairs, got ${flow.length}`);
  assert.deepEqual(flow.filter((m) => m.threshold !== null && m.ratio < m.threshold).map((m) => `${m.pair.id}: ${m.ratio.toFixed(2)}`), []);
  assert.equal(MEASURED.length, PAIRS.length);
});

// ═══ The redesign of 2026-12-30 — what it drew beside the elements measured above, appended at the TAIL ═══
// Messages, notices, the ways on at the end of a list, and spinners, each in a file that already had pairs.
const UNREAD_NOTE: Needle = [MV, /box: \{[^}]*backgroundColor: 'rgba\(17,17,15,0\.87\)' \}/]; // the same layers as the pill under the page dots
add({ id: 'mediaViewer.unread.text.photoFloor', fg: color.onInk, on: 'mvDotsPhoto', kind: 'text', at: [UNREAD_NOTE, [MV, 'text: { ...voice.card, color: color.onInk,']] });
add({ id: 'mediaViewer.unread.again', fg: brand.ink, on: 'signalFill', kind: 'text', at: [[MV, /again: \{[^}]*backgroundColor: brand\.orange,/], [MV, 'retry: { ...voice.button, color: brand.ink },']] });
add({ id: 'imageFallback.retry', fg: color.paper, on: 'brandInk', kind: 'text', at: [[FT.mediaFallback, /retry: \{[^}]*backgroundColor: brand\.ink,/], [FT.mediaFallback, 'retryText: { ...t.small, color: color.paper,']] });
const GRID_PAGE: Needle = [FT.gridFeed, /container: \{\s*flex: 1,\s*backgroundColor: color\.paper,/];
add({ id: 'gridFeed.firstPost', fg: brand.secondary, on: 'paper', kind: 'text', at: [GRID_PAGE, [FT.gridFeed, /first: \{[^}]*color: brand\.secondary,/]] });
add({ id: 'gridFeed.notice', fg: color.ink, on: 'paper', kind: 'text', at: [GRID_PAGE, [FT.gridFeed, 'notice: { ...typography.body, color: color.ink,']] });
add({ id: 'gridFeed.more', fg: brand.paper, on: 'ink', kind: 'text', at: [[FT.gridFeed, 'title={pageLabel} look="ink"'], [FT.roundButton, 'ink: { ground: brand.ink, words: brand.paper }'], ROAM_BUTTON_WORDS] });
add({ id: 'gridTile.playMark.photoFloor', fg: brand.paper, on: 'gridDurationPhoto', kind: 'ui', at: [[FT.gridTile, /duration: \{[^}]*backgroundColor: 'rgba\(20,20,22,0\.62\)',/], [FT.gridTile, '<Play size={11} color={brand.paper} fill={brand.paper} strokeWidth={2.2} />']] });
add({ id: 'watchFeed.continuation.text', fg: brand.paper, on: 'ink', kind: 'text', at: [[FT.watchFeed, /continuation: \{[^}]*backgroundColor: color\.ink,/], [FT.watchFeed, /continuationText: \{[^}]*color: brand\.paper,/]] });
add({ id: 'watchFeed.continuation.button', fg: brand.ink, on: 'signalFill', kind: 'text', at: [[FT.watchFeed, '<RoundButton title={pageLabel} accessibilityLabel={pageLabel}'], [FT.roundButton, "look = 'main'"], [FT.roundButton, 'main: { ground: brand.orange, words: brand.ink }'], ROAM_BUTTON_WORDS] });
// The same button among those of the place, on a screen whose rail has no room for it.
const COMPASS_LEAD: Needle = [FT.watchOverlay, /compassLead: \{[^}]*backgroundColor: brand\.paper \}/];
add({ id: 'watch.context.compass.lead.icon', fg: color.ink, on: 'paper', kind: 'ui', at: [COMPASS_LEAD, [FT.watchOverlay, '<Compass size={19} color={color.ink} strokeWidth={2.4} />']] });
add({ id: 'watch.context.compass.lead.label', fg: brand.ink, on: 'paper', kind: 'text', at: [COMPASS_LEAD, [FT.watchOverlay, /compassLeadLabel: \{[^}]*color: brand\.ink \}/]] });
const MENU_FAILED: Needle[] = [[FT.moreMenu, /failed: \{[^}]*backgroundColor: DANGER_GROUND,/], [FT.formKit, `export const DANGER = '${GEM_DANGER}';`], [FT.formKit, "export const DANGER_GROUND = '#FCEEED';"]];
add({ id: 'moreMenu.failed.text', fg: GEM_DANGER, on: 'dangerGround', kind: 'text', at: [...MENU_FAILED, [FT.moreMenu, 'failedText: { ...field.error,'], [FT.formKit, /error: \{[^}]*color: DANGER \},/]] });
add({ id: 'moreMenu.failed.icon', fg: GEM_DANGER, on: 'dangerGround', kind: 'ui', at: [...MENU_FAILED, [FT.moreMenu, '<CircleAlert size={21} color={DANGER} strokeWidth={2.3} />']] });
add({ id: 'moreMenu.pending.spinner', fg: brand.ink, on: 'paper', kind: 'ui', at: [...MORE_SHEET, [FT.moreMenu, '<ActivityIndicator size="small" color={brand.ink} />']] });
add({ id: 'gems.moreMenu.icon', fg: color.ink, on: 'paperRaised', kind: 'decor', at: [GEMS_MENU, [FT.gemsOverlay, '<TriangleAlert size={18} color={color.ink} strokeWidth={2.2} />']] });
add({ id: 'panels.spinner', fg: color.mute, on: 'paper', kind: 'ui', at: [RAIL_SHEET, [F.actionPanels, '<ActivityIndicator size="small" color={color.mute} />']] });
add({ id: 'failedUploads.spinner', fg: color.onInk, on: 'ink', kind: 'ui', at: [[F.failedUploads, '<ActivityIndicator accessible color={color.onInk} accessibilityLabel="Requesting upload retry"']] });
add({ id: 'search.clear.icon', fg: color.onInk, on: 'pill10', kind: 'ui', at: [SEARCH_FIELD, [F.search, '<X size={16} color={color.onInk} strokeWidth={2.6} />']] });
add({ id: 'addGem.mediaPicker.mark', fg: brand.ink, on: 'signalFill', kind: 'ui', at: [[FT.addGem, '<TicketShape width={112} height={78} tilted />'], [FT.addGem, '<Camera size={38} strokeWidth={2.1} color={brand.ink} />']] });
add({ id: 'addGem.trips.spinner', fg: brand.ink, on: 'paper', kind: 'ui', at: [...ADD_GEM_SHEET, [FT.addGem, '<ActivityIndicator size="small" color={brand.ink} style={s.spinner} />']] });
// RouteItPlaceSheet: the line that says what the photograph shows, and the two orange marks beside words that say the same.
add({ id: 'routeIt.photoNote.photoFloor', fg: brand.paper, on: 'routeItWords', kind: 'text', at: [...ROUTE_WORDS, [FT.routeIt, '<PhotoWords line={null} city={where} />'], ['src/components/place/PhotoWords.tsx', /small: \{[^}]*color: brand\.paper \}/]] });
add({ id: 'routeIt.titleMark.photoFloor', fg: brand.accent, on: 'routeItPhoto', kind: 'decor', at: [ROUTE_PHOTO, ROUTE_EVEN, [FT.routeIt, '<Navigation size={19} strokeWidth={2.4} color={brand.accent} />']] });
add({ id: 'routeIt.placeMark.photoFloor', fg: brand.accent, on: 'routeItWords', kind: 'decor', at: [...ROUTE_WORDS, [FT.routeIt, '<MapPin size={18} strokeWidth={2.4} color={brand.accent} />']] });
// RoamExtraTile: what the picture of a ticket is, on a white pill whatever kind of picture it is.
const SOURCE_BADGE = 'src/components/visuals/ImageSourceBadge.tsx';
add({ id: 'roamExtra.source', fg: brand.ink, on: 'paper', kind: 'text', at: [[FT.roamExtra, '<ImageSourceBadge'], [FT.roamExtra, 'sourcePill: { backgroundColor: brand.paper,'], [SOURCE_BADGE, 'bs.pillNote, style]'], [SOURCE_BADGE, /pillText: \{[^}]*color: brand\.ink,/]] });
MEASURED.push(...PAIRS.slice(MEASURED.length).map(measurePair));
