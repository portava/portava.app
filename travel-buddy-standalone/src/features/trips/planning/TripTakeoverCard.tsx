/** The organizer of this trip deleted the account, and the team asks this person to organize it from now on
 * (POST /api/trips/:tripId/takeover). Only shown to whoever is asked. Nobody becomes the organizer without this yes. */
import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { uuid } from 'expo-modules-core';
import { z } from 'zod';
import { Button, ui } from '../../eventMenu/controls.tsx';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';

const question = z.object({ offer: z.string().uuid().nullable() });
const settled = z.object({ organizer: z.boolean() });
type Answer = 'accept' | 'decline';

/** `ownerless`: the trip has no organizer. The card stays after a yes, when it has one again, to say so. */
export function TripTakeoverCard({ tripId, ownerless, onChanged }: { tripId: string; ownerless: boolean; onChanged: () => void }) {
  const viewer = usePrivateSurfaceKey();
  return <Question key={viewer + tripId} tripId={tripId} ownerless={ownerless} onChanged={onChanged} />;
}

function Question({ tripId, ownerless, onChanged }: { tripId: string; ownerless: boolean; onChanged: () => void }) {
  const path = '/api/trips/' + tripId + '/takeover';
  const [owner] = useState(captureMessagingOwnerRequest);
  const [offer, setOffer] = useState<string | null>(null), [message, tell] = useState(''), [busy, setBusy] = useState(false);
  const alive = useRef(true), running = useRef(false);
  /** One command for each answer to this question: sent again after a lost reply, it counts once. */
  const commands = useRef<Record<string, string>>({});
  const mine = () => alive.current && !!owner?.isCurrent();

  async function read(): Promise<string | null | undefined> {
    if (!owner) return undefined;
    try {
      const res = await fetchOwnedApi(path, { owner });
      if (!res.ok) return undefined;
      const now = question.parse(await res.json()).offer;
      if (mine()) setOffer(now);
      return now;
    } catch { return undefined; } // the page has everything else, and opening it again asks again
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (ownerless) void read(); else setOffer(null); }, [ownerless]);

  async function say(action: Answer) {
    if (!owner || !offer || running.current || !mine()) return;
    running.current = true; setBusy(true); tell('');
    const command = commands.current[action + offer] ??= uuid.v4();
    try {
      const res = await fetchOwnedApi(path, { owner, method: 'POST', body: { offer, action, command } });
      if (!mine()) return;
      if (!res.ok && res.status >= 500 && res.status !== 503) throw new Error(); // it may have been saved
      if (!res.ok) {
        const still = await read();
        if (mine()) tell(still === null ? 'This question does not stand any more. Nothing was changed.' : 'That did not work, and nothing was changed. Please try again.');
        return;
      }
      if (settled.parse(await res.json()).organizer !== (action === 'accept')) throw new Error();
      if (!mine()) return;
      setOffer(null); tell(action === 'accept' ? 'You organize this trip now.' : 'You said no. Your place on the trip stays as it was.');
      onChanged();
    } catch {
      if (mine()) tell('Rumazi did not answer. You can send your answer again.');
    } finally { running.current = false; if (alive.current) setBusy(false); }
  }

  if (!offer && !message) return null;
  return <View style={ui.card} testID="trip-takeover">
    {offer ? <>
      <Text style={ui.title} accessibilityRole="header">Would you organize this trip?</Text>
      <Text style={ui.label}>The organizer has left the app, so nobody can invite people, change the dates or cancel the trip. We ask you to take it over. You can hand it on later.</Text>
      <Button label="Take over this trip" disabled={busy} onPress={() => void say('accept')} />
      <Button label="No, thank you" disabled={busy} onPress={() => void say('decline')} />
    </> : null}
    {message ? <Text style={ui.note} accessibilityLiveRegion="polite">{message}</Text> : null}
  </View>;
}
