/**
 * YearbookScreen — the per-year Passport surface (spec §9 / Phase 9
 * "Intelligence": Travel DNA, yearbook, deeper Experience Graph).
 *
 * Renders the server's owner-private Yearbook projection
 * (`getPassportYearbook()` → `GET /api/passport/me/yearbook`): each year the
 * traveller has history for becomes a card of explainable LINES aggregated from
 * material that already exists elsewhere in the Passport — journeys, stamps,
 * memories and Travel DNA.
 *
 * TWO RULES THIS SCREEN EXISTS TO HONOUR
 * --------------------------------------
 *  1. NO UNEXPLAINED NUMBER. Every line renders its server-supplied evidence
 *     underneath the claim. A line that somehow arrived without evidence is not
 *     rendered at all rather than shown as a bare assertion — the screen would
 *     otherwise be the one place a number could appear unbacked.
 *  2. TRUTH BOUNDARY (§37). Each line carries `basis`. An `inferred` line (a
 *     Travel DNA shift) is drawn with an explicit "Inferred" pill and an
 *     "inferred, not recorded" evidence heading; an `observed` line is labelled
 *     as coming from records. A prediction is never dressed as an observation.
 *
 * PRIVACY (§23 / TABLE 25): every place here is COARSE — country and city names
 * only, exactly as the projection already carries them. There are no
 * coordinates in this payload and this screen renders none. All filtering
 * (blocked companions, private trips, hidden memories, suppressed DNA axes) is
 * already done server-side; the screen re-derives nothing (§30).
 *
 * The yearbook is the OWNER's own — it is not a viewer surface — so there is no
 * target-user prop and no share affordance here.
 */
import React from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import {
  BookOpen,
  Lock,
  MapPin,
  RotateCcw,
  Route as RouteIcon,
  Stamp,
  Images,
  Sparkles,
  TriangleAlert,
} from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { sceneFor } from '../../components/trips/TripPass.tsx';
import { BOOK_PAD, BookPage, BookWaiting } from './book.tsx';
import { useYearbook, type UseYearbookResult } from './useYearbook.ts';
import type {
  YearbookCollection,
  YearbookExclusion,
  YearbookLine,
  YearbookLineKind,
  YearbookYear,
} from '../../services/passportProjection.ts';

// ── Line presentation ────────────────────────────────────────────────────────

const KIND_ICON: Record<YearbookLineKind, typeof MapPin> = {
  places: MapPin,
  journey: RouteIcon,
  stamp_milestone: Stamp,
  memories: Images,
  dna_shift: Sparkles,
};

const KIND_LABEL: Record<YearbookLineKind, string> = {
  places: 'Places',
  journey: 'Journey',
  stamp_milestone: 'Milestone',
  memories: 'Memories',
  dna_shift: 'Travel DNA',
};

/**
 * The evidence block. Its heading states WHAT KIND of claim this is, so an
 * inference can never read as a record (§37).
 */
function Evidence({ line }: { line: YearbookLine }) {
  const inferred = line.basis === 'inferred';
  return (
    <View style={[s.evidence, inferred && s.evidenceInferred]}>
      <Text style={s.evidenceLabel}>
        {inferred ? 'Inferred from' : 'From your records'}
      </Text>
      {line.evidence.map((e, i) => (
        <Text key={i} style={s.evidenceItem} testID={`yearbook-evidence-${line.key}-${i}`}>
          • {e}
        </Text>
      ))}
    </View>
  );
}

function YearLine({ line }: { line: YearbookLine }) {
  const Glyph = KIND_ICON[line.kind] ?? MapPin;
  const inferred = line.basis === 'inferred';
  return (
    <View style={s.line} testID={`yearbook-line-${line.key}`}>
      <View style={s.kind}>
        <Glyph size={18} color={brand.strong} strokeWidth={2.3} />
        <Text style={s.kindText}>{KIND_LABEL[line.kind] ?? 'Detail'}</Text>
        {inferred ? (
          <View style={s.inferred} testID={`yearbook-inferred-${line.key}`}>
            <Text style={s.inferredText}>Inferred</Text>
          </View>
        ) : null}
      </View>
      <Text style={s.headline}>{line.headline}</Text>
      <Evidence line={line} />
    </View>
  );
}

