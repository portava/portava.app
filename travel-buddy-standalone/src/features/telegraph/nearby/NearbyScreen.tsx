import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../../components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../../context/SessionContext.tsx';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { currentDiscoveryScope } from '../../../services/discoveryViewerScope.ts';
import { searchUsers, type TravelerSearchResult } from '../../../services/follows.ts';
import { useTelegraphPalette } from '../theme/telegraphTheme.ts';
import { loadWindowSignal, nearbyIdentity, nearbyRequest, NearbyUnavailable, saveWindowSignal, type Audience, type EtaGrant, type Geography, type Proximity, type ReachablePeople, type SharingWindow } from './nearbyApi.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { codeText, formatDateTime, latinDigits, tr } from '../../../i18n/index.ts';

interface Context { owner: MessagingOwnerRequest; signal: AbortSignal; revision: number }
const current = (ctx: Context) => ctx.owner.isCurrent() && !ctx.signal.aborted;
const errorText = (error: unknown) => errorCopy(error, tr('telegraph.couldNotCompleteRequestTryAgain'));
const personName = (person: TravelerSearchResult) => person.username ? `@${person.username}` : person.displayName || tr('telegraph.traveler'); const dateText = (value: string) => Number.isFinite(Date.parse(value)) ? formatDateTime(value, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : tr('telegraph.timeUnavailable');

function useRead<T>(ctx: Context, read: () => Promise<T>, deps: React.DependencyList) {
  const [state, setState] = useState<{ value?: T; error?: string; unavailable?: boolean; loading: boolean }>({ loading: true });
  const [revision, reload] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ loading: true });
    void read().then(value => { if (active && current(ctx)) setState({ value, loading: false }); })
      .catch(error => { if (active && current(ctx)) setState({ error: errorText(error), unavailable: error instanceof NearbyUnavailable, loading: false }); });
    return () => { active = false; };
  // read is supplied alongside its explicit dependencies, so state updates do not refetch.
  }, [ctx, revision, ...deps]);
  const refresh = useCallback(() => reload(n => n + 1), []);
  return { ...state, reload: refresh };
}

function useAction(ctx: Context) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const run = async (action: () => Promise<void>, success: string) => {
    if (lock.current || !current(ctx)) return;
    lock.current = true; setBusy(true); setMessage(null);
    try { await action(); if (current(ctx)) setMessage(success); }
    catch (error) { if (current(ctx)) setMessage(errorText(error)); }
    finally { if (current(ctx)) { lock.current = false; setBusy(false); } }
  };
  return { busy, message, run };
}

function Copy({ children, title = false }: { children: React.ReactNode; title?: boolean }) {
  const p = useTelegraphPalette();
  return <Text style={[title ? styles.title : styles.copy, { color: title ? p.recvText : p.mute }]}>{children}</Text>;
}
function Button({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  const p = useTelegraphPalette();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.button, { borderColor: p.operational, opacity: disabled ? 0.5 : 1 }]}><Text style={{ color: p.operational, fontSize: 16, fontWeight: '600' }}>{label}</Text></Pressable>;
}
function Section({ children }: { children: React.ReactNode }) {
  const p = useTelegraphPalette();
  return <View style={[styles.section, { backgroundColor: p.surfaceRaised, borderColor: p.hairline }]}>{children}</View>;
}
function ReadState({ state }: { state: { loading: boolean; error?: string; unavailable?: boolean; reload: () => void } }) {
  return state.loading ? <ActivityIndicator accessibilityLabel={tr('telegraph.loadingNearby')} /> : state.error ? <><Copy>{state.error}</Copy>{!state.unavailable && <Button label={tr('common.retry')} onPress={state.reload} />}</> : null;
}
function Choices<T extends string | null>({ label, values, selected, onSelect, disabled }: { label: string; values: Array<[T, string]>; selected: T; onSelect: (value: T) => void; disabled: boolean }) {
  const p = useTelegraphPalette();
  return <View style={styles.choices}><Copy title>{label}</Copy>{values.map(([value, text]) => <Pressable key={value ?? 'none'} accessibilityRole="radio" accessibilityState={{ checked: selected === value, disabled }} disabled={disabled} onPress={() => onSelect(value)} style={[styles.choice, { borderColor: selected === value ? p.operational : p.hairline }]}><Text style={{ color: p.recvText, fontSize: 16 }}>{selected === value ? '● ' : '○ '}{text}</Text></Pressable>)}</View>;
}

