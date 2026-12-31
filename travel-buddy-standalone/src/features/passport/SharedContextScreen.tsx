/**
 * SharedContextScreen — the "Shared Context · YOU TWO" surface (spec §17/§18,
 * TABLE 4 "YOU TWO", TABLE 17/18/19).
 *
 * Renders the viewer↔owner overlap between the signed-in traveler (ME) and the
 * passport being viewed (THEM) as a set of EXPLAINABLE FACTS with a qualitative
 * summary LABEL ("Strong travel overlap"). Per §18 / TABLE 18 this is
 * deliberately NOT a dating-style numeric match score: no percentage, no
 * "/100", no compatibility number is ever rendered — only the contributing
 * facts and the label they add up to.
 *
 * The "See What You Could Do" CTA (§18) is the identity→action bridge: it hands
 * the permission-checked Compass-handoff seed (coarse shared city, tonight's
 * overlap window, shared intents — never coordinates or private history) to the
 * Compass ask surface (`/(tabs)/ai`, using a one-use reference for the approved
 * facts), which combines both permitted passport projections with live
 * Map intelligence to propose real experiences (§19 / TABLE 19 / §35).
 */
import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { useSocialVersion } from '../../hooks/useSocialVersion.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { offerPassportPlan } from './passportPlanHandoff.ts';
import {
  Users,
  MapPin,
  Clock,
  Globe2,
  Sparkles,
  Plane,
  Camera,
  Navigation,
  Compass as CompassIcon,
  Heart,
  RotateCcw,
  TriangleAlert,
  UserRound,
} from 'lucide-react-native';
import { brand, displayText, corner, voice } from '../../theme/brand.ts';
import { color } from '../../theme/tokens.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { BOOK_PAD, BookPage, BookRow, BookWaiting } from './book.tsx';
import {
  useSharedContext,
  type UseSharedContextResult,
} from './useSharedContext.ts';
import { trackSharedContextViewed, trackMakePlanStarted } from './passportTelemetry.ts';
import type {
  SharedContextProjection,
  SharedContextFact,
  SharedContextFactKey,
} from '../../services/passportSharedContext.ts';

// The canonical Compass ask surface. The one-use reference grounds the reply
// in the shared-context seed — the same handoff pattern MediaActionRail and the
// Layover screen use to reach Compass.
const COMPASS_ROUTE = '/(tabs)/ai';

/** Lucide glyph per fact key — colour is paired with text so it is never the
 *  only signal (§27: "Color is never the only status indicator"). */
function factIcon(key: SharedContextFactKey) {
  switch (key) {
    case 'both_in_city':
      return MapPin;
    case 'both_free_tonight':
      return Clock;
    case 'mutual_follows':
      return Users;
    case 'shared_cities':
      return Globe2;
    case 'intent_overlap':
      return Heart;
    case 'shared_trips':
      return Plane;
    case 'both_going_to':
      return Navigation;
    case 'shared_moments':
      return Camera;
    default:
      return Sparkles;
  }
}

// ── Facts ─────────────────────────────────────────────────────────────────────

/** A place both of them are in or on the way to, where the app has a photograph of it. */
const placeOf = (fact: SharedContextFact) =>
  (fact.key === 'both_in_city' || fact.key === 'both_going_to') && cityPhotoUri(fact.detail) ? fact.detail : null;

