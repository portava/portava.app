import type { RunCompassDecision } from '../../hooks/compass/useCompassSettings.ts';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, View, Text } from 'react-native';
import {
  captureMessagingOwnerRequest,
  type MessagingOwnerRequest,
} from '../../services/messagingOwnerRequest.ts';
import { readConsent, saveConsent, type Consent, type Surface } from './api.ts';
import { Button, ui } from './controls.tsx';
import { dayTime } from '../../lib/dateTime/dayTime.ts';

type ConsentControls = { historyEnabled: boolean; disabled: boolean; runDecision: RunCompassDecision };

export function SurfaceConsent(controls: ConsentControls) {
  return (
    <>
      {(['pulse', 'trip_planning'] as const).map((surface) => (
        <ConsentRow
          key={surface}
          surface={surface}
          {...controls}
        />
      ))}
    </>
  );
}
function ConsentRow({
  surface,
  historyEnabled,
  disabled,
  runDecision,
}: ConsentControls & { surface: Surface }) {
  'use no memo'; const title = surface === 'pulse' ? 'Pulse' : 'Trips/Plan';
  const [data, setData] = useState<Consent | null>(null),
    [days, setDays] = useState<number | null>(null);
  const [message, setMessage] = useState(''),
    [revision, refresh] = useState(0);
  const owner = useRef<MessagingOwnerRequest | null>(null),
    generation = useRef(0);
  useEffect(() => {
    const ticket = ++generation.current,
      identity = captureMessagingOwnerRequest();
    owner.current = identity;
    setData(null);
    setDays(null);
    setMessage('');
    if (!identity) {
      setMessage('Sign in to manage consent.');
      return;
    }
    readConsent(surface, identity)
      .then((value) => {
        if (ticket === generation.current && identity.isCurrent()) setData(value);
      })
      .catch(() => {
        if (ticket === generation.current) setMessage('Consent status unavailable.');
      });
    return () => {
      owner.current = null;
      generation.current++;
    };
  }, [surface, revision]);
  const active = !!(
    data?.historyEnabled &&
    data.grant &&
    !data.grant.revoked_at &&
    data.grant.until_s * 1000 > Date.now()
  );
  useEffect(() => {
    if (!active || !data?.grant) return;
    const timer = setTimeout(
      () => refresh((v) => v + 1),
      Math.min(2147483647, Math.max(1, data.grant.until_s * 1000 - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [active, data]);
  const ticket = generation.current;
  async function decide(grant: boolean) {
    const identity = owner.current;
    if (
      !identity?.isCurrent() || ticket !== generation.current ||
      !data || disabled ||
      (grant && (!days || !historyEnabled || !data.historyEnabled)) ||
      (!grant && (!active || !data.grant || data.grant.until_s * 1000 <= Date.now()))
    ) return;
    const confirmed = await runDecision(async current => {
      await saveConsent(
        surface,
        data.nextCommand,
        grant
          ? {
              action: 'grant',
              until_s: Math.floor(Date.now() / 1000) + days! * 86400,
              disclosure: data.disclosure.version,
              replaces: data.grant?.receipt ?? null,
            }
          : { action: 'withdraw' },
        current,
      );
      return true;
    });
    if (confirmed === false)
      Alert.alert('Check ' + title + ' consent', 'We could not confirm the change. Review the refreshed status.');
  }
  return (
    <View testID={'event-consent-' + surface} style={ui.card}>
      <Text style={ui.title}>{title} event suggestions</Text>
      {data && (
        <>
          <Text style={ui.note}>{data.disclosure.text}</Text>
          <Text accessibilityLiveRegion="polite" style={ui.label}>
            {active
              ? 'Allowed until ' + dayTime(data.grant!.until_s * 1000)
              : 'History sharing is off'}
          </Text>
          {active ? (
            <Button
              label={'Withdraw ' + title + ' consent'}
              disabled={disabled}
              onPress={() => decide(false)}
            />
          ) : historyEnabled && data.historyEnabled ? (
            <>
              <Text style={ui.label}>Allow history for</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                {[1, 7, 30].map((n) => (
                  <Button
                    key={n}
                    selected={days === n}
                    label={n === 1 ? '1 day' : n + ' days'}
                    onPress={() => setDays(n)}
                    disabled={disabled}
                  />
                ))}
              </View>
              <Button
                label={'Allow ' + title + ' history'}
                onPress={() => decide(true)}
                disabled={disabled || !days}
              />
            </>
          ) : (
            <Text style={ui.note}>Enable event and trip history to grant consent.</Text>
          )}
        </>
      )}
      {!data && !message && <Text style={ui.note}>Checking consent…</Text>}
      {!!message && (
        <Text style={ui.label} accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      {!data && !!message && (
        <Button label={'Reload ' + title + ' consent'} onPress={() => refresh((v) => v + 1)} />
      )}
    </View>
  );
}
