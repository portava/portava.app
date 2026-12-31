/**
 * TripSharedContentSection — the trip's shared contents on screen (TRIP-F24, WP-10).
 *
 * Five tabs over the 0079 sub-tables' routes: Notes, Documents, Checklists,
 * Reminders and (for the owner and co-hosts) Activity. Each tab reads on
 * first open and draws its own three states — loading, a failed read with a
 * retry (never an empty list), and a true empty state — and writes only
 * through its route. What the viewer sees of private notes and documents is
 * the server's §6.3 rule, not a filter here.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useLatestRead } from '../shared/latestRead.ts';
import { View, Text, ActivityIndicator, StyleSheet, Pressable, TextInput, Switch, Alert } from 'react-native'; import { WebSwitchStyle, webSwitch } from '../../../components/ui/webSwitch.tsx';
import { StickyNote, FileText, ListChecks, Bell, Activity, CloudOff, Plus, Square, SquareCheck, Trash2, Lock } from 'lucide-react-native';

import { avatar } from '../../../theme/tokens.ts';
import { brand, voice } from '../../../theme/brand.ts';
import { switchLook, tripCard } from '../shared/tripLook.tsx';
import { WhenInput } from '../shared/PlainInputs.tsx';
import { mayBeStored, writeFailureText, type ApiRead, type ApiWrite } from '../shared/tripApi.ts';
import * as api from './tripSharedContent.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

type Tab = 'notes' | 'documents' | 'checklists' | 'reminders' | 'activity';
const TAB_LABEL: Record<Tab, string> = { notes: 'Notes', documents: 'Documents', checklists: 'Checklists', reminders: 'Reminders', activity: 'Activity' };
const TAB_ICON: Record<Tab, typeof StickyNote> = { notes: StickyNote, documents: FileText, checklists: ListChecks, reminders: Bell, activity: Activity };

interface Props {
  tripId: string;
  /** Owner or co-host: the activity feed is theirs (canHostTrip). */
  isHost: boolean;
  /** Test seam: the whole client module. */
  client?: typeof api;
}

/** Read once, keep the three states apart, retry on demand; the latest read wins (§79). */
function useRead<T>(fn: () => Promise<ApiRead<T>>) {
  const [read, setRead] = useState<ApiRead<T> | undefined>(undefined);
  const begin = useLatestRead();
  const run = useCallback(async () => {
    const current = begin();
    setRead(undefined);
    try { const r = await fn(); if (current()) setRead(r); }
    catch (e: any) { if (current()) setRead({ state: 'unavailable', detail: String(e?.message ?? 'unexpected error') }); }
  }, [fn, begin]);
  useEffect(() => { void run(); }, [run]);
  return { read, run, setRead };
}

/** The last write that failed. After one that may be stored the list is read again, so the person checks what is true now. */
function useWriteError(run: () => Promise<void>) {
  const [err, setErr] = useState<ApiWrite<unknown> | null>(null);
  const failed = (w: ApiWrite<unknown>) => { setErr(w); if (mayBeStored(w)) void run(); };
  return { err, setErr, failed };
}

function Loading({ id }: { id: string }) {
  return <ActivityIndicator size="small" color={brand.ink} style={s.waiting} testID={id} />;
}
function Failed({ id, what, detail, onRetry }: { id: string; what: string; detail: string; onRetry: () => void }) {
  return (
    <View style={s.stateRow} testID={id}>
      <CloudOff size={22} strokeWidth={2.2} color={brand.ink} />
      <View style={{ flex: 1 }}>
        <Text style={s.detail}>Couldn&apos;t load {what}. This is not an empty list. {errorCopy(detail, '')}</Text>
        <Pressable onPress={onRetry} style={[s.smallBtn, s.retry]} accessibilityRole="button" testID={`${id}-retry`}><Text style={s.smallBtnText}>Try again</Text></Pressable>
      </View>
    </View>
  );
}
function Empty({ id, text }: { id: string; text: string }) {
  return <Text style={[s.detail, s.pad]} testID={id}>{text}</Text>;
}
function WriteError({ w }: { w: ApiWrite<unknown> | null }) {
  if (!w || w.state === 'done') return null;
  return <Text style={[s.detail, s.pad, { color: brand.strong }]} testID="shared-write-error">{writeFailureText(w)}</Text>;
}

