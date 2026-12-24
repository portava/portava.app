/**
 * MediaActionRail — the media action rail (spec §14/§15/§15.1/§15.2/§32).
 *
 * A bottom-sheet rail of the eligible, real-world actions for a media item, fed
 * by GET /media/:id/actions. It renders ONLY the actions the server returned
 * (each already auth/eligibility-gated, §47) and taps each through to its
 * resolved destination via the EXISTING app navigation / affordances — it never
 * re-implements a target, never shows a dead/disabled action, and never throws:
 * a 404 / empty set degrades to a clean "no actions" state.
 *
 * ADDITIVE + flag-gated: mounted only when MEDIA_WORLD_SHELL_ENABLED is on, so
 * the existing media viewer is untouched when the World shell is off.
 *
 * The three §15 signature affordances are wired here:
 *   • Ask Compass / Create Plan → POST /compass/ask carrying the mediaId (§32).
 *   • I Want This → POST/DELETE /media/:id/intent — a want SIGNAL, a distinct
 *     affordance from like/save (§15.1); optimistic toggle with degrade.
 *   • Do This Experience → GET /media/experiences/:id/plan, then route into the
 *     trip-plan flow PROPOSE-ONLY (the user confirms; never auto-added, §15.2). §21: timed plan + trip choice.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { View, Text, Modal, Pressable, StyleSheet, ScrollView, ActivityIndicator, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  X,
  Map,
  Navigation,
  Search,
  Compass,
  CalendarPlus,
  Bookmark,
  Plus,
  Footprints,
  Eye,
  Users,
  Target,
  Flag,
  type LucideIcon,
} from 'lucide-react-native';
import { Send, ChevronRight } from '../../../components/icons/directional.tsx';

import { color, space, radius, type as t, icon as iconToken } from '../../../theme/tokens.ts';
import { closeThenNavigate } from '../../../lib/deferredNavigate.ts'; import { KeyboardSafeScrollView } from '../../../components/ui/KeyboardSafeView.tsx';
import { usePlanPicker } from '../../../components/PlanPickerController.tsx';
import { reportMedia } from '../../../services/mediaInteractions.ts';
import { SaveToCollectionSheet } from '../../../components/SaveToCollectionSheet.tsx';
import { fetchExperiencePlan, resolveMediaActionExecution, fetchCompiledExperiencePlan } from '../services/mediaActions.ts';
import type { CompiledExperiencePlan, LinkableEventRef, MediaAction, MediaActionId, MediaEntityKind } from '../types/mediaActions.ts';
import { useMediaActions } from '../hooks/useMediaActions.ts';
import { useMediaAnalytics } from '../../../hooks/useMediaAnalytics.ts';
import { emitMediaNorthStar, emitMediaSignal, emitsNorthStarOnTap } from '../telemetry/mediaTelemetry.ts';
import { TripChoicePanel, InvitePanel, ContributePanel, EventLinkPanel, TelegraphObjectShareSheet, SECTION21_ACTION_ICONS, openRailDirections, saveRailRoute } from './MediaActionPanels.tsx'; import { tr } from '../../../i18n/index.ts'; import { OWN_NAMES } from '../../../lib/location/shownPlace.ts';

// ── Icon + tone per action ────────────────────────────────────────────────────

const ACTION_ICON: Record<MediaActionId, LucideIcon> = {
  show_on_map: Map,
  see_nearby: Navigation,
  find_similar: Search,
  ask_compass: Compass,
  create_plan: CalendarPlus,
  save: Bookmark,
  add_to_trip: Plus,
  do_this_experience: Footprints,
  view_experience: Eye,
  meet_here: Users,
  i_want_this: Target,
  share_telegraph: Send,
  report: Flag, ...SECTION21_ACTION_ICONS,
};

function iconFor(id: string): LucideIcon {
  return ACTION_ICON[id as MediaActionId] ?? Compass;
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface MediaActionRailProps {
  mediaId: string | null | undefined;
  visible: boolean;
  onClose: () => void;
  onSavedChange?: (mediaId: string, saved: boolean) => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MediaActionRail({ mediaId, visible, onClose, onSavedChange }: MediaActionRailProps) {
  const scope = usePrivateSurfaceKey();
  return visible && mediaId ? <ActiveMediaActionRail key={`${scope}:${mediaId}`} mediaId={mediaId} visible onClose={onClose} onSavedChange={onSavedChange} /> : null;
}

function ActiveMediaActionRail({ mediaId, visible, onClose, onSavedChange }: MediaActionRailProps) {
  const lifetime = useRef({ owner: captureMessagingOwnerRequest(), active: true, busy: false, controller: new AbortController() }).current;
  useEffect(() => {
    lifetime.active = true;
    if (lifetime.controller.signal.aborted) lifetime.controller = new AbortController();
    return () => { lifetime.active = false; lifetime.controller.abort(); };
  }, [lifetime]);
  const current = useCallback(() => lifetime.active && !!lifetime.owner?.isCurrent(), [lifetime]);
  const close = useCallback(() => {
    lifetime.active = false;
    lifetime.controller.abort();
    onClose();
  }, [lifetime, onClose]);
  const insets = useSafeAreaInsets();
  const planPicker = usePlanPicker();
  const { status, actions, entityRefs, wanted, wantPending, wantError, toggleWant, reload } = useMediaActions(
    mediaId,
    visible,
  );
  // §45 north-star outcome telemetry — reuses the EXISTING media analytics
  // helper (batched, deduped, fire-and-forget, fail-soft).
  const { record } = useMediaAnalytics();
  // Per-action async guard (Do This Experience fetches its plan before routing).
  const [busyId, setBusyId] = useState<string | null>(null);
  // census-media §21 — an in-rail step that needs one more choice before
  // anything is written, an honest one-line outcome, and the Telegraph share
  // sheet for an object reference.
  const [panel, setPanel] = useState<RailPanel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shareObject, setShareObject] = useState<{ objectType: 'POST'; objectId: string } | null>(null);
  const [savingToCollection, setSavingToCollection] = useState(false);

  // A closed rail forgets its step, so reopening starts at the action list.
  useEffect(() => {
    if (!visible) {
      setPanel(null);
      setNotice(null);
      setSavingToCollection(false);
      setShareObject(null);
    }
  }, [visible]);

  const runAction = useCallback(
    (action: MediaAction) => {
      if (!current() || lifetime.busy) return;
      const exec = resolveMediaActionExecution(action, entityRefs);

      // Navigation can record its handoff here. Writes record only after their
      // committed result; opening a picker is not a Trip Add or Plan outcome.
      // Coarse metadata only — never the caption,
      // note, prompt, or a coordinate. Self-filters (no-op for non-outcome
      // actions) and never throws, so it cannot affect the action below.
      const entityIdOf = (kind: MediaEntityKind): string | undefined =>
        entityRefs.find((r) => r.kind === kind)?.id;
      const northStarCtx = {
        mediaId: mediaId ?? undefined,
        entityKind: entityRefs.find((r) => r.kind === 'place')
          ? 'place'
          : entityRefs[0]?.kind,
        placeId: entityIdOf('place'),
        tripId: entityIdOf('trip'),
        surface: 'action_rail',
      };
      // An action whose outcome can fail (Go There) records only once it
      // happened — in its case below, on success — never on the tap.
      if (emitsNorthStarOnTap(action.id)) emitMediaNorthStar(record, action.id, northStarCtx);
      setNotice(null);

      switch (exec.kind) {
        case 'navigate':
          closeThenNavigate(onClose, exec.route);
          return;

        case 'compass':
          // Ask Compass / Create Plan — hand the mediaId to Compass so the reply
          // is grounded in the media context (§32). Reuses the AI chat surface.
          closeThenNavigate(onClose, {
            pathname: '/(tabs)/ai',
            params: { mediaId: exec.mediaId, prefillMessage: exec.prompt },
          });
          return;

        case 'intent':
          // I Want This — a toggle SIGNAL; keep the sheet open so the state flip
          // is visible. Distinct from like/save.
          toggleWant();
          return;

        case 'save':
          if (mediaId) setSavingToCollection(true);
          return;

        case 'report':
          if (!mediaId) return;
          lifetime.busy = true;
          setBusyId(action.id);
          void reportMedia(mediaId, 'not_interested', undefined, { signal: lifetime.controller.signal }).then(result => {
            if (!current()) return;
            lifetime.busy = false;
            setBusyId(null);
            if (result.ok) close();
            else setNotice(tr('media.couldntSendReportTryAgain'));
          });
          return;

        case 'plan_picker':
          // Add to Trip — open the existing plan-picker (propose-only: the user
          // picks the trip and confirms; nothing is written here).
          onClose();
          setTimeout(() => {
            if (!lifetime.owner?.isCurrent()) return;
            planPicker.open({
              id: exec.source.id,
              type: exec.source.type,
              title: exec.source.title,
              category: exec.source.category,
            });
          }, 320);
          return;

        case 'experience_plan': {
          // Do This Experience — fetch the executable plan, then route into the
          // trip-plan flow PROPOSE-ONLY. Degrade: no plan → no-op, never throws.
          if (busyId) return;
          lifetime.busy = true;
          setBusyId(action.id);
          void fetchExperiencePlan(exec.experienceId, { signal: lifetime.controller.signal }).then((r) => {
            if (!current()) return;
            lifetime.busy = false;
            setBusyId(null);
            if (!r.ok || !r.data) { setNotice(tr('media.thisExperienceHasNoPlanCanAdd')); return; }
            const title = r.data.stops[0]?.title ?? OWN_NAMES.thisExperience;
            onClose();
            setTimeout(() => {
              if (!lifetime.owner?.isCurrent()) return;
              planPicker.open({ id: exec.experienceId, type: 'experience', title });
            }, 320);
          });
          return;
        }

        // ── census-media §21 ──────────────────────────────────────────────
        case 'directions': {
          // Go There — the Places page's own directionsUrl (Places owns place
          // identity, §48). Directions STARTED is the maps app opening; a place
          // with no directions says so instead of opening nothing.
          if (busyId) return;
          lifetime.busy = true;
          setBusyId(action.id);
          void openRailDirections(exec.placeId, () => {
            if (!current()) return;
            emitMediaNorthStar(record, action.id, northStarCtx);
            emitMediaSignal(record, 'directions_tap', {
              mediaId,
              placeId: exec.placeId,
              surface: 'action_rail',
              actionId: action.id,
            });
          }, current, { owner: lifetime.owner ?? undefined, signal: lifetime.controller.signal }).then((outcome) => {
            if (!current()) return;
            lifetime.busy = false;
            setBusyId(null);
            if (outcome === 'opened') onClose();
            else setNotice(outcome === 'no_directions' ? tr('media.noDirectionsAvailablePlace') : tr('media.couldntOpenDirections'));
          });
          return;
        }

        case 'telegraph_share':
          // Share through Telegraph — Telegraph §5's own contract: a reference
          // into a thread the user picks, resolved per reader at read time.
          setShareObject({ objectType: exec.objectType, objectId: exec.objectId });
          return;

        case 'compiled_plan': {
          // Do This Experience, executable (§15.2): fetch the timed plan, then
          // the user picks the trip. Nothing is written before that choice.
          if (busyId) return;
          lifetime.busy = true;
          setBusyId(action.id);
          void fetchCompiledExperiencePlan(exec.experienceId, { source: exec.source, signal: lifetime.controller.signal }).then((r) => {
            if (!current()) return;
            lifetime.busy = false;
            setBusyId(null);
            if (!r.ok || !r.data) {
              setNotice(tr('media.thisExperienceHasNoPlanCanAdd'));
              return;
            }
            setPanel({ kind: 'trip_choice', plan: r.data });
          });
          return;
        }

        case 'save_route': {
          // Save Route (§23.1) — the rail is coordinate-free, so each stop is
          // completed through the canonical place record before POST /route-plans.
          if (busyId) return;
          lifetime.busy = true;
          setBusyId(action.id);
          void saveRailRoute({ title: exec.title, stops: exec.stops, mediaId: exec.mediaId }, { owner: lifetime.owner ?? undefined, signal: lifetime.controller.signal, isCurrent: current }).then((res) => {
            if (!current()) return;
            lifetime.busy = false;
            setBusyId(null);
            if (res.ok) closeThenNavigate(onClose, `/route/${encodeURIComponent(res.routeId)}`);
            else setNotice(res.reason === 'create_failed' ? tr('media.couldntSaveThisRoute') : tr('media.notEnoughThesePlacesCanLocatedMake'));
          });
          return;
        }

        case 'invite':
          setPanel({ kind: 'invite', momentId: exec.momentId, mediaId: exec.mediaId });
          return;

        case 'contribute_gem':
          setPanel({ kind: 'contribute', gemId: exec.gemId, mediaId: exec.mediaId });
          return;

        case 'link_event':
          setPanel({ kind: 'link_event', mediaId: exec.mediaId, candidates: exec.candidates });
          return;

        case 'unsupported':
        default:
          return;
      }
    },
    [busyId, entityRefs, mediaId, onClose, planPicker, toggleWant, record, current, lifetime, close],
  );

  // Render only actions the client can actually execute (hides any future /
  // unrecognised server id) — the guarantee of "no dead actions".
  const renderable = actions.filter(
    (a) => resolveMediaActionExecution(a, entityRefs).kind !== 'unsupported',
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={close}
      statusBarTranslucent
    >
      {savingToCollection && mediaId ? <SaveToCollectionSheet
        key={mediaId}
        visible
        embedded
        entityType="post"
        entityId={mediaId}
        onStatusRead={saved => { if (current()) onSavedChange?.(mediaId, saved); }}
        onSaved={() => { if (current()) onSavedChange?.(mediaId, true); }}
        onUnsaved={() => { if (current()) onSavedChange?.(mediaId, false); }}
        onClose={close}
      /> : <>
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}><Pressable style={s.backdrop} onPress={close} accessibilityLabel={tr('media.closeActions')} />

      <View style={[s.sheet, { position: 'relative', flexShrink: 1, paddingBottom: insets.bottom + space.lg }]}>
        <View style={s.handle} />

        <View style={s.header}>
          <View style={s.headerLeft}>
            <Compass size={iconToken.s20} color={color.deep} strokeWidth={1.8} />
            <Text style={s.title}>{tr('media.actions')}</Text>
          </View>
          <Pressable onPress={close} style={s.closeBtn} hitSlop={8} accessibilityLabel={tr('common.close')}>
            <X size={iconToken.s20} color={color.mute} strokeWidth={1.8} />
          </Pressable>
        </View>

        <ScrollView keyboardShouldPersistTaps="handled"
          style={s.scrollArea}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {notice ? <Text style={s.notice}>{notice}</Text> : null}
          {wantError ? <Text accessibilityRole="alert" style={s.notice}>{wantError}</Text> : null}
          {panel?.kind === 'trip_choice' ? (
            <TripChoicePanel
              plan={panel.plan}
              onBack={() => setPanel(null)}
              onCommitted={(tripId) => {
                if (current()) emitMediaNorthStar(record, 'do_this_experience', {
                  mediaId, tripId, entityKind: 'trip', surface: 'action_rail',
                });
              }}
              onApplied={(tripId) => closeThenNavigate(onClose, `/trip/${encodeURIComponent(tripId)}`)}
            />
          ) : panel?.kind === 'invite' ? (
            <InvitePanel momentId={panel.momentId} mediaId={panel.mediaId} onBack={() => setPanel(null)} />
          ) : panel?.kind === 'contribute' ? (
            <ContributePanel gemId={panel.gemId} mediaId={panel.mediaId} onBack={() => setPanel(null)} />
          ) : panel?.kind === 'link_event' ? (
            <EventLinkPanel
              mediaId={panel.mediaId}
              candidates={panel.candidates}
              onBack={() => setPanel(null)}
              onLinked={() => {
                // The link is what makes View Event reachable: re-read the rail.
                setPanel(null);
                setNotice(tr('media.linkedToTheEvent'));
                reload();
              }}
            />
          ) : status === 'loading' ? (
            <View style={s.centered}>
              <ActivityIndicator size="small" color={color.mute} />
            </View>
          ) : renderable.length === 0 ? (
            <View>
              <Text style={s.empty}>{status === 'error' ? tr('media.couldntLoadActions') : tr('media.noActionsAvailableItem')}</Text>
              {status === 'error' ? <Pressable accessibilityRole="button" accessibilityLabel={tr('media.retryMediaActions')} onPress={reload} style={s.row}><Text style={s.rowLabel}>{tr('common.tryAgain')}</Text></Pressable> : null}
            </View>
          ) : (
            renderable.map((action) => {
              const Icon = iconFor(action.id);
              const isWant = action.id === 'i_want_this';
              const active = isWant && wanted;
              const rowBusy = busyId === action.id || (isWant && wantPending);
              return (
                <Pressable
                  key={action.id}
                  style={({ pressed }) => [s.row, active && s.rowActive, pressed && s.rowPressed]}
                  onPress={() => runAction(action)}
                  disabled={!!busyId || rowBusy}
                  accessibilityRole="button"
                  accessibilityLabel={action.label}
                  accessibilityState={{ disabled: !!busyId || rowBusy, busy: rowBusy, ...(isWant ? { selected: wanted } : {}) }}
                >
                  <View style={[s.rowIcon, active && s.rowIconActive]}>
                    <Icon
                      size={iconToken.s20}
                      color={active ? ACTIVE_ON_PAPER : color.ink}
                      strokeWidth={1.8}
                      fill={active ? ACTIVE_ON_PAPER : 'transparent'}
                    />
                  </View>
                  <Text style={[s.rowLabel, active && s.rowLabelActive]} numberOfLines={1}>
                    {isWant && wanted ? tr('media.iWantThis') : action.label}
                  </Text>
                  {rowBusy ? (
                    <ActivityIndicator size="small" color={color.mute} />
                  ) : (
                    <ChevronRight size={iconToken.s18} color={color.haze} strokeWidth={1.8} />
                  )}
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </View></KeyboardSafeScrollView>

      {mediaId && shareObject ? (
        <TelegraphObjectShareSheet mediaId={mediaId} object={shareObject} onClose={() => setShareObject(null)} />
      ) : null}
      </>}
    </Modal>
  );
}

/** A step inside the rail that needs one more choice before anything is written (census-media §21). */
type RailPanel =
  | { kind: 'trip_choice'; plan: CompiledExperiencePlan }
  | { kind: 'invite'; momentId: string; mediaId: string | null }
  | { kind: 'contribute'; gemId: string; mediaId: string | null }
  | { kind: 'link_event'; mediaId: string; candidates: LinkableEventRef[] };

