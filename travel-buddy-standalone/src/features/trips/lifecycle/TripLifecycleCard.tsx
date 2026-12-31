/**
 * TripLifecycleCard — the trip's §3.1 lifecycle and the owner's lifecycle
 * actions (TRIP-F23, WP-10).
 *
 * Shows the lifecycle the server derives (GET /lifecycle), with the facts it
 * could not read counted, and — for the owner — the arrows the status
 * registry draws from the stored status: cancel, archive, delete (and
 * complete, unless the screen already offers it). Each action is confirmed,
 * sent once with a key minted for that confirmation, and reported as the
 * server answered it: done, refused by name (a kernel refusal keeps its
 * reason), or not reached — with a retry that reuses the same key. Anybody else on the trip can leave it here (D18-2). The owner's own pending Trail payment is said apart, in an alert: the screen may close.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Pressable, Alert, AccessibilityInfo } from 'react-native';
import { Archive, Ban, Trash2, CheckCircle2, CloudOff, Flag, LogOut } from 'lucide-react-native';

import { color } from '../../../theme/tokens.ts';
import { brand, voice } from '../../../theme/brand.ts';
import { tripCard } from '../shared/tripLook.tsx';
import { intentKey, writeFailureText, type ApiRead, type ApiWrite } from '../shared/tripApi.ts'; import { TRAIL_PAYMENT_TEXT, TRAIL_PAYMENT_TITLE } from '../shared/trailPaymentNotice.ts';
import {
  lifecycleActions, runLifecycleAction, fetchTripLifecycle, lifecycleLabel, ACTION_COPY,
  type LifecycleAction, type TripLifecycleRead,
} from './tripLifecycle.ts';

interface Props {
  tripId: string;
  isOwner: boolean; /** The server said that this person may leave the trip now. */ canLeave?: boolean;
  storedStatus: string | null | undefined;
  /** Actions the screen already offers elsewhere (e.g. its own "Mark complete"). */
  exclude?: LifecycleAction[];
  /** Called after an action the server accepted, so the screen re-reads the trip. */
  onChanged?: (action: LifecycleAction) => void;
  /** Test seams. */
  load?: typeof fetchTripLifecycle;
  act?: typeof runLifecycleAction;
  confirm?: (title: string, body: string, destructive: boolean) => Promise<boolean>; notify?: (title: string, body: string) => void;
}

