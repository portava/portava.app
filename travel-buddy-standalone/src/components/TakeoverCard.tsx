/** Whoever organized this trip, or hosted this event, deleted the account, and the team asks this person to do it from now
 * on (POST <path>). Only shown to whoever is asked. Nobody takes over without this yes. */
import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { uuid } from 'expo-modules-core';
import { z } from 'zod';
import { Button, ui } from '../features/eventMenu/controls.tsx';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';

const question = z.object({ offer: z.string().uuid().nullable() });
const settled = z.object({ organizer: z.boolean() });
type Answer = 'accept' | 'decline';

/** What is asked, and what stands there after a yes and after a no. */
export interface TakeoverTexts { title: string; body: string; yes: string; taken: string; declined: string }
interface Props {
  /** GET answers `{ offer }`, POST takes the answer. */
  path: string;
  texts: TakeoverTexts;
  /** Nobody runs it. The card stays after a yes, when somebody does again, to say so. */
  ownerless: boolean;
  /** The server wants an id for each answer (trips). */
  numbered?: boolean;
  onChanged: () => void;
}

export function TakeoverCard(props: Props) {
  const viewer = usePrivateSurfaceKey();
  return <Question key={viewer + props.path} {...props} />;
}

function Question({ path, texts, ownerless, numbered, onChanged }: Props) {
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
      const res = await fetchOwnedApi(path, { owner, method: 'POST', body: { offer, action, ...(numbered ? { command } : {}) } });
      if (!mine()) return;
      if (!res.ok && res.status >= 500 && res.status !== 503) throw new Error(); // it may have been saved
      if (!res.ok) {
        const still = await read();
        if (mine()) tell(still === null ? 'This question does not stand any more. Nothing was changed.' : 'That did not work, and nothing was changed. Please try again.');
        return;
      }
      if (settled.parse(await res.json()).organizer !== (action === 'accept')) throw new Error();
      if (!mine()) return;
      setOffer(null); tell(action === 'accept' ? texts.taken : texts.declined);
      onChanged();
    } catch {
      if (mine()) tell('Rumazi did not answer. You can send your answer again.');
    } finally { running.current = false; if (alive.current) setBusy(false); }
  }

  if (!offer && !message) return null;
  return <View style={ui.card} testID="takeover">
    {offer ? <>
      <Text style={ui.title} accessibilityRole="header">{texts.title}</Text>
      <Text style={ui.label}>{texts.body}</Text>
      <Button label={texts.yes} disabled={busy} onPress={() => void say('accept')} />
      <Button label="No, thank you" disabled={busy} onPress={() => void say('decline')} />
    </> : null}
    {message ? <Text style={ui.note} accessibilityLiveRegion="polite">{message}</Text> : null}
  </View>;
}
