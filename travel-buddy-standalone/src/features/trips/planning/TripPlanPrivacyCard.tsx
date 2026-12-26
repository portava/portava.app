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
 * read that starts a few seconds after the reply was lost, and longer when we
 * stopped waiting for a slow server. A retry or opening the card again does not
 * shorten that wait, and a later choice for the same plan does so only when the
 * server says that it refuses the older one. A choice made on a plan that was
 * changed in the meantime is not saved: "Only me", or fewer people than now, is
 * sent once more on the new state, also when the card was closed meanwhile, and
 * anything else is said. A plan read that failed is said, not drawn as a trip
 * with no plans.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { Eye } from 'lucide-react-native';

import { color, space, radius, type as t, shadow } from '../../../theme/tokens.ts';
import { useLatestRead } from '../shared/latestRead.ts';
import type { ApiRead } from '../shared/tripApi.ts';
import { answerWithin } from '../../../lib/answerWithin.ts';
import { freshToken, isCurrentSessionToken } from '../../../services/apiToken.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import {
  readOwnPlanScopes, setPlanItemPrivacyScope, isOvertaken, SCOPE_WRITE_LIMIT_MS, OFFERED_PRIVACY_SCOPES, PRIVACY_SCOPE_LABEL,
  type OwnPlanItem, type ScopeWrite, type SharedPlanRead, type TripPlanPrivacyScope,
} from './tripPlanPrivacy.ts'; import { tr, labelled, sentenceGap } from '../../../i18n/index.ts'; import { shownName } from '../../../lib/location/shownPlace.ts';

interface Props {
  tripId: string;
  currentUserId: string;
  /** The screen's shared plan read; without it the card reads the plan itself. */
  loadPlans?: SharedPlanRead;
  /** The trip is public and shown in Discover, so search gives the names of its plans to strangers (foundInSearch). */
  foundInSearch?: boolean;
  /** Test seams. */
  load?: typeof readOwnPlanScopes;
  setScope?: typeof setPlanItemPrivacyScope;
}

type Change = { scope: TripPlanPrivacyScope; result: ScopeWrite | 'pending' };

/** How long a write whose reply was lost gets before its scope is read once more. */
const SETTLE_MS = 5_000;
/** The same for a write that we stopped waiting for: the server may still be working on it, so its scope is read three times. */
const TIMED_OUT_SETTLE_MS = [SETTLE_MS, 20_000, 45_000];

/**
 * A choice the server has not answered. `sending`: its card still waits for the
 * reply. `left`: its card has gone, and the request still runs. `lost`: no reply
 * came, so it may still take effect, and a check is planned. `due`: it has had
 * its time, and a read that starts now decides.
 * `proves`: a read that shows its audience means it was stored. Not so when the
 * plan already had that audience, or when another open choice asked for it too.
 * `ordered`: it names the state it was made on, so a server that looks at this
 * refuses it once a later choice is saved.
 */
type OpenChoice = { itemId: string; scope: TripPlanPrivacyScope; state: 'sending' | 'left' | 'lost' | 'due'; proves: boolean; ordered: boolean };

// Kept by viewer and trip outside the card: a write does not stop when its card closes.
const NONE: OpenChoice[] = [];
const openChoices = new Map<string, OpenChoice[]>();
/** `choices`: the list changed. `due`: read again. `stale`: another card learned more, so forget what was read too. */
type OpenCard = (news: 'choices' | 'due' | 'stale') => void;
const openCards = new Map<string, Set<OpenCard>>();
const openIn = (view: string) => openChoices.get(view) ?? NONE;

function setOpenIn(view: string, choices: OpenChoice[], by?: OpenCard | null) {
  if (choices.length) openChoices.set(view, choices);
  else openChoices.delete(view);
  openCards.get(view)?.forEach((card) => card(card === by ? 'choices' : 'stale'));
}

function choiceDue(view: string, choice: OpenChoice) {
  if (!openIn(view).includes(choice)) return;
  choice.state = 'due';
  const cards = openCards.get(view);
  if (cards) cards.forEach((card) => card('due'));
  // With no card open, the next one reads after this anyway.
  else setOpenIn(view, openIn(view).filter((c) => c !== choice));
}

