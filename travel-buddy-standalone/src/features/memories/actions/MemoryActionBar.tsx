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
import { View, Text, Pressable, ScrollView, ActivityIndicator, Alert, Linking, StyleSheet } from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { router } from 'expo-router';
import { ChevronRight, Repeat, ListPlus, Navigation, MapPin, History } from 'lucide-react-native';
import { brand, voice } from '../../../theme/brand.ts';
import { SheetEnd, SheetHandle, SheetHeader } from '../../../components/ui/SheetParts.tsx';
import { album } from '../albumLook.ts';
import { closeThenRun } from '../../../lib/deferredNavigate.ts';
import { TripWishlistPicker } from '../../../components/discovery/TripWishlistPicker.tsx'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  getMemoryActions, compileDoAgain, compileAddToTrip, compileTakeMeBack, compileBringForward,
  directionsUrl, CAUTION_TEXT,
  type ActionMenu, type ActionDescriptor, type AddToTripPayload, type DoAgainPlan,
  type BroughtForward, type LeftBehind, type MemoryActionName,
} from './memoryActionsApi.ts';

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
  DO_AGAIN: 'Do this again',
  ADD_TO_TRIP: 'Add to trip',
  TAKE_ME_BACK: 'Take me back',
  VIEW_PLACE: 'View place',
  BRING_FORWARD_SAVED: 'Saved from that trip',
};
const ICON: Partial<Record<MemoryActionName, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>>> = {
  DO_AGAIN: Repeat, ADD_TO_TRIP: ListPlus, TAKE_ME_BACK: Navigation, VIEW_PLACE: MapPin, BRING_FORWARD_SAVED: History,
};
const SHOWN: readonly MemoryActionName[] = ['DO_AGAIN', 'ADD_TO_TRIP', 'TAKE_ME_BACK', 'VIEW_PLACE', 'BRING_FORWARD_SAVED'];

const LEFT_BEHIND_TEXT: Record<LeftBehind['reason'], string> = {
  PLACE_CLOSED: 'has closed',
  // Also a place Portava showed the person, but keeps outside the catalog. So it does not say why.
  PLACE_NOT_IN_CATALOG: 'cannot be brought forward',
  ALREADY_EXPERIENCED: 'is left out, because you already have a Memory there',
};