function Consent({ ctx }: { ctx: Context }) {
  const read = useRead(ctx, () => nearbyRequest<{ optedIn: boolean }>('/me/nearby-consent', ctx), []);
  const [draft, setDraft] = useState(false);
  const action = useAction(ctx);
  useEffect(() => { if (read.value) setDraft(read.value.optedIn); }, [read.value]);
  return <Section><Copy title>{tr('telegraph.appearInNearby')}</Copy><Copy>{tr('telegraph.chooseWhetherNearbyMayShowPublished')}</Copy><ReadState state={read} />
    {read.value && <><View style={styles.row}><Copy>{tr('telegraph.nearbySharing')}</Copy><Switch accessibilityLabel={tr('telegraph.nearbySharing')} value={draft} disabled={action.busy} onValueChange={setDraft} /></View><Button label={tr('telegraph.saveNearbySetting')} disabled={action.busy || draft === read.value.optedIn} onPress={() => void action.run(async () => { await nearbyRequest('/me/nearby-consent', ctx, 'PUT', { optedIn: draft }); read.reload(); }, tr('telegraph.nearbySettingSaved'))} /></>}
    {action.message && <Copy>{action.message}</Copy>}
  </Section>;
}

function WindowEditor({ window, ctx, onClose }: { window: SharingWindow; ctx: Context; onClose: () => void }) {
  const read = useRead(ctx, () => loadWindowSignal(window.id, ctx), [window.id]);
  const [audience, setAudience] = useState<Audience>('mutual_follow_and_crew');
  const [proximity, setProximity] = useState<Proximity>('HIDDEN');
  const [geography, setGeography] = useState<Geography>(null);
  const action = useAction(ctx);
  useEffect(() => { if (read.value) { setAudience(read.value.audience); setProximity(read.value.signal.proximityVisibility); setGeography(read.value.signal.geographyScope); } }, [read.value]);
  return <View style={styles.choices}><ReadState state={read} />{read.value && <>
    <Choices label={tr('telegraph.whoCanSeeWindow')} values={[["crew_only", tr('telegraph.tripCrew')], ['mutual_follow_and_crew', tr('telegraph.mutualFollowersAndTripCrew')], ['public', tr('common.public')]]} selected={audience} onSelect={setAudience} disabled={action.busy} />
    <Choices label={tr('telegraph.proximityDetail')} values={[["HIDDEN", tr('telegraph.proximityHidden')], ['NEARBY', tr('telegraph.proximityNearbyOnly')], ['DISTANCE_BUCKET', tr('telegraph.proximityBand')], ['ETA_IF_MUTUAL', tr('telegraph.proximityEta')]]} selected={proximity} onSelect={setProximity} disabled={action.busy} />
    <Copy>{tr('telegraph.etaRequiresBothPeopleGrantPermission')}</Copy>
    <Choices label={tr('telegraph.areaScope')} values={[[null, tr('telegraph.noAreaScope')], ['neighborhood', tr('telegraph.scopeNeighborhood')], ['city', tr('telegraph.scopeCity')], ['region', tr('telegraph.scopeRegion')]]} selected={geography} onSelect={setGeography} disabled={action.busy} />
    <Button label={tr('telegraph.saveWindowSharing')} disabled={action.busy} onPress={() => void action.run(async () => { await saveWindowSignal(window.id, audience, proximity, geography, ctx); read.reload(); }, tr('telegraph.windowSharingSaved'))} />
  </>}{action.message && <Copy>{action.message}</Copy>}<Button label={tr('telegraph.closeWindowSettings')} disabled={action.busy} onPress={onClose} /></View>;
}