function choiceLost(view: string, choice: OpenChoice, timedOut = false) {
  choice.state = 'lost';
  const waits = timedOut ? TIMED_OUT_SETTLE_MS : [SETTLE_MS];
  waits.forEach((ms, i) => setTimeout(() => {
    if (i === waits.length - 1) choiceDue(view, choice);
    else if (openIn(view).includes(choice)) openCards.get(view)?.forEach((card) => card('due'));
  }, ms));
  openCards.get(view)?.forEach((card) => card('choices'));
}

/** What is still open after a read: not what was due when it started, nor a choice it proves with no other one beside it. */
function openAfterRead(choices: OpenChoice[], due: OpenChoice[], plans: OwnPlanItem[]): OpenChoice[] {
  const left = choices.filter((c) => !due.includes(c));
  return left.filter((c) => {
    const shown = plans.find((p) => p.id === c.itemId)?.scope;
    return c.state === 'sending' || !c.proves || left.some((o) => o.itemId === c.itemId && o.state !== 'sending' && o.scope !== shown);
  });
}

/** Whether a choice shows the plan to nobody who cannot see it now. */
function showsNoMore(scope: TripPlanPrivacyScope, now: TripPlanPrivacyScope | null): boolean {
  return scope === 'private' || scope === now || (scope === 'crew' && now === 'public');
}

/** Not certain is "no". */
async function isSignedInAs(userId: string): Promise<boolean> {
  const token = await freshToken();
  return token !== null && isCurrentSessionToken(userId, token);
}

export function TripPlanPrivacyCard(props: Props) {
  // A retry or a save can finish after a different viewer or trip takes over.
  const view = JSON.stringify([props.tripId, props.currentUserId]);
  return <ViewerPlanPrivacy key={view} view={view} {...props} />;
}

