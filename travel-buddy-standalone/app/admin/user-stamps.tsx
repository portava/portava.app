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
import { Text, View } from 'react-native';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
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
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import {
  AdminActions, AdminButton, AdminChecking, AdminEmpty, AdminError, AdminField, AdminLoading, AdminNotice, AdminPanel, AdminRow, AdminRowHead, AdminScroll, AdminSection, StatusWord, adminLook,
} from '../../src/components/admin/AdminKit'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const STAMP_COLUMNS = [{ label: 'Kind' }, { label: 'Place' }, { label: 'Earned', share: 0.8 }];

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: AdminUserStamp[]; total: number };

export default function AdminUserStampsScreen() {
  'use no memo'; const pending = useRequireAdmin();
  const { isAuthed, role, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  if (pending) return <AdminChecking />;
  if (!isAuthed || role !== 'admin') return null;
  const operator = captureMessagingOwnerRequest();
  if (!operator || operator.ownerId !== userId) return <ConsolePage title="Reopen the stamp search">{null}</ConsolePage>;
  return <StampSearch key={scope} operator={operator} />;
}

function StampSearch({ operator }: { operator: MessagingOwnerRequest }) {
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
    <ConsolePage title="User stamps" subtitle="Award, revoke and restore a person's stamps">
      <AdminScroll>
        <AdminPanel>
          <AdminField label="Person" hint="A @handle or a user id" value={query} editable={!busy} onChangeText={text => {
            if (saving.current) return;
            clearSelection();
            setQuery(text);
          }} autoCapitalize="none" autoCorrect={false}
            onSubmitEditing={() => void find()} accessibilityLabel="Handle or user id" testID="stamps-query" />
          <AdminActions>
            <AdminButton label={finding ? 'Finding…' : 'Find'} tone="primary" busy={finding} disabled={finding || !!busy} onPress={() => void find()} testID="stamps-find" />
          </AdminActions>
          {!!findError && <Text style={adminLook.error} accessibilityRole="alert" testID="stamps-find-error">{findError}</Text>}
        </AdminPanel>

        {!!target && (
          <AdminSection title={target.label}>
            {!!busy && <Text style={adminLook.strong} accessibilityLiveRegion="polite">Checking stamp change…</Text>}
            <AdminField label="Reason" hint="Recorded with every action" value={reason} editable={!busy} onChangeText={setReason} maxLength={500} testID="stamps-reason" />
            <AdminField label="Award a stamp" hint="By its definition slug" value={slug} editable={!busy} onChangeText={setSlug} autoCapitalize="none" placeholder="e.g. hidden_gem_explorer" accessibilityLabel="Definition slug" testID="stamps-slug" />
            <AdminActions>
              <AdminButton label="Award" tone="primary" disabled={!!busy || data.state !== 'ready' || !slug.trim()} testID="stamps-award"
                onPress={() => void run('award', active => awardStamp(target.id, slug, reason, active),
                  d => d?.awarded === true && typeof d.userStampId === 'string' && isUuid(d.userStampId)
                    ? `Awarded ${slug.trim()}.`
                    : d?.awarded === false && typeof d.reason === 'string' ? `!Not awarded: ${d.reason.replace(/_/g, ' ')}.` : null)} />
            </AdminActions>
            {!!notice && <AdminNotice tone="good" polite testID="stamps-notice">{notice}</AdminNotice>}
            {!!actionError && <Text style={adminLook.error} accessibilityRole="alert" testID="stamps-action-error">{actionError}</Text>}

            {data.state === 'loading' && <AdminLoading testID="stamps-loading" />}
            {data.state === 'error' && (
              <AdminError message={`Couldn't load their stamps: ${data.message}`} onRetry={() => {
                if (current(generation) && !saving.current) void load(target.id, ++revision.current);
              }} testID="stamps-error" />
            )}
            {data.state === 'ready' && data.rows.length === 0 && <AdminEmpty message="This person holds no stamps." testID="stamps-empty" />}
            {data.state === 'ready' && data.rows.length > 0 && (
              <Text style={adminLook.strong}>{data.total > data.rows.length ? `Newest ${data.rows.length} of ${data.total}` : `${data.total} stamp${data.total === 1 ? '' : 's'}`}</Text>
            )}
            {data.state === 'ready' && data.rows.length > 0 && (
              <View>
                <AdminRowHead title="Stamp" cells={STAMP_COLUMNS} status="State" />
                {data.rows.map((st) => (
                  <AdminRow
                    key={st.id} testID={`stamp-${st.id}`} title={st.stamp_definitions?.name ?? st.stamp_definitions?.slug ?? 'Unknown stamp'} sub={<Text style={adminLook.code} selectable>{st.id}</Text>}
                    status={<StatusWord state={st.is_revoked ? 'revoked' : 'active'} label={st.is_revoked ? 'Revoked' : 'Held'} />}
                    cells={[
                      { label: 'Kind', value: st.stamp_definitions?.stamp_type ?? 'Unknown' },
                      { label: 'Place', value: [st.city, st.country].filter(Boolean).join(', ') || 'No place' },
                      { label: 'Earned', value: dayOnly(st.earned_at), share: 0.8 },
                    ]}
                    right={st.is_revoked ? (
                      <AdminButton label="Restore" disabled={!!busy} testID={`stamp-restore-${st.id}`}
                        onPress={() => void run(st.id, active => restoreUserStamp(st.id, reason, active), d => d?.restored === true ? 'Restored.' : null)} />
                    ) : (
                      <AdminButton label="Revoke" tone="danger" disabled={!!busy} testID={`stamp-revoke-${st.id}`}
                        onPress={() => void run(st.id, active => revokeUserStamp(st.id, reason, active), d => d?.revoked === true ? 'Revoked.' : null)} />
                    )}
                  >
                    {st.is_revoked && !!st.revoked_reason ? <Text style={adminLook.meta}>Revoked: {st.revoked_reason}</Text> : null}
                  </AdminRow>
                ))}
              </View>
            )}
          </AdminSection>
        )}
      </AdminScroll>
    </ConsolePage>
  );
}
