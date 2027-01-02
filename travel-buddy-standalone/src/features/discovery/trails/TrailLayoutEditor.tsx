import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native'; import { ArrowDown, ArrowUp, ListOrdered, MapPin, Plus, Search, X, type LucideIcon } from 'lucide-react-native';
import { uuid } from 'expo-modules-core';
import { z } from 'zod';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { brand, corner, voice } from '../../../theme/brand.ts'; import { FieldInput } from '../../../components/ui/formKit.tsx'; import { PhotoButton, PillButton } from '../../../components/place/PhotoPage.tsx';

const stop = z.object({ id: z.string().uuid(), name: z.string() });
const layout = z.object({
  layout: z.string().uuid().nullable(),
  trail_version: z.string().datetime({ offset: true }),
  editable_stops: z.array(stop).min(2).max(16).nullable(),
});
type Layout = z.infer<typeof layout>;
type Stop = z.infer<typeof stop>;

function Action({ label, run, disabled = false, icon, tone }: { label: string; run: () => void; disabled?: boolean; icon?: LucideIcon; tone?: 'soft' | 'ink' | 'main' | 'paper' }) {
  return <PillButton label={label} onPress={run} disabled={disabled} icon={icon} tone={tone} />;
}

const foundStops = z.object({ stops: z.array(stop.extend({ city: z.string().nullable() })).max(20) });

