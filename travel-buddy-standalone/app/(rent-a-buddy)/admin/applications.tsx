/**
 * Rent a Buddy — Admin Applications Queue
 *
 * Tabbed list: Pending / Under Review / Approved / Rejected.
 * Each row: applicant user ID, city, categories, submission date, action buttons.
 * Approve/Reject/Under Review calls the PATCH /admin/applications/:id endpoint.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { DraftChoices } from '../../../src/components/ui/Modal.tsx';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Ban, Check, Eye, X } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminField, AdminFilters, AdminLoading, AdminRecord, AdminSheet, StatusWord, adminLook, inWords,
} from '../../../src/components/admin/AdminKit';
import { RabAdminClosed, RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
import { brand } from '../../../src/theme/brand';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag';
import {
  applicantAge, listAdminApplications, reviewApplication, suspendApplication,
  type AdminApplication,
} from '../../../src/services/rentABuddyAdmin';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';

type Tab = 'pending' | 'under_review' | 'approved' | 'rejected';

const TABS: { key: Tab; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'under_review', label: 'Review' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
];

const NOT_GIVEN = 'Not given';

function formatAvailability(blocks: Array<Record<string, unknown>> | null | undefined): string {
  if (!blocks || blocks.length === 0) return NOT_GIVEN;
  return blocks
    .map((b) => {
      const day = typeof b.day === 'string' ? b.day.charAt(0).toUpperCase() + b.day.slice(1) : null;
      const from = typeof b.from === 'string' ? b.from : null;
      const to = typeof b.to === 'string' ? b.to : null;
      if (day && from && to) return `${day}, ${from} to ${to}`;
      if (day) return day;
      return null;
    })
    .filter(Boolean)
    .join('\n') || NOT_GIVEN;
}

function ApplicationRow({
  item,
  onAction,
  onView,
}: {
  item: AdminApplication;
  onAction: (id: string, action: 'approved' | 'rejected' | 'under_review') => void;
  onView: (item: AdminApplication) => void;
}) {
  const whose = item.displayName || `the application from ${item.city}`;
  return (
    <AdminRecord
      title={`${item.city}${item.country ? `, ${item.country}` : ''}`} status={<StatusWord state={item.status} />}
      meta={`${item.displayName ? `${item.displayName} · ` : ''}${dayOnly(item.createdAt)}`}
      actions={
        <AdminActions>
          <AdminButton label="Approve" accessibilityLabel={`Approve ${whose}`} tone="primary" icon={Check} onPress={() => onAction(item.id, 'approved')} />
          <AdminButton label="Review" accessibilityLabel={`Review ${whose}`} onPress={() => onAction(item.id, 'under_review')} />
          <AdminButton label="Reject" accessibilityLabel={`Reject ${whose}`} tone="danger" icon={X} onPress={() => onAction(item.id, 'rejected')} />
          <AdminButton label="View" accessibilityLabel="View application" icon={Eye} onPress={() => onView(item)} />
        </AdminActions>
      }
    >
      {item.categories.length > 0 && (
        <Text style={adminLook.bodyStrong} numberOfLines={1}>{item.categories.map(inWords).join(', ')}</Text>
      )}
      <Text style={adminLook.code} numberOfLines={1}>ID: {item.userId}</Text>
    </AdminRecord>
  );
}

import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { changeNotice, ENTRY_KEPT, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { staffErrorCopy } from '../../../src/lib/errorCopy.ts'; import { dayOnly, dayTime } from '../../../src/lib/dateTime/dayTime.ts';

export default function AdminApplicationsScreen() {
  useRequireAdmin();
  // ── ALL hooks before any conditional return ─────────────────────────────────
  const { enabled: featureEnabled, loading: flagLoading } = useRentABuddyFlag();
  const [tab, setTab] = useState<Tab>('pending');
  const [items, setItems] = useState<AdminApplication[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AdminApplication | null>(null);
  const [notes, setNotes] = useState('');
  const [actionTarget, setActionTarget] = useState<{ id: string; action: 'approved' | 'rejected' | 'under_review'; seen?: AdminApplication } | null>(null);
  const [approvedCategories, setApprovedCategories] = useState<string[] | undefined>(); // undefined: the form did not show them, so nothing is said about them
  const [saving, setSaving] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [suspending, setSuspending] = useState(false);
  const unanswered = useRef(new Map<string, { notes: string; categories?: string[] }>()); // of every decision that got no answer: what was sent, for the next try of that decision

  const load = useCallback(async (p = 1, append = false) => {
    try {
      const data = await listAdminApplications(tab, p);
      setItems(prev => append ? [...prev, ...data.applications] : data.applications);
      setTotal(data.total);
      setPage(p);
      setFailed(false);
    } catch (e: any) {
      if (e?.message === 'forbidden') setForbidden(true);
      else setFailed(true); // the rows that were read stay, and none is not "no applications"
    }
  }, [tab]);

  useEffect(() => {
    setLoading(true); setItems([]); setTotal(0); // the rows of the tab just left are not the rows of this one
    load(1).finally(() => setLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(1);
    setRefreshing(false);
  }, [load]);

  // ── Conditional return AFTER all hooks ─────────────────────────────────────
  if (!flagLoading && (forbidden || !featureEnabled)) return <RabAdminClosed forbidden={forbidden} />;

  function initiateAction(id: string, action: 'approved' | 'rejected' | 'under_review') {
    const again = unanswered.current.get(action + id);
    unanswered.current.delete(action + id);
    setNotes(again?.notes ?? '');
    setApprovedCategories(again?.categories ?? selected?.categories);
    setActionTarget({ id, action, seen: selected ?? items.find((one) => one.id === id) }); // what the decision is about
  }

  async function confirmAction() {
    if (!actionTarget) return;
    if (actionTarget.action === 'approved' && selected?.categories?.length && !approvedCategories?.length) { Alert.alert('No category chosen', 'Choose at least one category before you approve this application.'); return; }
    setSaving(true);
    const cats = actionTarget.action === 'approved' ? approvedCategories : undefined;
    const res = await reviewApplication(actionTarget.id, actionTarget.action, notes || undefined, cats, actionTarget.seen?.status, actionTarget.seen?.updatedAt);
    setSaving(false);
    if (!res.ok) {
      Alert.alert(...changeNotice(res, 'There was a problem', 'Failed to update', ENTRY_KEPT));
      if (!noReply(res)) { unanswered.current.delete(actionTarget.action + actionTarget.id); if (!res.conflict) return; setSelected(null); }
      else unanswered.current.set(actionTarget.action + actionTarget.id, { notes, categories: approvedCategories });
    } else { for (const action of ['approved', 'rejected', 'under_review']) unanswered.current.delete(action + actionTarget.id); if (res.note) Alert.alert('Saved', staffErrorCopy(res.note, 'The decision is saved.')); } // all of them write the same notes
    setActionTarget((open) => (open === actionTarget ? null : open)); // meanwhile another form may have been opened
    load(1);
  }

  async function suspend(one: AdminApplication) {
    setSuspending(true);
    const res = await suspendApplication(one.id);
    setSuspending(false);
    if (!res.ok) Alert.alert(...changeNotice(res, 'There was a problem', 'Failed to update'));
    if (!res.ok && !noReply(res)) return;
    setSelected(null);
    load(1);
  }

  /** Approve and Reject open a form first. This one acts at once, so it asks, by name. */
  const askSuspend = (one: AdminApplication) => Alert.alert('Suspend this application?', `The Buddy page of ${one.displayName || 'this person'} in ${one.city} is closed at once, until an administrator reactivates it. The application is marked as suspended.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Suspend', style: 'destructive', onPress: () => { void suspend(one); } },
  ]);

  // Over an open application the form lies inside its sheet: an iPhone does not bring up a second sheet beside an open one.
  const shut = () => setActionTarget(null);
  const age = applicantAge(selected);
  const decisionAge = actionTarget?.action === 'approved' ? applicantAge(actionTarget.seen) : null;
  const decisionForm = actionTarget ? (
    <AdminSheet visible dirty={saving ? false : undefined} onClose={shut} closeLabel="Close the decision"
      title={actionTarget.action === 'approved' ? 'Approve application' : actionTarget.action === 'rejected' ? 'Reject application' : 'Mark application under review'}
      subtitle={actionTarget.seen ? `${actionTarget.seen.displayName ? `${actionTarget.seen.displayName} · ` : ''}${actionTarget.seen.city}${actionTarget.seen.country ? `, ${actionTarget.seen.country}` : ''} · ${actionTarget.seen.userId}` : undefined}
      foot={<AdminActions>
        <AdminButton dismiss large label="Cancel" onPress={shut} style={{ flexGrow: 1 }} />
        <AdminButton large label="Confirm" tone={actionTarget.action === 'rejected' ? 'destroy' : 'main'} busy={saving} disabled={saving} onPress={confirmAction} style={{ flexGrow: 1 }} />
      </AdminActions>}
    >
      {decisionAge?.warn && <StatusWord tone="wait" label={decisionAge.text} />}
      <DraftChoices now={approvedCategories ?? []} saved={actionTarget.action === 'approved' && selected ? selected.categories ?? [] : approvedCategories ?? [] /* not shown */} />
      {actionTarget?.action === 'approved' && (selected?.categories?.length ?? 0) > 0 && (
        <>
          <Text style={adminLook.label}>Approved categories (tap to change):</Text>
          <AdminActions style={{ marginTop: 0 }}>
            {selected?.categories.map(cat => {
              const on = !!approvedCategories?.includes(cat);
              return (
                <AdminButton key={cat} label={inWords(cat)} selected={on} tone={on ? 'primary' : 'neutral'} icon={on ? Check : undefined}
                  onPress={() => setApprovedCategories((prev = []) =>
                    on ? prev.filter(c => c !== cat) : [...prev, cat]
                  )} />
              );
            })}
          </AdminActions>
        </>
      )}
      <AdminField draft saved="" label="Review notes" accessibilityLabel="Review notes (optional)" placeholder="Review notes (optional)"
        value={notes}
        onChangeText={setNotes}
        multiline
        numberOfLines={3}
      />
    </AdminSheet>
  ) : null;

  return (
    <RabAdminScaffold
      title="Applications queue" subtitle={loading || (failed && !total) ? undefined : `${total} in this list`} back={() => returnToPreviousScreen('/(rent-a-buddy)/admin')}
      top={<AdminFilters role="tab" choices={TABS} value={tab} onChange={setTab} />}
    >
      {loading ? <AdminLoading label="Loading the applications" /> : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          renderItem={({ item }) => (
            <ApplicationRow item={item}
              onAction={initiateAction}
              onView={setSelected}
            />
          )}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={() => { if (items.length < total) load(page + 1, true); }}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListHeaderComponent={<RabAdminStale show={failed && items.length > 0} onRetry={() => { void onRefresh(); }} />}
          ListEmptyComponent={failed ? <AdminError inList title="Couldn't load the applications" onRetry={() => { void onRefresh(); }} /> : <AdminEmpty inList message={`No ${tab.replace('_', ' ')} applications.`} />}
        />
      )}

      {selected ? null : decisionForm}

      {/* Detail sheet */}
      <AdminSheet visible={!!selected} title="Application detail" closeLabel="Close the application" onClose={() => setSelected(null)}
        subtitle={selected ? `${selected.city}${selected.country ? `, ${selected.country}` : ''}` : undefined}
        over={selected && decisionForm}
        foot={selected && <>
          {/* All of them rest while one is on its way: this sheet closes with the answer, and closing it under a form that is just coming up leaves an iPhone without touches. */}
          <AdminActions>
            <AdminButton label="Approve" tone="primary" icon={Check} onPress={() => initiateAction(selected.id, 'approved')} disabled={suspending || saving} />
            <AdminButton label="Reject" tone="danger" icon={X} onPress={() => initiateAction(selected.id, 'rejected')} disabled={suspending || saving} />
            <AdminButton label="Suspend" tone="danger" icon={Ban} busy={suspending} disabled={suspending || saving} onPress={() => askSuspend(selected)} style={{ marginLeft: 'auto' }} />
          </AdminActions>
          <AdminButton large label="Close" onPress={() => setSelected(null)} />
        </>}
      >
        {selected && (
          <AdminFacts selectable facts={[
            ['Status', <StatusWord key="status" state={selected.status} />],
            ['Display name', selected.displayName || NOT_GIVEN],
            age && ['Age', age.text, age.warn ? 'wait' : 'on'],
            ['Categories', selected.categories.map(inWords).join(', ') || NOT_GIVEN],
            ['Languages', selected.languages.join(', ') || NOT_GIVEN],
            ['Motivation', selected.motivation || NOT_GIVEN],
            ['Bio', selected.bio || NOT_GIVEN],
            ['Hourly rate', selected.hourlyRateUsd != null ? `${dollarsText(selected.hourlyRateUsd)}/hr` : NOT_GIVEN],
            ['Availability', formatAvailability(selected.availability)],
            ['Meetup zones', (selected.zones ?? []).join(', ') || NOT_GIVEN],
            ['Policy accepted', <StatusWord key="policy" tone={selected.policyAccepted ? 'good' : 'bad'} icon={selected.policyAccepted ? Check : X} label={selected.policyAccepted ? 'Yes' : 'No'} />],
            ['Photo verified', <StatusWord key="photo" tone={(selected as any).photoVerified ? 'good' : 'off'} label={(selected as any).photoVerified ? 'Verified' : 'Not submitted'} />],
            selected.reviewNotes && ['Review notes', selected.reviewNotes],
            ['Submitted', dayTime(selected.createdAt)],
            ['User ID', selected.userId],
          ]} />
        )}
      </AdminSheet>
    </RabAdminScaffold>
  );
}
