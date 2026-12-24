import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { z } from 'zod';
import { moneyText } from '../../src/features/eventMenu/api';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import { fetchOwnedApi } from '../../src/services/ownedApiRequest';
import { PP } from '../../src/theme/passportTokens'; import { codeText, formatAmount, formatStoredInstant, tr } from '../../src/i18n/index.ts'; import { factsLine } from '../../src/lib/factsLine';

const sourceNames = {
  intel_reward_ledger: tr('buddyHost.travelContributions'),
  rent_buddy_earnings_entries: tr('buddyHost.buddyEarnings'),
  creator_earning_entries: tr('buddyHost.creatorContributions'),
};
const unit = z.object({
  sourceLedger: z.enum(['intel_reward_ledger','rent_buddy_earnings_entries','creator_earning_entries']),
  unitKind: z.enum(['qiu','credit','currency']), unitCode: z.string().min(1),
});
const ledger = z.object({
  earnings: z.array(unit.extend({
    provisional: z.number(), held: z.number(), reversedNet: z.number(), lifetimeNet: z.number(),
  })),
  entries: z.array(unit.extend({
    entryId: z.string(), amount: z.number(), status: z.enum(['provisional','held','reversed']),
    entryReason: z.string(), occurredAt: z.string(),
  })),
});
function amount(value: number, group: z.infer<typeof unit>) {
  return group.unitKind === 'currency' && /^[A-Z]{3}$/.test(group.unitCode)
    ? moneyText(value, group.unitCode)
    : formatAmount(value) + ' ' + (UNITS[group.unitCode] ?? group.unitCode);
}

export default function EarningsScreen() {
  const viewer = usePrivateSurfaceKey();
  const [attempt,retry] = useState(0);
  return <PrivateLedger key={viewer+':'+attempt} refresh={()=>retry(n=>n+1)}/>;
}

function PrivateLedger({refresh}:{refresh:()=>void}) {
  const [data,setData] = useState<z.infer<typeof ledger>>();
  const [message,setMessage] = useState(tr('buddyHost.loadingEarnings'));
  const [eligibility,setEligibility] = useState('');
  const [limit,setLimit] = useState(25);
  usePrivateFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const owner = captureMessagingOwnerRequest();
    const current = () => !controller.signal.aborted && !!owner?.isCurrent();
    setData(undefined); setEligibility(''); setLimit(25);
    const retire = () => {
      controller.abort();
      owner?.invalidate();
      setData(undefined); setEligibility(''); setMessage('');
    };
    if (!owner) { setMessage(tr('buddyHost.signViewEarnings')); return retire; }
    setMessage(tr('buddyHost.loadingEarnings'));
    const options = {owner, signal:controller.signal};
    void (async () => {
      try {
        const res = await fetchOwnedApi('/api/creator-economy/me/earnings',options);
        const body = await res.json();
        if (!current()) return;
        if (!res.ok) {
          setMessage(body?.error === 'feature_disabled' ? tr('buddyHost.creatorEarningsTurnedOff') : tr('buddyHost.yourEarningsCouldNotLoaded'));
          return;
        }
        const result = ledger.parse(body);
        setData(result); setMessage(result.earnings.length ? '' : tr('buddyHost.noEarningsRecorded'));
        setEligibility(tr('buddyHost.checkingPayoutEligibility'));
        try {
          const status = await fetchOwnedApi('/api/creator-economy/me/payout-eligibility',options);
          const answer = status.ok ? (await status.json())?.payoutEligibility : null;
          if (current()) setEligibility(answer?.status === 'undecided' && answer.payable === false
            ? tr('buddyHost.payoutEligibilityIsUndecided') : tr('buddyHost.payoutEligibilityIsUnavailable'));
        } catch { if (current()) setEligibility(tr('buddyHost.payoutEligibilityIsUnavailable')); }
      } catch { if (current()) setMessage(tr('buddyHost.yourEarningsCouldNotLoaded')); }
    })();
    return retire;
  },[]));

  return <SafeAreaView style={styles.screen}><ScrollView contentContainerStyle={styles.content}>
    <Pressable accessibilityRole="button" onPress={() => router.back()}><Text style={styles.link}>{tr('common.back')}</Text></Pressable>
    <Text accessibilityRole="header" style={styles.title}>{tr('buddyHost.myEarnings')}</Text>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {!!eligibility && <Text>{eligibility}</Text>}
    {data?.earnings.map(g => <View style={styles.group} key={[g.sourceLedger,g.unitKind,g.unitCode].join(':')}>
      <Text accessibilityRole="header" style={styles.heading}>{factsLine(sourceNames[g.sourceLedger], UNITS[g.unitCode] ?? g.unitCode)}</Text>
      <Text>{tr('buddyHost.provisional', { amount: amount(g.provisional,g) })}</Text><Text>{tr('buddyHost.held', { amount: amount(g.held,g) })}</Text>
      <Text>{tr('buddyHost.netReversals', { amount: amount(g.reversedNet,g) })}</Text><Text>{tr('buddyHost.lifetimeTotal', { amount: amount(g.lifetimeNet,g) })}</Text>
    </View>)}
    {!!data?.entries.length && <Text accessibilityRole="header" style={styles.heading}>{tr('buddyHost.earningsHistory')}</Text>}
    {data?.entries.slice(0,limit).map(e => <View key={[e.sourceLedger,e.entryId,e.unitKind,e.unitCode].join(':')} style={styles.group}>
      <Text>{factsLine(sourceNames[e.sourceLedger], STATUS[e.status])}</Text>
      <Text>{factsLine(amount(e.amount,e), reasonText(e.entryReason))}</Text><Text>{formatStoredInstant(e.occurredAt)}</Text>
    </View>)}
    {data && limit < data.entries.length && <Pressable accessibilityRole="button" onPress={() => setLimit(limit+25)}>
      <Text style={styles.link}>{tr('buddyHost.moreEntries')}</Text></Pressable>}
    <Pressable accessibilityRole="button" onPress={refresh}><Text style={styles.link}>{tr('buddyHost.refreshEarnings')}</Text></Pressable>
  </ScrollView></SafeAreaView>;
}
const styles = StyleSheet.create({
  screen:{ flex:1,backgroundColor:PP.paper }, content:{ padding:20,gap:12 },
  title:{ fontWeight:'700',fontSize:24,color:PP.ink },heading:{ fontSize:17,fontWeight:'600',color:PP.ink },
  group:{ gap:4,paddingVertical:8 },link:{ color:PP.ink,fontWeight:'600',paddingVertical:10 },
});

const UNITS: Record<string, string> = { CREDIT: tr('buddyHost.creditUnit') };
const STATUS = { provisional: tr('buddyHost.entryProvisional'), held: tr('buddyHost.entryHeld'), reversed: tr('buddyHost.entryReversed') };
const REASONS: Record<string, string> = {
  value_attribution: tr('buddyHost.forValueAttribution'), revenue_share: tr('buddyHost.forRevenueShare'), platform_fee: tr('buddyHost.forPlatformFee'),
  reversal: tr('buddyHost.forReversal'), booking_gross: tr('buddyHost.forBookingGross'), tip: tr('buddyHost.forTip'),
  traveler_service_fee: tr('buddyHost.forServiceFee'), outcome: tr('buddyHost.forOutcome'), mission: tr('buddyHost.forMission'),
};
/** Why an entry was made. Behind "reversal:" stand the words of the person who reversed it. */
function reasonText(reason: string): string {
  const [kind, ...why] = reason.split(':');
  return [REASONS[kind] ?? codeText(kind), ...why.map(codeText)].join(':');
}