function ViewerPlanPrivacy({ view, tripId, currentUserId, loadPlans, foundInSearch = false, load = readOwnPlanScopes, setScope = setPlanItemPrivacyScope }: Props & { view: string }) {
  const [read, setRead] = useState<ApiRead<OwnPlanItem[]> | undefined>(undefined);
  const [changes, setChanges] = useState<Record<string, Change>>({});
  const [open, setOpen] = useState(() => openIn(view));

  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Nobody waits for these replies any more. The reply, or the write's time limit, plans the check.
      for (const choice of openIn(view)) if (choice.state === 'sending') choice.state = 'left';
    };
  }, [view]);

  const readScopes = useCallback(
    () => (loadPlans ? load(tripId, currentUserId, loadPlans) : load(tripId, currentUserId)),
    [tripId, currentUserId, loadPlans, load],
  );
  // A manual retry and a refreshed shared loader compete for the same list.
  const beginRead = useLatestRead();
  const readsUnderWay = React.useRef(0);
  const thisCard = React.useRef<OpenCard | null>(null);
  const reload = useCallback(() => {
    const current = beginRead();
    readsUnderWay.current += 1;
    const due = openIn(view).filter((c) => c.state === 'due');
    return readScopes().then(result => {
      if (!current()) return;
      setRead(result);
      if (result.state !== 'ok') return;
      const left = openAfterRead(openIn(view), due, result.data);
      if (left.length < openIn(view).length) setOpenIn(view, left, thisCard.current);
    }, () => {
      if (current()) setRead({ state: 'unavailable', detail: tr('tripPayments.pleaseCheckYourConnection') });
    }).finally(() => { readsUnderWay.current -= 1; });
  }, [view, beginRead, readScopes]);
  useEffect(() => { void reload(); }, [reload]);

  React.useLayoutEffect(() => {
    const card: OpenCard = (news) => {
      // A copy, because a choice changes its state in place.
      setOpen([...openIn(view)]);
      if (news === 'stale') setRead(undefined);
      if (news !== 'choices') void reload();
    };
    const cards = openCards.get(view) ?? new Set<OpenCard>();
    openCards.set(view, cards.add(card));
    thisCard.current = card;
    setOpen(openIn(view));
    return () => {
      cards.delete(card);
      if (cards.size === 0) openCards.delete(view);
    };
  }, [view, reload]);

  const settlingChoices = (item: OwnPlanItem) => open.filter((c) => c.itemId === item.id && c.state !== 'sending' && c.scope !== item.scope);
  const isSettling = (item: OwnPlanItem) => settlingChoices(item).length > 0;
  const settling = read?.state === 'ok' && read.data.some(isSettling);
  const checkPlanned = read?.state === 'ok' && read.data.some((item) => settlingChoices(item).some((c) => c.state !== 'left'));
  const lastLost = Object.values(changes).some(({ result }) => result !== 'pending' && result.state === 'unavailable');
  const unconfirmed = settling || lastLost;
  const lastOvertaken = Object.values(changes).some(({ result }) => result !== 'pending' && isOvertaken(result));

  const choose = useCallback(async ({ id: itemId, scope: shown, updatedAt }: OwnPlanItem, scope: TripPlanPrivacyScope) => {
    const same = openIn(view).filter((c) => c.itemId === itemId && c.scope === scope);
    for (const c of same) c.proves = false;
    const choice: OpenChoice = { itemId, scope, state: 'sending', proves: shown !== null && shown !== scope && same.length === 0, ordered: Boolean(updatedAt) };
    openChoices.set(view, [...openIn(view), choice]);
    setChanges((c) => ({ ...c, [itemId]: { scope, result: 'pending' } }));
    const send = async (seenAt?: string): Promise<ScopeWrite> => {
      try {
        return await (seenAt ? setScope(tripId, itemId, scope, seenAt) : setScope(tripId, itemId, scope));
      } catch {
        return { state: 'unavailable', detail: tr('tripPayments.noReplyReceived') };
      }
    };
    let result = await send(updatedAt);
    if (isOvertaken(result)) {
      const fresh = await answerWithin(SCOPE_WRITE_LIMIT_MS, async () => {
        const plans = await readScopes().catch(() => null);
        // Leaving the page does not take the choice back, but another account must not send it.
        return mounted.current || await isSignedInAs(currentUserId) ? plans : null;
      }, null);
      const now = fresh?.state === 'ok' ? fresh.data.find((p) => p.id === itemId) : undefined;
      const latest = openIn(view).filter((c) => c.itemId === itemId).pop() === choice;
      if (now?.updatedAt && latest && showsNoMore(scope, now.scope)) result = await send(now.updatedAt);
    }
    if (result.state === 'saved' && result.ordered) {
      // The server refuses these from now on, so they cannot take effect any more.
      openChoices.set(view, openIn(view).filter((c) => c === choice || c.itemId !== itemId || !c.ordered || c.state === 'sending'));
    }
    if (result.state === 'unavailable') choiceLost(view, choice, result.timedOut);
    else if (mounted.current) setOpenIn(view, openIn(view).filter((c) => c !== choice), thisCard.current);
    else choiceDue(view, choice);
    if (!mounted.current) return;
    setChanges((c) => ({ ...c, [itemId]: { scope, result } }));
    if (result.state === 'unavailable' || isOvertaken(result)) {
      setRead(undefined);
      void reload();
    } else if (result.state === 'saved') {
      // The server's answer, not the tap: if it says something else, that is what is true.
      setRead((r) => (r?.state === 'ok'
        ? { state: 'ok', data: r.data.map((it) => (it.id === itemId ? { ...it, scope: result.scope, updatedAt: result.updatedAt } : it)) }
        : r));
      // A read that left before this save may still bring the audience from before it.
      if (readsUnderWay.current > 0) void reload();
    }
  }, [view, tripId, currentUserId, setScope, readScopes, reload]);

  return (
    <View style={s.wrap} testID="trip-plan-privacy-card">
      <View style={s.row}>
        <Eye size={14} color={color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{tr('tripPayments.whoCanSeePlans')}</Text>
          {foundInSearch ? (
            <Text style={s.detail}>{tr('tripPayments.tripShownPlanNamesFound', { crew: PRIVACY_SCOPE_LABEL.crew, everyone: PRIVACY_SCOPE_LABEL.public })}</Text>
          ) : null}
          {unconfirmed ? (
            <Text accessibilityRole="alert" style={[s.detail, { color: color.signalStrong }]}>
              {settling && !lastLost ? tr('tripPayments.weCouldNotConfirmEarlierChange') : tr('tripPayments.weCouldNotConfirmChange')}{sentenceGap()}{settling
                ? (checkPlanned ? tr('tripPayments.itMayStillTakeEffectWeChecking') : tr('tripPayments.itMayStillTakeEffect'))
                : read?.state === 'ok'
                ? tr('tripPayments.theCurrentSettingsShownBelow')
                : tr('tripPayments.checkWhoCanSeePlansBeforeChanging')}
            </Text>
          ) : null}
          {lastOvertaken && read?.state !== 'ok' ? (
            <Text accessibilityRole="alert" style={s.detail} testID="plan-privacy-not-saved">
              {tr('tripPayments.yourChangeNotSavedBecausePlanChanged')}
            </Text>
          ) : null}
          {read === undefined ? (
            <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID="plan-privacy-reading" accessibilityLabel={tr('tripPayments.readingYourPlans')} />
          ) : read.state !== 'ok' ? (
            <View testID="plan-privacy-read-failed">
              <Text style={[s.detail, { color: color.signalStrong }]}>
                {tr('tripPayments.couldntReadTripsPlan', { detail: read.state === 'off' ? tr('tripPayments.notSignedIn') : errorCopy(read.detail, tr('tripPayments.serverGaveNoUsableAnswer')) })}
              </Text>
              <Pressable onPress={() => { setRead(undefined); void reload(); }} style={s.button} testID="plan-privacy-reread" accessibilityRole="button" accessibilityLabel={tr('tripPayments.readYourPlansAgain')}>
                <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
              </Pressable>
            </View>
          ) : read.data.length === 0 ? (
            <Text style={s.detail} testID="plan-privacy-empty">{tr('tripPayments.youHaventAddedAnyPlansTrip')}</Text>
          ) : read.data.map((item) => {
            const change = changes[item.id];
            const res = change && change.result !== 'pending' ? change.result : null;
            const pending = change?.result === 'pending';
            const known = isSettling(item) ? null : item.scope;
            // An earlier choice may have been stored after the one that was saved.
            const kept = res?.state === 'saved' && !isSettling(item)
              && (item.scope === res.scope || (res.scope === null && item.scope === change.scope));
            return (
              <View key={item.id} style={s.item} testID={`plan-privacy-${item.id}`}>
                <Text style={s.itemTitle} numberOfLines={1}>{shownName(item.title) || tr('tripPayments.untitledPlan')}</Text>
                <Text style={s.detail} testID={`plan-privacy-scope-${item.id}`}>
                  {tr('tripPayments.seenBy', { privacyScopeLabel: known ? PRIVACY_SCOPE_LABEL[known] : tr('tripPayments.notKnown') })}
                </Text>
                <View style={s.buttons}>
                  {OFFERED_PRIVACY_SCOPES.map((scope) => {
                    const on = known === scope;
                    return (
                      <Pressable
                        key={scope}
                        disabled={pending}
                        onPress={() => void choose(item, scope)}
                        style={[s.button, on && s.buttonOn, pending && { opacity: 0.5 }]}
                        testID={`plan-privacy-set-${item.id}-${scope}`}
                        accessibilityRole="button"
                        accessibilityLabel={labelled(shownName(item.title) || tr('tripPayments.untitledPlan'), PRIVACY_SCOPE_LABEL[scope])}
                        accessibilityState={{ selected: on, disabled: pending }}
                      >
                        <Text style={[s.buttonText, on && s.buttonTextOn]}>{PRIVACY_SCOPE_LABEL[scope]}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {pending ? <ActivityIndicator size="small" color={color.signal} style={{ alignSelf: 'flex-start', marginTop: space.xs }} testID={`plan-privacy-saving-${item.id}`} accessibilityLabel={tr('tripPayments.saving')} /> : null}
                {kept ? (
                  <Text style={[s.detail, { color: color.success }]} testID={`plan-privacy-saved-${item.id}`}>{tr('tripPayments.saved')}</Text>
                ) : res?.state === 'saved' && known ? (
                  <Text accessibilityRole="alert" style={s.detail} testID={`plan-privacy-replaced-${item.id}`}>{tr('tripPayments.changedAgainAfterChoice')}</Text>
                ) : res?.state === 'refused' ? (
                  <Text style={[s.detail, { color: color.signalStrong }]} testID={`plan-privacy-refused-${item.id}`}>{tr('tripPayments.notChanged', { detail: res.detail })}</Text>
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