// ── Notes ───────────────────────────────────────────────────────────────────

function NotesTab({ tripId, client }: { tripId: string; client: typeof api }) {
  const fn = useCallback(() => client.fetchNotes(tripId), [client, tripId]);
  const { read, run } = useRead(fn);
  const [text, setText] = useState('');
  const [priv, setPriv] = useState(false);
  const [busy, setBusy] = useState(false);
  const { err, setErr, failed } = useWriteError(run);

  async function add() {
    const content = text.trim();
    if (!content) return;
    setBusy(true); setErr(null);
    const w = await client.createNote(tripId, { title: null, content, isPrivate: priv });
    setBusy(false);
    if (w.state === 'done') { setText(''); void run(); } else failed(w);
  }

  return (
    <View>
      <View style={s.form}>
        <TextInput value={text} onChangeText={setText} accessibilityLabel="Note for the crew" placeholder="Write a note for the crew…" placeholderTextColor={brand.secondary} style={s.input} multiline testID="shared-note-input" />
        <View style={s.formRow}>
          <Lock size={18} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.private}>Only me and the owner</Text>
          <WebSwitchStyle /><Switch {...switchLook} {...webSwitch} accessibilityLabel="Only me and the owner, note" value={priv} onValueChange={setPriv} testID="shared-note-private" />
          <Pressable onPress={() => void add()} disabled={busy || !text.trim()} style={[s.smallBtn, s.primary, (busy || !text.trim()) && { opacity: 0.5 }]} testID="shared-note-add" accessibilityRole="button">
            <Text style={[s.smallBtnText, s.primaryText]}>{busy ? 'Saving…' : 'Add note'}</Text>
          </Pressable>
        </View>
        <WriteError w={err} />
      </View>
      {read === undefined ? <Loading id="shared-notes-loading" />
        : read.state === 'off' ? null
        : read.state === 'unavailable' ? <Failed id="shared-notes-unavailable" what="notes" detail={read.detail} onRetry={() => void run()} />
        : read.data.length === 0 ? <Empty id="shared-notes-empty" text="No notes yet." />
        : read.data.map((n) => (
          <View key={n.id} style={s.item} testID={`shared-note-${n.id}`}>
            {n.title ? <Text style={s.title}>{n.title}</Text> : null}
            <Text style={s.body}>{n.content}</Text>
            <Text style={s.detail}>{n.is_private ? 'Private, ' : ''}{dayTime(n.created_at)}</Text>
          </View>
        ))}
    </View>
  );
}

// ── Documents ───────────────────────────────────────────────────────────────

