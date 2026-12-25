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
import {
  View,
  Text,
  ScrollView,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { router } from 'expo-router';
import { useSocialVersion } from '../../hooks/useSocialVersion.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { offerPassportPlan } from './passportPlanHandoff.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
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
} from 'lucide-react-native';
import { ArrowLeft } from '../../components/icons/directional.tsx';
import { color, space, radius, type as t, avatar, icon } from '../../theme/tokens.ts';
import {
  useSharedContext,
  type UseSharedContextResult,
} from './useSharedContext.ts';
import { trackSharedContextViewed, trackMakePlanStarted } from './passportTelemetry.ts';
import type {
  SharedContextProjection,
  SharedContextFact,
  SharedContextFactKey,
} from '../../services/passportSharedContext.ts'; import { tr } from '../../i18n/index.ts';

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

// ── Fact row ─────────────────────────────────────────────────────────────────

function FactRow({ fact }: { fact: SharedContextFact }) {
  const Glyph = factIcon(fact.key);
  return (
    <View
      style={s.factRow}
      accessibilityRole="text"
      accessibilityLabel={fact.detail ? tr('passport.withDetail', { label: fact.label, detail: fact.detail }) : fact.label}
    >
      <View style={s.factIcon}>
        <Glyph size={icon.s18} color={color.deep} />
      </View>
      <View style={s.factText}>
        <Text style={s.factLabel} numberOfLines={2}>
          {fact.label}
        </Text>
        {fact.detail ? (
          <Text style={s.factDetail} numberOfLines={2}>
            {fact.detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

// ── Summary card ─────────────────────────────────────────────────────────────

function SummaryCard({ ctx }: { ctx: SharedContextProjection }) {
  return (
    <View style={s.summaryCard} accessibilityLabel={tr('passport.sharedContext', { summaryLabel: ctx.summaryText ?? ctx.summaryLabel })}>
      <View style={s.summaryIcon}>
        <Users size={icon.s22} color={color.paper} />
      </View>
      {/* The qualitative label — NOT a numeric match score (§18 / TABLE 18). */}
      <Text style={s.summaryLabel}>{ctx.summaryText ?? ctx.summaryLabel}</Text>
      <Text style={s.summarySub}>
        {tr('passport.basedWhatYoureBothComfortableSharing')}
      </Text>
    </View>
  );
}

// ── State views ──────────────────────────────────────────────────────────────

function LoadingView() {
  return (
    <View style={s.center}>
      <ActivityIndicator color={color.signal} />
      <Text style={s.centerText}>{tr('passport.findingWhatYouShare')}</Text>
    </View>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.center}>
      <Users size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('passport.couldntLoadSharedContext')}</Text>
      <Text style={s.centerText}>{message}</Text>
      <Pressable style={s.retryBtn} onPress={onRetry} accessibilityRole="button">
        <Text style={s.retryText}>{tr('passport.tapToRetry')}</Text>
      </Pressable>
    </View>
  );
}

function EmptyView() {
  return (
    <View style={s.center}>
      <Users size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('passport.noSharedContextYet')}</Text>
      <Text style={s.centerText}>
        {tr('passport.asFollowSamePeopleVisitSameCities')
}
      </Text>
    </View>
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
  const insets = useSafeAreaInsets();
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
    ? tr('passport.you', { name: hook.name.trim() })
    : tr('passport.sharedContext2');

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable
          style={s.backBtn}
          onPress={() => router.back()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={tr('common.goBack')}
        >
          <ArrowLeft size={icon.s20} color={color.ink} />
        </Pressable>
        <View style={s.titleRow}>
          <Users size={icon.s16} color={color.deep} />
          <Text style={s.title} numberOfLines={1}>
            {headerTitle}
          </Text>
        </View>
        <View style={s.backBtn} />
      </View>

      <ScrollView
        style={s.scroll}
        contentContainerStyle={[
          s.scrollContent,
          { paddingBottom: insets.bottom + space.xxl },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.subtitle}>{tr('passport.whatTwoHaveCommon')}</Text>

        {loading ? (
          <LoadingView />
        ) : error ? (
          <ErrorView message={error} onRetry={hook.reload} />
        ) : reason === 'self' ? (
          <View style={s.center}>
            <Users size={icon.s26} color={color.faint} />
            <Text style={s.centerTitle}>{tr('passport.thisOwnPassport')}</Text>
            <Text style={s.centerText}>
              {tr('passport.sharedContextCalculatedBetweenAnother')}
            </Text>
          </View>
        ) : !hasOverlap ? (
          <EmptyView />
        ) : (
          <>
            <SummaryCard ctx={data} />

            {/* Explainable contributing facts (TABLE 17) */}
            <View style={s.facts}>
              {data.facts.map((f) => (
                <FactRow key={f.key} fact={f} />
              ))}
            </View>

            {/* §18 — See What You Could Do (Compass handoff) */}
            {canHandoff ? (
              <>
                <Pressable
                  style={s.ctaBtn}
                  onPress={openCompass}
                  accessibilityRole="button"
                  accessibilityLabel={tr('passport.seeWhatCouldDoAskCompass')}
                >
                  <CompassIcon size={icon.s18} color={color.paper} />
                  <Text style={s.ctaText}>{tr('passport.seeWhatCouldDo2')}</Text>
                </Pressable>
                <Text style={s.ctaHint}>
                  {tr('passport.compassTurnsWhatShareIntoFewThings')
}
                </Text>
              </>
            ) : (
              <Text style={s.ctaHint}>
                {tr('passport.whenYoureBothFreeOpenPlansCompass')
}
              </Text>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
    gap: space.sm,
  },
  backBtn: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  title: {
    ...t.title,
    fontSize: 17,
    color: color.ink, flexShrink: 1,
  },
  subtitle: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    paddingVertical: space.xs,
    paddingHorizontal: space.lg,
  },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: space.sm },

  // Summary card
  summaryCard: {
    alignItems: 'center',
    marginHorizontal: space.lg,
    marginTop: space.md,
    paddingVertical: space.xl,
    paddingHorizontal: space.lg,
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    gap: space.xs,
  },
  summaryIcon: {
    width: avatar.s48,
    height: avatar.s48,
    borderRadius: avatar.s48 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.deep,
    marginBottom: space.xs,
  },
  summaryLabel: {
    ...t.title,
    color: color.ink,
    textAlign: 'center',
  },
  summarySub: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    paddingHorizontal: space.md,
  },

  // Facts
  facts: {
    marginTop: space.lg,
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  factRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.haze,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  factIcon: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paper,
    borderWidth: 1,
    borderColor: color.haze,
  },
  factText: {
    flex: 1,
    gap: 2,
  },
  factLabel: {
    ...t.bodyStrong,
    color: color.ink,
  },
  factDetail: {
    ...t.small,
    color: color.mute,
  },

  // CTA
  ctaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginTop: space.xl,
    paddingVertical: space.md,
    borderRadius: radius.pill,
    backgroundColor: color.signal,
  },
  ctaText: {
    ...t.bodyStrong,
    color: color.paper,
    fontSize: 15, flexShrink: 1,
  },
  ctaHint: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
    marginTop: space.sm,
    paddingHorizontal: space.xl,
  },

  // States
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: space.xxxl,
    paddingHorizontal: space.xl,
    gap: space.sm,
  },
  centerTitle: {
    ...t.bodyStrong,
    color: color.ink,
    marginTop: space.xs,
    textAlign: 'center',
  },
  centerText: {
    ...t.small,
    color: color.mute,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },
  retryText: {
    ...t.bodyStrong,
    color: color.signal,
    fontSize: 14,
  },
});