function Windows({ ctx, now }: { ctx: Context; now: number }) {
  const read = useRead(ctx, () => nearbyRequest<{ windows: SharingWindow[]; enabled: boolean }>('/me/availability-windows', ctx), []);
  const [selected, setSelected] = useState<string | null>(null);
  const windows = read.value?.windows.filter(window => Date.parse(window.endAt) > now) ?? [];
  return <Section><Copy title>{tr('telegraph.availabilitySharing')}</Copy><Copy>{tr('telegraph.chooseAudienceProximityLevelEachAvailability')}</Copy><ReadState state={read} />
    {read.value && (read.value.enabled ? <>{!windows.length && <Copy>{tr('telegraph.noCurrentAvailabilityWindows')}</Copy>}{windows.map(window => <View key={window.id} style={styles.choices}><Copy title>{window.intents.length ? window.intents.map(codeText).join(' · ') : tr('telegraph.available')}</Copy><Copy>{dateText(window.startAt)} — {dateText(window.endAt)}</Copy>{selected === window.id ? <WindowEditor window={window} ctx={ctx} onClose={() => setSelected(null)} /> : <Button label={tr('telegraph.editSharingFor', { dateText: dateText(window.startAt) })} onPress={() => setSelected(window.id)} />}</View>)}<Button label={tr('telegraph.editAvailability')} onPress={() => router.push('/passport/availability' as never)} /></> : <Copy>{tr('telegraph.availabilityWindowsNotAvailableYet')}</Copy>)}
  </Section>;
}

/** Load identities only for visible rows, using the existing privacy-filtered reader. */
function Identity({ userId, ctx, children }: { userId: string; ctx: Context; children?: React.ReactNode }) {
  const read = useRead(ctx, () => nearbyIdentity(userId, ctx), [userId]);
  return <View style={styles.choices}><Copy title>{read.value ?? (read.loading ? tr('telegraph.loadingTraveler') : tr('telegraph.travelerUnavailable'))}</Copy>{read.error && <Button label={tr('telegraph.retryTraveler')} onPress={read.reload} />}{read.value && <>{children}<Button label={tr('telegraph.openSProfile', { value: read.value })} onPress={() => router.push({ pathname: '/passport/[username]', params: { username: userId } } as never)} /></>}</View>;
}