function DocumentsTab({ tripId, client }: { tripId: string; client: typeof api }) {
  const fn = useCallback(() => client.fetchDocuments(tripId), [client, tripId]);
  const { read, run } = useRead(fn);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [type, setType] = useState<api.DocumentType>('itinerary');
  const [priv, setPriv] = useState(true);
  const [busy, setBusy] = useState(false);
  const { err, setErr, failed } = useWriteError(run);
  const [open, setOpen] = useState<Record<string, ApiRead<api.TripDocument> | 'loading'>>({});

  async function add() {
    if (!title.trim()) return;
    setBusy(true); setErr(null);
    const w = await client.createDocument(tripId, { title: title.trim(), content: content.trim() || null, documentType: type, isPrivate: priv });
    setBusy(false);
    if (w.state === 'done') { setTitle(''); setContent(''); void run(); } else failed(w);
  }
  async function toggle(id: string) {
    if (open[id]) { setOpen((o) => { const n = { ...o }; delete n[id]; return n; }); return; }
    setOpen((o) => ({ ...o, [id]: 'loading' }));
    const r = await client.fetchDocument(tripId, id);
    setOpen((o) => ({ ...o, [id]: r }));
  }

  return (
    <View>
      <View style={s.form}>
        <TextInput value={title} onChangeText={setTitle} accessibilityLabel="Title" placeholder="Title (e.g. Flight TP 123)" placeholderTextColor={brand.secondary} style={s.input} testID="shared-doc-title" />
        <TextInput value={content} onChangeText={setContent} accessibilityLabel="Booking reference, seat, times" placeholder="Booking reference, seat, times…" placeholderTextColor={brand.secondary} style={s.input} multiline testID="shared-doc-content" />
        <View style={s.chips}>
          {api.DOCUMENT_TYPES.map((d) => (
            <Pressable key={d} onPress={() => setType(d)} style={[s.chip, type === d && s.chipOn]} testID={`shared-doc-type-${d}`} accessibilityRole="button" accessibilityState={{ selected: type === d }}>
              <Text style={[s.chipText, type === d && s.primaryText]}>{api.DOCUMENT_TYPE_LABEL[d]}</Text>
            </Pressable>
          ))}
        </View>
        <View style={s.formRow}>
          <Lock size={18} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.private}>Only me and the owner</Text>
          <WebSwitchStyle /><Switch {...switchLook} {...webSwitch} accessibilityLabel="Only me and the owner, document" value={priv} onValueChange={setPriv} testID="shared-doc-private" />
          <Pressable onPress={() => void add()} disabled={busy || !title.trim()} style={[s.smallBtn, s.primary, (busy || !title.trim()) && { opacity: 0.5 }]} testID="shared-doc-add" accessibilityRole="button">
            <Text style={[s.smallBtnText, s.primaryText]}>{busy ? 'Saving…' : 'Add document'}</Text>
          </Pressable>
        </View>
        <Text style={s.detail}>Documents are text: keep the reference here, not the file.</Text>
        <WriteError w={err} />
      </View>
      {read === undefined ? <Loading id="shared-docs-loading" />
        : read.state === 'off' ? null
        : read.state === 'unavailable' ? <Failed id="shared-docs-unavailable" what="documents" detail={read.detail} onRetry={() => void run()} />
        : read.data.length === 0 ? <Empty id="shared-docs-empty" text="No documents yet." />
        : read.data.map((d) => {
          const o = open[d.id];
          return (
            <Pressable key={d.id} style={s.item} onPress={() => void toggle(d.id)} testID={`shared-doc-${d.id}`} accessibilityRole="button">
              <Text style={s.title}>{d.title}</Text>
              <Text style={s.detail}>{api.DOCUMENT_TYPE_LABEL[d.document_type as api.DocumentType] ?? d.document_type}{d.is_private ? ', private' : ''}</Text>
              {o === 'loading' ? <Text style={s.detail}>Opening…</Text>
                : o?.state === 'ok' ? <Text style={s.body} testID={`shared-doc-body-${d.id}`}>{o.data.content || 'No text in this document.'}</Text>
                : o?.state === 'unavailable' ? <Text style={[s.detail, { color: brand.strong }]}>{errorCopy(o.detail, "Couldn't open it.")}</Text>
                : null}
            </Pressable>
          );
        })}
    </View>
  );
}

// ── Checklists ──────────────────────────────────────────────────────────────

