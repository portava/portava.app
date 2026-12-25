import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { TextBox } from '../ui/TextBox.tsx';
import { sessionAgenda, type AgendaStop, type SessionAgenda } from '../../services/rentABuddy.ts';

import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { noReply } from '../../services/rentABuddyBookingErrors.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { SmallButton } from '../ui/SmallButton.tsx'; import { formatStoredClock, isolate, latinDigits, tr } from '../../i18n/index.ts';

export function SessionAgendaEditor({ id }: { id: string }) {
  const epoch = useInputAccountEpoch();
  return <AgendaForBooking key={JSON.stringify([id, epoch])} id={id} />;
}

function AgendaForBooking({ id }: { id: string }) {
  const [view, setView] = useState<SessionAgenda>();
  const [draft, setDraft] = useState<AgendaStop[]>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const pending = useRef(false);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function run(command: Parameters<typeof sessionAgenda>[1]) {
    if (pending.current) return;
    pending.current = true;
    const seq = ++sequence.current;
    setBusy(true);
    try {
      let reply = await sessionAgenda(id, command);
      if (seq !== sequence.current) return;
      if (command.action === 'read' && view && isTemporaryFailure(reply)) {
        setNotice(tr('buddyBooking.theAgendaCouldNotRefreshedWhatSee'));
        return;
      }
      const lost = command.action !== 'read' && noReply(reply);
      if (lost) { // read what the server holds; the change is never sent again by itself
        setNotice(tr('buddyBooking.portavaDidNotAnswerReadingAgendaAgain'));
        reply = await sessionAgenda(id, { action: 'read' });
        if (seq !== sequence.current) return;
      }
      if (!reply.ok) throw new Error('unconfirmed agenda');
      setView(reply.data);
      if ((command.action !== 'read' && !lost) || reply.data.proposals.some(proposal =>
        JSON.stringify(proposal.stops) === JSON.stringify(draft))) setDraft(undefined);
      if (lost) setNotice(tr('buddyBooking.portavaDidNotAnswerSoChangeMay3'));
      else setNotice(command.action === 'read' && draft ? tr('buddyBooking.reviewCurrentAgendaBeforeSendingAny') : '');
    } catch {
      if (seq !== sequence.current) return;
      setView(undefined);
      setNotice(tr('buddyBooking.refreshAgendaReviewCurrentVersion'));
    } finally {
      if (seq === sequence.current) { setBusy(false); pending.current = false; }
    }
  }
  function field(index: number, key: keyof AgendaStop, value: string) {
    setDraft((old) =>
      old?.map((stop, i) =>
        i === index ? { ...stop, [key]: key === 'name' ? value : value || undefined } : stop,
      ),
    );
  }
  const terms = view && { generation: view.generation, revision: view.revision };
  return (
    <View style={{ padding: 16, gap: 8 }}>
      <SmallButton
        disabled={busy}
        label={view ? tr('buddyBooking.refreshSessionAgenda') : tr('buddyBooking.viewSessionAgenda')}
        onPress={() => void run({ action: 'read' })}
      />
      {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
      {view && (
        <>
          <Text>{tr('buddyBooking.agreedAgenda')}</Text>
          {!view.stops.length && <Text>{tr('buddyBooking.noAgreedStopsYet')}</Text>}
          {view.stops.map((s, i) => (
            <Text key={i}>
              {i + 1}. {isolate(s.name)} {formatStoredClock(s.eta ?? '')} {isolate(s.notes ?? '')}
            </Text>
          ))}
          {view.proposals.map((p) => (
            <View key={p.id}>
              <Text>{tr('buddyBooking.proposedAgenda')}</Text>
              {p.stops.map((s, i) => (
                <Text key={i}>
                  {i + 1}. {isolate(s.name)} {formatStoredClock(s.eta ?? '')} {isolate(s.notes ?? '')}
                </Text>
              ))}
              {view.canApprove &&
                terms &&
                (['approve', 'decline'] as const).map((action) => (
                  <SmallButton
                    key={action}
                    disabled={busy}
                    label={action === 'approve' ? tr('buddyBooking.approveTheseStops') : tr('buddyBooking.declineTheseStops')}
                    onPress={() => void run({ ...terms, action, changeId: p.id })}
                  />
                ))}
            </View>
          ))}
          {!draft && (
            <SmallButton
              label={tr('buddyBooking.editAgenda')}
              onPress={() => setDraft(view.stops.length ? view.stops : [{ name: '' }])}
            />
          )}
          {draft && terms && (
            <>
              {draft.map((s, i) => (
                <View key={i}>
                  <TextBox editable={!busy}
                    accessibilityLabel={tr('buddyBooking.stop', { i: (i + 1) })}
                    placeholder={tr('buddyBooking.stopName')}
                    value={s.name}
                    onChangeText={(v) => field(i, 'name', v)}
                  />
                  <TextBox editable={!busy}
                    accessibilityLabel={tr('buddyBooking.timeForStop', { i: (i + 1) })}
                    placeholder={tr('buddyBooking.localTimeHhMmOptional')}
                    value={s.eta}
                    onChangeText={(v) => field(i, 'eta', latinDigits(v))}
                  />
                  <TextBox editable={!busy}
                    accessibilityLabel={tr('buddyBooking.notesForStop', { i: (i + 1) })}
                    placeholder={tr('buddyBooking.optionalInstructions')}
                    value={s.notes}
                    onChangeText={(v) => field(i, 'notes', v)}
                  />
                  <SmallButton disabled={busy} label={tr('buddyBooking.removeStop')} onPress={() => setDraft(draft.filter((_, n) => n !== i))} />
                  {i > 0 && (
                    <SmallButton
                      disabled={busy}
                      label={tr('buddyBooking.moveStopEarlier')}
                      onPress={() => {
                        const next = [...draft];
                        next.splice(i - 1, 0, ...next.splice(i, 1));
                        setDraft(next);
                      }}
                    />
                  )}
                </View>
              ))}
              <SmallButton
                label={tr('buddyBooking.addStop')}
                disabled={busy || draft.length >= 24}
                onPress={() => setDraft([...draft, { name: '' }])}
              />
              <SmallButton
                label={tr('buddyBooking.proposeAgenda')}
                disabled={busy || !draft.length || draft.some((s) => !s.name?.trim())}
                onPress={() => void run({ ...terms, action: 'propose', stops: draft })}
              />
              <SmallButton disabled={busy} label={tr('buddyBooking.discardEdits')} onPress={() => setDraft(undefined)} />
            </>
          )}
        </>
      )}
    </View>
  );
}
