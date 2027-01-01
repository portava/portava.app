/**
 * EventCancelControl — the host cancels an event (PLAT-F28).
 *
 * Goes through POST /api/events/:id/cancel, not PATCH { state }: the cancel
 * route records the reason in the event's activity log, applies the host
 * cancellation trust rule and notifies everyone going. Two steps — tap, then
 * confirm with an optional reason — and a refusal is shown as the server's
 * message, never as a cancelled event.
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput } from 'react-native';
import { CalendarX } from 'lucide-react-native';
import { cancelEventWithReason } from '../../services/events.ts';
import { brand, corner } from '../../theme/brand.ts'; import { PillButton } from './EventKit.tsx'; import { FAULT_ON_INK, hostText } from './HostKit.tsx'; import { ControlButton } from './HostControls.tsx'; import { UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts'; import { changeFailure, confirmsChange } from '../../lib/hostChange.ts';

interface Props {
  eventId: string;
  onCancelled: () => void;
  /** The event may be cancelled, but no reply says so: read it again. */
  onUnconfirmed?: () => void;
}

export function EventCancelControl({ eventId, onCancelled, onUnconfirmed }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!confirming) {
    return (
      <ControlButton
        danger
        icon={CalendarX}
        label="Cancel event"
        onPress={() => { setConfirming(true); setError(null); }}
        accessibilityLabel="Cancel event"
        testID="event-cancel-start"
      />
    );
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await cancelEventWithReason(eventId, reason);
    setBusy(false);
    if (!confirmsChange(res, { eventId, state: 'cancelled' })) {
      const text = changeFailure(res, 'The event was not cancelled. Please try again.');
      setError(text);
      if (text === UNCONFIRMED_CHANGE) onUnconfirmed?.();
      return;
    }
    setConfirming(false);
    onCancelled();
  }

  return (
    <View style={s.box} testID="event-cancel-confirm">
      <Text accessibilityRole="header" style={hostText.head}>Cancel this event?</Text>
      <Text style={hostText.note}>Everyone going is notified. Cancelling close to the start can affect your host reliability.</Text>
      <TextInput
        style={[hostText.input, s.input]}
        placeholder="Reason (optional)"
        placeholderTextColor={brand.onInk}
        value={reason}
        onChangeText={setReason}
        maxLength={500}
        multiline
        accessibilityLabel="Cancellation reason"
      />
      {error ? <Text style={hostText.fault} testID="event-cancel-error">{error}</Text> : null}
      <View style={s.row}>
        <PillButton tone="light" label="Keep event" style={s.half} onPress={() => setConfirming(false)} disabled={busy} />
        <PillButton
          tone="danger"
          label="Cancel event"
          style={s.half}
          onPress={confirm}
          disabled={busy}
          busy={busy}
          accessibilityLabel="Confirm cancel event"
          testID="event-cancel-submit"
        />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  box:   { gap: 14, borderWidth: 2, borderColor: FAULT_ON_INK, borderRadius: corner.ticket, padding: 18 },
  input: { minHeight: 84, textAlignVertical: 'top' },
  row:   { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  half:  { flexGrow: 1, flexBasis: 132, paddingHorizontal: 16 },
});
