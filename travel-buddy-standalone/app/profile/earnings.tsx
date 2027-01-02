import React, { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { RefreshCw } from 'lucide-react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { SettingsButton, SettingsDivider, SettingsScreen, SettingsSection } from '../../src/components/settings/SettingsUI.tsx';
import { z } from 'zod';
import { displayAmount } from '../../src/features/eventMenu/api';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import { fetchOwnedApi } from '../../src/services/ownedApiRequest';
import { formatISODay } from '../../src/lib/dateTime/formatters.ts';
import { brand } from '../../src/theme/brand.ts';
import { space } from '../../src/theme/tokens.ts';

const sourceNames = {
  intel_reward_ledger: 'Travel contributions',
  rent_buddy_earnings_entries: 'Buddy earnings',
  creator_earning_entries: 'Creator contributions',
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
    ? group.unitCode + ' ' + displayAmount(value, group.unitCode)
    : String(value) + ' ' + group.unitCode;
}

/** The ledger writes a day or a moment; both are shown as a person writes them. */
function when(at: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return formatISODay(at, undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const moment = new Date(at);
  return isNaN(moment.getTime()) ? at : moment.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export default function EarningsScreen() {
  const viewer = usePrivateSurfaceKey();
  const [attempt,retry] = useState(0);
  return <PrivateLedger key={viewer+':'+attempt} refresh={()=>retry(n=>n+1)}/>;
}

function PrivateLedger({refresh}:{refresh:()=>void}) {
  const [data,setData] = useState<z.infer<typeof ledger>>();
  const [message,setMessage] = useState('Loading earnings…');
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
    if (!owner) { setMessage('Sign in to view your earnings.'); return retire; }
    setMessage('Loading earnings…');
    const options = {owner, signal:controller.signal};
    void (async () => {
      try {
        const res = await fetchOwnedApi('/api/creator-economy/me/earnings',options);
        const body = await res.json();
        if (!current()) return;
        if (!res.ok) {
          setMessage(body?.error === 'feature_disabled' ? 'Creator earnings are turned off.' : 'Your earnings could not be loaded.');
          return;
        }
        const result = ledger.parse(body);
        setData(result); setMessage(result.earnings.length ? '' : 'No earnings recorded.');
        setEligibility('Checking payout eligibility…');
        try {
          const status = await fetchOwnedApi('/api/creator-economy/me/payout-eligibility',options);
          const answer = status.ok ? (await status.json())?.payoutEligibility : null;
          if (current()) setEligibility(answer?.status === 'undecided' && answer.payable === false
            ? 'Payout eligibility is undecided.' : 'Payout eligibility is unavailable.');
        } catch { if (current()) setEligibility('Payout eligibility is unavailable.'); }
      } catch { if (current()) setMessage('Your earnings could not be loaded.'); }
    })();
    return retire;
  },[]));

  return <SettingsScreen title="My earnings" backLabel="Back" onBack={() => returnToPreviousScreen('/profile/analytics')}>
    {message || eligibility ? <View style={styles.said}>
      {!!message && <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>}
      {!!eligibility && <Text style={styles.quiet}>{eligibility}</Text>}
    </View> : null}
    {data?.earnings.map(g => <SettingsSection key={[g.sourceLedger,g.unitKind,g.unitCode].join(':')} title={`${sourceNames[g.sourceLedger]} · ${g.unitCode}`}>
      <View style={styles.group}>
        <Sum label="Provisional" value={amount(g.provisional,g)}/><Sum label="Held" value={amount(g.held,g)}/>
        <Sum label="Net reversals" value={amount(g.reversedNet,g)}/><Sum label="Lifetime total" value={amount(g.lifetimeNet,g)}/>
      </View>
    </SettingsSection>)}
    {!!data?.entries.length && <SettingsSection title="Earnings history">
      {data.entries.slice(0,limit).map((e,i) => <React.Fragment key={[e.sourceLedger,e.entryId,e.unitKind,e.unitCode].join(':')}>
        {i > 0 && <SettingsDivider/>}
        <View style={styles.entry}>
          <Text style={styles.entryAmount}>{amount(e.amount,e)} · {e.entryReason.replace(/_/g,' ')}</Text>
          <Text style={styles.quiet}>{sourceNames[e.sourceLedger]} · {e.status}</Text><Text style={styles.quiet}>{when(e.occurredAt)}</Text>
        </View>
      </React.Fragment>)}
    </SettingsSection>}
    {data && limit < data.entries.length && <SettingsButton label="More entries" onPress={() => setLimit(limit+25)}/>}
    <SettingsButton icon={RefreshCw} label="Refresh earnings" onPress={refresh}/>
  </SettingsScreen>;
}

/** One text, so that it is read out as one: the word and its amount. */
function Sum({label,value}:{label:string;value:string}) {
  return <Text style={styles.sum}>{label} <Text style={styles.sumValue}>{value}</Text></Text>;
}

const styles = StyleSheet.create({
  said:{ gap:space.xs },
  message:{ fontSize:18,lineHeight:24,fontWeight:'700',letterSpacing:-0.35,color:brand.ink },
  quiet:{ fontSize:14,lineHeight:19,color:brand.secondary },
  group:{ padding:space.lg,gap:space.sm },
  sum:{ fontSize:16,lineHeight:22,letterSpacing:-0.2,color:brand.secondary },
  sumValue:{ fontWeight:'800',color:brand.ink },
  entry:{ paddingHorizontal:space.lg,paddingVertical:14,gap:2 },
  entryAmount:{ fontSize:16,lineHeight:21,fontWeight:'700',letterSpacing:-0.3,color:brand.ink },
});
