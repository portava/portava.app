/**
 * Rent a Buddy — Admin Safety Flags Queue
 *
 * List of policy violation flags, by status. Open and escalated ones wait for an
 * administrator: Confirm (Trust Score penalty), Dismiss, Escalate.
 *
 * A flag of category `off_app_solicitation` is about a Buddy who keeps asking in
 * booking chats to pay or talk outside the app. The server suspends nobody for it
 * (owner, 2026-12-19): the administrators are told once, and one of them decides
 * here, with the messages in front of them, whether to suspend the Buddy.
 *
 * A list that could not be read says so, and never "No open flags."
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx'; import { closeThenNavigate } from '../../../src/lib/deferredNavigate.ts';
import { ArrowUpRight, BookOpen, Eye, Flag, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminConfirmBar, AdminEmpty, AdminFacts, AdminField, AdminFilters, AdminLoading, AdminNotice, AdminRecord, AdminSheet, StatusWord, adminLook, inWords,
} from '../../../src/components/admin/AdminKit';
import { RabAdminClosed, RabAdminScaffold } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import {
  listAdminFlags, confirmFlag, dismissFlag, escalateFlag, suspendBuddy,
  type AdminPolicyFlag, type OffAppDetails,
} from '../../../src/services/rentABuddyAdmin';

const STATUS_FILTERS = ['open', 'escalated', 'resolved', 'dismissed'] as const;
type StatusFilter = typeof STATUS_FILTERS[number];

type ActionType = 'confirm' | 'dismiss' | 'escalate' | 'suspend';
const ACTION_COPY: Record<ActionType, { title: string; button: string; warning?: string }> = {
  confirm: {
    title: 'Confirm flag (applies restriction)', button: 'Confirm flag',
    warning: 'Confirming a flag will apply a Trust Score penalty to the flagged user. Critical severity also sets a risk hold.',
  },
  escalate: {
    title: 'Escalate to support', button: 'Escalate',
    warning: 'This marks the flag as escalated and saves your notes. It does not send a message to anybody, so tell the colleague who should look at it.',
  },
  dismiss: { title: 'Dismiss flag', button: 'Dismiss' },
  suspend: {
    title: 'Suspend Buddy', button: 'Suspend Buddy',
    warning: 'The Buddy profile is suspended at once, until an administrator reactivates it in Buddy profiles. The flag stays open: confirm or dismiss it afterwards.',
  },
};

/** The Buddy and the messages of an off-app case, or that they could not be read. */
function OffAppCase({ details }: { details: OffAppDetails }) {
  const { buddy, count, messages } = details;
  return (
    <View style={look.case}>
      <Text style={adminLook.bodyStrong}>
        {buddy ? `Buddy: ${buddy.name ?? '(no name)'}${buddy.city ? `, ${buddy.city}` : ''} · ${buddy.status}` : 'The Buddy profile could not be read, or it is gone.'}
      </Text>
      {count === null || messages === null ? (
        <Text style={adminLook.meta}>The messages could not be read. Pull down to try again.</Text>
      ) : (<>
        <Text style={adminLook.meta}>
          {count === 1 ? '1 message' : `${count} messages`} with such words{messages.length < count ? `, the newest ${messages.length} are shown` : ''}
        </Text>
        {messages.map((m, n) => (
          <Text key={`${m.at}-${n}`} style={adminLook.body}>
            “{m.excerpt ?? '(no text kept)'}” · {dayTime(m.at)} · booking {m.bookingId.slice(0, 8)}…
          </Text>
        ))}
      </>)}
    </View>
  );
}