function ChecklistsTab({ tripId, client }: { tripId: string; client: typeof api }) {
  const fn = useCallback(() => client.fetchChecklists(tripId), [client, tripId]);
  const { read, run, setRead } = useRead(fn);
  const [newList, setNewList] = useState('');
  const [newItem, setNewItem] = useState<Record<string, string>>({});
  const { err, setErr, failed } = useWriteError(run);

  async function addList() {
    if (!newList.trim()) return;
    setErr(null);
    const w = await client.createChecklist(tripId, newList.trim());
    if (w.state === 'done') { setNewList(''); void run(); } else failed(w);
  }
  async function addItem(c: api.Checklist) {
    const label = (newItem[c.id] ?? '').trim();
    if (!label) return;
    setErr(null);
    const w = await client.addChecklistItem(tripId, c.id, label, c.items.length);
    if (w.state === 'done') { setNewItem((m) => ({ ...m, [c.id]: '' })); void run(); } else failed(w);
  }
  async function tick(c: api.Checklist, i: api.ChecklistItem) {
    setErr(null);
    const w = await client.setChecklistItemDone(tripId, c.id, i.id, !i.is_done);
    // Only the server's answer ticks the box.
    if (w.state === 'done' && read?.state === 'ok') {
      setRead({ state: 'ok', data: read.data.map((l) => l.id !== c.id ? l : { ...l, items: l.items.map((x) => x.id === i.id ? { ...x, is_done: !i.is_done } : x) }) });
    } else if (w.state !== 'done') failed(w);
  }

  return (
    <View>
      <View style={[s.form, s.formRow]}>
        <TextInput value={newList} onChangeText={setNewList} accessibilityLabel="Name of the new checklist" placeholder="New checklist (e.g. Packing)" placeholderTextColor={brand.secondary} style={[s.input, { flex: 1 }]} testID="shared-checklist-title" />
        <Pressable accessibilityLabel="Add checklist" onPress={() => void addList()} style={[s.round, s.primary]} testID="shared-checklist-add" accessibilityRole="button"><Plus size={22} strokeWidth={2.4} color={brand.paper} /></Pressable>
      </View>
      <WriteError w={err} />
      {read === undefined ? <Loading id="shared-checklists-loading" />
        : read.state === 'off' ? null
        : read.state === 'unavailable' ? <Failed id="shared-checklists-unavailable" what="checklists" detail={read.detail} onRetry={() => void run()} />
        : read.data.length === 0 ? <Empty id="shared-checklists-empty" text="No checklists yet." />
        : read.data.map((c) => (
          <View key={c.id} style={s.item} testID={`shared-checklist-${c.id}`}>
            <Text style={s.title}>{c.title}</Text>
            <Text style={s.detail}>{api.checklistProgress(c)}</Text>
            {c.items.map((i) => (
              <Pressable key={i.id} onPress={() => void tick(c, i)} style={s.check} testID={`shared-checklist-item-${i.id}`} accessibilityRole="checkbox" accessibilityState={{ checked: i.is_done }}>
                {i.is_done ? <SquareCheck size={24} strokeWidth={2.2} color={brand.ink} /> : <Square size={24} strokeWidth={2.2} color={brand.ink} />}
                <Text style={[s.body, { flex: 1 }, i.is_done && { textDecorationLine: 'line-through', color: brand.secondary }]}>{i.label}</Text>
              </Pressable>
            ))}
            <View style={s.formRow}>
              <TextInput value={newItem[c.id] ?? ''} onChangeText={(v) => setNewItem((m) => ({ ...m, [c.id]: v }))} accessibilityLabel={`New item for ${c.title}`} placeholder="Add an item" placeholderTextColor={brand.secondary} style={[s.input, { flex: 1 }]} testID={`shared-checklist-item-input-${c.id}`} />
              <Pressable accessibilityLabel={`Add item to ${c.title}`} onPress={() => void addItem(c)} style={s.round} testID={`shared-checklist-item-add-${c.id}`} accessibilityRole="button"><Plus size={22} strokeWidth={2.4} color={brand.ink} /></Pressable>
            </View>
          </View>
        ))}
    </View>
  );
}

// ── Reminders ───────────────────────────────────────────────────────────────