function formatWindow(beginsAt: string, endsAt: string): string {
  const b = new Date(beginsAt); const e = new Date(endsAt);
  const day = b.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const hm = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${hm(b)} to ${hm(e)}`;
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
    setMenu(res.ok ? { state: 'ok', menu: res.menu } : { state: 'error', message: errorCopy(res.message, 'What you can do here could not be loaded.') });
  }, [memoryId, access, current]);

  useEffect(() => { void load(); }, [load]);

  // Run a requested action ONCE, and only if the server offers it on this
  // Memory now — a "Do this" that arrives for a closed place lands on the
  // menu's own refusal, not on a plan.
  const autoRan = useRef(false);

  const fail = (message: string) => Alert.alert('Could not do that', errorCopy(message, 'Please try again.'));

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
      Linking.openURL(directionsUrl(res.navigation)).catch(() => fail('Your maps app could not be opened.'));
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
    return <View style={[album.panel, s.loading]} testID="memory-actions-loading"><ActivityIndicator size="small" color={brand.ink} /></View>;
  }
  if (menu.state === 'error') {
    return (
      <View style={album.panel} testID="memory-actions-error">
        <Text style={album.text}>Could not check what you can do with this Memory. {menu.message}</Text>
        <Pressable onPress={load} testID="memory-actions-retry" accessibilityRole="button" accessibilityLabel="Try again" style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]}>
          <Text style={[album.buttonText, album.onInk]}>Try again</Text>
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
        <View style={album.buttons}>
          {offeredActions.map((d, i) => {
            const Icon = ICON[d.action];
            // The first one that is offered is what the page is for. It takes the whole line.
            const first = i === 0;
            return (
              <Pressable
                key={d.action}
                style={({ pressed }) => [album.button, first ? [album.main, s.first] : [album.soft, s.other], busy !== null && busy !== d.action && album.off, pressed && album.pressed]}
                onPress={() => { void onPress(d, m); }}
                disabled={busy !== null}
                testID={`memory-action-${d.action}`}
                accessibilityRole="button"
                accessibilityLabel={LABEL[d.action]} accessibilityState={{ busy: busy === d.action }}
              >
                {busy === d.action ? <ActivityIndicator size="small" color={brand.ink} /> : Icon ? <Icon size={first ? 21 : 19} color={brand.ink} strokeWidth={2.3} /> : null}
                <Text style={album.buttonText}>{LABEL[d.action]}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {caution ? <Text style={album.text} testID="memory-actions-caution">{CAUTION_TEXT[caution]}</Text> : null}
      {saidRefusal ? (
        <View testID="memory-actions-note" style={album.panel}>
          <Text style={album.text}>{errorCopy(saidRefusal.message, 'Some actions are not available here right now.')}</Text>
          {RETRYABLE_REFUSALS.has(String(saidRefusal.reason)) ? (
            <Pressable onPress={load} testID="memory-actions-retry" accessibilityRole="button" accessibilityLabel="Try again" style={({ pressed }) => [album.button, album.own, album.ink, pressed && album.pressed]}>
              <Text style={[album.buttonText, album.onInk]}>Try again</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <Modal visible={plan !== null} transparent animationType="slide" onRequestClose={() => setPlan(null)}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" style={album.shade} onPress={() => setPlan(null)} onAccessibilityTap={() => setPlan(null)} />
        {plan ? (
          <View style={album.sheet} testID="do-again-sheet">
            <SheetHandle />
            <SheetHeader title={`Do this again: ${plan.place.name}`} onClose={() => setPlan(null)} closeLabel="Close this plan" />
            <ScrollView contentContainerStyle={s.words} showsVerticalScrollIndicator={false}>
              {plan.caution ? <Text style={album.text}>{CAUTION_TEXT[plan.caution]}</Text> : null}
              <Text style={s.now} testID="do-again-current">
                {plan.fusion.current.available ? plan.fusion.current.statement : 'Rumazi can\'t say whether it is open right now.'}
              </Text>
              <Text style={album.quiet} testID="do-again-historical">{plan.fusion.historical.claim}</Text>
              <TripSection plan={plan} onPickTrip={(id) => { void runDoAgain(id); }} />
            </ScrollView>
            <View style={s.sheetFoot}>
              <Pressable
                style={({ pressed }) => [album.button, album.main, s.footMain, pressed && album.pressed]}
                testID="do-again-add-to-trip"
                accessibilityRole="button"
                onPress={() => { const p = plan.addToTrip; closeThenRun(() => setPlan(null), () => setPickerPlace(p)); }}
              >
                <ListPlus size={20} color={brand.ink} strokeWidth={2.3} /><Text style={album.buttonText}>Add to a trip</Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [album.button, album.soft, s.footSecond, pressed && album.pressed]}
                testID="do-again-directions"
                accessibilityRole="button"
                onPress={() => { if (current()) Linking.openURL(directionsUrl(plan.navigation)).catch(() => fail('Your maps app could not be opened.')); }}
              >
                <Navigation size={19} color={brand.ink} strokeWidth={2.3} /><Text style={album.buttonText}>Directions</Text>
              </Pressable>
            </View>
            <SheetEnd />
          </View>
        ) : null}
      </Modal>

      <Modal visible={forward !== null} transparent animationType="slide" onRequestClose={() => setForward(null)}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" style={album.shade} onPress={() => setForward(null)} onAccessibilityTap={() => setForward(null)} />
        {forward ? (
          <View style={album.sheet} testID="bring-forward-sheet">
            <SheetHandle />
            <SheetHeader title="Saved on that trip" onClose={() => setForward(null)} closeLabel="Close what was saved" />
            <ScrollView contentContainerStyle={s.words} showsVerticalScrollIndicator={false}>
              {forward.items.length === 0 ? <Text style={album.text}>Nothing you saved on that trip can be brought forward.</Text> : null}
              {forward.items.map((it) => (
                <View key={it.addToTrip.id} style={album.row}>
                  <View style={album.grow}>
                    <Text style={album.strong}>{it.addToTrip.name}</Text>
                    {it.caution ? <Text style={album.quiet}>{CAUTION_TEXT[it.caution]}</Text> : null}
                  </View>
                  <Pressable
                    style={({ pressed }) => [album.button, album.small, album.ink, pressed && album.pressed]}
                    testID={`bring-forward-add-${it.addToTrip.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Add ${it.addToTrip.name} to a trip`}
                    onPress={() => { const p = it.addToTrip; closeThenRun(() => setForward(null), () => setPickerPlace(p)); }}
                  >
                    <ListPlus size={18} color={brand.paper} strokeWidth={2.3} /><Text style={[album.buttonText, album.onInk]}>Add</Text>
                  </Pressable>
                </View>
              ))}
              {forward.leftBehind.map((l, i) => (
                <Text key={`${l.placeName}-${i}`} style={album.quiet} testID="bring-forward-left-behind">
                  {l.placeName} {LEFT_BEHIND_TEXT[l.reason]}.
                </Text>
              ))}
            </ScrollView>
            <SheetEnd />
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
  if (c.state === 'unreadable') return <Text style={album.text} testID="do-again-trips-unreadable">Your trips could not be read, so free time was not checked.</Text>;
  if (c.state === 'no_trips') return <Text style={album.text} testID="do-again-no-trips">You have no upcoming trips. Add it to a new one.</Text>;
  if (c.state === 'none_matching') {
    return (
      <View testID="do-again-pick-trip" style={s.trip}>
        <Text style={album.text}>None of your upcoming trips goes to {plan.place.city ?? 'this place'}. Check free time on one:</Text>
        {c.candidates.map((tr) => (
          <Pressable key={tr.id} onPress={() => onPickTrip(tr.id)} testID={`do-again-trip-${tr.id}`} accessibilityRole="button" style={({ pressed }) => [album.row, pressed && album.pressed]}>
            <Text style={[album.strong, s.tripName]}>{tr.title}</Text>
            <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} />
          </Pressable>
        ))}
      </View>
    );
  }
  const f = plan.freedom;
  return (
    <View testID="do-again-trip" style={s.trip}>
      <Text style={album.strong}>On {c.trip.title}</Text>
      {f.consulted ? (
        f.windows.length > 0 ? (
          f.windows.map((w) => <Text key={w.id} style={album.text} testID="do-again-window">Free {formatWindow(w.beginsAt, w.endsAt)}</Text>)
        ) : <Text style={album.text} testID="do-again-no-window">No free time of an hour or more was found on this trip.</Text>
      ) : <Text style={album.text} testID="do-again-freedom-not-consulted">We could not check your free time on this trip.</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 12 },
  loading: { minHeight: 56, borderRadius: 28, paddingVertical: 14, alignItems: 'center', justifyContent: 'center' },
  first: { flexBasis: '100%', minHeight: 56, borderRadius: 28 },
  other: { flexGrow: 1 },
  words: { paddingHorizontal: 20, paddingBottom: 18, gap: 12 },
  now: { ...voice.card, color: brand.ink },
  trip: { marginTop: 6, borderRadius: 24, padding: 20, gap: 8, backgroundColor: brand.soft },
  tripName: { flex: 1 },
  sheetFoot: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, paddingHorizontal: 20, paddingTop: 6 },
  footMain: { flexGrow: 1, minHeight: 56, borderRadius: 28 },
  footSecond: { minHeight: 56, borderRadius: 28 },
});
