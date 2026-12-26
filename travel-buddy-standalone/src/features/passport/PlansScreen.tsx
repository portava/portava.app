/**
 * PlansScreen — the Plans Passport surface (spec §16 + TABLE 24).
 *
 * Renders `projection.upcomingPlans` (already visibility-filtered server-side).
 *
 *   • OWN passport (self): each plan carries a PER-PLAN visibility control
 *     (Private / Buddies / Invite / Public) — TABLE 24 defaults plans to
 *     private/followers, and the owner chooses who sees each one. Changes are
 *     written per-plan via the trips API.
 *   • ANOTHER passport: the visible plans are read-only. Trip overlap is
 *     computed against the viewer's own plans ("You'll both be in Bangkok Sep
 *     14–17", §16) and a "Connect for {city}" action is offered when the
 *     server-projected `can_make_plan` flag permits it (§30 — the client never
 *     re-derives that policy).
 *
 * The screen draws its own header (root Stack is headerShown:false), matching
 * the sibling My World surface.
 */
import React from 'react';
import { View, Text, ScrollView, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CalendarClock,
  MapPin,
  Lock,
  Users,
  Globe2,
  Ticket,
  Sparkles,
  Plane,
} from 'lucide-react-native';
import { ArrowLeft } from '../../components/icons/directional.tsx';
import { color, space, radius, type as t, avatar, icon } from '../../theme/tokens.ts';
import type { TripVisibility } from '../../types/models.ts';
import type { PlanProjection } from '../../services/passportProjection.ts';
import {
  usePassportPlans,
  formatTripDateRange,
  type TripOverlap,
  type UsePassportPlansResult,
} from './usePassportPlans.ts';
import { trackMakePlanStarted } from './passportTelemetry.ts'; import { showAlert } from '../../lib/showAlert.ts'; import { placeWithCountry, tr } from '../../i18n/index.ts';

const VIS_OPTIONS: { value: TripVisibility; label: string; Icon: typeof Lock }[] = [
  { value: 'private', label: tr('common.private'), Icon: Lock },
  { value: 'buddies', label: tr('passport.buddiesLabel'), Icon: Users }, // people who follow each other (api-server tripPolicy.ts), not hired ones
  { value: 'invite', label: tr('common.invite'), Icon: Ticket },
  { value: 'public', label: tr('common.public'), Icon: Globe2 },
];

function visibilityLabel(v: string): string {
  return VIS_OPTIONS.find((o) => o.value === v)?.label ?? tr('common.private');
}

// ── Per-plan visibility control (owner only) ─────────────────────────────────