// ── A year: a chapter that opens with its number ─────────────────────────────

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Coarse place summary: country/city names only (§23). */
function Places({ year }: { year: YearbookYear }) {
  const places = [...year.countries, ...year.cities].slice(0, 12);
  if (places.length === 0) return null;
  return (
    <View style={s.places}>
      {places.map((c) => (
        <View key={c} style={s.place}><Text style={s.placeText}>{c}</Text></View>
      ))}
    </View>
  );
}

function YearChapter({ year, exclusions }: { year: YearbookYear; exclusions: YearbookExclusion[] }) {
  // A line with no evidence would be an unexplained claim — never render one.
  const lines = year.lines.filter((l) => l.evidence.length > 0 && l.headline.trim().length > 0);
  const pictured = year.cities.find((c) => cityPhotoUri(c));
  // What the server left out was not counted. Its 0 is no number, and the note above says why it is missing.
  const left = (collection: YearbookCollection) => exclusions.some((e) => e.collection === collection);
  const counts = [
    left('journeys') ? null : counted(year.journeyCount, 'journey', 'journeys'),
    left('stamps') ? null : counted(year.stampCount, 'stamp', 'stamps'),
    left('memories') ? null : counted(year.memoryCount, 'memory', 'memories'),
  ].filter(Boolean).join(' · ');
  const empty = year.empty || lines.length === 0;
  // The browser does not shrink a line to its room, and "20..." is no year. A digit is about 0.64 of its size wide.
  const { width, fontScale } = useWindowDimensions();
  const size = Math.round(Math.min(118, (Math.min(width, 720) - 64) / (String(year.year).length * 0.64) / Math.max(1, Math.min(fontScale, 1.2))));
  const head = (
    <>
      <Text accessibilityRole="header" style={[displayText(size), s.year]} maxFontSizeMultiplier={1.2} adjustsFontSizeToFit numberOfLines={1}>{year.year}</Text>
      {counts ? <Text style={s.counts}>{counts}</Text> : null}
    </>
  );
  return (
    <View style={s.chapter} testID={`yearbook-year-${year.year}`}>
      {/* A year without anything on it gets no photograph: it would tell of a journey that was not. */}
      {empty ? <View style={[s.cover, s.coverPlain]}>{head}</View> : (
        <CityPhoto {...(pictured ? { city: pictured } : { scene: sceneFor(String(year.year)) })} width={1100} height={900} style={[s.cover, s.coverTall]}>{head}</CityPhoto>
      )}

      {empty ? (
        <Text style={s.nothing} testID={`yearbook-empty-${year.year}`}>
          {year.emptyMessage ?? `Nothing recorded for ${year.year}.`}
        </Text>
      ) : (
        <View style={s.told}>
          <Places year={year} />
          {lines.map((l) => (
            <YearLine key={l.key} line={l} />
          ))}
        </View>
      )}
    </View>
  );
}

const COLLECTION_LABEL: Record<YearbookCollection, string> = {
  journeys: 'journeys',
  stamps: 'stamps',
  memories: 'memories',
  travelDna: 'Travel DNA',
};

/**
 * Explains a collection the server could not include, rather than
 * under-counting silently — and gives the REASON the server actually reported.
 *
 * The reason is never inferred here. A collection that is simply empty is not
 * excluded at all and produces no note: telling an owner with no trips that
 * their journeys were "hidden by your visibility settings" is a false
 * statement about their own settings, which is exactly what this note exists
 * to avoid.
 */
