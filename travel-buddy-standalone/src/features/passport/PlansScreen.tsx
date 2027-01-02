/**
 * PlansScreen — the Plans Passport surface (spec §16 + TABLE 24).
 *
 * Renders `projection.upcomingPlans` (already visibility-filtered server-side).
 *
 *   • OWN passport (self): each plan carries a PER-PLAN visibility control
 *     (Private / Buddies only / Invite only / Public) — TABLE 24 defaults plans to
 *     private/followers, and the owner chooses who sees each one. Changes are
 *     written per-plan via the trips API.
 *   • ANOTHER passport: the visible plans are read-only. Trip overlap is
 *     computed against the viewer's own plans ("You'll both be in Bangkok Sep
 *     14 to 17", §16) and a "Connect for {city}" action is offered when the
 *     server-projected `can_make_plan` flag permits it (§30 — the client never
 *     re-derives that policy).
 *
 * The screen draws its own header (root Stack is headerShown:false), matching
 * the sibling My World surface.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { Lock, MessageCircle, Plane, RotateCcw, Ticket, TriangleAlert, Users, Globe2 } from 'lucide-react-native';
import { brand, corner, displayText, voice } from '../../theme/brand.ts';
import { cityCode, cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { choice, DANGER } from '../../components/ui/formKit.tsx';
import { TicketTear } from '../../components/ui/Ticket.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { sceneFor } from '../../components/trips/TripPass.tsx';
import { BOOK_PAD, BookPage, BookWaiting } from './book.tsx';
import type { TripVisibility } from '../../types/models.ts'; import { TRIP_SEEN_BY, tripSeenBy } from '../../lib/tripSeenBy.ts';
import type { PlanProjection } from '../../services/passportProjection.ts';
import {
  usePassportPlans,
  formatTripDateRange,
  type TripOverlap,
  type UsePassportPlansResult,
} from './usePassportPlans.ts';
import { trackMakePlanStarted } from './passportTelemetry.ts'; import { showAlert } from '../../lib/showAlert.ts';

const VIS_OPTIONS: { value: TripVisibility; label: string; Icon: typeof Lock }[] = [
  { value: 'private', label: TRIP_SEEN_BY.private, Icon: Lock },
  { value: 'buddies', label: TRIP_SEEN_BY.buddies, Icon: Users },
  { value: 'invite', label: TRIP_SEEN_BY.invite, Icon: Ticket },
  { value: 'public', label: TRIP_SEEN_BY.public, Icon: Globe2 },
];

// ── Per-plan visibility control (owner only) ─────────────────────────────────

function VisibilityControl({
  current,
  onChange,
}: {
  current: string;
  onChange: (v: TripVisibility) => void;
}) {
  return (
    <View style={choice.row} accessibilityLabel={`Plan visibility: ${tripSeenBy(current)}`}>
      {VIS_OPTIONS.map(({ value, label, Icon }) => {
        const active = value === current;
        return (
          <Pressable
            key={value}
            style={({ pressed }) => [choice.chip, s.visible, active && choice.on, pressed && choice.pressed]}
            onPress={() => {
              if (!active) onChange(value);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }} aria-pressed={active}
            accessibilityLabel={`Set visibility to ${label}`}
          >
            <Icon size={17} color={active ? brand.paper : brand.ink} strokeWidth={2.3} />
            <Text style={[choice.text, active && choice.textOn]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── A plan: a boarding pass ──────────────────────────────────────────────────

function PlanPass({
  plan,
  editable,
  onChangeVisibility,
}: {
  plan: PlanProjection;
  editable: boolean;
  onChangeVisibility?: (v: TripVisibility) => void;
}) {
  const place = [plan.destinationCity, plan.destinationCountry].filter(Boolean).join(', ');
  const dates = formatTripDateRange(plan.startDate, plan.endDate);
  const scenery = cityPhotoUri(plan.destinationCity) ? { city: plan.destinationCity } : { scene: sceneFor(plan.tripId) };
  return (
    <View style={s.plan}>
      <View style={s.pass}>
        <CityPhoto {...scenery} width={1000} height={820} style={s.photo}>
          {!editable ? (
            <View style={s.badge}><Text style={s.badgeText}>{tripSeenBy(plan.visibility)}</Text></View>
          ) : null}
          <Text style={s.title}>{plan.title}</Text>
        </CityPhoto>
        <TicketTear ground={brand.paper} line="#5A5A62" />
        <View style={s.stub}>
          {plan.destinationCity ? <Text style={s.code} aria-hidden maxFontSizeMultiplier={1.3}>{cityCode(plan.destinationCity)}</Text> : null}
          <View style={s.stubWords}>
            {dates ? <Text style={s.dates}>{dates}</Text> : null}
            {place ? <Text style={s.place}>{place}</Text> : null}
          </View>
        </View>
      </View>

      {editable && onChangeVisibility ? (
        <View style={s.control}>
          <Text style={s.controlName}>Who can see this plan</Text>
          <VisibilityControl current={plan.visibility} onChange={onChangeVisibility} />
        </View>
      ) : null}
    </View>
  );
}

// ── Overlap (other viewer) ───────────────────────────────────────────────────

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
    <View style={s.overlap}>
      <Text style={s.overlapText}>{overlap.label}</Text>
      {canConnect ? <SettingsButton tone="ink" icon={MessageCircle} label={`Connect for ${overlap.city}`} onPress={onConnect} /> : null}
    </View>
  );
}

// ── States ───────────────────────────────────────────────────────────────────

const State = ({ children }: { children: React.ReactNode }) => <View style={s.state}>{children}</View>;

function ErrorView({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <State><PassportEmpty icon={TriangleAlert} title="Couldn't load plans" body={message} action={{ label: 'Tap to retry', onPress: onRetry, icon: RotateCcw }} /></State>;
}

function EmptyView({ isSelf }: { isSelf: boolean }) {
  return (
    <State>
      <PassportEmpty
        icon={Plane} scene="wing" title={isSelf ? 'No upcoming plans yet' : 'No shared plans'}
        body={isSelf
          ? 'Add a trip to your passport and choose who can see it. Plans stay private until you share them.'
          : 'There are no upcoming plans you can see here.'}
      />
    </State>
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
    <BookPage
      name="Plans" lead="Where to" accent="next"
      note={vm.isSelf ? 'Where your story is headed' : "Upcoming travel you're permitted to see"}
      onBack={() => returnToPreviousScreen('/(tabs)/passport')}
    >
      {vm.loading ? (
        <BookWaiting label="Loading plans" tall={320} rows={2} />
      ) : vm.error ? (
        <ErrorView message={vm.error} onRetry={vm.reload} />
      ) : showEmpty ? (
        <EmptyView isSelf={vm.isSelf} />
      ) : (
        <>
          {/* Trip overlap (other viewer) */}
          {vm.overlaps.map((o) => (
            <OverlapCard key={o.tripId} overlap={o} canConnect={vm.canMakePlan && Boolean(onConnect || (vm.identity?.userId && vm.identity.handle))} onConnect={() => connect(o)} />
          ))}

          {/* Owner privacy note */}
          {vm.isSelf ? (
            <View style={s.privacy}>
              <Lock size={20} color={brand.strong} strokeWidth={2.3} />
              <Text style={s.privacyText}>
                Plans are private by default. You choose who can see each one.
              </Text>
            </View>
          ) : null}

          {vm.mutationError ? <Text accessibilityLiveRegion="polite" style={s.wrong}>{vm.mutationError}</Text> : null}

          {/* Plans list */}
          {vm.plans.map((p) => (
            <PlanPass
              key={p.tripId}
              plan={p}
              editable={vm.isSelf}
              onChangeVisibility={vm.isSelf ? (v) => askThenChange(p, v, () => { void vm.updatePlanVisibility(p.tripId, v); }) : undefined}
            />
          ))}
        </>
      )}
    </BookPage>
  );
}

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  privacy: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, paddingHorizontal: BOOK_PAD, paddingTop: 22 },
  privacyText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  wrong: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: DANGER, paddingHorizontal: BOOK_PAD, paddingTop: 14 },

  overlap: { marginHorizontal: 12, marginTop: 18, borderRadius: corner.card, padding: 22, gap: 18, backgroundColor: brand.orange },
  overlapText: { ...displayText(34), color: brand.ink },

  plan: { marginTop: 20 },
  pass: { marginHorizontal: 12, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  photo: { minHeight: 270, justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 80, paddingBottom: 10 },
  title: { ...displayText(38), color: brand.paper },
  badge: { position: 'absolute', top: 16, left: 16, borderRadius: 17, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: brand.paper },
  badgeText: { fontSize: 14, lineHeight: 19, fontWeight: '700', letterSpacing: -0.2, color: brand.ink },
  stub: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 18, rowGap: 6, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 },
  code: { ...voice.code, fontSize: 46, lineHeight: 49, color: brand.paper },
  stubWords: { flexGrow: 1, flexShrink: 1, flexBasis: 130, gap: 1 },
  dates: { ...voice.card, color: brand.accent, fontVariant: ['tabular-nums'] },
  place: { fontSize: 15.5, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: '#E4E4E8' },
  control: { paddingHorizontal: BOOK_PAD, paddingTop: 16, gap: 11 },
  controlName: { ...voice.card, fontSize: 18, color: brand.ink },
  visible: { paddingHorizontal: 15 },
});

/**
 * One tap here opens the trip to everybody, and a new trip is shown in Discover from the start. The switch for that is in
 * Edit trip, so the owner is told before anything is published. Showing a trip to fewer people is not asked about.
 */
function askThenChange(plan: PlanProjection, v: TripVisibility, change: () => void) {
  if (v !== 'public') { change(); return; }
  showAlert(
    `Make "${plan.title}" public?`,
    'Anyone can open it. Other travelers can also find it, and the names of its plans, in Discover and search, if "Show this trip in discovery" is on in Edit trip. It is on for new trips.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Make public', onPress: change }],
  );
}
