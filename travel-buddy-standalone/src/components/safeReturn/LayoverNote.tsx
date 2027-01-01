import React from 'react';
import { Text } from 'react-native';
import { Plane } from 'lucide-react-native';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { SafetyButton, safety } from './safetyKit.tsx';
import { layoverRule, SAFE } from './timerLayover.ts';

const WORDS = {
  live: 'This timer belongs to your layover. It ends at your return time to the airport, so it cannot be extended.',
  over: `This timer belongs to a layover that is over, so it cannot be extended. Press "${SAFE}" to close it.`,
  unknown: 'This timer cannot be extended here until we have checked whether it belongs to a layover.',
};

/** Why a timer offers no extension, and the way to its layover. Nothing for an ordinary timer. */
export function LayoverNote({ session, disabled, onOpenLayover }: {
  session: SafeReturnSession; disabled?: boolean; onOpenLayover: (path: string) => void;
}) {
  const rule = layoverRule(session);
  if (rule === 'none') return null;
  return (
    <>
      <Text style={safety.body} accessibilityLiveRegion="polite">{WORDS[rule]}</Text>
      {rule === 'live' ? (
        <SafetyButton tone="soft" icon={Plane} label="Open your layover" disabled={disabled} style={note.button} onPress={() => onOpenLayover(`/layover/${encodeURIComponent(session.layover!.id)}`)} />
      ) : null}
    </>
  );
}

const note = { button: { backgroundColor: '#E2E3E8' } } as const;
