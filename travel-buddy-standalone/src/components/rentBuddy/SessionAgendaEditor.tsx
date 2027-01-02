/**
 * The agenda of a session with a Buddy, on the page of the booking: the stops both agreed on, a proposal beside them, and
 * the editor that makes one. A proposal never looks like the agreed agenda: it stands on the pale orange, with a clock,
 * until the traveler approves it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, ArrowUp, Check, CheckCircle2, Clock, ListPlus, Pencil, Plus, RefreshCw, Trash2, type LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { FieldInput, field as formField } from '../ui/formKit.tsx';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { Heading } from '../rentabuddy/BookingKit.tsx';
import { sessionAgenda, type AgendaStop, type SessionAgenda } from '../../services/rentABuddy.ts';

import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { noReply } from '../../services/rentABuddyBookingErrors.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';

export function SessionAgendaEditor({ id }: { id: string }) {
  const epoch = useInputAccountEpoch();
  return <AgendaForBooking key={JSON.stringify([id, epoch])} id={id} />;
}

function AgendaForBooking({ id }: { id: string }) {
  const [view, setView] = useState<SessionAgenda>();
  const [draft, setDraft] = useState<AgendaStop[]>();
  const [notice, setNotice] = useState('');
  /** What is being asked for now, so that its own button shows that it is at work. All of them wait. */
  const [asked, setAsked] = useState<string | null>(null);
  const busy = asked !== null;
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
    setAsked('changeId' in command ? command.action + command.changeId : command.action);
    try {
      let reply = await sessionAgenda(id, command);
      if (seq !== sequence.current) return;
      if (command.action === 'read' && view && isTemporaryFailure(reply)) {
        setNotice('The agenda could not be refreshed. What you see may be out of date.');
        return;
      }
      const lost = command.action !== 'read' && noReply(reply);
      if (lost) { // read what the server holds; the change is never sent again by itself
        setNotice('Rumazi did not answer. Reading the agenda again…');
        reply = await sessionAgenda(id, { action: 'read' });
        if (seq !== sequence.current) return;
      }
      if (!reply.ok) throw new Error('unconfirmed agenda');
      setView(reply.data);
      if ((command.action !== 'read' && !lost) || reply.data.proposals.some(proposal =>
        JSON.stringify(proposal.stops) === JSON.stringify(draft))) setDraft(undefined);
      if (lost) setNotice('Rumazi did not answer, so your change may or may not have been made. This is the current agenda.');
      else setNotice(command.action === 'read' && draft ? 'Review the current agenda before sending any further edits.' : '');
    } catch {
      if (seq !== sequence.current) return;
      setView(undefined);
      setNotice('Refresh the agenda to review its current version.');
    } finally {
      if (seq === sequence.current) { setAsked(null); pending.current = false; }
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
    <View style={s.wrap}>
      <Heading>Session agenda</Heading>
      <SettingsButton
        icon={view ? RefreshCw : undefined} small={!!view} busy={asked === 'read'}
        disabled={busy}
        label={view ? 'Refresh session agenda' : 'View session agenda'}
        onPress={() => void run({ action: 'read' })}
      />
      {!!notice && (
        <View style={s.notice}>
          <AlertTriangle size={22} strokeWidth={2.3} color={brand.ink} />
          <Text accessibilityRole="alert" style={s.noticeText}>{notice}</Text>
        </View>
      )}
      {view && (
        <>
          <View style={s.agendas}>
            <View style={s.agenda}>
              <Lead icon={CheckCircle2} title="Agreed agenda" />
              {!view.stops.length && <Text style={s.quiet}>No agreed stops yet.</Text>}
              <Stops stops={view.stops} />
            </View>
            {view.proposals.map((p) => (
              <View key={p.id} style={[s.agenda, s.proposed]}>
                <Lead icon={Clock} title="Proposed agenda" />
                <Stops stops={p.stops} proposed />
                {view.canApprove && terms ? (
                  <View style={s.answer}>
                    {(['approve', 'decline'] as const).map((action) => (
                      <SettingsButton
                        key={action} tone={action === 'approve' ? 'ink' : 'paper'} icon={action === 'approve' ? Check : undefined}
                        busy={asked === action + p.id} disabled={busy}
                        label={action === 'approve' ? 'Approve these stops' : 'Decline these stops'}
                        onPress={() => void run({ ...terms, action, changeId: p.id })}
                      />
                    ))}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
          {!draft && (
            <SettingsButton
              icon={Pencil} label="Edit agenda"
              onPress={() => setDraft(view.stops.length ? view.stops : [{ name: '' }])}
            />
          )}
          {draft && terms && (
            <View style={s.editor}>
              <Lead icon={Pencil} title="Edit agenda" />
              {draft.map((stop, i) => (
                <View key={i} style={s.card}>
                  <View style={s.cardHead}>
                    <Marker number={i + 1} />
                    <Text style={s.cardTitle}>Stop {i + 1}</Text>
                  </View>
                  <View style={s.field}>
                    <Text style={formField.label}>Name</Text>
                    <FieldInput draft editable={!busy} style={s.input}
                      accessibilityLabel={'Stop ' + (i + 1)}
                      placeholder="Stop name"
                      value={stop.name}
                      onChangeText={(v) => field(i, 'name', v)}
                    />
                  </View>
                  <View style={s.field}>
                    <Text style={formField.label}>Local time (HH:MM), optional</Text>
                    <FieldInput draft editable={!busy} style={[s.input, s.timeInput, !stop.eta && s.timeEmpty]}
                      accessibilityLabel={'Time for stop ' + (i + 1)}
                      placeholder="HH:MM"
                      value={stop.eta}
                      onChangeText={(v) => field(i, 'eta', v)}
                    />
                  </View>
                  <View style={s.field}>
                    <Text style={formField.label}>Instructions</Text>
                    <FieldInput draft editable={!busy} style={s.input}
                      accessibilityLabel={'Notes for stop ' + (i + 1)}
                      placeholder="Optional instructions"
                      value={stop.notes}
                      onChangeText={(v) => field(i, 'notes', v)}
                    />
                  </View>
                  <View style={s.cardActions}>
                    {i > 0 && (
                      <SettingsButton
                        small tone="paper" icon={ArrowUp}
                        disabled={busy}
                        label="Move stop earlier"
                        onPress={() => {
                          const next = [...draft];
                          next.splice(i - 1, 0, ...next.splice(i, 1));
                          setDraft(next);
                        }}
                      />
                    )}
                    <SettingsButton small tone="paper" icon={Trash2} disabled={busy} label="Remove stop" onPress={() => setDraft(draft.filter((_, n) => n !== i))} />
                  </View>
                </View>
              ))}
              <SettingsButton
                icon={Plus} label="Add stop"
                disabled={busy || draft.length >= 24}
                onPress={() => setDraft([...draft, { name: '' }])}
              />
              <SettingsButton
                tone="ink" icon={ListPlus} label="Propose agenda" busy={asked === 'propose'}
                disabled={busy || !draft.length || draft.some((stop) => !stop.name?.trim())}
                onPress={() => void run({ ...terms, action: 'propose', stops: draft })}
              />
              <SettingsButton small disabled={busy} label="Discard edits" onPress={() => setDraft(undefined)} style={s.discard} />
            </View>
          )}
        </>
      )}
    </View>
  );
}

function Lead({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <View style={s.lead}>
      <Icon size={24} strokeWidth={2.3} color={brand.ink} />
      <Text accessibilityRole="header" style={s.leadText}>{title}</Text>
    </View>
  );
}

const Marker = ({ number, proposed }: { number: number; proposed?: boolean }) => (
  <View style={[s.marker, proposed && s.markerProposed]}><Text style={[s.markerText, proposed && s.markerTextProposed]} maxFontSizeMultiplier={1.2}>{number}</Text></View>
);

/** The stops one after the other: the hour large where there is one, then the place, then what to know there. */
function Stops({ stops, proposed }: { stops: AgendaStop[]; proposed?: boolean }) {
  return (
    <View>
      {stops.map((stop, i) => (
        <View key={i} style={s.stop} accessible>
          <View style={s.rail}>
            <Marker number={i + 1} proposed={proposed} />
            {i < stops.length - 1 ? <View style={[s.line, proposed && s.lineProposed]} /> : null}
          </View>
          <View style={[s.words, i < stops.length - 1 && s.wordsBefore]}>
            {stop.eta ? <Text style={s.time}>{stop.eta}</Text> : null}
            <Text style={s.name}>{stop.name}</Text>
            {stop.notes ? <Text style={s.notes}>{stop.notes}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { padding: 16, gap: 14 },
  quiet: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 16, borderRadius: 20, backgroundColor: brand.tint },
  noticeText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },

  /** Beside each other where there is room for both, below each other on a phone. */
  agendas: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 },
  agenda: { flexGrow: 1, flexShrink: 1, flexBasis: 260, gap: 18, padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },
  proposed: { backgroundColor: brand.tint },
  lead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  leadText: { ...voice.card, color: brand.ink, flex: 1 },
  answer: { gap: 8 },

  stop: { flexDirection: 'row', gap: 14 },
  rail: { alignItems: 'center' },
  marker: { width: avatar.s28, height: avatar.s28, borderRadius: avatar.s28 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  markerProposed: { backgroundColor: brand.orange },
  markerText: { fontSize: 14, lineHeight: 18, fontWeight: '800', color: brand.paper, fontVariant: ['tabular-nums'] },
  markerTextProposed: { color: brand.ink },
  line: { flex: 1, width: 2, minHeight: 10, marginVertical: 4, borderRadius: 1, backgroundColor: '#C6C7CF' },
  lineProposed: { backgroundColor: '#F0B7A6' },
  words: { flex: 1, paddingTop: 2 },
  wordsBefore: { paddingBottom: 20 },
  time: { fontSize: 24, lineHeight: 26, fontWeight: '900', letterSpacing: -0.8, color: brand.ink, fontVariant: ['tabular-nums'] },
  name: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  notes: { fontSize: 15.5, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary, marginTop: 2 },

  editor: { gap: 12, marginTop: 10 },
  card: { gap: 16, padding: 18, borderRadius: corner.tile, backgroundColor: brand.soft },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardTitle: { ...voice.card, color: brand.ink },
  field: { gap: 7 },
  input: { backgroundColor: brand.paper },
  timeInput: { fontSize: 22, fontWeight: '800', letterSpacing: -0.6, fontVariant: ['tabular-nums'] },
  timeEmpty: { fontWeight: '500' },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  discard: { alignSelf: 'center' },
});
