import { invalidateDiscoveryCaches } from '../../services/discoveryViewerScope.ts';
import React, { useEffect, useRef, useState } from 'react';
import { View, Text } from 'react-native';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import {
  captureMessagingOwnerRequest,
  type MessagingOwnerRequest,
} from '../../services/messagingOwnerRequest.ts';
import { readConsent, saveConsent, type Consent, type Surface } from './api.ts';
import { Button, ui } from './controls.tsx';

export function SurfaceConsent({ historyEnabled, disabled }: { historyEnabled: boolean; disabled: boolean }) {
  const epoch = useInputAccountEpoch();
  return (
    <>
      {(['pulse', 'trip_planning'] as const).map((surface) => (
        <ConsentRow
          key={epoch + surface}
          surface={surface}
          historyEnabled={historyEnabled}
          disabled={disabled}
        />
      ))}
    </>
  );
}
function ConsentRow({
  surface,
  historyEnabled,
  disabled,
}: {
  surface: Surface;
  historyEnabled: boolean;
  disabled: boolean;
}) {
  const title = surface === 'pulse' ? 'Pulse' : 'Trips/Plan';
  const [data, setData] = useState<Consent | null>(null),
    [days, setDays] = useState<number | null>(null);
  const [message, setMessage] = useState(''),
    [saving, setSaving] = useState(false),
    [revision, refresh] = useState(0);
  const owner = useRef<MessagingOwnerRequest | null>(null),
    generation = useRef(0),
    busy = useRef(false);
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
      generation.current++;
    };
  }, [surface, historyEnabled, disabled, revision]);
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
  async function decide(grant: boolean) {
    const identity = owner.current,
      ticket = generation.current;
    if (
      !identity?.isCurrent() ||
      !data ||
      busy.current ||
      disabled ||
      (grant && (!days || !historyEnabled || !data.historyEnabled))
    )
      return;
    busy.current = true;
    setSaving(true);
    setMessage('');
    try {
      let failure = '';
      try {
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
          identity,
        );
      } catch (e) {
        failure = e instanceof Error ? e.message : 'Could not confirm consent.';
      }
      if (ticket === generation.current && identity.isCurrent()) invalidateDiscoveryCaches();
      const current = await readConsent(surface, identity);
      if (ticket !== generation.current || !identity.isCurrent()) return;
      setData(current);
      setDays(null);
      if (current.grant?.receipt !== data.nextCommand)
        setMessage(failure || 'The consent decision changed. Review its current status.');
    } catch {
      if (ticket === generation.current) {
        setData(null);
        setMessage('Consent status unavailable. Reload to confirm.');
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  return (
    <View testID={'event-consent-' + surface} style={ui.card}>
      <Text style={ui.title}>{title} event suggestions</Text>
      {data && (
        <>
          <Text style={ui.note}>{data.disclosure.text}</Text>
          <Text accessibilityLiveRegion="polite" style={ui.label}>
            {active
              ? 'Allowed until ' + new Date(data.grant!.until_s * 1000).toLocaleString()
              : 'History sharing is off'}
          </Text>
          {active ? (
            <Button
              label={'Withdraw ' + title + ' consent'}
              disabled={saving || disabled}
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
                    disabled={saving || disabled}
                  />
                ))}
              </View>
              <Button
                label={'Allow ' + title + ' history'}
                onPress={() => decide(true)}
                disabled={saving || disabled || !days}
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