function RemindersTab({ tripId, client }: { tripId: string; client: typeof api }) {
  'use no memo'; const fn = useCallback(() => client.fetchTripReminders(tripId), [client, tripId]);
  const { read, run } = useRead(fn);
  const [here, setHere] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState('');
  const { err, setErr, failed } = useWriteError(run);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [addUnsure, setAddUnsure] = useState(false);
  const [silent, setSilent] = useState(false);

  useEffect(() => { client.reminderAlertsHere().then(setHere).catch(() => setHere(new Set())); }, [client, read]);

  async function add() {
    setErr(null); setFormErr(null); setAddUnsure(false); setSilent(false);
    if (!title.trim() || !when) { setFormErr('Give it a title, a day and a time.'); return; }
    if (Date.parse(when) <= Date.now()) { setFormErr('Pick a time in the future.'); return; }
    const w = await client.createTripReminder(tripId, title.trim(), when);
    if (w.state === 'done') { setTitle(''); setWhen(''); void run(); setSilent(!await client.reminderAlertsHere().then((ids) => ids.has(w.data?.id ?? '')).catch(() => false)); } else { failed(w); setAddUnsure(mayBeStored(w)); }
  }
  function remove(r: api.TripReminder) {
    Alert.alert('Delete this reminder?', r.title, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { const w = await client.deleteTripReminder(tripId, r.id); if (w.state === 'done') void run(); else failed(w); } },
    ]);
  }

  return (
    <View>
      <View style={s.form}>
        <TextInput value={title} onChangeText={setTitle} accessibilityLabel="Remind me to" placeholder="Remind me to… (e.g. Check in online)" placeholderTextColor={brand.secondary} style={s.input} testID="shared-reminder-title" />
        <View style={s.when}><WhenInput label="When" value={when} set={setWhen} testID="shared-reminder-when" /></View>
        <View style={s.formRow}>
          <Pressable onPress={() => void add()} style={[s.smallBtn, s.primary]} testID="shared-reminder-add" accessibilityRole="button"><Text style={[s.smallBtnText, s.primaryText]}>Add</Text></Pressable>
        </View>
        {formErr ? <Text style={[s.detail, { color: brand.strong }]}>{formErr}</Text> : null}
        <Text style={s.detail}>Your trip reminders follow your account; each rings on the device you set it on.</Text>
        <WriteError w={err} />
        {/* The alert is set only on the server's answer, so this one has none anywhere. */}
        {addUnsure ? <Text style={[s.detail, s.pad]} testID="shared-reminder-unsure">If the new reminder is in the list, it does not ring on this device. To hear it here, delete it and add it again.</Text> : null}
        {silent ? <Text accessibilityRole="alert" style={[s.detail, s.pad]} testID="shared-reminder-silent">Saved, but it does not ring on this device. Allow notifications for this app in the phone's settings, then delete it and add it again.</Text> : null}
      </View>
      {read === undefined ? <Loading id="shared-reminders-loading" />
        : read.state === 'off' ? null
        : read.state === 'unavailable' ? <Failed id="shared-reminders-unavailable" what="your reminders" detail={read.detail} onRetry={() => void run()} />
        : read.data.length === 0 ? <Empty id="shared-reminders-empty" text="No trip reminders yet." />
        : read.data.map((r) => (
          <View key={r.id} style={[s.item, s.formRow]} testID={`shared-reminder-${r.id}`}>
            <View style={{ flex: 1 }}>
              <Text style={s.title}>{r.title}</Text>
              <Text style={s.detail}>{dayTime(r.remind_at)}{Date.parse(r.remind_at) <= Date.now() ? '' : here.has(r.id) ? '. Rings on this device' : '. Does not ring on this device'}</Text>
            </View>
            <Pressable onPress={() => remove(r)} hitSlop={15} testID={`shared-reminder-delete-${r.id}`} accessibilityRole="button" accessibilityLabel={`Delete reminder ${r.title}`}>
              <Trash2 size={20} strokeWidth={2.2} color={brand.ink} />
            </Pressable>
          </View>
        ))}
    </View>
  );
}

// ── Activity ────────────────────────────────────────────────────────────────

