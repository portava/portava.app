import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { uuid } from 'expo-modules-core';
import { z } from 'zod';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { ds } from '../shared/discoveryStyles.ts'; import { isolate, tr } from '../../../i18n/index.ts';

const stop = z.object({ id: z.string().uuid(), name: z.string() });
const layout = z.object({
  layout: z.string().uuid().nullable(),
  trail_version: z.string().datetime({ offset: true }),
  editable_stops: z.array(stop).min(2).max(16).nullable(),
});
type Layout = z.infer<typeof layout>;
type Stop = z.infer<typeof stop>;

function Action({ label, run, disabled = false }: { label: string; run: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={run} style={ds.ghost}>
    <Text style={ds.ghostText}>{label}</Text>
  </Pressable>;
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
    setMessage(tr('gems.findingPublicPlaces'));
    const isCurrent = () => request === generation.current && owner.isCurrent();
    try {
      const result = await fetchOwnedApi(path + '/stops?q=' + encodeURIComponent(query.trim()), { owner, isCurrent });
      if (!result.ok) throw new Error();
      const { stops } = foundStops.parse(await result.json());
      if (!isCurrent()) return;
      setHits(stops);
      setMessage(stops.length === 20 ? tr('gems.showingUp20PlacesRefineNameNarrow') : stops.length ? '' : tr('gems.noMatchingPublicPlaces'));
    } catch {
      if (isCurrent()) setMessage(tr('gems.couldNotReadPublicPlacesTryAgain'));
    }
  }
  return <View>
    <TextInput style={ds.input} accessibilityLabel={tr('gems.publicPlaceName')} placeholder={tr('gems.publicPlaceName')} maxLength={100} value={query}
      onChangeText={value => { generation.current++; setHits([]); setMessage(''); setQuery(value); }}/>
    <Action label={tr('gems.findPublicPlaces')} disabled={query.trim().length < 2} run={() => void search()}/>
    {!!message && <Text accessibilityLiveRegion="polite" style={ds.detail}>{message}</Text>}
    {hits.map(hit => <Action key={hit.id} label={hit.city ? hit.name + ', ' + hit.city : hit.name} run={() => choose(hit)}/>)}
    <Action label={tr('gems.cancelPlaceSearch')} run={close}/>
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
        setNotice(result.layout === submitted.current && result.editable_stops !== null ? tr('gems.trailStopsPublished') : tr('gems.reviewCurrentStopsBeforeEditingAgain'));
        submitted.current = null;
      }
    })().catch(() => { if (current.isCurrent()) setNotice(tr('gems.theCurrentTrailItineraryCouldNotRead')); });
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
    setNotice(tr('gems.publishingTrailStops'));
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
  if (!head) return notice ? <View><Text accessibilityLiveRegion="polite">{notice}</Text>
    {!working.current && <Action label={tr('gems.reloadTrailItinerary')} run={() => setRefresh(value => value + 1)}/>}
  </View> : null;
  return <View>
    {!!notice && <Text style={ds.detail} accessibilityLiveRegion="polite">{notice}</Text>}
    {draft === null ? <Action label={tr('gems.editTrailStops')} run={() => { setDraft(head.editable_stops ?? []); setNotice(''); }}/> : <>
      <Text style={ds.title}>{tr('gems.trailStopsVisitOrder')}</Text>
      {!!head.layout && head.editable_stops === null && <Text style={ds.detail}>{tr('gems.thePreviousItineraryNeedsNewSelection')}</Text>}
      {draft.map((s, i) => <View key={i + '/' + s.id}>
        <Text style={ds.body}>{i + 1}. {isolate(s.name)}</Text>
        <View style={ds.chips}>
          {i > 0 && <Action label={tr('gems.moveStopEarlier', { i: (i + 1) })} run={() => move(i, -1)}/>}
          {i + 1 < draft.length && <Action label={tr('gems.moveStopLater', { i: (i + 1) })} run={() => move(i, 1)}/>}
          <Action label={tr('gems.removeStop', { i: (i + 1) })} run={() => setDraft(old => old?.filter((_, n) => n !== i) ?? null)}/>
        </View>
      </View>)}
      {draft.length < 16 && <Action label={tr('gems.addAPublicPlace')} run={() => setPicking(true)}/>}
      <Action label={tr('gems.publishTrailStops')} disabled={draft.length < 2} run={() => void publish()}/>
      <Action label={tr('gems.discardEdits')} run={() => { setPicking(false); setDraft(null); setNotice(''); }}/>
      {picking && owner.current && <StopSearch path={path} owner={owner.current} close={() => setPicking(false)}
        choose={place => {
          if (!owner.current?.isCurrent()) return;
          setPicking(false);
          setDraft(old => old && old.length < 16 ? [...old, place] : old);
          setNotice('');
        }}/>}
    </>}
  </View>;
}
