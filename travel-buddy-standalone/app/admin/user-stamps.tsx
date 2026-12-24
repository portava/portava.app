/**
 * Admin — A person's stamps: award, revoke, restore (testing-mode WP-21, PASS-F23).
 *
 * Find a person by @handle (GET /api/admin/users) or paste their user id, then:
 *   - see every stamp they hold, revoked ones included, with its id
 *     (GET /api/admin/stamps/users/:userId/stamps);
 *   - award a stamp by definition slug (POST /api/admin/stamps/award);
 *   - revoke or restore one (POST /api/admin/stamps/:userStampId/revoke|restore).
 * Every action needs a reason; the server writes it to stamp_award_events.
 *
 * Admin-only on the server (requireAdmin). The list is re-read after every
 * action, so what is shown is what the server holds — never an optimistic guess.
 * Campaigns stay API-only (docs/ops/testing-mode-flows.md).
 */
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { KeyboardSafeView } from '../../src/components/ui/KeyboardSafeView';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { lookupUser } from '../../src/services/adminUsers'; import { staffErrorCopy } from '../../src/lib/errorCopy.ts';
import {
  awardStamp,
  isUuid,
  listUserStamps,
  restoreUserStamp,
  revokeUserStamp,
  type AdminApiResult,
  type AdminUserStamp,
} from '../../src/services/adminConsole';
import {
  AdminButton,
  AdminEmpty,
  AdminError,
  AdminHeader,
  AdminLoading,
  adminStyles as a,
} from '../../src/components/admin/AdminConsoleParts'; import { formatDate } from '../../src/i18n/index.ts';

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: AdminUserStamp[]; total: number };

