import React, { useState } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useFeatureFlags } from '../../context/FeatureFlagsContext.tsx';
import { issueBuddyReferralLinks, type BuddyReferralLink } from '../../services/rentABuddy.ts';
import { color, space, type } from '../../theme/tokens.ts';

type Props = { sourceType: 'buddy' | 'trail'; sourceId: string; recommendationId: string };

export function BookingReferralShare({ sourceType, sourceId, recommendationId }: Props) {
  const { isEnabled } = useFeatureFlags();
  const [pending, setPending] = useState(false);
  const [choices, setChoices] = useState<BuddyReferralLink[]>([]);
  const [status, setStatus] = useState('');
  if (!isEnabled('discovery_booking_referral_pilot')) return null;
  async function share(link: BuddyReferralLink) {
    // Opaque campaign URL. The signed actor and impression stay on the server.
    const url = Linking.createURL(`buddy/${encodeURIComponent(link.buddyId)}`, { queryParams: { referralLink: link.linkId } });
    await Share.share({ message: url });
  }
  async function select(link?: BuddyReferralLink) {
    setPending(true); setStatus('');
    try {
      if (link) { await share(link); return; }
      const result = await issueBuddyReferralLinks(sourceType, sourceId, recommendationId);
      if (!result.ok) { setStatus('Tour sharing is temporarily unavailable.'); return; }
      const links = result.data.links;
      if (links.length === 1) { await share(links[0]!); return; }
      setChoices(links);
      if (links.length === 0) setStatus('There are no approved tour links for this recommendation.');
    } catch { setStatus('The tour link could not be shared.'); }
    finally { setPending(false); }
  }
  return <View style={{ paddingVertical: space.xs }}>
    <Pressable accessibilityRole="button" disabled={pending} onPress={() => void select()}>
      <Text style={{ ...type.bodyStrong, color: color.signal }}>{pending ? 'Preparing link…' : 'Share a tour'}</Text>
    </Pressable>
    {choices.map(link => <Pressable accessibilityRole="button" key={link.linkId} disabled={pending} onPress={() => void select(link)}>
      <Text style={{ ...type.small, color: color.ink }}>{link.label || 'Tour listing'}</Text>
    </Pressable>)}
    {!!status && <Text accessibilityLiveRegion="polite" style={{ ...type.small, color: color.ink }}>{status}</Text>}
  </View>;
}
