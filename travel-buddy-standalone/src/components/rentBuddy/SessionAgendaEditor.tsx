import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { sessionAgenda, type AgendaStop, type SessionAgenda } from '../../services/rentABuddy.ts';

import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { noReply } from '../../services/rentABuddyBookingErrors.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { SmallButton } from '../ui/SmallButton.tsx';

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
        setNotice('The agenda could not be refreshed. What you see may be out of date.');
        return;
      }
      const lost = command.action !== 'read' && noReply(reply);
      if (lost) { // read what the server holds; the change is never sent again by itself
        setNotice('Portava did not answer. Reading the agenda again…');
        reply = await sessionAgenda(id, { action: 'read' });
        if (seq !== sequence.current) return;
      }
      if (!reply.ok) throw new Error('unconfirmed agenda');
      setView(reply.data);
      if ((command.action !== 'read' && !lost) || reply.data.proposals.some(proposal =>
        JSON.stringify(proposal.stops) === JSON.stringify(draft))) setDraft(undefined);
      if (lost) setNotice('Portava did not answer, so your change may or may not have been made. This is the current agenda.');
      else setNotice(command.action === 'read' && draft ? 'Review the current agenda before sending any further edits.' : '');
    } catch {
      if (seq !== sequence.current) return;
      setView(undefined);
      setNotice('Refresh the agenda to review its current version.');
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
        label={view ? 'Refresh session agenda' : 'View session agenda'}
        onPress={() => void run({ action: 'read' })}
      />
      {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
      {view && (
        <>
          <Text>Accepted agenda · revision {view.revision}</Text>
          {!view.stops.length && <Text>No agreed stops yet.</Text>}
          {view.stops.map((s, i) => (
            <Text key={i}>
              {i + 1}. {s.name} {s.eta} {s.notes}
            </Text>
          ))}
          {view.proposals.map((p) => (
            <View key={p.id}>
              <Text>Proposed agenda</Text>
              {p.stops.map((s, i) => (
                <Text key={i}>
                  {i + 1}. {s.name} {s.eta} {s.notes}
                </Text>
              ))}
              {view.canApprove &&
                terms &&
                (['approve', 'decline'] as const).map((action) => (
                  <SmallButton
                    key={action}
                    disabled={busy}
                    label={action === 'approve' ? 'Approve these stops' : 'Decline these stops'}
                    onPress={() => void run({ ...terms, action, changeId: p.id })}
                  />
                ))}
            </View>
          ))}
          {!draft && (
            <SmallButton
              label="Edit agenda"
              onPress={() => setDraft(view.stops.length ? view.stops : [{ name: '' }])}
            />
          )}
          {draft && terms && (
            <>
              {draft.map((s, i) => (
                <View key={i}>
                  <TextInput editable={!busy}
                    accessibilityLabel={'Stop ' + (i + 1)}
                    placeholder="Stop name"
                    value={s.name}
                    onChangeText={(v) => field(i, 'name', v)}
                  />
                  <TextInput editable={!busy}
                    accessibilityLabel={'Time for stop ' + (i + 1)}
                    placeholder="Local time (HH:MM), optional"
                    value={s.eta}
                    onChangeText={(v) => field(i, 'eta', v)}
                  />
                  <TextInput editable={!busy}
                    accessibilityLabel={'Notes for stop ' + (i + 1)}
                    placeholder="Optional instructions"
                    value={s.notes}
                    onChangeText={(v) => field(i, 'notes', v)}
                  />
                  <SmallButton disabled={busy} label="Remove stop" onPress={() => setDraft(draft.filter((_, n) => n !== i))} />
                  {i > 0 && (
                    <SmallButton
                      disabled={busy}
                      label="Move stop earlier"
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
                label="Add stop"
                disabled={busy || draft.length >= 24}
                onPress={() => setDraft([...draft, { name: '' }])}
              />
              <SmallButton
                label="Propose agenda"
                disabled={busy || !draft.length || draft.some((s) => !s.name?.trim())}
                onPress={() => void run({ ...terms, action: 'propose', stops: draft })}
              />
              <SmallButton disabled={busy} label="Discard edits" onPress={() => setDraft(undefined)} />
            </>
          )}
        </>
      )}
    </View>
  );
}
