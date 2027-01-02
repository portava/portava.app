/**
 * Rent a Buddy — Admin support reports (testing mode, lane tm-rab, PLAT-F56).
 *
 * Travellers and buddies file support reports on a booking
 * (POST …/support/report); the admin side (list + update status/notes) had
 * client functions and no screen. This is that queue: list by status, move a
 * report through open → in review → resolved / closed, and keep admin notes.
 *
 * A failed read is an error with retry, never an empty queue; an update the
 * server did not confirm is reported and the list is not changed locally.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { SquarePen } from 'lucide-react-native';
import { DraftChoices } from '../../../src/components/ui/Modal.tsx';
import { AdminActions, AdminButton, AdminField, AdminFilters, AdminRecord, AdminSheet, StatusWord, adminLook, inWords } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { getAdminSupportReports, updateSupportReport, type AdminSupportReport } from '../../../src/services/rentABuddyAdmin';
import { changeNotice, ENTRY_KEPT, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { RabAdminScaffold, RabAdminStale, adminListState } from '../../../src/components/rentabuddy/RabAdminScaffold'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

/** The statuses PATCH /admin/support/reports/:id accepts (its VALID_STATUSES). */
const STATUSES = ['open', 'in_review', 'resolved', 'closed'] as const;
type SupportStatus = typeof STATUSES[number];
const LABEL: Record<SupportStatus, string> = { open: 'Open', in_review: 'In review', resolved: 'Resolved', closed: 'Closed' };
const TABS = STATUSES.map((k) => ({ key: k, label: LABEL[k] }));

/** `unanswered`: what was saved for every report whose update got no answer. Only the sheet of that report opens with it. */
function UpdateSheet({ report, unanswered, onClose, onSave }: {
  report: AdminSupportReport | null;
  unanswered: React.RefObject<Map<string, { status: SupportStatus; notes: string }>>;
  onClose: () => void;
  onSave: (status: SupportStatus, notes: string) => void;
}) {
  const [status, setStatus] = useState<SupportStatus>('in_review');
  const [notes, setNotes] = useState(''), [kept, setKept] = useState(false);
  const stored = report && (STATUSES as readonly string[]).includes(report.status) ? report.status as SupportStatus : 'in_review';
  useEffect(() => {
    if (report) {
      const again = unanswered.current.get(report.id);
      unanswered.current.delete(report.id);
      setStatus(again?.status ?? stored); setKept(again !== undefined);
      setNotes(again?.notes ?? report.admin_notes ?? '');
    }
  }, [report, stored, unanswered]);
  return (
    <AdminSheet visible={report !== null} title="Update report" subtitle={report ? `${inWords(report.category)} · booking ${report.booking_id.slice(0, 8)}` : undefined} closeLabel="Close the form" onClose={onClose}
      foot={<AdminActions>
        <AdminButton dismiss large label="Cancel" onPress={onClose} style={{ flexGrow: 1 }} />
        <AdminButton large tone="main" label="Save" onPress={() => onSave(status, notes)} testID="support-save" style={{ flexGrow: 1 }} />
      </AdminActions>}
    >
      <DraftChoices now={[kept && status !== stored]} saved={[false]} />{/* a status that got no answer; one that was only pressed is not asked about */}
      <AdminFilters wrap label="Status" choices={STATUSES.map((key) => ({ key, label: LABEL[key], testID: `support-status-${key}` }))} value={status} onChange={setStatus} />
      <AdminField draft saved={report?.admin_notes ?? ''} label="Admin notes" hint="Only admins see these."
        value={notes}
        onChangeText={setNotes}
        placeholder="Admin notes (only admins see these)" accessibilityLabel="Admin notes (only admins see these)"
        multiline
        testID="support-notes"
      />
    </AdminSheet>
  );
}

export default function AdminSupportReports() {
  useRequireAdmin();
  const [tab, setTab] = useState<SupportStatus>('open');
  const [rows, setRows] = useState<AdminSupportReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [editing, setEditing] = useState<AdminSupportReport | null>(null);
  const lock = useRef(false), unanswered = useRef(new Map<string, { status: SupportStatus; notes: string }>());

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const res = await getAdminSupportReports(tab);
    if (!silent) setLoading(false);
    const kept = silent && !res.ok && res.temporary === true; // the rows on screen stay
    setStale(kept);
    if (kept) return;
    if (!res.ok) { setError(res.error); return; }
    setRows(res.data);
  }, [tab]);

  useEffect(() => { void load(); }, [load]);

  const save = useCallback(async (report: AdminSupportReport, status: SupportStatus, notes: string) => {
    if (lock.current) return;
    lock.current = true;
    setEditing(null);
    try {
      const r = await updateSupportReport(report.id, { status, adminNotes: notes, seenUpdatedAt: report.updated_at }); if (!noReply(r)) unanswered.current.delete(report.id); // answered: what was kept from before is out of date
      if (!r.ok) {
        if (noReply(r)) { unanswered.current.set(report.id, { status, notes }); await load(true); } // it may have been saved: the list shows what the server holds
        else if (r.conflict) await load(true); // a colleague changed it meanwhile
        Alert.alert(...changeNotice(r, "That didn't save", 'Please try again.', ENTRY_KEPT));
        return;
      }
      await load(true);
    } finally {
      lock.current = false;
    }
  }, [load]);

  const state = adminListState({
    loading, error, count: rows.length, onRetry: () => { void load(); },
    loadingLabel: 'Loading support reports…',
    emptyTitle: `No ${LABEL[tab].toLowerCase()} reports`,
    emptySub: 'Reports filed from a booking appear here.',
  });

  return (
    <RabAdminScaffold title="Support reports" tabs={TABS} activeTab={tab} onTab={(k) => setTab(k as SupportStatus)}>
      <RabAdminStale inPage show={stale} onRetry={() => { void load(true); }} />
      {state ?? (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          contentContainerStyle={adminLook.list}
          refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={async () => { setRefreshing(true); await load(true); setRefreshing(false); }} />}
          renderItem={({ item }) => (
            <AdminRecord
              testID={`support-${item.id}`} title={inWords(item.category)} status={<StatusWord state={item.status} label={LABEL[item.status as SupportStatus]} />}
              meta={`Booking ${item.booking_id.slice(0, 8)} · ${dayTime(item.created_at)}`}
              side={item.admin_notes ? <Text style={adminLook.strong}>Admin notes: {item.admin_notes}</Text> : undefined}
              actions={
                <AdminActions>
                  <AdminButton tone="primary" icon={SquarePen} label="Update status / notes" accessibilityLabel={`Update status / notes. ${inWords(item.category)}, booking ${item.booking_id.slice(0, 8)}`} onPress={() => setEditing(item)} testID={`support-update-${item.id}`} />
                </AdminActions>
              }
            >
              {item.details ? <Text style={adminLook.body}>{item.details}</Text> : <Text style={adminLook.meta}>(No details given)</Text>}
            </AdminRecord>
          )}
        />
      )}
      <UpdateSheet
        report={editing}
        unanswered={unanswered}
        onClose={() => setEditing(null)}
        onSave={(status, notes) => { if (editing) void save(editing, status, notes); }}
      />
    </RabAdminScaffold>
  );
}