function EtaPermissions({ ctx, now }: { ctx: Context; now: number }) {
  const p = useTelegraphPalette();
  const read = useRead(ctx, () => nearbyRequest<{ grants: EtaGrant[] }>('/me/eta-grants', ctx), []);
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<TravelerSearchResult[]>([]);
  const [chosen, setChosen] = useState<TravelerSearchResult | null>(null);
  const [hours, setHours] = useState('1');
  const [limit, setLimit] = useState(8);
  const search = useAction(ctx);
  const action = useAction(ctx);
  const grants = read.value?.grants.filter(grant => Date.parse(grant.expiresAt) > now) ?? [];
  const count = Number(hours);
  return <Section><Copy title>{tr('telegraph.etaPermissions')}</Copy><Copy>{tr('telegraph.allowSelectedTravelerUseEtaUp12')}</Copy><ReadState state={read} />{read.value && <>
    {!grants.length && <Copy>{tr('telegraph.noActiveEtaPermissions')}</Copy>}
    {grants.slice(0, limit).map(grant => <View key={grant.userId} style={styles.choices}><Identity userId={grant.userId} ctx={ctx} /><Copy>{grant.mutual ? tr('telegraph.mutualPermissionUntil', { dateText: dateText(grant.expiresAt) }) : tr('telegraph.waitingTheirPermissionUntil', { dateText: dateText(grant.expiresAt) })}</Copy><Button label={tr('telegraph.withdrawEtaPermission')} disabled={action.busy} onPress={() => void action.run(async () => { await nearbyRequest(`/me/eta-grants/${encodeURIComponent(grant.userId)}`, ctx, 'DELETE'); read.reload(); }, tr('telegraph.etaPermissionWithdrawn'))} /></View>)}
    {grants.length > limit && <Button label={tr('telegraph.showMorePermissions')} onPress={() => setLimit(n => n + 8)} />}
    <TextInput accessibilityLabel={tr('telegraph.searchTravelerEtaPermission')} placeholder={tr('telegraph.searchNameOrHandle')} placeholderTextColor={p.mute} value={query} editable={!search.busy && !action.busy} onChangeText={value => { setQuery(value); setPeople([]); setChosen(null); }} style={[styles.input, { color: p.recvText, borderColor: p.hairline }]} />
    <Button label={tr('telegraph.findTraveler')} disabled={search.busy || action.busy || query.trim().length < 2} onPress={() => void search.run(async () => { setPeople([]); setChosen(null); const result = await searchUsers(query.trim(), 8, { ...ctx, isCurrent: () => current(ctx), scope: currentDiscoveryScope() }); if (!result.ok || !result.data) throw new Error(result.message ?? tr('telegraph.travelersCouldNotLoadedTryAgain')); const choices = result.data.filter(person => person.id !== ctx.owner.ownerId); if (!choices.length) throw new Error(tr('telegraph.noTravelersMatchedSearch')); if (current(ctx)) setPeople(choices); }, tr('telegraph.searchCompleteChooseTravelerBelow'))} />
    {search.message && <Copy>{search.message}</Copy>}
    {people.map(person => <Button key={person.id} label={chosen?.id === person.id ? tr('telegraph.selected', { title: personName(person) }) : tr('telegraph.choosePerson', { name: personName(person) })} onPress={() => setChosen(person)} disabled={action.busy} />)}
    {chosen && <><TextInput accessibilityLabel={tr('telegraph.etaPermissionHours')} value={hours} onChangeText={(v) => setHours(latinDigits(v))} keyboardType="number-pad" style={[styles.input, { color: p.recvText, borderColor: p.hairline }]} /><Copy>{tr('telegraph.duration112WholeHours')}</Copy><Button label={tr('telegraph.grantEtaPermission')} disabled={action.busy || !Number.isInteger(count) || count < 1 || count > 12} onPress={() => void action.run(async () => { await nearbyRequest(`/me/eta-grants/${encodeURIComponent(chosen.id)}`, ctx, 'PUT', { hours: count }); if (current(ctx)) { setChosen(null); setPeople([]); setQuery(''); read.reload(); } }, tr('telegraph.etaPermissionSaved'))} /></>}
  </>}{action.message && <Copy>{action.message}</Copy>}</Section>;
}