function IncludedNote({ exclusions }: { exclusions: YearbookExclusion[] }) {
  const hidden = exclusions.filter((e) => e.reason === 'visibility');
  const unavailable = exclusions.filter((e) => e.reason === 'unavailable');
  if (hidden.length === 0 && unavailable.length === 0) return null;
  const names = (list: YearbookExclusion[]) =>
    list.map((e) => COLLECTION_LABEL[e.collection] ?? e.collection).join(', ');
  return (
    <View testID="yearbook-included-note" style={s.included}>
      {hidden.length > 0 ? (
        <Text style={s.explainer} testID="yearbook-hidden-note">
          {`Not counted here: ${names(hidden)}, hidden by your passport visibility settings.`}
        </Text>
      ) : null}
      {unavailable.length > 0 ? (
        <Text style={s.explainer} testID="yearbook-unavailable-note">
          {`Not counted here: ${names(unavailable)}. This couldn't be loaded just now, so this is not the full picture.`}
        </Text>
      ) : null}
    </View>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export interface YearbookScreenProps {
  /** Optional single year to load (defaults to every year with content). */
  year?: number | null;
}

export default function YearbookScreen({ year }: YearbookScreenProps = {}) {
  const hook: UseYearbookResult = useYearbook(year ?? null);

  const { yearbook, loading, error, restricted } = hook;

  return (
    <BookPage
      name="Yearbook" lead="Year after" accent="year"
      note="Your travel year by year. Every line shows what it was built from."
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
    >
      {loading ? (
        <BookWaiting label="Assembling your yearbook" tall={260} />
      ) : error ? (
        <View style={s.state}>
          <PassportEmpty icon={TriangleAlert} title="Couldn't load your yearbook" body={error} action={{ label: 'Tap to retry', onPress: () => hook.reload(), icon: RotateCcw }} />
        </View>
      ) : restricted ? (
        <View style={s.state}>
          <PassportEmpty icon={Lock} title="Yearbooks are private" body="A yearbook is only ever shown to the traveler it belongs to." />
        </View>
      ) : !yearbook || yearbook.years.length === 0 ? (
        <View style={s.state}>
          <PassportEmpty
            testID="yearbook-empty" icon={BookOpen} scene="trail" title="No yearbook yet"
            body={yearbook?.emptyMessage ??
              'Your yearbook fills in as you take trips, earn stamps and save memories.'}
          />
        </View>
      ) : (
        <>
          <IncludedNote exclusions={yearbook.exclusions ?? []} />
          {yearbook.years.map((y) => (
            <YearChapter key={y.year} year={y} exclusions={yearbook.exclusions ?? []} />
          ))}
          <Text style={[s.explainer, s.last]}>
            Lines marked “Inferred” are readings, not records. They show the activity
            they were read from. Everything else restates what your Passport already
            holds.
          </Text>
        </>
      )}
    </BookPage>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  included: { paddingHorizontal: BOOK_PAD, paddingTop: 22, gap: 8 },
  explainer: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  last: { paddingHorizontal: BOOK_PAD, marginTop: 34 },

  chapter: { marginTop: 20 },
  cover: { marginHorizontal: 12, borderRadius: corner.card, paddingHorizontal: 20, paddingBottom: 20, overflow: 'hidden', justifyContent: 'flex-end' },
  coverTall: { minHeight: 290, paddingTop: 80 },
  coverPlain: { backgroundColor: brand.ink, paddingTop: 22 },
  year: { color: brand.paper, marginLeft: -5, fontVariant: ['tabular-nums'] },
  counts: { fontSize: 16.5, lineHeight: 23, fontWeight: '700', letterSpacing: -0.3, color: brand.paper, marginTop: 4 },
  nothing: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.secondary, paddingHorizontal: BOOK_PAD, paddingTop: 14 },

  told: { paddingHorizontal: BOOK_PAD, paddingTop: 18 },
  places: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  place: { borderRadius: 19, paddingHorizontal: 15, paddingVertical: 8, backgroundColor: brand.soft },
  placeText: { fontSize: 15.5, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },

  line: { marginTop: 26 },
  kind: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  kindText: { fontSize: 15.5, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.strong },
  headline: { ...voice.section, color: brand.ink, marginTop: 2 },
  inferred: { borderRadius: 13, paddingHorizontal: 11, paddingVertical: 4, backgroundColor: brand.ink },
  inferredText: { fontSize: 13.5, lineHeight: 18, fontWeight: '700', letterSpacing: -0.15, color: brand.paper },
  evidence: { marginTop: 10, paddingLeft: 14, borderLeftWidth: 4, borderLeftColor: brand.orange, gap: 3 },
  evidenceInferred: { borderStyle: 'dashed' },
  evidenceLabel: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  evidenceItem: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
});