function VisibilityControl({
  current,
  onChange,
}: {
  current: string;
  onChange: (v: TripVisibility) => void;
}) {
  return (
    <View style={s.visRow} accessibilityLabel={tr('passport.planVisibility', { visibilityLabel: visibilityLabel(current) })}>
      {VIS_OPTIONS.map(({ value, label, Icon }) => {
        const active = value === current;
        return (
          <Pressable
            key={value}
            style={[s.visPill, active && s.visPillActive]}
            onPress={() => {
              if (!active) onChange(value);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={tr('passport.setVisibilityTo', { label })}
          >
            <Icon size={icon.s14} color={active ? color.paper : color.mute} />
            <Text style={[s.visPillText, active && s.visPillTextActive]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Plan card ────────────────────────────────────────────────────────────────

function PlanCard({
  plan,
  editable,
  onChangeVisibility,
}: {
  plan: PlanProjection;
  editable: boolean;
  onChangeVisibility?: (v: TripVisibility) => void;
}) {
  const place = placeWithCountry(plan.destinationCity, plan.destinationCountry);
  const dates = formatTripDateRange(plan.startDate, plan.endDate);
  return (
    <View style={s.planCard}>
      <View style={s.planHeader}>
        <View style={s.planIcon}>
          <Plane size={icon.s16} color={color.deep} />
        </View>
        <View style={s.planTitleWrap}>
          <Text style={s.planTitle} numberOfLines={1}>
            {plan.title}
          </Text>
          {place ? (
            <View style={s.planMetaRow}>
              <MapPin size={icon.s14} color={color.mute} />
              <Text style={s.planMeta} numberOfLines={1}>
                {place}
              </Text>
            </View>
          ) : null}
        </View>
        {!editable ? (
          <View style={s.visBadge}>
            <Text style={s.visBadgeText}>{visibilityLabel(plan.visibility)}</Text>
          </View>
        ) : null}
      </View>

      {dates ? (
        <View style={s.planDates}>
          <CalendarClock size={icon.s14} color={color.mute} />
          <Text style={s.planDatesText}>{dates}</Text>
        </View>
      ) : null}

      {editable && onChangeVisibility ? (
        <>
          <Text style={s.visLabel}>{tr('passport.whoCanSeePlan')}</Text>
          <VisibilityControl current={plan.visibility} onChange={onChangeVisibility} />
        </>
      ) : null}
    </View>
  );
}

// ── Overlap banner (other viewer) ────────────────────────────────────────────

function OverlapCard({
  overlap,
  canConnect,
  onConnect,
}: {
  overlap: TripOverlap;
  canConnect: boolean;
  onConnect: () => void;
}) {
  return (
    <View style={s.overlapCard}>
      <View style={s.overlapHeader}>
        <Sparkles size={icon.s18} color={color.deep} />
        <Text style={s.overlapText}>{overlap.label}</Text>
      </View>
      {canConnect ? (
        <Pressable
          style={s.connectBtn}
          onPress={onConnect}
          accessibilityRole="button"
          accessibilityLabel={tr('passport.connectFor', { city: overlap.city })}
        >
          <Text style={s.connectText}>{tr('passport.connectFor', { city: overlap.city })}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// ── States ───────────────────────────────────────────────────────────────────

function LoadingView() {
  return (
    <View style={s.center}>
      <ActivityIndicator color={color.signal} />
      <Text style={s.centerText}>{tr('passport.loadingPlans')}</Text>
    </View>
  );
}

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={s.center}>
      <CalendarClock size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{tr('passport.couldntLoadPlans')}</Text>
      <Text style={s.centerText}>{message}</Text>
      <Pressable style={s.retryBtn} onPress={onRetry} accessibilityRole="button" accessibilityLabel={tr('passport.tapToRetry')}>
        <Text style={s.retryText}>{tr('passport.tapToRetry')}</Text>
      </Pressable>
    </View>
  );
}

function EmptyView({ isSelf }: { isSelf: boolean }) {
  return (
    <View style={s.center}>
      <Plane size={icon.s26} color={color.faint} />
      <Text style={s.centerTitle}>{isSelf ? tr('passport.noUpcomingPlansYet') : tr('passport.noSharedPlans')}</Text>
      <Text style={s.centerText}>
        {isSelf
          ? tr('passport.addTripPassportChooseWhoCanSee')
          : tr('passport.thereNoUpcomingPlansCanSeeHere')}
      </Text>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export interface PlansScreenProps {
  /** Passport being viewed (UUID/@handle); null ⇒ own plans. */
  targetUserId: string | null;
  /** Signed-in viewer's id (self detection + overlap). */
  viewerUserId: string | null;
  /** Connect handoff (§18). Defaults to the Telegraph "new" coordination flow. */
  onConnect?: (overlap: TripOverlap) => void;
  /** Test seam: inject a prebuilt hook result to bypass the network. */
  stateOverride?: UsePassportPlansResult;
}

export default function PlansScreen({ targetUserId, viewerUserId, onConnect, stateOverride }: PlansScreenProps) {
  const insets = useSafeAreaInsets();
  const hook = usePassportPlans({ targetUserId, viewerUserId });
  const vm = stateOverride ?? hook;

  const connect = (overlap: TripOverlap) => {
    // §32 make_plan_started — the identity→action bridge (§18). Ids/enum only:
    // the other traveler's id and where the action started; never the city text.
    // Emit the SERVER-RESOLVED owner uuid (identity.userId), never the raw route
    // param — `targetUserId` may be an @handle, and passportTelemetry's scrubber
    // filters KEYS not VALUES, so a handle value would leak (§23/§24/§32).
    trackMakePlanStarted(vm.identity?.userId ?? '', 'plans_overlap');
    if (onConnect) onConnect(overlap);
    else if (vm.identity?.userId && vm.identity.handle) {
      router.push({
        pathname: '/telegraph/new',
        params: { recipientId: vm.identity.userId, recipientHandle: vm.identity.handle },
      } as never);
    }
  };

  const showEmpty = !vm.loading && !vm.error && vm.plans.length === 0 && vm.overlaps.length === 0;

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={s.header}>
        <Pressable style={s.backBtn} onPress={() => router.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
          <ArrowLeft size={icon.s20} color={color.ink} />
        </Pressable>
        <View style={s.titleRow}>
          <CalendarClock size={icon.s16} color={color.deep} />
          <Text style={s.title} numberOfLines={1}>
            {tr('passport.plans')}
          </Text>
        </View>
        <View style={s.backBtn} />
      </View>

      <ScrollView
        style={s.scroll}
        contentContainerStyle={[s.scrollContent, { paddingBottom: insets.bottom + space.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.subtitle}>
          {vm.isSelf ? tr('passport.whereStoryHeaded') : tr('passport.upcomingTravelYourePermittedSee')}
        </Text>

        {vm.loading ? (
          <LoadingView />
        ) : vm.error ? (
          <ErrorView message={vm.error} onRetry={vm.reload} />
        ) : showEmpty ? (
          <EmptyView isSelf={vm.isSelf} />
        ) : (
          <>
            {/* Trip overlap (other viewer) */}
            {vm.overlaps.length > 0 ? (
              <View style={s.overlaps}>
                {vm.overlaps.map((o) => (
                  <OverlapCard key={o.tripId} overlap={o} canConnect={vm.canMakePlan && Boolean(onConnect || (vm.identity?.userId && vm.identity.handle))} onConnect={() => connect(o)} />
                ))}
              </View>
            ) : null}

            {/* Owner privacy note */}
            {vm.isSelf ? (
              <View style={s.privacyNote}>
                <Lock size={icon.s14} color={color.mute} />
                <Text style={s.privacyText}>
                  {tr('passport.plansPrivateDefaultChooseWhoCanSee')}
                </Text>
              </View>
            ) : null}

            {vm.mutationError ? <Text style={s.mutationError}>{vm.mutationError}</Text> : null}

            {/* Plans list */}
            <View style={s.plans}>
              {vm.plans.map((p) => (
                <PlanCard
                  key={p.tripId}
                  plan={p}
                  editable={vm.isSelf}
                  onChangeVisibility={vm.isSelf ? (v) => askThenChange(p, v, () => { void vm.updatePlanVisibility(p.tripId, v); }) : undefined}
                />
              ))}
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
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
  titleRow: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs },
  title: { ...t.title, fontSize: 17, color: color.ink, flexShrink: 1 },
  subtitle: { ...t.small, color: color.mute, textAlign: 'center', paddingVertical: space.xs, paddingHorizontal: space.lg },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: space.sm },

  // Overlaps
  overlaps: { paddingHorizontal: space.lg, marginTop: space.sm, gap: space.sm },
  overlapCard: {
    backgroundColor: 'rgba(10,61,74,0.06)',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(10,61,74,0.18)',
    padding: space.md,
    gap: space.sm,
  },
  overlapHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  overlapText: { ...t.bodyStrong, color: color.deep, flexShrink: 1 },
  connectBtn: {
    alignSelf: 'flex-start',
    paddingVertical: space.sm,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    backgroundColor: color.deep,
  },
  connectText: { ...t.bodyStrong, color: color.paper, fontSize: 14 },

  // Privacy note
  privacyNote: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    marginTop: space.md,
    paddingHorizontal: space.lg,
  },
  privacyText: { ...t.small, color: color.mute, fontSize: 12, flexShrink: 1, textAlign: 'center' },
  mutationError: { ...t.small, color: color.signal, textAlign: 'center', marginTop: space.sm },

  // Plans
  plans: { marginTop: space.lg, paddingHorizontal: space.lg, gap: space.md },
  planCard: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    padding: space.md,
    gap: space.sm,
  },
  planHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  planIcon: {
    width: avatar.s36,
    height: avatar.s36,
    borderRadius: avatar.s36 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(10,61,74,0.08)',
  },
  planTitleWrap: { flex: 1, gap: 2 },
  planTitle: { ...t.heading, color: color.ink, fontSize: 16 },
  planMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  planMeta: { ...t.small, color: color.mute, flexShrink: 1 },
  visBadge: {
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: color.haze,
  },
  visBadgeText: { ...t.small, color: color.mute, fontSize: 11, fontWeight: '700' },
  planDates: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  planDatesText: { ...t.small, color: color.mute, fontFamily: 'Courier' },

  visLabel: { ...t.small, color: color.faint, fontSize: 12, marginTop: space.xs },
  visRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  visPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
    backgroundColor: color.paper,
  },
  visPillActive: { backgroundColor: color.deep, borderColor: color.deep },
  visPillText: { ...t.small, color: color.mute, fontSize: 12, fontWeight: '600', flexShrink: 1 },
  visPillTextActive: { color: color.paper },

  // States
  center: { alignItems: 'center', justifyContent: 'center', paddingTop: space.xxxl, paddingHorizontal: space.xl, gap: space.sm },
  centerTitle: { ...t.bodyStrong, color: color.ink, marginTop: space.xs },
  centerText: { ...t.small, color: color.mute, textAlign: 'center' },
  retryBtn: {
    marginTop: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.haze,
  },
  retryText: { ...t.bodyStrong, color: color.signal, fontSize: 14 },
});

/**
 * One tap here opens the trip to everybody, and a new trip is shown in Discover from the start. The switch for that is in
 * Edit trip, so the owner is told before anything is published. Showing a trip to fewer people is not asked about.
 */
function askThenChange(plan: PlanProjection, v: TripVisibility, change: () => void) {
  if (v !== 'public') { change(); return; }
  showAlert(
    tr('passport.makeTripPublicQuestion', { title: plan.title }),
    tr('passport.anyoneCanOpenPublicTrip', { option: tr('trips.showTripDiscovery'), page: tr('trips.editTrip2') }),
    [{ text: tr('common.cancel'), style: 'cancel' }, { text: tr('passport.makePublic'), onPress: change }],
  );
}
