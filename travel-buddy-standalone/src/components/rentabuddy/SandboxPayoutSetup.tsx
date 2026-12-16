import React, { useEffect, useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { TravelButton, TravelCard } from '../primitives.tsx';
import { supabase } from '../../lib/supabase.ts';
import { startSandboxPayoutOnboarding } from '../../services/rentABuddy.ts';
import { space } from '../../theme/tokens.ts';

const markets = [
  { country: 'US', currency: 'USD', label: 'United States' },
  { country: 'JP', currency: 'JPY', label: 'Japan' },
  { country: 'TH', currency: 'THB', label: 'Thailand' },
] as const;

export function SandboxPayoutSetup({ userId }: { userId: string }) {
  const [email, setEmail] = useState('');
  const [market, setMarket] = useState<typeof markets[number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function reviewOrContinue() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const { data, error } = await supabase.auth.getUser();
      if (!active.current) return;
      const user = data.user;
      if (error || user?.id !== userId || !user.email || !user.email_confirmed_at) {
        setEmail('');
        setMessage('Confirm your sign-in email before setting up sandbox payouts.');
        return;
      }
      if (email !== user.email) {
        setEmail(user.email);
        setMarket(null);
        return;
      }
      if (!market) return;
      const result = await startSandboxPayoutOnboarding(market.country, market.currency, email);
      if (!active.current) return;
      if (!result.ok) {
        setMessage(result.error === 'identity_verification_required'
          ? 'Verify your identity before setting up payouts.'
          : 'Sandbox payout setup is unavailable. Please try again later.');
        return;
      }
      const url = new URL(result.data.onboardingUrl);
      if (url.origin !== 'https://connect.stripe.com' || url.username || url.password) throw Error();
      await Linking.openURL(url.href);
      if (active.current) setEmail('');
    } catch {
      if (active.current) setMessage('Could not open payout setup. Please try again.');
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <TravelCard style={{ marginTop: space.md }}>
    <View style={{ gap: space.sm }}>
      {email ? <>
        <Text>Stripe will use {email} as the contact email for your sandbox payout account.</Text>
        <Text>Where is your business based?</Text>
        {markets.map(option => <TravelButton key={option.country}
          label={option.label + ' (' + option.currency + ')'}
          variant={market === option ? 'primary' : 'secondary'}
          onPress={() => { if (!busy) setMarket(option); }} />)}
        {market && !busy && <TravelButton label="Share email and continue to Stripe" onPress={reviewOrContinue} />}
        {!busy && <TravelButton label="Cancel" variant="ghost" onPress={() => { setEmail(''); setMarket(null); setMessage(''); }} />}
      </> : !busy && <TravelButton label="Set up sandbox payouts" onPress={reviewOrContinue} />}
      {busy && <Text accessibilityLiveRegion="polite">Opening payout setup…</Text>}
      {!!message && <Text accessibilityRole="alert">{message}</Text>}
    </View>
  </TravelCard>;
}