function alertConfirm(title: string, body: string, destructive: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(title, body, [
      { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Continue', style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

const ICON: Record<LifecycleAction, typeof Archive> = { cancel: Ban, complete: Flag, archive: Archive, delete: Trash2, leave: LogOut };

export function TripLifecycleCard({
  tripId, isOwner, canLeave = false, storedStatus, exclude = [], onChanged,
  load = fetchTripLifecycle, act = runLifecycleAction, confirm = alertConfirm, notify = Alert.alert,
}: Props) {
  const [read, setRead] = useState<ApiRead<TripLifecycleRead> | undefined>(undefined);
  const [busy, setBusy] = useState<LifecycleAction | null>(null);
  const [last, setLast] = useState<{ action: LifecycleAction; result: ApiWrite<unknown> } | null>(null);
  const keys = useRef<Partial<Record<LifecycleAction, string>>>({});

  const run = useCallback(async () => {
    setRead(undefined);
    try { setRead(await load(tripId)); }
    catch (e: any) { setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }); }
  }, [tripId, load]);
  useEffect(() => { void run(); }, [run]);

  const actions = lifecycleActions(storedStatus, isOwner, canLeave).filter((a) => !exclude.includes(a));

  const send = useCallback(async (action: LifecycleAction, retry: boolean) => {
    if (!retry) {
      const copy = ACTION_COPY[action];
      if (!(await confirm(copy.confirmTitle, copy.confirmBody, action !== 'complete'))) return;
      keys.current[action] = intentKey(`trip-${action}:${tripId}`);
    }
    const key = keys.current[action] ?? intentKey(`trip-${action}:${tripId}`);
    setBusy(action);
    const result = await act(tripId, action, key);
    setBusy(null);
    setLast({ action, result });
    AccessibilityInfo.announceForAccessibility(result.state === 'done' ? ACTION_COPY[action].done
      : result.state === 'refused' ? `${ACTION_COPY[action].label} was refused. ${writeFailureText(result)}` : writeFailureText(result));
    if (result.state === 'done') {
      delete keys.current[action];
      if (result.payment) notify(TRAIL_PAYMENT_TITLE[result.payment], TRAIL_PAYMENT_TEXT[result.payment]);
      onChanged?.(action);
      // Somebody who left may no longer read the trip. The screen closes.
      if (action !== 'leave') void run();
    }
  }, [tripId, act, confirm, notify, onChanged, run]);

  // Nothing to show a crew member when the lifecycle could not even be read.
  if (!isOwner && !canLeave && read?.state !== 'ok') return null;

  return (
    <View style={s.wrap} testID="trip-lifecycle-card">
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Trip status</Text>
          {read === undefined ? (
            <ActivityIndicator size="small" color={brand.ink} style={{ alignSelf: 'flex-start', marginTop: 10 }} testID="trip-lifecycle-loading" />
          ) : read.state === 'ok' ? (
            <Text style={s.detail} testID="trip-lifecycle-state">{lifecycleLabel(read.data)}</Text>
          ) : read.state === 'unavailable' ? (
            <View style={s.inline} testID="trip-lifecycle-unavailable">
              <CloudOff size={19} strokeWidth={2.2} color={brand.ink} />
              <Text style={[s.detail, { marginTop: 0, flex: 1 }]}>Couldn&apos;t read the status of this trip.</Text>
              <Pressable onPress={() => void run()} hitSlop={12} testID="trip-lifecycle-retry" accessibilityRole="button"><Text style={s.link}>Retry</Text></Pressable>
            </View>
          ) : null}

          {actions.length > 0 ? (
            <View style={s.buttons}>
              {actions.map((a) => {
                const Icon = ICON[a];
                return (
                  <Pressable
                    key={a}
                    disabled={busy !== null}
                    onPress={() => void send(a, false)}
                    style={({ pressed }) => [s.button, busy !== null && busy !== a && { opacity: 0.5 }, pressed && s.pressed]}
                    testID={`trip-lifecycle-${a}`}
                    accessibilityRole="button"
                    accessibilityLabel={ACTION_COPY[a].label}
                    accessibilityState={{ disabled: busy !== null, busy: busy === a }}
                  >
                    {busy === a ? <ActivityIndicator size="small" color={brand.ink} /> : <Icon size={19} strokeWidth={2.2} color={a === 'delete' || a === 'cancel' ? brand.strong : brand.ink} />}
                    <Text style={[s.buttonText, (a === 'delete' || a === 'cancel') && { color: brand.strong }]}>{ACTION_COPY[a].label}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {last?.result.state === 'done' ? (
            <View style={s.inline} testID={`trip-lifecycle-done-${last.action}`}>
              <CheckCircle2 size={19} strokeWidth={2.2} color={color.success} />
              <Text style={[s.detail, { color: color.success, marginTop: 0 }]}>{ACTION_COPY[last.action].done}</Text>
              {last.result.payment ? <Text style={[s.detail, { color: brand.strong, marginTop: 0, flex: 1 }]} testID="trip-lifecycle-payment">{TRAIL_PAYMENT_TEXT[last.result.payment]}</Text> : null}
            </View>
          ) : last?.result.state === 'refused' ? (
            <Text style={[s.detail, { color: brand.strong }]} testID={`trip-lifecycle-refused-${last.action}`}>
              {ACTION_COPY[last.action].label} was refused. {writeFailureText(last.result)}
            </Text>
          ) : last?.result.state === 'unavailable' ? (
            <View testID={`trip-lifecycle-unreached-${last.action}`}>
              <Text style={[s.detail, { color: brand.strong }]}>{writeFailureText(last.result)}</Text>
              <Pressable onPress={() => void send(last.action, true)} style={({ pressed }) => [s.button, s.again, pressed && s.pressed]} testID="trip-lifecycle-action-retry" accessibilityRole="button">
                <Text style={s.buttonText}>Try again</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, paddingVertical: 14 },
  row: tripCard.row,
  title: { ...voice.card, color: brand.ink },
  detail: { ...tripCard.body, marginTop: 4 },
  link: { ...tripCard.link, color: brand.ink, textDecorationLine: 'underline' },
  buttons: { ...tripCard.buttons, marginTop: 16 },
  button: tripCard.button,
  again: { marginTop: 12 },
  buttonText: tripCard.buttonText,
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  inline: { ...tripCard.inline, marginTop: 12 },
});