function FactRow({ fact }: { fact: SharedContextFact }) {
  const place = placeOf(fact);
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${fact.label}${fact.detail ? `, ${fact.detail}` : ''}`}
    >
      {place ? (
        <CityPhoto city={place} width={1000} height={560} style={s.place}>
          <Text style={s.placeWhat}>{fact.label}</Text>
          <Text style={s.placeName}>{fact.detail}</Text>
        </CityPhoto>
      ) : <View style={s.fact}><BookRow icon={factIcon(fact.key)} title={fact.label} sub={fact.detail} /></View>}
    </View>
  );
}

// ── The statement on the cover ───────────────────────────────────────────────

function Summary({ ctx }: { ctx: SharedContextProjection }) {
  return (
    <View style={s.summary} accessibilityLabel={`Shared context: ${ctx.summaryLabel}`}>
      {/* The qualitative label — NOT a numeric match score (§18 / TABLE 18). */}
      <Text style={s.summaryLabel}>{ctx.summaryLabel}</Text>
      <Text style={s.summarySub}>
        Based on what you&apos;re both comfortable sharing. Never a match score.
      </Text>
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

const State = ({ children }: { children: React.ReactNode }) => <View style={s.state}>{children}</View>;

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <State><PassportEmpty icon={TriangleAlert} title="Couldn't load shared context" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} /></State>;
}

function EmptyView() {
  return (
    <State>
      <PassportEmpty
        icon={Users} scene="friends" title="No shared context yet"
        body="As you follow the same people, visit the same cities, or plan overlapping trips, the context you two share will appear here."
      />
    </State>
  );
}

// ── Screen ─────────────────────────────────────────────────────────────────────

export interface SharedContextScreenProps {
  /** The OTHER traveler's id (the passport being viewed). */
  userId?: string;
  /** Legacy input ignored. Only the current projection can supply a name. */
  otherName?: string;
  /** Test seam: inject the hook result to bypass the network. */
  hookOverride?: UseSharedContextResult;
}

export default function SharedContextScreen(props: SharedContextScreenProps) {
  const scope = usePrivateSurfaceKey();
  const social = useSocialVersion();
  return <SharedContextView key={JSON.stringify([scope, props.userId, social])} {...props} />;
}

function SharedContextView({
  userId,
  hookOverride,
}: SharedContextScreenProps) {
  const real = useSharedContext(userId);
  const hook = hookOverride ?? real;

  const { data, reason, loading, error } = hook;
  const hasOverlap = !!data && data.facts.length > 0;
  // §18 make-plan CTA requires BOTH server signals: the Compass handoff is
  // eligible AND the viewer holds the server-projected can_make_plan capability
  // (§30). The client never infers the action from the fact set or a score.
  const canHandoff = hasOverlap && data.compassHandoff.eligible && hook.canMakePlan;

  // §32 shared_context_viewed — fire once the overlap is shown for this viewer
  // relationship. Ids/enum/count only: the other traveler's id, the number of
  // facts, and the qualitative label — never the fact text and never a score.
  const viewedRef = useRef(false);
  useEffect(() => {
    if (viewedRef.current || !data || !hook.current?.()) return;
    viewedRef.current = true;
    trackSharedContextViewed({
      // The SERVER-RESOLVED owner uuid, never the raw route param — `userId` may
      // be an @handle (the endpoint resolves @handles), and passportTelemetry's
      // scrubber filters KEYS not VALUES, so a handle value would pass straight
      // through and break the module's no-handle invariant (§23/§24/§32).
      subjectId: data.ownerId,
      factCount: data.facts.length,
      summary: data.summaryLabel,
    });
  }, [data]);

  function openCompass(): void {
    if (!data || !canHandoff || !hook.operator || !hook.current?.()) return;
    const passportPlan = offerPassportPlan(hook.operator, data.ownerId, hook.name ?? null, data);
    if (!passportPlan) { void hook.reload(); return; }
    // §32 make_plan_started — the identity→action bridge (§18/§35). Use the
    // server-resolved owner uuid, not the raw (possibly @handle) route param.
    trackMakePlanStarted(data.ownerId, 'shared_context');
    router.push({
      pathname: COMPASS_ROUTE,
      params: { passportPlan },
    } as never);
  }

  const headerTitle = hook.name?.trim()
    ? `You & ${hook.name.trim()}`
    : 'Shared Context';

  const shown = !loading && !error && reason !== 'self' && hasOverlap ? data : null;

  return (
    <BookPage
      name={headerTitle} lead="What you two" accent="share"
      note={shown ? null : 'What you two have in common'}
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
      cover={shown ? <Summary ctx={shown} /> : null}
      // §18 — See What You Could Do (Compass handoff)
      foot={shown && canHandoff ? (
        <SettingsButton
          tone="main" icon={CompassIcon} label="See What You Could Do" accessibilityLabel="See what you could do, ask Compass"
          onPress={openCompass}
        />
      ) : null}
    >
      {loading ? (
        <BookWaiting label="Finding what you share" tall={0} rows={4} />
      ) : error ? (
        <ErrorView message={error} onRetry={hook.reload} />
      ) : reason === 'self' ? (
        <State>
          <PassportEmpty
            icon={UserRound} title="This is your own passport"
            body="Shared context is calculated between you and another traveler."
          />
        </State>
      ) : !shown ? (
        <EmptyView />
      ) : (
        <>
          {/* Explainable contributing facts (TABLE 17) */}
          <View style={s.facts}>
            {shown.facts.map((f) => (
              <FactRow key={f.key} fact={f} />
            ))}
          </View>

          <Text style={s.hint}>
            {canHandoff
              ? 'Compass turns what you share into a few things you could do together.'
              : "When you're both free and open to plans, Compass can suggest things to do together."}
          </Text>
        </>
      )}
    </BookPage>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  // Teal is the color of what two travelers share, as it is of availability (AvailabilityScreen).
  summary: { marginHorizontal: 16, marginTop: 16, padding: 18, gap: 8, borderRadius: corner.ticket, backgroundColor: color.deep },
  summaryLabel: { ...voice.section, color: brand.paper },
  summarySub: { fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.25, color: '#E4E4E8', maxWidth: 460 },
  facts: { paddingTop: 18, gap: 6 },
  fact: { paddingHorizontal: BOOK_PAD },
  place: { minHeight: 200, justifyContent: 'flex-end', marginHorizontal: 12, marginBottom: 8, padding: 20, borderRadius: corner.card },
  placeWhat: { ...voice.card, fontSize: 18, color: brand.paper },
  placeName: { ...displayText(46), color: brand.paper },
  hint: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: BOOK_PAD, marginTop: 22 },
});
