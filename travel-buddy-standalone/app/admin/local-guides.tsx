/**
 * Admin — Local guide applications (testing-mode WP-21, PLAT-F38).
 *
 * Closes the "apply → admin approves → guide profile shows" loop: an applicant
 * (gems/become-guide → Send application) is `applicant` until an admin sets them `active` here.
 * Decline sets `demoted`, the only non-active state the profile table allows
 * for someone who was never approved.
 *
 * Admin-only on the server (isAdmin in routes/hiddenGems.ts); every decision is
 * audit-logged there with the admin's id. A row leaves the list only after the
 * server confirms the status changed — a user with no guide profile answers
 * 404 and a refused write answers an error, and both are shown on the row.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, Text } from 'react-native';
import { router } from 'expo-router';
import { Check, X } from 'lucide-react-native';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { staffErrorCopy } from '../../src/lib/errorCopy';
import {
  listGuideApplications,
  setGuideStatus,
  type GuideApplication,
  type GuideStatus,
} from '../../src/services/adminConsole';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminLoading, AdminNotice, AdminRecord, AdminScroll, StatusWord, adminLook } from '../../src/components/admin/AdminKit'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: GuideApplication[] };

export default function AdminLocalGuidesScreen() {
  const { isAuthed, loading: sessionLoading } = useSession();
  useRequireAdmin();

  useEffect(() => {
    if (!sessionLoading && !isAuthed) router.replace('/(auth)/sign-in' as any);
  }, [isAuthed, sessionLoading]);

  const [data, setData] = useState<Load>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    setData({ state: 'loading' });
    const r = await listGuideApplications();
    setData(r.ok ? { state: 'ready', rows: r.data } : { state: 'error', message: staffErrorCopy(r.error, 'The local guides could not be loaded.') });
  }, []);

  useEffect(() => {
    if (!sessionLoading && isAuthed) void load();
  }, [load, isAuthed, sessionLoading]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const decide = useCallback(async (userId: string, status: GuideStatus) => {
    setBusyId(userId);
    setRowError((e) => ({ ...e, [userId]: '' }));
    setDone(null);
    const r = await setGuideStatus(userId, status);
    setBusyId(null);
    if (!r.ok) {
      setRowError((e) => ({ ...e, [userId]: staffErrorCopy(r.error, 'The decision was not saved.') }));
      return;
    }
    setDone(status === 'active' ? 'Approved. Their guide profile is now public.' : 'Declined.');
    setData((d) => (d.state === 'ready' ? { state: 'ready', rows: d.rows.filter((g) => g.user_id !== userId) } : d));
  }, []);

  return (
    <ConsolePage title="Local guides" subtitle="Approve or decline guide applications">
      <AdminScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {!!done && <AdminNotice tone="good" polite testID="guides-done">{done}</AdminNotice>}
        {data.state === 'loading' && <AdminLoading testID="guides-loading" />}
        {data.state === 'error' && (
          <AdminError message={`Couldn't load guide applications: ${data.message}`} onRetry={() => void load()} testID="guides-error" />
        )}
        {data.state === 'ready' && data.rows.length === 0 && (
          <AdminEmpty message="No guide applications are waiting." testID="guides-empty" />
        )}
        {data.state === 'ready' && data.rows.map((g) => (
          <AdminRecord
            key={g.user_id} testID={`guide-${g.user_id}`}
            title={(g.city_expertise ?? []).length > 0 ? `Knows: ${(g.city_expertise ?? []).join(', ')}` : 'No cities listed'}
            status={<StatusWord state="pending" label="Applied" />}
            side={<AdminFacts facts={[
              ['Contributions', `${g.contribution_count} contribution${g.contribution_count === 1 ? '' : 's'}`],
              ['Applied', dayOnly(g.created_at)],
            ]} />}
            decision={<>
            <AdminActions>
              <AdminButton label="Approve" tone="primary" icon={Check} disabled={busyId === g.user_id} testID={`guide-approve-${g.user_id}`}
                onPress={() => void decide(g.user_id, 'active')} />
              <AdminButton label="Decline" tone="danger" icon={X} disabled={busyId === g.user_id} testID={`guide-decline-${g.user_id}`}
                onPress={() => void decide(g.user_id, 'demoted')} />
            </AdminActions>
            {!!rowError[g.user_id] && <Text style={adminLook.error} accessibilityRole="alert">Not changed: {rowError[g.user_id]}</Text>}
            </>}
          >
            <Text style={adminLook.code} selectable>{g.user_id}</Text>
          </AdminRecord>
        ))}
      </AdminScroll>
    </ConsolePage>
  );
}
