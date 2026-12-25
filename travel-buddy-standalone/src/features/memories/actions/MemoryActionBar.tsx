/**
 * MemoryActionBar — §14 Executable Memories on the Memory screen
 * (census-highlights-memories H16/H107/H108/H259).
 *
 * The bar asks the server what can be done with this Memory NOW and offers it:
 *
 *   Do this again    the server compiles a plan from the place as it is today,
 *                    a live reading (or an honest "can't say"), the traveller's
 *                    trip going there and the free time the Trips Temporal
 *                    Freedom Engine finds on it — then offers Add to trip and
 *                    Directions from that plan.
 *   Add to trip      the CURRENT place (a merged place's successor) handed to
 *                    TripWishlistPicker, which writes through the trip's own path.
 *   Take me back     directions to where the place is now; for the owner of a
 *                    Memory with no catalog place, to where THEY recorded it.
 *   View place       the place screen for the current catalog row.
 *   Saved from that trip   the owner's own unvisited saves from the earlier
 *                    trip, still open today, each addable to a trip.
 *
 * HONEST STATES. A menu that could not be read is an error with Try again —
 * never an empty bar. A place the catalog says has closed, or could not be
 * checked, is SAID (testID memory-actions-note), not silently dropped.
 */
import type { MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, Modal, ScrollView, ActivityIndicator, Alert, Linking, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { Repeat, Navigation, MapPin, History } from 'lucide-react-native'; import { ListPlus } from '../../../components/icons/directional.tsx';
import { color, space, radius, type as t } from '../../../theme/tokens.ts';
import { closeThenRun } from '../../../lib/deferredNavigate.ts';
import { TripWishlistPicker } from '../../../components/discovery/TripWishlistPicker.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  getMemoryActions, compileDoAgain, compileAddToTrip, compileTakeMeBack, compileBringForward,
  directionsUrl, CAUTION_TEXT,
  type ActionMenu, type ActionDescriptor, type AddToTripPayload, type DoAgainPlan,
  type BroughtForward, type LeftBehind, type MemoryActionName,
} from './memoryActionsApi.ts'; import { formatDate, formatTime, joinDateTime, tr as trText, type MessageKey } from '../../../i18n/index.ts';

type MenuState =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ok'; menu: ActionMenu };

const VENUE_ACTIONS: readonly MemoryActionName[] = ['DO_AGAIN', 'ADD_TO_TRIP', 'TAKE_ME_BACK', 'VIEW_PLACE'];
/**
 * Refusals worth a sentence: facts about the place, or a could-not-check.
 * Every one of the withheld reasons is said (verifier finding 4/5) — a viewer
 * whose venue verbs were all refused must not be shown a bar with nothing in it.
 */
const SAID_REFUSALS = new Set([
  'PLACE_CLOSED', 'PLACE_UNREADABLE', 'PRIVACY_UNREADABLE',
  'PLACE_WITHHELD_BY_OWNER', 'PLACE_PROTECTED', 'PLACE_AMBIGUOUS',
]);
/** Could-not-check: said WITH Try again, and preferred over any other note. */
const RETRYABLE_REFUSALS = new Set(['PLACE_UNREADABLE', 'PRIVACY_UNREADABLE']);

const LABEL: Partial<Record<MemoryActionName, string>> = {
  DO_AGAIN: trText('memories.doThisAgain'),
  ADD_TO_TRIP: trText('memories.addToTrip'),
  TAKE_ME_BACK: trText('memories.takeMeBack'),
  VIEW_PLACE: trText('memories.viewPlace'),
  BRING_FORWARD_SAVED: trText('memories.savedFromThatTrip'),
};
const ICON: Partial<Record<MemoryActionName, React.ComponentType<{ size?: number; color?: string }>>> = {
  DO_AGAIN: Repeat, ADD_TO_TRIP: ListPlus, TAKE_ME_BACK: Navigation, VIEW_PLACE: MapPin, BRING_FORWARD_SAVED: History,
};
const SHOWN: readonly MemoryActionName[] = ['DO_AGAIN', 'ADD_TO_TRIP', 'TAKE_ME_BACK', 'VIEW_PLACE', 'BRING_FORWARD_SAVED'];

const LEFT_BEHIND_TEXT = {
  PLACE_CLOSED: 'memories.placeHasClosed',
  // Also a place Portava showed the person, but keeps outside the catalog. So it does not say why.
  PLACE_NOT_IN_CATALOG: 'memories.placeCannotBeBroughtForward',
  ALREADY_EXPERIENCED: 'memories.alreadyHaveMemoryAtPlace',
} as const satisfies Record<LeftBehind['reason'], MessageKey>;

