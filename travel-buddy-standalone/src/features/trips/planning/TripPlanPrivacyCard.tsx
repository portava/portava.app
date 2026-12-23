/**
 * TripPlanPrivacyCard — who can see each plan you added to this trip, and the
 * control to change it (census-trips TR116, §6.3).
 *
 * The server has stored, enforced and served a plan's `privacyScope` since
 * 2770 and §90/§96; the app never read or wrote it. This card reads it for the
 * viewer's own plans (tripPlanPrivacy.ts) and sets it through the plan route.
 *
 * WHAT IT DOES NOT DO
 * ===================
 * It does not show an audience it was not told. A scope the server did not
 * read is "not known", never "Trip crew". "Saved" is shown only on the
 * server's answer, and the scope then drawn is the one the server returned. A
 * refusal is shown with its message. A lost reply triggers a fresh read
 * because a write may already have succeeded. While that read does not show the
 * change, the write may still be running: the audience is "not known" until a
 * second read a few seconds later. A plan read that failed is said, not drawn
 * as a trip with no plans.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { Eye } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import { useLatestRead } from '../shared/latestRead.ts';
import type { ApiRead } from '../shared/tripApi.ts';
import {
  readOwnPlanScopes, setPlanItemPrivacyScope, OFFERED_PRIVACY_SCOPES, PRIVACY_SCOPE_LABEL,
  type OwnPlanItem, type ScopeWrite, type SharedPlanRead, type TripPlanPrivacyScope,
} from './tripPlanPrivacy.ts';

interface Props {
  tripId: string;
  currentUserId: string;
  /** The screen's shared plan read; without it the card reads the plan itself. */
  loadPlans?: SharedPlanRead;
  /** Test seams. */
  load?: typeof readOwnPlanScopes;
  setScope?: typeof setPlanItemPrivacyScope;
}

/** `settling`: the reply was lost, and only the read straight after it has been made. */
type Change = { scope: TripPlanPrivacyScope; result: ScopeWrite | 'pending'; settling?: boolean };

/** How long a write whose reply was lost gets before its scope is read once more. */
const SETTLE_MS = 5_000;

export function TripPlanPrivacyCard(props: Props) {
  // A retry or a save can finish after a different viewer or trip takes over.
  return <ViewerPlanPrivacy key={JSON.stringify([props.tripId, props.currentUserId])} {...props} />;
}

