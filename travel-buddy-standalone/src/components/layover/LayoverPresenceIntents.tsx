/**
 * LayoverPresenceIntents — §14's L1 rung, "5 open to food".
 * census-layover L27 / L129 / L187.
 *
 * Two halves, and the asymmetry is the point:
 *   - what the traveller says about THEMSELVES: which of five things they are
 *     open to, until their flight;
 *   - what they see about OTHERS: how many are open to each — never who. The
 *     server sends counts only; this component has nothing else to show.
 *
 * Rendered by LayoverPeopleSection only when the overview says the surface
 * exists (`share.intentsEnabled`) and the traveller is sharing their city. The
 * server's own `available: false` renders nothing. A failed read is a failure
 * with a retry, never "nobody is open to anything"; a failed save keeps the
 * traveller's selection on screen and says it did not save.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { brand } from '../../theme/brand.ts'; import { lay, press } from './layoverKit.tsx'; import { webState } from '../../lib/spokenOnWeb.ts';
import {
  PRESENCE_INTENT_KEYS,
  PRESENCE_INTENT_MIN_K,
  clearPresenceIntents,
  getPresenceIntents,
  setPresenceIntents,
  type PresenceIntentKey,
  type PresenceIntentsRead,
} from '../../services/layover.ts';

const LABEL: Record<PresenceIntentKey, string> = {
  food: 'Food', nightlife: 'Nightlife', shopping: 'Shopping', culture: 'Culture', meetups: 'Meetups',
};

/**
 * "6 open to food · 5 open to nightlife", or null when no count may be shown.
 * D-PRESENCE-K: a count below 5 is never shown — the server sends `null` for
 * it, and a number below 5 from an older server is not rendered either.
 */
export function describeIntentCounts(counts: Record<PresenceIntentKey, number | null> | null): string | null {
  if (!counts) return null;
  const shown = (k: PresenceIntentKey) => { const n = counts[k]; return typeof n === 'number' && n >= PRESENCE_INTENT_MIN_K; };
  const parts = PRESENCE_INTENT_KEYS.filter(shown).map((k) => `${counts[k]} open to ${LABEL[k].toLowerCase()}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** What the "others" line says when there are no counts to show. */
function othersFallback(read: { counts: unknown; countsWithheld: string | null }): string {
  if (read.counts !== null) return `Fewer than ${PRESENCE_INTENT_MIN_K} people here have said they’re open to any of these.`;
  if (read.countsWithheld === 'roster_visible') return 'What others are open to isn’t shown while the people here are listed by name.';
  return 'Share your city to see what others here are open to.';
}

interface Props {
  sessionId: string;
  canEdit: boolean;
}

export function LayoverPresenceIntents({ sessionId, canEdit }: Props) {
  const [read, setRead] = useState<PresenceIntentsRead | null>(null);
  const [picked, setPicked] = useState<PresenceIntentKey[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    const r = await getPresenceIntents(sessionId);
    if (mine !== ticket.current) return;
    setRead(r);
    if (r.ok && r.available) setPicked(r.own?.intents ?? []);
  }, [sessionId]);

  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const w = picked.length === 0 ? await clearPresenceIntents(sessionId) : await setPresenceIntents(sessionId, { intents: picked });
      if (w.ok) await load();
      else setNotice(w.message);
    } finally {
      setBusy(false);
    }
  }, [picked, sessionId, load]);

  if (!read) return <ActivityIndicator size="small" color={brand.ink} testID="layover-intents-loading" />;
  if (read.ok && !read.available) return null;
  if (!read.ok) {
    return (
      <View style={lay.panel} testID="layover-intents-unavailable">
        <Text style={lay.body}>{read.message}</Text>
        <Pressable onPress={() => void load()} accessibilityRole="button" testID="layover-intents-retry" style={press(lay.second, lay.start)}>
          <Text style={lay.secondText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const others = describeIntentCounts(read.counts);
  const saved = (read.own?.intents ?? []).join(',');
  const dirty = saved !== picked.join(',');

  return (
    <View style={lay.panel} testID="layover-intents">
      <Text style={lay.title}>What are you open to?</Text>
      <Text style={lay.quiet}>Others here see only how many people are open to each, never who.</Text>
      {canEdit ? (
        <View style={lay.row}>
          {PRESENCE_INTENT_KEYS.map((k) => {
            const on = picked.includes(k);
            return (
              <Pressable
                key={k}
                style={press(lay.chip, on && lay.chipOn)}
                onPress={() => setPicked((cur) => (on ? cur.filter((x) => x !== k) : PRESENCE_INTENT_KEYS.filter((x) => x === k || cur.includes(x))))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }} {...webState({ checked: on }, 'checkbox')}
                testID={`layover-intent-${k}`}
              >
                <Text style={[lay.chipText, on && lay.chipTextOn]}>{LABEL[k]}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {canEdit && dirty ? (
        <Pressable style={press(lay.button, busy && lay.off)} onPress={() => void save()} disabled={busy} accessibilityRole="button" testID="layover-intents-save">
          <Text style={lay.buttonText}>{busy ? 'Saving…' : picked.length === 0 ? 'Stop sharing what I’m open to' : 'Share what I’m open to'}</Text>
        </Pressable>
      ) : null}
      {notice ? <Text style={lay.warn} testID="layover-intents-notice">{notice}</Text> : null}
      <Text style={lay.body} testID="layover-intents-others">
        {others ?? othersFallback(read)}
      </Text>
    </View>
  );
}