function formatWindow(beginsAt: string, endsAt: string): string {
  const b = new Date(beginsAt); const e = new Date(endsAt);
  const day = formatDate(b, { weekday: 'short', month: 'short', day: 'numeric' });
  const hm = (d: Date) => formatTime(d, { hour: 'numeric', minute: '2-digit' });
  return joinDateTime(day, `${hm(b)}–${hm(e)}`);
}

/** An action to start as soon as the menu says it is offered — e.g. from a Highlight's "Do this". */
export type AutoAction = 'DO_AGAIN' | 'ADD_TO_TRIP';
export function isAutoAction(v: unknown): v is AutoAction {
  return v === 'DO_AGAIN' || v === 'ADD_TO_TRIP';
}

export function MemoryActionBar({ memoryId, autoAction = null, access, claimAction }: {
  memoryId: string; autoAction?: AutoAction | null; access?: MemoryDetailAccess; claimAction?: () => boolean;
}) {
  const mounted = useRef(true);
  React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = useCallback(() => mounted.current && (!access || access.isCurrent()), [access]);
  const [menu, setMenu] = useState<MenuState>({ state: 'loading' });
  const [busy, setBusy] = useState<MemoryActionName | null>(null);
  const [plan, setPlan] = useState<DoAgainPlan | null>(null);
  const [forward, setForward] = useState<{ items: BroughtForward[]; leftBehind: LeftBehind[] } | null>(null);
  const [pickerPlace, setPickerPlace] = useState<AddToTripPayload | null>(null);

  const load = useCallback(async () => {
    setMenu({ state: 'loading' });
    const res = await getMemoryActions(memoryId, access);
    if (!current()) return;
    setMenu(res.ok ? { state: 'ok', menu: res.menu } : { state: 'error', message: errorCopy(res.message, trText('memories.whatCanDoHereCouldNotLoaded')) });
  }, [memoryId, access, current]);

  useEffect(() => { void load(); }, [load]);

  // Run a requested action ONCE, and only if the server offers it on this
  // Memory now — a "Do this" that arrives for a closed place lands on the
  // menu's own refusal, not on a plan.
  const autoRan = useRef(false);

  const fail = (message: string) => Alert.alert(trText('memories.couldNotDoThat'), errorCopy(message, trText('common.pleaseTryAgain')));

  const runDoAgain = useCallback(async (tripId?: string) => {
    setBusy('DO_AGAIN');
    const res = await compileDoAgain(memoryId, tripId ?? null, access);
    if (!current()) return;
    setBusy(null);
    if (!res.ok) { fail(res.message); return; }
    setPlan(res.plan);
  }, [memoryId, access, current]);

  const onPress = useCallback(async (d: ActionDescriptor, m: ActionMenu) => {
    if (!current()) return;
    if (d.action === 'DO_AGAIN') { await runDoAgain(); return; }
    if (d.action === 'VIEW_PLACE') { if (m.place) router.push(`/place/${m.place.id}` as never); return; }
    setBusy(d.action);
    if (d.action === 'ADD_TO_TRIP') {
      const res = await compileAddToTrip(memoryId, access);
      if (!current()) return;
      setBusy(null);
      if (!res.ok) { fail(res.message); return; }
      setPickerPlace(res.addToTrip);
      return;
    }
    if (d.action === 'TAKE_ME_BACK') {
      const res = await compileTakeMeBack(memoryId, access);
      if (!current()) return;
      setBusy(null);
      if (!res.ok) { fail(res.message); return; }
      Linking.openURL(directionsUrl(res.navigation)).catch(() => fail(trText('memories.yourMapsAppCouldNotOpened')));
      return;
    }
    if (d.action === 'BRING_FORWARD_SAVED') {
      const res = await compileBringForward(memoryId, access);
      if (!current()) return;
      setBusy(null);
      if (!res.ok) { fail(res.message); return; }
      setForward({ items: res.items, leftBehind: res.leftBehind });
      return;
    }
    setBusy(null);
  }, [memoryId, runDoAgain, current, access]);

  useEffect(() => {
    if (menu.state !== 'ok' || !autoAction || autoRan.current) return;
    const d = menu.menu.actions.find((a) => a.action === autoAction);
    if (!d?.available || !current() || (claimAction && !claimAction())) return;
    autoRan.current = true;
    void onPress(d, menu.menu);
  }, [menu, autoAction, onPress, current, claimAction]);

  if (menu.state === 'loading') {
    return <View style={s.wrap} testID="memory-actions-loading"><ActivityIndicator size="small" color={color.signal} /></View>;
  }
  if (menu.state === 'error') {
    return (
      <View style={s.wrap} testID="memory-actions-error">
        <Text style={s.note}>{trText('memories.couldNotCheckWhatCanDoMemory', { message: menu.message })}</Text>
        <Pressable onPress={load} testID="memory-actions-retry" accessibilityRole="button" accessibilityLabel={trText('common.tryAgain')}>
          <Text style={s.link}>{trText('common.tryAgain')}</Text>
        </Pressable>
      </View>
    );
  }

  const m = menu.menu;
  const by = new Map(m.actions.map((a) => [a.action, a] as const));
  const offeredActions = SHOWN.map((a) => by.get(a)).filter((a): a is ActionDescriptor => Boolean(a?.available));
  const said = VENUE_ACTIONS.map((a) => by.get(a)).filter((a): a is ActionDescriptor => Boolean(a && !a.available && a.reason && SAID_REFUSALS.has(a.reason)));
  const saidRefusal = said.find((a) => RETRYABLE_REFUSALS.has(String(a.reason))) ?? said[0];
  const caution = by.get('DO_AGAIN')?.caution ?? null;

  return (
    <View style={s.wrap} testID="memory-actions">
      {offeredActions.length > 0 ? (
        <View style={s.row}>
          {offeredActions.map((d) => {
            const Icon = ICON[d.action];
            return (
              <Pressable
                key={d.action}
                style={[s.chip, busy === d.action && s.chipBusy]}
                onPress={() => { void onPress(d, m); }}
                disabled={busy !== null}
                testID={`memory-action-${d.action}`}
                accessibilityRole="button"
                accessibilityLabel={LABEL[d.action]}
              >
                {busy === d.action ? <ActivityIndicator size="small" color={color.deep} /> : Icon ? <Icon size={15} color={color.deep} /> : null}
                <Text style={s.chipText}>{LABEL[d.action]}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {caution ? <Text style={s.note} testID="memory-actions-caution">{CAUTION_TEXT[caution]}</Text> : null}
      {saidRefusal ? (
        <View testID="memory-actions-note">
          <Text style={s.note}>{errorCopy(saidRefusal.message, trText('memories.someActionsNotAvailableHereRightNow'))}</Text>
          {RETRYABLE_REFUSALS.has(String(saidRefusal.reason)) ? (
            <Pressable onPress={load} testID="memory-actions-retry" accessibilityRole="button" accessibilityLabel={trText('common.tryAgain')}>
              <Text style={s.link}>{trText('common.tryAgain')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <Modal visible={plan !== null} transparent animationType="slide" onRequestClose={() => setPlan(null)}>
        <Pressable accessibilityRole="button" accessibilityLabel={trText('common.close')} style={s.backdrop} onPress={() => setPlan(null)} />
        {plan ? (
          <View style={s.sheet} testID="do-again-sheet">
            <ScrollView>
              <Text style={s.title}>{trText('memories.doThisAgain2', { name: plan.place.name })}</Text>
              {plan.caution ? <Text style={s.note}>{CAUTION_TEXT[plan.caution]}</Text> : null}
              <Text style={s.body} testID="do-again-historical">{plan.fusion.historical.claim}</Text>
              <Text style={s.body} testID="do-again-current">
                {plan.fusion.current.available ? plan.fusion.current.statement : trText('memories.portavaCantSayWhetherOpenRightNow')}
              </Text>
              <TripSection plan={plan} onPickTrip={(id) => { void runDoAgain(id); }} />
            </ScrollView>
            <View style={s.row}>
              <Pressable
                style={s.chip}
                testID="do-again-add-to-trip"
                accessibilityRole="button"
                onPress={() => { const p = plan.addToTrip; closeThenRun(() => setPlan(null), () => setPickerPlace(p)); }}
              >
                <ListPlus size={15} color={color.deep} /><Text style={s.chipText}>{trText('memories.addToATrip')}</Text>
              </Pressable>
              <Pressable
                style={s.chip}
                testID="do-again-directions"
                accessibilityRole="button"
                onPress={() => { if (current()) Linking.openURL(directionsUrl(plan.navigation)).catch(() => fail(trText('memories.yourMapsAppCouldNotOpened'))); }}
              >
                <Navigation size={15} color={color.deep} /><Text style={s.chipText}>{trText('memories.directions')}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </Modal>

      <Modal visible={forward !== null} transparent animationType="slide" onRequestClose={() => setForward(null)}>
        <Pressable accessibilityRole="button" accessibilityLabel={trText('common.close')} style={s.backdrop} onPress={() => setForward(null)} />
        {forward ? (
          <View style={s.sheet} testID="bring-forward-sheet">
            <ScrollView>
              <Text style={s.title}>{trText('memories.savedOnThatTrip')}</Text>
              {forward.items.length === 0 ? <Text style={s.note}>{trText('memories.nothingSavedTripCanBroughtForward')}</Text> : null}
              {forward.items.map((it) => (
                <View key={it.addToTrip.id} style={s.itemRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.body}>{it.addToTrip.name}</Text>
                    {it.caution ? <Text style={s.note}>{CAUTION_TEXT[it.caution]}</Text> : null}
                  </View>
                  <Pressable
                    style={s.chip}
                    testID={`bring-forward-add-${it.addToTrip.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={trText('memories.addToATrip2', { name: it.addToTrip.name })}
                    onPress={() => { const p = it.addToTrip; closeThenRun(() => setForward(null), () => setPickerPlace(p)); }}
                  >
                    <ListPlus size={15} color={color.deep} /><Text style={s.chipText}>{trText('common.add')}</Text>
                  </Pressable>
                </View>
              ))}
              {forward.leftBehind.map((l, i) => (
                <Text key={`${l.placeName}-${i}`} style={s.note} testID="bring-forward-left-behind">
                  {trText(LEFT_BEHIND_TEXT[l.reason] ?? LEFT_BEHIND_TEXT.PLACE_NOT_IN_CATALOG, { placeName: l.placeName })}
                </Text>
              ))}
            </ScrollView>
          </View>
        ) : null}
      </Modal>

      <TripWishlistPicker
        place={pickerPlace}
        visible={pickerPlace !== null}
        onClose={() => setPickerPlace(null)}
        onSaved={() => setPickerPlace(null)}
      />
    </View>
  );
}

function TripSection({ plan, onPickTrip }: { plan: DoAgainPlan; onPickTrip: (tripId: string) => void }) {
  const c = plan.tripChoice;
  if (c.state === 'unreadable') return <Text style={s.note} testID="do-again-trips-unreadable">{trText('memories.yourTripsCouldNotReadSoFree')}</Text>;
  if (c.state === 'no_trips') return <Text style={s.note} testID="do-again-no-trips">{trText('memories.youHaveNoUpcomingTripsAddNew')}</Text>;
  if (c.state === 'none_matching') {
    return (
      <View testID="do-again-pick-trip">
        <Text style={s.note}>{trText('memories.noneUpcomingTripsGoesCheckFreeTime', { city: plan.place.city ?? trText('memories.thisPlace2') })}</Text>
        {c.candidates.map((tr) => (
          <Pressable key={tr.id} onPress={() => onPickTrip(tr.id)} testID={`do-again-trip-${tr.id}`} accessibilityRole="button">
            <Text style={s.link}>{tr.title}</Text>
          </Pressable>
        ))}
      </View>
    );
  }
  const f = plan.freedom;
  return (
    <View testID="do-again-trip">
      <Text style={s.bodyStrong}>{trText('memories.on', { title: c.trip.title })}</Text>
      {f.consulted ? (
        f.windows.length > 0 ? (
          f.windows.map((w) => <Text key={w.id} style={s.body} testID="do-again-window">{trText('memories.free', { window: formatWindow(w.beginsAt, w.endsAt) })}</Text>)
        ) : <Text style={s.note} testID="do-again-no-window">{trText('memories.noFreeTimeHourMoreFoundTrip')}</Text>
      ) : <Text style={s.note} testID="do-again-freedom-not-consulted">{trText('memories.freeTimeNotChecked')}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: space.sm, gap: space.xs },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
    paddingVertical: space.xs + 2, paddingHorizontal: space.md,
    borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised,
  },
  chipBusy: { opacity: 0.6 },
  chipText: { ...(t.small as object), color: color.deep, fontWeight: '600', flexShrink: 1 },
  note: { ...(t.small as object), color: color.mute },
  link: { ...(t.small as object), color: color.deep, fontWeight: '600', textDecorationLine: 'underline', marginTop: space.xs },
  backdrop: { flex: 1, backgroundColor: 'rgba(17,17,15,0.35)' },
  sheet: {
    backgroundColor: color.paper, padding: space.lg, gap: space.sm,
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, maxHeight: '75%',
  },
  title: { ...(t.heading as object), color: color.ink, marginBottom: space.sm },
  body: { ...(t.body as object), color: color.ink, marginTop: space.xs },
  bodyStrong: { ...(t.bodyStrong as object), color: color.ink, marginTop: space.sm },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
});