const AVAILABILITY: Record<string, string> = { available_now: tr('telegraph.availableNow'), available_later: tr('telegraph.availableLater'), unavailable: tr('telegraph.unavailable'), unknown: tr('telegraph.availabilityNotShared') };
const BUCKETS: Record<string, string> = { same_place: tr('telegraph.samePlace'), walkable: tr('telegraph.walkable'), nearby: tr('telegraph.nearby'), same_area: tr('telegraph.sameArea'), same_city: tr('telegraph.sameCity'), same_region: tr('telegraph.sameRegion'), far: tr('telegraph.fartherAway'), unknown: tr('telegraph.proximityNotShared') };
function Reachable({ ctx, now }: { ctx: Context; now: number }) {
  const read = useRead(ctx, () => nearbyRequest<ReachablePeople>('/nearby/reachable', ctx), []);
  const [limit, setLimit] = useState(8);
  useEffect(() => {
    if (!read.value?.enabled || !read.value.generatedAt) return;
    const timer = setTimeout(read.reload, 60_000);
    return () => clearTimeout(timer);
  }, [read.value, read.reload]);
  return <Section><Copy title>{tr('telegraph.peopleFromCirclesTrips2')}</Copy><Copy>{tr('telegraph.onlyInformationEachTravelerHasChosen')}</Copy><ReadState state={read} />{read.value && (read.value.enabled ? <>
    {read.value.generatedAt && <Copy>{tr('telegraph.updated', { dateText: dateText(read.value.generatedAt) })}</Copy>}
    {!read.value.people.length && <Copy>{tr('telegraph.noSharedAvailabilityVisibleRightNow')}</Copy>}
    {read.value.people.slice(0, limit).map(person => <View key={person.personId} style={styles.choices}><Identity userId={person.personId} ctx={ctx}><Copy>{person.privacy.availabilityPublished && (!person.availability.publishedUntil || Date.parse(person.availability.publishedUntil) > now) ? AVAILABILITY[person.availability.state] ?? tr('telegraph.availabilityNotShared') : tr('telegraph.availabilityNotShared')}</Copy><Copy>{person.privacy.proximityPublished && person.proximity.freshness !== 'stale' ? BUCKETS[person.proximity.bucket] ?? tr('telegraph.approximateProximityAvailable') : tr('telegraph.proximityNotShared')}</Copy></Identity></View>)}
    {read.value.people.length > limit && <Button label={tr('telegraph.showMoreTravelers')} onPress={() => setLimit(n => n + 8)} />}
    <Button label={tr('telegraph.refreshNearbyTravelers')} disabled={!!read.value.generatedAt && now < Date.parse(read.value.generatedAt) + 60_000} onPress={read.reload} />
  </> : <Copy>{tr('telegraph.nearbyTravelersNotAvailableYet')}</Copy>)}</Section>;
}

export function NearbyScreen() {
  'use no memo'; const p = useTelegraphPalette();
  const insets = useSafeAreaInsets();
  const { userId } = useSession();
  const [context, setContext] = useState<Context | null>(null);
  const revision = useRef(0);
  const [now, setNow] = useState(Date.now());
  useFocusEffect(useCallback(() => {
    let owner: MessagingOwnerRequest | null = null;
    let abort = new AbortController();
    const retire = () => { abort.abort(); owner?.invalidate(); setContext(null); };
    const enter = () => {
      abort.abort(); owner?.invalidate();
      owner = captureMessagingOwnerRequest(); abort = new AbortController();
      setContext(owner ? { owner, signal: abort.signal, revision: ++revision.current } : null);
      setNow(Date.now());
    };
    if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') enter();
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    // Drop sensitive screen state when backgrounded; focus alone does not cover app suspension.
    const sub = AppState.addEventListener('change', state => { if (state === 'active') enter(); else retire(); });
    return () => { clearInterval(timer); sub.remove(); retire(); };
  }, [userId]));
  const ctx = useMemo(() => context && context.owner.ownerId === userId && current(context) ? context : null, [context, userId]);
  return <View style={{ flex: 1, backgroundColor: p.surface, paddingTop: insets.top }}><View style={styles.header}><Button label={tr('common.back')} onPress={() => router.back()} /><Copy title>{tr('telegraph.nearbyAvailability')}</Copy></View><FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 16 }}>
    {ctx ? <View key={ctx.revision} style={styles.choices}><Consent ctx={ctx} /><Windows ctx={ctx} now={now} /><EtaPermissions ctx={ctx} now={now} /><Reachable ctx={ctx} now={now} /></View> : <Copy>{tr('telegraph.signManageNearby')}</Copy>}
  </FormScrollView></View>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', paddingHorizontal: 16, gap: 16 },
  section: { padding: 16, borderWidth: 1, borderRadius: 16, gap: 12 },
  title: { fontSize: 18, fontWeight: '700' }, copy: { fontSize: 15, lineHeight: 22 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  button: { minHeight: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, justifyContent: 'center' },
  choices: { gap: 12 }, choice: { minHeight: 44, padding: 12, borderWidth: 1, borderRadius: 10 },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 16 },
});