function StopSearch({ path, owner, choose, close }: {
  path: string; owner: MessagingOwnerRequest; choose: (place: Stop) => void; close: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<z.infer<typeof foundStops>['stops']>([]);
  const [message, setMessage] = useState('');
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  async function search() {
    const request = ++generation.current;
    setHits([]);
    setMessage('Finding public places…');
    const isCurrent = () => request === generation.current && owner.isCurrent();
    try {
      const result = await fetchOwnedApi(path + '/stops?q=' + encodeURIComponent(query.trim()), { owner, isCurrent });
      if (!result.ok) throw new Error();
      const { stops } = foundStops.parse(await result.json());
      if (!isCurrent()) return;
      setHits(stops);
      setMessage(stops.length === 20 ? 'Showing up to 20 places. Refine the name to narrow the list.' : stops.length ? '' : 'No matching public places.');
    } catch {
      if (isCurrent()) setMessage('Could not read the public places. Try again.');
    }
  }
  return <View style={s.search}>
    <FieldInput style={s.onSoft} accessibilityLabel="Public place name" placeholder="Public place name" maxLength={100} value={query}
      onChangeText={value => { generation.current++; setHits([]); setMessage(''); setQuery(value); }}/>
    <View style={s.actions}>
      <Action label="Find public places" icon={Search} tone="ink" disabled={query.trim().length < 2} run={() => void search()}/>
      <Action label="Cancel place search" tone="paper" run={close}/>
    </View>
    {!!message && <Text accessibilityLiveRegion="polite" style={s.quiet}>{message}</Text>}
    {hits.length > 0 && <View style={s.hits}>{hits.map(hit => <Action key={hit.id} icon={MapPin} tone="paper" label={hit.city ? hit.name + ', ' + hit.city : hit.name} run={() => choose(hit)}/>)}</View>}
  </View>;
}

export function TrailLayoutEditor(props: { trailId: string; onPublished: () => void }) {
  const epoch = useInputAccountEpoch();
  return <Editor key={props.trailId + '/' + epoch} {...props}/>;
}

function Editor({ trailId, onPublished }: { trailId: string; onPublished: () => void }) {
  const path = '/api/v1/discovery/trails/' + encodeURIComponent(trailId) + '/itinerary';
  const owner = useRef<MessagingOwnerRequest | null>(null);
  const working = useRef(false);
  const submitted = useRef<string | null>(null);
  const [head, setHead] = useState<Layout | null>(null);
  const [draft, setDraft] = useState<Stop[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const current = captureMessagingOwnerRequest();
    owner.current = current;
    setHead(null);
    setDraft(null);
    setNotice('');
    if (!current) return;
    void (async () => {
      const response = await fetchOwnedApi(path, { owner: current });
      if (!current.isCurrent() || response.status === 403 || response.status === 404) return;
      if (!response.ok) throw new Error();
      const body = await response.json();
      if (!current.isCurrent() || body?.can_edit !== true) return;
      const result = layout.parse(body);
      setHead(result);
      if (submitted.current) {
        setNotice(result.layout === submitted.current && result.editable_stops !== null ? 'Trail stops published.' : 'Review the current stops before editing again.');
        submitted.current = null;
      }
    })().catch(() => { if (current.isCurrent()) setNotice('The current Trail itinerary could not be read.'); });
    return () => { current.invalidate(); owner.current = null; };
  }, [path, refresh]);

  async function publish() {
    const current = owner.current;
    if (!current?.isCurrent() || working.current || !head || !draft || draft.length < 2 || draft.length > 16) return;
    working.current = true;
    const id = uuid.v4();
    submitted.current = id;
    setHead(null);
    setDraft(null);
    setPicking(false);
    setNotice('Publishing Trail stops…');
    try {
      await fetchOwnedApi(path, { owner: current, method: 'POST', body: {
        id, replaces: head.layout, trail_version: head.trail_version, places: draft.map(s => s.id),
      } });
    } catch {
      // A lost reply can follow a committed write. Read the current version before enabling another edit.
    } finally {
      if (current.isCurrent()) {
        onPublished();
        setRefresh(value => value + 1);
      }
      working.current = false;
    }
  }

  function move(index: number, delta: number) {
    setDraft(old => {
      if (!old || index + delta < 0 || index + delta >= old.length) return old;
      const next = [...old];
      next.splice(index + delta, 0, ...next.splice(index, 1));
      return next;
    });
  }
  if (!head) return notice ? <View style={s.closed}><Text style={s.words} accessibilityLiveRegion="polite">{notice}</Text>
    {!working.current && <Action label="Reload Trail itinerary" run={() => setRefresh(value => value + 1)}/>}
  </View> : null;
  if (draft === null) return <View style={s.closed}>
    {!!notice && <Text style={s.words} accessibilityLiveRegion="polite">{notice}</Text>}
    <Action label="Edit Trail stops" icon={ListOrdered} run={() => { setDraft(head.editable_stops ?? []); setNotice(''); }}/>
  </View>;
  return <View style={s.open}>
    {!!notice && <Text style={s.words} accessibilityLiveRegion="polite">{notice}</Text>}
    <Text accessibilityRole="header" style={s.title}>Trail stops in visit order</Text>
    {!!head.layout && head.editable_stops === null && <Text style={s.quiet}>The previous itinerary needs a new selection of public places.</Text>}
    {draft.map((stop, i) => <View key={i + '/' + stop.id} style={s.stop}>
      <Text style={s.name}>{i + 1}. {stop.name}</Text>
      {i > 0 && <PhotoButton icon={ArrowUp} label={'Move stop ' + (i + 1) + ' earlier'} onPress={() => move(i, -1)}/>}
      {i + 1 < draft.length && <PhotoButton icon={ArrowDown} label={'Move stop ' + (i + 1) + ' later'} onPress={() => move(i, 1)}/>}
      <PhotoButton icon={X} label={'Remove stop ' + (i + 1)} onPress={() => setDraft(old => old?.filter((_, n) => n !== i) ?? null)}/>
    </View>)}
    {picking && owner.current ? <StopSearch path={path} owner={owner.current} close={() => setPicking(false)}
      choose={place => {
        if (!owner.current?.isCurrent()) return;
        setPicking(false);
        setDraft(old => old && old.length < 16 ? [...old, place] : old);
        setNotice('');
      }}/> : null}
    <View style={s.actions}>
      {draft.length < 16 && <Action label="Add a public place" icon={Plus} tone="paper" run={() => setPicking(true)}/>}
      <Action label="Publish Trail stops" tone="ink" disabled={draft.length < 2} run={() => void publish()}/>
      <Action label="Discard edits" tone="paper" run={() => { setPicking(false); setDraft(null); setNotice(''); }}/>
    </View>
  </View>;
}

const s = StyleSheet.create({
  closed: { alignItems: 'flex-start', gap: 12, marginTop: 24 },
  open: { gap: 14, marginTop: 26, borderRadius: corner.card, padding: 18, backgroundColor: brand.soft },
  title: { ...voice.card, color: brand.ink },
  words: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  quiet: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  stop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flex: 1, minWidth: 0, fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  search: { gap: 12 },
  onSoft: { backgroundColor: brand.paper },
  hits: { alignItems: 'flex-start', gap: 8 },
});