function FlagRow({
  item,
  onConfirm,
  onDismiss,
  onEscalate,
  onSuspend,
  onView,
}: {
  item: AdminPolicyFlag;
  onConfirm: (id: string) => void;
  onDismiss: (id: string) => void;
  onEscalate: (id: string) => void;
  onSuspend: (id: string, buddyId: string) => void;
  onView: (item: AdminPolicyFlag) => void;
}) {
  const waiting = item.status === 'open' || item.status === 'reviewing' || item.status === 'escalated';
  const buddy = item.offApp?.buddy, about = `${inWords(item.category)}, ${buddy?.name ?? dayOnly(item.createdAt)}`;
  return (
    <AdminRecord
      title={inWords(item.category)} meta={dayOnly(item.createdAt)}
      status={<View style={look.states}>
        <StatusWord state={item.severity} icon={Flag} label={`${inWords(item.severity)} severity`} />
        {item.status !== 'open' && <StatusWord state={item.status} />}
      </View>}
      side={<AdminFacts facts={[
        ['Source', inWords(item.sourceType)],
        item.bookingId && ['Booking', `${item.bookingId.slice(0, 8)}…`],
        item.flaggedUserId && ['Flagged user', `${item.flaggedUserId.slice(0, 12)}…`],
      ]} />}
      actions={waiting && (
        <AdminActions>
          {buddy && buddy.status !== 'suspended' ? (
            <AdminButton tone="danger" icon={ShieldOff} label="Suspend Buddy" accessibilityLabel={`Suspend Buddy ${buddy.name ?? '(no name)'}`} onPress={() => onSuspend(item.id, buddy.id)} />
          ) : null}
          <AdminButton tone="primary" icon={ShieldAlert} label="Confirm" accessibilityLabel={`Confirm. ${about}`} onPress={() => onConfirm(item.id)} />
          <AdminButton icon={ShieldCheck} label="Dismiss" accessibilityLabel={`Dismiss. ${about}`} onPress={() => onDismiss(item.id)} />
          {item.status !== 'escalated' ? (
            <AdminButton icon={ArrowUpRight} label="Escalate" accessibilityLabel={`Escalate. ${about}`} onPress={() => onEscalate(item.id)} />
          ) : null}
          <AdminButton icon={Eye} label="Detail" onPress={() => onView(item)} />
        </AdminActions>
      )}
    >
      {item.offApp ? <OffAppCase details={item.offApp} /> : null}
      {item.matchedTextExcerpt && !item.offApp && (
        <Text style={look.excerpt} numberOfLines={2}>"{item.matchedTextExcerpt}"</Text>
      )}
    </AdminRecord>
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { changeNotice, ENTRY_KEPT, noReply } from '../../../src/services/rentABuddyBookingErrors'; import { dayOnly, dayTime } from '../../../src/lib/dateTime/dayTime.ts';

export default function AdminFlagsScreen() {
  useRequireAdmin();
  const { enabled: featureEnabled, loading: flagLoading } = useRentABuddyFlag();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [items, setItems] = useState<AdminPolicyFlag[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AdminPolicyFlag | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [actionTarget, setActionTarget] = useState<{ id: string; type: ActionType; buddyId?: string; about: string } | null>(null);
  const [notes, setNotes] = useState('');
  const unanswered = useRef(new Map<string, string>()); // of every action that got no answer: the notes that were sent, for the next try of that action
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (p = 1, append = false) => {
    try {
      const data = await listAdminFlags(statusFilter, p);
      setItems(prev => append ? [...prev, ...data.flags] : data.flags);
      setTotal(data.total);
      setPage(p);
      setFailed(false);
    } catch (e: any) {
      if (e?.message === 'forbidden') setForbidden(true);
      else setFailed(true);
    }
  }, [statusFilter]);

  useEffect(() => {
    setLoading(true); setItems([]); setTotal(0); // the rows of the tab just left are not the rows of this one
    load(1).finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(1);
    setRefreshing(false);
  }, [load]);

  function initAction(id: string, type: ActionType, buddyId?: string) {
    setNotes(unanswered.current.get(type + id) ?? '');
    unanswered.current.delete(type + id);
    const flag = items.find((item) => item.id === id), buddy = flag?.offApp?.buddy;
    const whom = buddy ? buddy.name ?? '(no name)' : flag?.flaggedUserId ? `user ${flag.flaggedUserId.slice(0, 12)}…` : '';
    setActionTarget({ id, type, buddyId, about: [flag && inWords(flag.category), whom].filter(Boolean).join(' · ') });
  }

  async function executeAction() {
    if (!actionTarget) return;
    setSaving(true);
    const res = actionTarget.type === 'confirm'
      ? await confirmFlag(actionTarget.id, notes || undefined)
      : actionTarget.type === 'escalate'
        ? await escalateFlag(actionTarget.id, notes || undefined)
        : actionTarget.type === 'suspend'
          ? await suspendBuddy(actionTarget.buddyId!, notes || undefined)
          : await dismissFlag(actionTarget.id, notes || undefined);
    setSaving(false);
    if (!res.ok) {
      Alert.alert(...changeNotice(res, 'There was a problem', 'Failed', ENTRY_KEPT));
      if (!noReply(res)) { unanswered.current.delete(actionTarget.type + actionTarget.id); if (!res.conflict) return; }
      else unanswered.current.set(actionTarget.type + actionTarget.id, notes);
    } else for (const type of actionTarget.type === 'suspend' ? ['suspend'] : ['confirm', 'escalate', 'dismiss']) unanswered.current.delete(type + actionTarget.id); // these three write the same notes
    setActionTarget((open) => (open === actionTarget ? null : open)); // meanwhile another form may have been opened
    load(1);
  }

  if (!flagLoading && (forbidden || !featureEnabled)) return <RabAdminClosed forbidden={forbidden} />;

  const action = actionTarget && ACTION_COPY[actionTarget.type], shut = () => setActionTarget(null);
  /** These two take something away from a person. */
  const harsh = actionTarget?.type === 'confirm' || actionTarget?.type === 'suspend';
  return (
    <RabAdminScaffold
      title="Policy flags" subtitle={loading || (failed && !total) ? undefined : `${total} in this list`} back={() => returnToPreviousScreen('/(rent-a-buddy)/admin')}
      top={<AdminFilters choices={STATUS_FILTERS.map((key) => ({ key, label: inWords(key) }))} value={statusFilter} onChange={setStatusFilter} />}
    >
      {loading ? <AdminLoading label="Loading the flags" /> : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          renderItem={({ item }) => (
            <FlagRow item={item}
              onConfirm={(id) => initAction(id, 'confirm')}
              onDismiss={(id) => initAction(id, 'dismiss')}
              onEscalate={(id) => initAction(id, 'escalate')}
              onSuspend={(id, buddyId) => initAction(id, 'suspend', buddyId)}
              onView={setSelected}
            />
          )}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={() => { if (items.length < total) load(page + 1, true); }}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListHeaderComponent={failed ? (
            <AdminNotice tone="warn" polite action={<AdminButton tone="primary" label="Try again" onPress={() => { void onRefresh(); }} />}>
              {items.length > 0 ? 'This list could not be read again. What you see may be old.' : 'The flags could not be read. There may be some that wait for you.'}
            </AdminNotice>
          ) : null}
          ListEmptyComponent={failed ? null : <AdminEmpty inList icon={ShieldCheck} message={`No ${statusFilter} flags.`} />}
        />
      )}

      {/* The decision, with its notes */}
      <AdminSheet visible={!!actionTarget} dirty={saving ? false : undefined} title={action?.title ?? ''} subtitle={actionTarget?.about} closeLabel="Close the form" onClose={shut}
        foot={harsh ? (
          <AdminConfirmBar actions={<>
            <AdminButton dismiss tone="clear" label="Cancel" onPress={shut} style={look.wide} />
            <AdminButton tone="paper" label={action?.button ?? ''} busy={saving} disabled={saving} onPress={executeAction} style={look.wide} />
          </>}>{action?.warning}</AdminConfirmBar>
        ) : (
          <AdminActions>
            <AdminButton dismiss large label="Cancel" onPress={shut} style={look.wide} />
            <AdminButton large tone="main" label={action?.button ?? ''} busy={saving} disabled={saving} onPress={executeAction} style={look.wide} />
          </AdminActions>
        )}
      >
        {!harsh && action?.warning ? <AdminNotice>{action.warning}</AdminNotice> : null}
        <AdminField draft saved="" label="Admin notes" accessibilityLabel="Admin notes (optional)" placeholder="Admin notes (optional)"
          value={notes}
          onChangeText={setNotes}
          multiline
          numberOfLines={3}
        />
      </AdminSheet>

      {/* Detail sheet */}
      <AdminSheet visible={!!selected} title="Flag detail" subtitle={selected ? inWords(selected.category) : undefined} closeLabel="Close the flag" onClose={() => setSelected(null)}
        foot={selected && <>
          {selected.bookingId && (
            <AdminButton large tone="primary" icon={BookOpen} label="View booking and chat context"
              onPress={() => {
                closeThenNavigate(() => setSelected(null),
                  { pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: selected.bookingId } });
              }} />
          )}
          <AdminButton large label="Close" onPress={() => setSelected(null)} />
        </>}
      >
        {selected && (
          <>
            {selected.offApp ? (<>
              <Text style={adminLook.label}>Buddy and messages</Text>
              <OffAppCase details={selected.offApp} />
            </>) : null}
            {selected.matchedTextExcerpt && <Text style={look.excerpt}>"{selected.matchedTextExcerpt}"</Text>}
            <AdminFacts selectable facts={[
              ['Severity', <StatusWord key="severity" state={selected.severity} icon={Flag} />],
              ['Status', <StatusWord key="status" state={selected.status} />],
              ['Category', inWords(selected.category)],
              ['Source type', inWords(selected.sourceType)],
              selected.adminNotes && ['Admin notes', selected.adminNotes],
              ['Created', dayTime(selected.createdAt)],
              ['Flag ID', selected.id],
              selected.bookingId && ['Booking ID', selected.bookingId],
              selected.flaggedUserId && ['Flagged user', selected.flaggedUserId],
              selected.reporterUserId && ['Reporter', selected.reporterUserId],
            ]} />
          </>
        )}
      </AdminSheet>
    </RabAdminScaffold>
  );
}

const look = StyleSheet.create({
  case: { gap: 6 },
  states: { gap: 2, flexShrink: 1 },
  excerpt: { fontSize: 18, lineHeight: 25, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  wide: { flexGrow: 1 },
});