export default function AdminUserStampsScreen() {
  'use no memo'; const pending = useRequireAdmin();
  const { isAuthed, role, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  if (pending) return <ActivityIndicator accessibilityLabel="Checking admin access" />;
  if (!isAuthed || role !== 'admin') return null;
  const operator = captureMessagingOwnerRequest();
  if (!operator || operator.ownerId !== userId) return <AdminHeader title="Reopen the stamp search" />;
  return <StampSearch key={scope} operator={operator} />;
}

function StampSearch({ operator }: { operator: MessagingOwnerRequest }) {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [target, setTarget] = useState<{ id: string; label: string } | null>(null);
  const [data, setData] = useState<Load>({ state: 'idle' });

  const [reason, setReason] = useState('');
  const [slug, setSlug] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const mounted = useRef(false);
  const revision = useRef(0);
  const saving = useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = (generation: number) => mounted.current && operator.isCurrent() && generation === revision.current;

  function clearSelection() {
    revision.current++;
    setFinding(false);
    setTarget(null);
    setData({ state: 'idle' });
    setReason('');
    setSlug('');
    setFindError(null);
    setActionError(null);
    setNotice(null);
  }

  function deny() {
    clearSelection();
    setQuery('');
    setFindError('Admin access could not be verified. Return to the admin console.');
  }

  async function load(userId: string, generation: number) {
    if (!current(generation)) return;
    setData({ state: 'loading' });
    try {
      const r = await listUserStamps(userId);
      if (!current(generation)) return;
      if (!r.ok && r.denied) { deny(); return; }
      setData(r.ok ? { state: 'ready', rows: r.data.stamps, total: r.data.total } : { state: 'error', message: staffErrorCopy(r.error, 'The stamps could not be loaded.') });
    } catch {
      if (current(generation)) setData({ state: 'error', message: 'The list could not be verified.' });
    }
  }

  const generation = revision.current;
  async function find() {
    if (saving.current || !current(generation)) return;
    const q = query.trim();
    clearSelection();
    const request = revision.current;
    if (!q) { setFindError('Enter a @handle or a user id.'); return; }
    if (isUuid(q)) {
      setTarget({ id: q, label: q });
      void load(q, request);
      return;
    }
    setFinding(true);
    try {
      const r = await lookupUser({ handle: q.replace(/^@/, '') });
      if (!current(request)) return;
      if (!r.ok) { if (r.denied) deny(); else setFindError(staffErrorCopy(r.error, 'Could not look up this person.')); return; }
      const p = r.data?.profile;
      if (typeof p?.id !== 'string' || !isUuid(p.id)) { setFindError('Could not verify this person.'); return; }
      setTarget({ id: p.id, label: p.handle ? `@${p.handle}` : p.display_name ?? p.id });
      void load(p.id, request);
    } catch {
      if (current(request)) setFindError('Could not look up this person.');
    } finally {
      if (current(request)) setFinding(false);
    }
  }

  async function run<T>(key: string, fn: (active: () => boolean) => Promise<AdminApiResult<T>>, receipt: (data: T) => string | null) {
    if (!target || data.state !== 'ready' || !current(generation) || saving.current) return;
    if (!reason.trim()) { setActionError('A reason is required for every stamp action.'); return; }
    saving.current = true;
    const request = ++revision.current;
    const active = () => current(request);
    setBusy(key);
    setActionError(null);
    setNotice(null);
    const uncertain = () => {
      setData({ state: 'error', message: 'Change unconfirmed. Reload and check this person’s stamps before trying again.' });
      setReason('');
      setSlug('');
    };
    try {
      const r = await fn(active);
      if (!active()) return;
      if (!r.ok) {
        if (r.denied) deny();
        else if (r.uncertain) uncertain();
        else setActionError(staffErrorCopy(r.error, 'The change was not made.'));
        return;
      }
      const message = receipt(r.data);
      if (!message) { uncertain(); return; }
      if (message.startsWith('!')) setActionError(message.slice(1));
      else { setNotice(message); setReason(''); setSlug(''); }
      await load(target.id, request);
    } catch {
      if (active()) uncertain();
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="User stamps" subtitle="Award, revoke and restore a person's stamps" />
      <KeyboardSafeView contentContainerStyle={a.body}>
        <View style={a.card}>
          <Text style={a.label}>Person (@handle or user id)</Text>
          <TextInput style={a.input} value={query} editable={!busy} onChangeText={text => {
            if (saving.current) return;
            clearSelection();
            setQuery(text);
          }} autoCapitalize="none" autoCorrect={false}
            onSubmitEditing={() => void find()} accessibilityLabel="Handle or user id" testID="stamps-query" />
          <View style={a.row}>
            <AdminButton label={finding ? 'Finding…' : 'Find'} tone="primary" disabled={finding || !!busy} onPress={() => void find()} testID="stamps-find" />
          </View>
          {!!findError && <Text style={a.formError} accessibilityRole="alert" testID="stamps-find-error">{findError}</Text>}
        </View>

        {!!target && (
          <>
            <Text style={a.sectionTitle}>{target.label}</Text>
            {!!busy && <Text style={a.meta} accessibilityLiveRegion="polite">Checking stamp change…</Text>}
            <View style={a.card}>
              <Text style={a.label}>Reason (recorded with every action)</Text>
              <TextInput style={a.input} value={reason} editable={!busy} onChangeText={setReason} maxLength={500} accessibilityLabel="Reason" testID="stamps-reason" />
              <Text style={a.label}>Award a stamp by definition slug</Text>
              <TextInput style={a.input} value={slug} editable={!busy} onChangeText={setSlug} autoCapitalize="none" placeholder="e.g. hidden_gem_explorer" accessibilityLabel="Definition slug" testID="stamps-slug" />
              <View style={a.row}>
                <AdminButton label="Award" tone="primary" disabled={!!busy || data.state !== 'ready' || !slug.trim()} testID="stamps-award"
                  onPress={() => void run('award', active => awardStamp(target.id, slug, reason, active),
                    d => d?.awarded === true && typeof d.userStampId === 'string' && isUuid(d.userStampId)
                      ? `Awarded ${slug.trim()}.`
                      : d?.awarded === false && typeof d.reason === 'string' ? `!Not awarded: ${d.reason.replace(/_/g, ' ')}.` : null)} />
              </View>
              {!!notice && <Text style={a.notice} accessibilityLiveRegion="polite" testID="stamps-notice">{notice}</Text>}
              {!!actionError && <Text style={a.formError} accessibilityRole="alert" testID="stamps-action-error">{actionError}</Text>}
            </View>

            {data.state === 'loading' && <AdminLoading testID="stamps-loading" />}
            {data.state === 'error' && (
              <AdminError message={`Couldn't load their stamps: ${data.message}`} onRetry={() => {
                if (current(generation) && !saving.current) void load(target.id, ++revision.current);
              }} testID="stamps-error" />
            )}
            {data.state === 'ready' && data.rows.length === 0 && <AdminEmpty message="This person holds no stamps." testID="stamps-empty" />}
            {data.state === 'ready' && data.rows.length > 0 && (
              <Text style={a.meta}>{data.total > data.rows.length ? `Newest ${data.rows.length} of ${data.total}` : `${data.total} stamp${data.total === 1 ? '' : 's'}`}</Text>
            )}
            {data.state === 'ready' && data.rows.map((st) => (
              <View key={st.id} style={a.card} testID={`stamp-${st.id}`}>
                <Text style={a.cardTitle}>{st.stamp_definitions?.name ?? st.stamp_definitions?.slug ?? 'Unknown stamp'}{st.is_revoked ? ' — revoked' : ''}</Text>
                <Text style={a.meta}>{[st.stamp_definitions?.stamp_type, [st.city, st.country].filter(Boolean).join(', '), formatDate(st.earned_at)].filter(Boolean).join(' · ')}</Text>
                {st.is_revoked && !!st.revoked_reason && <Text style={a.meta}>Revoked: {st.revoked_reason}</Text>}
                <Text style={a.mono} selectable>{st.id}</Text>
                <View style={a.row}>
                  {st.is_revoked ? (
                    <AdminButton label="Restore" disabled={!!busy} testID={`stamp-restore-${st.id}`}
                      onPress={() => void run(st.id, active => restoreUserStamp(st.id, reason, active), d => d?.restored === true ? 'Restored.' : null)} />
                  ) : (
                    <AdminButton label="Revoke" tone="danger" disabled={!!busy} testID={`stamp-revoke-${st.id}`}
                      onPress={() => void run(st.id, active => revokeUserStamp(st.id, reason, active), d => d?.revoked === true ? 'Revoked.' : null)} />
                  )}
                </View>
              </View>
            ))}
          </>
        )}
      </KeyboardSafeView>
    </View>
  );
}