function ActivityTab({ tripId, client }: { tripId: string; client: typeof api }) {
  const fn = useCallback(() => client.fetchActivity(tripId), [client, tripId]);
  const { read, run } = useRead(fn);
  if (read === undefined) return <Loading id="shared-activity-loading" />;
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    if (read.status === 403) return <Empty id="shared-activity-hosts-only" text="Only the owner and co-hosts can see the activity feed." />;
    return <Failed id="shared-activity-unavailable" what="the activity feed" detail={read.detail} onRetry={() => void run()} />;
  }
  if (read.data.length === 0) return <Empty id="shared-activity-empty" text="Nothing has happened on this trip yet." />;
  return (
    <View>
      {read.data.map((a) => (
        <View key={a.id} style={s.item} testID={`shared-activity-${a.id}`}>
          <Text style={s.body}>{api.activityText(a)}</Text>
          <Text style={s.detail}>{dayTime(a.created_at)}</Text>
        </View>
      ))}
    </View>
  );
}

// ── Section ─────────────────────────────────────────────────────────────────

export function TripSharedContentSection({ tripId, isHost, client = api }: Props) {
  const tabs: Tab[] = isHost ? ['notes', 'documents', 'checklists', 'reminders', 'activity'] : ['notes', 'documents', 'checklists', 'reminders'];
  const [tab, setTab] = useState<Tab>('notes');
  return (
    <View style={s.wrap} testID="trip-shared-content">
      <Text accessibilityRole="header" style={s.heading}>Trip notes, documents & lists</Text>
      <View style={s.tabs}>
        {tabs.map((k) => {
          const Icon = TAB_ICON[k];
          return (
            <Pressable key={k} onPress={() => setTab(k)} style={[s.tab, tab === k && s.tabOn]} testID={`shared-tab-${k}`} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
              <Icon size={17} strokeWidth={2.3} color={tab === k ? brand.paper : brand.ink} />
              <Text style={[s.tabText, tab === k && s.primaryText]}>{TAB_LABEL[k]}</Text>
            </Pressable>
          );
        })}
      </View>
      {tab === 'notes' ? <NotesTab tripId={tripId} client={client} />
        : tab === 'documents' ? <DocumentsTab tripId={tripId} client={client} />
        : tab === 'checklists' ? <ChecklistsTab tripId={tripId} client={client} />
        : tab === 'reminders' ? <RemindersTab tripId={tripId} client={client} />
        : <ActivityTab tripId={tripId} client={client} />}
    </View>
  );
}

const field = { fontSize: 16, letterSpacing: -0.2, color: brand.ink, backgroundColor: brand.paper, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 13, minHeight: 50 } as const;

const s = StyleSheet.create({
  wrap: { ...tripCard.wrap, paddingTop: 20, paddingBottom: 12 },
  heading: { ...voice.section, color: brand.ink, paddingHorizontal: 20 },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 18 },
  tab: { ...tripCard.button, gap: 7, paddingHorizontal: 14 },
  tabOn: tripCard.buttonInk,
  tabText: tripCard.buttonText,
  form: { paddingHorizontal: 20, paddingBottom: 16, gap: 10 },
  /** The fields of a date have the colour of this card, so they stand on white. */
  when: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12, borderRadius: 18, backgroundColor: brand.paper },
  formRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 10 },
  private: { ...tripCard.detail, marginTop: 0, flexGrow: 1, flexShrink: 1, flexBasis: 110 },
  input: field,
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { ...tripCard.button, paddingHorizontal: 14 },
  chipOn: tripCard.buttonInk,
  chipText: tripCard.buttonText,
  item: { marginHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, borderTopColor: brand.line },
  check: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 6 },
  stateRow: tripCard.row,
  waiting: { alignSelf: 'flex-start', margin: 20 },
  pad: { paddingHorizontal: 20, paddingVertical: 12 },
  title: tripCard.title,
  body: tripCard.body,
  detail: tripCard.detail,
  smallBtn: { ...tripCard.button, alignSelf: 'center' },
  retry: { alignSelf: 'flex-start', marginTop: 10 },
  round: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  smallBtnText: tripCard.buttonText,
  primary: tripCard.buttonInk,
  primaryText: tripCard.buttonInkText,
});
