import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { z } from 'zod';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { formatMinorUnits } from '../../../lib/currencyDigits.ts';
import { brand, corner, voice } from '../../../theme/brand.ts'; import { PillButton } from '../../../components/place/PhotoPage.tsx';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const id = z.string().uuid();
const reviewsSchema = z.object({
  reviews: z.array(z.object({
    version: id, quote: id, generation: z.number().int(), surface: z.enum(['pulse', 'trip_planning']),
    party: z.number().int().positive(), currency: z.string().regex(/^[A-Z]{3}$/), my_amount: z.number().int().nonnegative().safe(),
    deadline: z.number().int(), stops: z.array(z.object({ place: id, name: z.string(), start: z.number().int() })).min(2),
  }))
});
type Choice = z.infer<typeof reviewsSchema>['reviews'][number];

function approvedShare(choice: Choice) {
  return formatMinorUnits(choice.my_amount, choice.currency, undefined, 'code');
}

export function WholeTrailSelection({ trailId }: { trailId: string; }) {
  const epoch = useInputAccountEpoch();
  return <SessionReviews key={trailId + ':' + epoch} trailId={trailId} />;
}

function SessionReviews({ trailId }: { trailId: string; }) {
  const [reviews, setReviews] = useState<Choice[]>([]);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const owner = useRef<MessagingOwnerRequest | null>(null);
  const pending = useRef(false);
  const path = '/api/v1/discovery/trails/' + encodeURIComponent(trailId) + '/whole-selection';
  useEffect(() => {
    const current = captureMessagingOwnerRequest();
    owner.current = current;
    pending.current = false;
    setLoading(false);
    setReviews([]);
    setNotice('');
    if (!current) return;
    void (async () => {
      const res = await fetchOwnedApi(path, { owner: current });
      if (!res.ok) throw new Error();
      const result = reviewsSchema.parse(await res.json());
      if (current.isCurrent()) setReviews(result.reviews);
    })().catch(() => { if (current.isCurrent()) setNotice('Could not load itinerary reviews.'); });
    return () => { current.invalidate(); owner.current = null; };
  }, [path, refresh]);

  async function select(choice: Choice) {
    const current = owner.current;
    if (!current?.isCurrent() || pending.current) return;
    pending.current = true;
    setLoading(true);
    try {
      const { version, generation, quote } = choice;
      const response = await fetchOwnedApi(path, { owner: current, method: 'POST', body: { version, generation, quote } });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.reviewed !== true || result.quote !== quote || result.version !== version || result.generation !== generation) throw new Error();
      if (current.isCurrent()) setNotice('Trips checked this itinerary.');
    } catch {
      if (current.isCurrent()) {
        setReviews([]);
        setNotice('Refresh to check the current itinerary.');
      }
    } finally {
      if (current.isCurrent()) { pending.current = false; setLoading(false); }
    }
  }
  if (!notice && !reviews.length) return null;
  return <View style={s.list}>
    {reviews.map(choice => <View key={choice.version} style={s.card}>
      <Text style={s.stops}>{choice.stops.map(s => s.name).join(' → ')}</Text>
      <View style={s.facts}>
        <Text style={s.fact}>{choice.surface === 'pulse' ? 'Pulse' : 'Trips/Plan'} · Return by {dayTime(choice.deadline * 1000)}</Text>
        <Text style={s.fact}>Party of {choice.party} · Your approved share {approvedShare(choice)}</Text>
      </View>
      <PillButton tone="paper" label="Check whole Trail in Trips" disabled={loading} onPress={() => void select(choice)} />
    </View>)}
    {notice ? <Text style={s.notice} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {notice && !reviews.length ? <PillButton label="Refresh itinerary reviews" onPress={() => setRefresh(x => x + 1)} /> : null}
  </View>;
}

const s = StyleSheet.create({
  list: { gap: 12, alignItems: 'flex-start', marginTop: 26 },
  card: { alignSelf: 'stretch', alignItems: 'flex-start', gap: 14, borderRadius: corner.card, padding: 22, backgroundColor: brand.ink },
  stops: { ...voice.section, fontSize: 23, lineHeight: 29, color: brand.paper },
  facts: { gap: 3 },
  fact: { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.onInk, fontVariant: ['tabular-nums'] },
  notice: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
});
