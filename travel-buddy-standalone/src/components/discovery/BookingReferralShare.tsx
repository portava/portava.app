import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { usePeopleSearchActivity } from '../../hooks/usePeopleSearchActivity.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { issueBuddyReferralLinks, type BuddyReferralLink } from '../../services/rentABuddy.ts';
import { color, space, type } from '../../theme/tokens.ts';

type Props = { sourceType: 'buddy' | 'trail'; sourceId: string; recommendationId: string };
const readEpoch = () => currentDiscoveryScope().epoch;

export function BookingReferralShare({ sourceType, sourceId, recommendationId }: Props) {
  const enabled = useFeatureFlags().isEnabled('discovery_booking_referral_pilot');
  const activity = usePeopleSearchActivity(enabled);
  const epoch = useSyncExternalStore(onDiscoveryScopeChange, readEpoch);
  const [pending, setPending] = useState(false);
  const [choices, setChoices] = useState<BuddyReferralLink[]>([]);
  const [status, setStatus] = useState('');
  const turn = useRef(0);
  const grant = JSON.stringify([sourceType, sourceId, recommendationId, epoch, activity.generation, enabled]);
  const [answeredGrant, setAnsweredGrant] = useState('');
  const pendingGrant = useRef(grant);
  pendingGrant.current = grant;
  useEffect(() => () => { turn.current++; }, []);
  if (!enabled || !activity.available) return null;

  async function select(selected?: BuddyReferralLink) {
    const myTurn = ++turn.current;
    const scope = currentDiscoveryScope();
    const current = () => turn.current === myTurn && pendingGrant.current === grant
      && isCurrentDiscoveryScope(scope) && activity.isCurrent(activity.generation);
    if (!current()) return;
    setPending(true);
    setStatus('');
    try {
      const result = await issueBuddyReferralLinks(sourceType, sourceId, recommendationId);
      if (!current()) return;
      setAnsweredGrant(grant);
      if (!result.ok) { setChoices([]); setStatus('Tour sharing is temporarily unavailable.'); return; }
      const links = result.data.links;
      const choice = selected ? links.find(link => link.buddyId === selected.buddyId && link.linkId === selected.linkId)
        : links.length === 1 ? links[0] : undefined;
      if (choice) {
        setChoices([]);
        const url = Linking.createURL(`buddy/${encodeURIComponent(choice.buddyId)}`, { queryParams: { referralLink: choice.linkId } });
        await Share.share({ message: url });
      } else {
        setChoices(links);
        if (selected) setStatus('That tour is no longer available to share.');
        else if (!links.length) setStatus('There are no approved tour links for this recommendation.');
      }
    } catch {
      if (current()) { setChoices([]); setAnsweredGrant(grant); setStatus('The tour link could not be shared.'); }
    } finally {
      if (myTurn === turn.current) setPending(false);
    }
  }
  return <View style={{ paddingVertical: space.xs }}>
    <Pressable accessibilityRole="button" disabled={pending} onPress={() => void select()}>
      <Text style={{ ...type.bodyStrong, color: color.signal }}>{pending ? 'Preparing link…' : 'Share a tour'}</Text>
    </Pressable>
    {answeredGrant === grant && choices.map(link => <Pressable accessibilityRole="button" key={link.linkId} disabled={pending} onPress={() => void select(link)}>
      <Text style={{ ...type.small, color: color.ink }}>{link.label || 'Tour listing'}</Text>
    </Pressable>)}
    {answeredGrant === grant && !!status && <Text accessibilityLiveRegion="polite" style={{ ...type.small, color: color.ink }}>{status}</Text>}
  </View>;
}
