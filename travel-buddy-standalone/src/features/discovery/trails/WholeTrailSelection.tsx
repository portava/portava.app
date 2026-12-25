import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { ds } from '../shared/discoveryStyles.ts'; import { inOrder, tr, formatMinorUnits } from '../../../i18n/index.ts';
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
  // The amount comes in the smallest unit of its currency.
  return formatMinorUnits(choice.my_amount, choice.currency, { currencyDisplay: 'code' });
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
    })().catch(() => { if (current.isCurrent()) setNotice(tr('gems.couldNotLoadItineraryReviews')); });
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
      if (current.isCurrent()) setNotice(tr('gems.tripsCheckedThisItinerary'));
    } catch {
      if (current.isCurrent()) {
        setReviews([]);
        setNotice(tr('gems.refreshCheckCurrentItinerary'));
      }
    } finally {
      if (current.isCurrent()) { pending.current = false; setLoading(false); }
    }
  }
  if (!notice && !reviews.length) return null;
  return <View>
    {reviews.map(choice => <View key={choice.version}>
      <Text style={ds.body}>{inOrder(...choice.stops.map(s => s.name))}</Text>
      <Text style={ds.detail}>{choice.surface === 'pulse' ? tr('gems.pulseReturnBy', { dateTime: dayTime(choice.deadline * 1000) }) : tr('gems.tripsPlanReturnBy', { dateTime: dayTime(choice.deadline * 1000) })}</Text>
      <Text style={ds.detail}>{tr('gems.partyApprovedShare', { count: choice.party, share: approvedShare(choice) })}</Text>
      <Pressable style={ds.button} accessibilityRole="button" disabled={loading} onPress={() => void select(choice)}>
        <Text style={ds.buttonText}>{tr('gems.checkWholeTrailTrips')}</Text>
      </Pressable>
    </View>)}
    {notice ? <Text style={ds.detail} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {notice && !reviews.length ? <Pressable accessibilityRole="button" onPress={() => setRefresh(x => x + 1)}>
      <Text style={ds.detail}>{tr('gems.refreshItineraryReviews')}</Text>
    </Pressable> : null}
  </View>;
}
