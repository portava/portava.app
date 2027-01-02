import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native'; import { Check, CircleX, Inbox, WifiOff } from 'lucide-react-native';
import { brand, corner, voice } from '../../../theme/brand.ts'; import { COLUMN, EDGE, PillButton, Words } from '../../../components/place/PhotoPage.tsx';
import { SheetButton } from '../../../components/ui/SheetParts.tsx'; import { ShimmerBox } from '../../../components/ui/ShimmerBox.tsx';
import { Notice } from './look.tsx'; import { useItemTitle, usePlaceName } from '../shared/placeNames.ts';
import { writeFailureText, type ApiRead } from '../shared/discoveryApi.ts';
import { decideTrailSuggestion, getTrailSuggestions, type TrailSuggestion } from './trailsApi.ts';
import { hrefForItem, SOURCE_LABEL } from './trailModel.ts';

export function TrailSuggestionsView({ onNavigate, load = getTrailSuggestions, decide = decideTrailSuggestion }: {
  onNavigate: (href: string) => void; load?: typeof getTrailSuggestions; decide?: typeof decideTrailSuggestion;
}) {
  const [read, setRead] = useState<ApiRead<TrailSuggestion[]> | undefined>();
  const generation = useRef(0);
  const run = useCallback(async () => {
    const request = ++generation.current;
    setRead(undefined);
    try {
      const result = await load();
      if (request === generation.current) setRead(result);
    } catch {
      if (request === generation.current) setRead({ state: 'unavailable', detail: 'Connection interrupted. Please try again.' });
    }
  }, [load]);
  useEffect(() => { void run(); return () => { generation.current++; }; }, [run]);
  return <ScrollView testID="trail-suggestions" contentContainerStyle={s.page} showsVerticalScrollIndicator={false}>
    <Words quiet>Review requests to include your content in a Trail. Nothing is added until you accept.</Words>
    {read === undefined ? <View testID="trail-suggestions-loading" accessible accessibilityRole="progressbar" accessibilityLabel="Loading suggestions" style={s.list}><ShimmerBox width="100%" height={210} borderRadius={corner.card} /><ShimmerBox width="100%" height={210} borderRadius={corner.card} /></View>
      : read.state === 'off' ? <Notice icon={Inbox} text="Trail suggestions are currently unavailable." />
      : read.state === 'unavailable' ? <Notice icon={WifiOff} text="Your suggestions could not be loaded. Please try again." action={{ label: 'Try again', onPress: () => { void run(); }, testID: 'trail-suggestions-retry' }} />
      : read.data.length === 0 ? <Notice icon={Inbox} testID="trail-suggestions-empty" text="No suggestions waiting for you." />
      : <View style={s.list}>
        {read.data.map((item) => <SuggestionRow key={item.id} item={item} decide={decide} onNavigate={onNavigate} />)}
        <View style={s.start}><PillButton label="Check for more suggestions" testID="trail-suggestions-refresh" onPress={() => { void run(); }} /></View>
      </View>}
  </ScrollView>;
}

/** What their content is called: a title they know says more than "Post". */
function PlaceTitle({ id }: { id: string }) {
  const place = usePlaceName(id);
  return <Text style={s.title} numberOfLines={3}>{place.state === 'ok' ? place.data.name : 'Your place'}</Text>;
}
function ItemTitle({ kind, id }: { kind: string; id: string }) {
  return <Text style={s.title} numberOfLines={3}>{useItemTitle(kind, id) ?? `Your ${(SOURCE_LABEL[kind] ?? 'content').toLowerCase()}`}</Text>;
}

function SuggestionRow({ item, onNavigate, decide }: {
  item: TrailSuggestion; onNavigate: (href: string) => void; decide: typeof decideTrailSuggestion;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<'accepted' | 'declined' | null>(null);
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const apply = async (decision: 'accept' | 'decline') => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(null);
    try {
      const answer = await decide(item.id, decision);
      if (!alive.current) return;
      if (answer.state === 'done') setResult(answer.data.state);
      else setError(writeFailureText(answer));
    } catch { if (alive.current) setError('Your decision could not be confirmed. Please try again.'); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const href = hrefForItem(item);
  return <View style={s.card} testID={`trail-suggestion-${item.id}`}>
    <View style={s.words}>
      <Text style={s.kind}>{SOURCE_LABEL[item.sourceType] ?? 'Content'} suggestion</Text>
      {item.sourceType === 'place' ? <PlaceTitle id={item.sourceId} /> : <ItemTitle kind={item.sourceType} id={item.sourceId} />}
      <Text style={s.kind}>{item.relationship === 'primary' ? 'Main feature' : item.relationship === 'supporting' ? 'Related recommendation' : 'Trail recommendation'}</Text>
    </View>
    <View style={s.links}>
      {href ? <PillButton tone="paper" label="View your content" onPress={() => onNavigate(href)} /> : null}
      <PillButton tone="paper" label="View Trail" onPress={() => onNavigate(`/trails/${encodeURIComponent(item.trailId)}`)} />
    </View>
    {result ? <View style={s.result}>{result === 'accepted' ? <Check size={21} strokeWidth={2.6} color={brand.ink} /> : <CircleX size={21} strokeWidth={2.2} color={brand.ink} />}<Text style={s.resultText} testID={`trail-suggestion-result-${item.id}`}>{result === 'accepted' ? 'Accepted. Your content is included in this Trail.' : 'Declined. Your content was not added.'}</Text></View> : <>
      {error ? <Text style={s.resultText} accessibilityRole="alert" testID={`trail-suggestion-error-${item.id}`}>{error}</Text> : null}
      <View style={s.decide}>
        {(['accept', 'decline'] as const).map((decision) => <SheetButton key={decision} style={[s.half, decision === 'decline' && s.onSoft]} tone={decision === 'accept' ? 'ink' : 'quiet'} disabled={busy} busy={busy} label={decision === 'accept' ? 'Accept' : 'Decline'} testID={`trail-suggestion-${decision}-${item.id}`} onPress={() => { void apply(decision); }} />)}
      </View>
    </>}
  </View>;
}

const s = StyleSheet.create({
  page: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 6, paddingBottom: 64 },
  list: { gap: 14, marginTop: 20 },
  start: { alignItems: 'flex-start', marginTop: 6 },
  card: { borderRadius: corner.card, padding: 20, gap: 16, backgroundColor: brand.soft },
  words: { gap: 4 },
  kind: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  title: { ...voice.section, fontSize: 24, lineHeight: 28, color: brand.ink },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  decide: { flexDirection: 'row', gap: 8 },
  half: { flex: 1 },
  onSoft: { backgroundColor: brand.paper },
  result: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  resultText: { flex: 1, fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
});