// ── Styles ────────────────────────────────────────────────────────────────────

const SHEET_RADIUS = 20; const ACTIVE_ON_PAPER = '#C43B23'; // census-media §31: `signal` (#FF4D2E) scaled to 0.77, the lightest same-hue shade that reads 4.5:1 on the active row's tint (`signal` is 2.85:1 there); on this line so nothing below moves

const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: color.paper,
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    paddingTop: space.sm,
    paddingHorizontal: space.lg,
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: -4 } },
      android: { elevation: 12 },
    }),
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.haze,
    marginBottom: space.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: space.md,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  title: {
    ...t.heading,
    color: color.ink,
    fontSize: 17,
  },
  closeBtn: {
    padding: 4,
  },
  scrollArea: {
    maxHeight: 420,
  },
  scrollContent: {
    paddingBottom: space.md,
  },
  centered: {
    paddingVertical: space.xl,
    alignItems: 'center',
  },
  notice: {
    ...t.body,
    color: color.mute,
    fontSize: 13,
    paddingVertical: space.xs,
  },
  empty: {
    ...t.body,
    color: color.mute,
    paddingVertical: space.lg,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.xs,
    borderRadius: radius.md,
  },
  rowActive: {
    backgroundColor: 'rgba(255,77,46,0.08)', // subtle signal tint (§ vermilion)
  },
  rowPressed: {
    opacity: 0.6,
  },
  rowIcon: {
    width: iconToken.s24,
    alignItems: 'center',
  },
  rowIconActive: {},
  rowLabel: {
    ...t.body,
    color: color.ink,
    flex: 1,
  },
  rowLabelActive: {
    color: ACTIVE_ON_PAPER,
    fontWeight: '700',
  },
});
