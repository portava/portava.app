import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import type { CarryForwardSelection } from '../../../services/messaging.ts';
import { useTelegraphTheme } from '../theme/telegraphTheme.ts'; import { ChoiceRow, PageButton, makePageLook } from '../ui/PageParts.tsx';
import { fetchCarryForwardPage, type CarryForwardCandidate, type CarryForwardCursor } from './carryForwardApi.ts';

export function CarryForwardPicker({ threadId, owner, selected, onChange, disabled = false }: {
  threadId: string; owner: MessagingOwnerRequest | null; selected: CarryForwardSelection[];
  onChange: (selected: CarryForwardSelection[]) => void; disabled?: boolean;
}) {
  const { palette: p, styles: s } = useTelegraphTheme(makePageLook);
  const [items, setItems] = useState<CarryForwardCandidate[]>([]);
  const [next, setNext] = useState<CarryForwardCursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const cursor = useRef<CarryForwardCursor | null>(null);
  const load = useCallback(async (before: CarryForwardCursor | null) => {
    if (!owner?.isCurrent() || request.current) return;
    const controller = new AbortController(); request.current = controller; cursor.current = before;
    setLoading(true); setError(null);
    try {
      const result = await fetchCarryForwardPage(threadId, owner, controller.signal, before);
      if (controller.signal.aborted || !owner.isCurrent()) return;
      setItems(previous => [...new Map([...previous, ...result.items].map(item => [`${item.kind}:${item.objectId}`, item])).values()]);
      setNext(result.next);
    } catch {
      if (!controller.signal.aborted && owner.isCurrent()) setError('Plans and places could not be loaded. Try again.');
    } finally {
      if (request.current === controller) { request.current = null; setLoading(false); }
    }
  }, [threadId, owner]);
  useEffect(() => {
    setItems([]); setNext(null); cursor.current = null;
    void load(null);
    return () => { request.current?.abort(); request.current = null; };
  }, [load]);
  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={[s.heading, { marginTop: 10 }]}>Bring plans and places</Text>
    <Text style={s.quietWords}>Optional: choose up to 10 items from this conversation. Only selected references are shared. Everyone in the new group must have access.</Text>
    {items.map(item => {
      const checked = selected.some(value => value.kind === item.kind && value.objectId === item.objectId);
      const locked = disabled || (!checked && selected.length >= 10);
      return <ChoiceRow key={`${item.kind}:${item.objectId}`} role="checkbox" label={item.title} sub={item.kind === 'PLAN' ? 'Plan' : 'Place'} accessibilityLabel={`${item.kind === 'PLAN' ? 'Plan' : 'Place'}: ${item.title}`} checked={checked} disabled={locked}
        onPress={() => onChange(checked ? selected.filter(value => value.kind !== item.kind || value.objectId !== item.objectId) : [...selected, { kind: item.kind, objectId: item.objectId }])} />;
    })}
    <Text accessibilityLiveRegion="polite" style={s.quietWords}>{selected.length}/10 items selected</Text>
    {loading && <ActivityIndicator accessible accessibilityLabel="Loading plans and places" color={p.recvText} />}
    {error && <Text accessibilityRole="alert" style={s.words}>{error}</Text>}
    {!loading && !error && !items.length && <Text style={s.quietWords}>No eligible plans or places in the messages checked.</Text>}
    {!loading && (error || next) && <PageButton label={error ? 'Retry plans and places' : 'Check older messages'} disabled={disabled} onPress={() => void load(error ? cursor.current : next)} />}
  </View>;
}