function ViewerPlanPrivacy({ tripId, currentUserId, loadPlans, load = readOwnPlanScopes, setScope = setPlanItemPrivacyScope }: Props) {
  const [read, setRead] = useState<ApiRead<OwnPlanItem[]> | undefined>(undefined);
  const [changes, setChanges] = useState<Record<string, Change>>({});

  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const unconfirmed = Object.values(changes).some(({ result }) => result !== 'pending' && result.state === 'unavailable');

  const readScopes = useCallback(
    () => (loadPlans ? load(tripId, currentUserId, loadPlans) : load(tripId, currentUserId)),
    [tripId, currentUserId, loadPlans, load],
  );
  // A manual retry and a refreshed shared loader compete for the same list.
  const beginRead = useLatestRead();
  const readsUnderWay = React.useRef(0);
  const reload = useCallback(() => {
    const current = beginRead();
    readsUnderWay.current += 1;
    return readScopes().then(result => { if (current()) setRead(result); }, () => {
      if (current()) setRead({ state: 'unavailable', detail: 'Please check your connection.' });
    }).finally(() => { readsUnderWay.current -= 1; });
  }, [beginRead, readScopes]);
  useEffect(() => { void reload(); }, [reload]);

  const isSettling = (item: OwnPlanItem) => {
    const change = changes[item.id];
    return change?.settling === true && change.scope !== item.scope;
  };
  const settling = read?.state === 'ok' ? read.data.filter(isSettling).map((item) => item.id).join(',') : '';
  const endSettling = useCallback((ids?: string[]) => setChanges((c) => Object.fromEntries(Object.entries(c).map(
    ([id, change]) => [id, !ids || ids.includes(id) ? { ...change, settling: false } : change]))), []);
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => { void reload().then(() => endSettling(settling.split(','))); }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling, reload, endSettling]);

  const choose = useCallback(async (itemId: string, scope: TripPlanPrivacyScope) => {
    setChanges((c) => ({ ...c, [itemId]: { scope, result: 'pending' } }));
    let result: ScopeWrite;
    try {
      result = await setScope(tripId, itemId, scope);
    } catch {
      result = { state: 'unavailable', detail: 'No reply received.' };
    }
    if (!mounted.current) return;
    setChanges((c) => ({ ...c, [itemId]: { scope, result, settling: result.state === 'unavailable' } }));
    if (result.state === 'unavailable') {
      setRead(undefined);
      void reload();
    } else if (result.state === 'saved') {
      // The server's answer, not the tap: if it says something else, that is what is true.
      setRead((r) => (r?.state === 'ok'
        ? { state: 'ok', data: r.data.map((it) => (it.id === itemId ? { ...it, scope: result.scope } : it)) }
        : r));
      // A read that left before this save may still bring the audience from before it.
      if (readsUnderWay.current > 0) void reload();
    }
  }, [tripId, setScope, reload]);

  return (
    <View style={s.wrap} testID="trip-plan-privacy-card">
      <View style={s.row}>
        <Eye size={14} color={color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Who can see your plans</Text>
          {unconfirmed ? (
            <Text accessibilityRole="alert" style={[s.detail, { color: color.signalStrong }]}>
              We could not confirm your change. {settling
                ? 'It may still take effect. We are checking again.'
                : read?.state === 'ok'
                ? 'The current settings are shown below.'
                : 'Check who can see your plans before changing them again.'}
            </Text>
          ) : null}
          {read === undefined ? (
            <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID="plan-privacy-reading" accessibilityLabel="Reading your plans" />
          ) : read.state !== 'ok' ? (
            <View testID="plan-privacy-read-failed">
              <Text style={[s.detail, { color: color.signalStrong }]}>
                Couldn&apos;t read this trip&apos;s plan — {read.state === 'off' ? 'not signed in' : read.detail}
              </Text>
              <Pressable onPress={() => { endSettling(); setRead(undefined); void reload(); }} style={s.button} testID="plan-privacy-reread" accessibilityRole="button" accessibilityLabel="Read your plans again">
                <Text style={s.buttonText}>Try again</Text>
              </Pressable>
            </View>
          ) : read.data.length === 0 ? (
            <Text style={s.detail} testID="plan-privacy-empty">You haven&apos;t added any plans to this trip.</Text>
          ) : read.data.map((item) => {
            const change = changes[item.id];
            const res = change && change.result !== 'pending' ? change.result : null;
            const pending = change?.result === 'pending';
            const known = isSettling(item) ? null : item.scope;
            return (
              <View key={item.id} style={s.item} testID={`plan-privacy-${item.id}`}>
                <Text style={s.itemTitle} numberOfLines={1}>{item.title || 'Untitled plan'}</Text>
                <Text style={s.detail} testID={`plan-privacy-scope-${item.id}`}>
                  Seen by: {known ? PRIVACY_SCOPE_LABEL[known] : 'not known'}
                </Text>
                <View style={s.buttons}>
                  {OFFERED_PRIVACY_SCOPES.map((scope) => {
                    const on = known === scope;
                    return (
                      <Pressable
                        key={scope}
                        disabled={pending}
                        onPress={() => void choose(item.id, scope)}
                        style={[s.button, on && s.buttonOn, pending && { opacity: 0.5 }]}
                        testID={`plan-privacy-set-${item.id}-${scope}`}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.title || 'Untitled plan'}: ${PRIVACY_SCOPE_LABEL[scope]}`}
                        accessibilityState={{ selected: on, disabled: pending }}
                      >
                        <Text style={[s.buttonText, on && s.buttonTextOn]}>{PRIVACY_SCOPE_LABEL[scope]}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {pending ? <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID={`plan-privacy-saving-${item.id}`} accessibilityLabel="Saving" /> : null}
                {res?.state === 'saved' ? (
                  <Text style={[s.detail, { color: color.success }]} testID={`plan-privacy-saved-${item.id}`}>Saved</Text>
                ) : res?.state === 'refused' ? (
                  <Text style={[s.detail, { color: color.signalStrong }]} testID={`plan-privacy-refused-${item.id}`}>Not changed — {res.detail}</Text>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden', paddingVertical: space.xs },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  item: { marginTop: space.sm },
  itemTitle: { ...t.small, color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: space.xs },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
  button: { alignSelf: 'flex-start', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, marginTop: space.xs },
  buttonOn: { backgroundColor: color.deep, borderColor: color.deep },
  buttonText: { ...t.small, color: color.ink },
  buttonTextOn: { color: '#fff' },
});
