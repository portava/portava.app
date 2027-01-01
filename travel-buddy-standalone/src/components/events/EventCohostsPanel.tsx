/**
 * EventCohostsPanel — co-host management (PLAT-F28).
 *
 * Host Dashboard → Co-hosts. Lists the event's co-hosts
 * (GET /api/events/:id/cohosts, staff only), and lets the HOST add one from the
 * people going (POST /cohosts) or remove one (DELETE /cohosts/:userId). A
 * co-host sees the list without the controls: the server lets only the host
 * change it.
 *
 * Adding picks from the Going list the event already carries, so the host adds
 * someone who has committed to the event. The server refuses anyone blocked
 * with the host; that refusal is shown as its message. A failed read is an
 * error with Retry, never "no co-hosts".
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { UserPlus, X } from 'lucide-react-native';
import {
  getEventCohosts, addEventCohost, removeEventCohost,
  type ApiResult, type EventCohost, type EventDetail,
} from '../../services/events.ts';
import { InkFace } from './InkFace.tsx';
import { brand } from '../../theme/brand.ts'; import { PillButton, RoundButton } from './EventKit.tsx'; import { FAULT_ON_INK, HostMessage, HostRow, HostWaiting, hostText } from './HostKit.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts'; import { changeFailure, confirmsChange } from '../../lib/hostChange.ts';

interface Props {
  event: Pick<EventDetail, 'id' | 'hostId' | 'isHost' | 'myRole' | 'goingAttendees'>;
  /** Called after a change so the event (and the viewer's roles) refresh. */
  onChanged?: () => void;
}

function label(p: { displayName: string | null; handle: string | null }): string {
  return p.displayName ?? (p.handle ? `@${p.handle}` : 'Traveler');
}

export function EventCohostsPanel({ event, onChanged }: Props) {
  const isHost = !!event.isHost || event.myRole === 'host';
  const [cohosts, setCohosts] = useState<EventCohost[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getEventCohosts(event.id);
    if (res.ok && Array.isArray(res.data?.cohosts)) setCohosts(res.data!.cohosts);
    else { setCohosts(null); setError(errorCopy(res.message, "We couldn't load the co-hosts.")); }
    setLoading(false);
  }, [event.id]);

  useEffect(() => { load(); }, [load]);

  async function add(userId: string) {
    if (busyId) return;
    setBusyId(userId);
    setActionError(null);
    const res = await addEventCohost(event.id, userId);
    setBusyId(null);
    if (!confirmsChange(res, { eventId: event.id, userId })) { await notDone(res, 'Could not add this co-host.'); return; }
    await load();
    onChanged?.();
  }

  // The list is the answer when no reply is: what may have changed is read again.
  async function notDone(res: ApiResult<unknown>, failure: string) {
    const text = changeFailure(res, failure);
    setActionError(text);
    if (text === UNCONFIRMED_CHANGE) await load();
  }

  async function remove(userId: string) {
    if (busyId) return;
    setBusyId(userId);
    setActionError(null);
    const res = await removeEventCohost(event.id, userId);
    setBusyId(null);
    if (!confirmsChange(res, { eventId: event.id, userId })) { await notDone(res, 'Could not remove this co-host.'); return; }
    setCohosts((prev) => (prev ?? []).filter((c) => c.user_id !== userId));
    onChanged?.();
  }

  if (loading) return <HostWaiting testID="cohosts-loading" />;
  if (error || !cohosts) return <HostMessage testID="cohosts-error" onRetry={load}>{error ?? "We couldn't load the co-hosts."}</HostMessage>;

  const cohostIds = new Set(cohosts.map((c) => c.user_id));
  const candidates = (event.goingAttendees ?? []).filter((a) => a.id !== event.hostId && !cohostIds.has(a.id));

  return (
    <View style={s.list} testID="cohosts-list">
      <Text style={hostText.note}>Co-hosts can edit the event, post updates and create share links.</Text>
      {actionError ? <Text style={hostText.fault} testID="cohosts-action-error">{actionError}</Text> : null}
      {cohosts.length === 0 ? (
        <HostMessage>No co-hosts yet</HostMessage>
      ) : cohosts.map((c) => (
        <HostRow
          key={c.user_id}
          picture={<InkFace uri={c.avatarUrl ?? ''} user={c} />}
          name={<Text style={hostText.name} numberOfLines={1}>{label(c)}</Text>}
          tail={isHost && (busyId === c.user_id ? <ActivityIndicator accessible accessibilityLabel={`Removing ${label(c)}`} size="small" color={brand.paper} /> : (
            <RoundButton on="raised" icon={X} tint={FAULT_ON_INK} label={`Remove ${label(c)} as co-host`} onPress={() => remove(c.user_id)} />
          ))}
        />
      ))}

      {isHost && (
        <>
          <Text accessibilityRole="header" style={[hostText.head, s.add]}>Add a co-host from people going</Text>
          {candidates.length === 0 ? (
            <Text style={hostText.note}>Everyone going is already a co-host, or nobody else is going yet.</Text>
          ) : candidates.map((a) => (
            <HostRow
              key={a.id}
              picture={<InkFace uri={a.avatarUrl ?? ''} user={a} />}
              name={<Text style={hostText.name} numberOfLines={1}>{label(a)}</Text>}
              tail={busyId === a.id ? <ActivityIndicator accessible accessibilityLabel={`Adding ${label(a)}`} size="small" color={brand.paper} /> : (
                <PillButton small tone="light" icon={UserPlus} label="Add" onPress={() => add(a.id)} accessibilityLabel={`Make ${label(a)} a co-host`} style={s.addButton} />
              )}
            />
          ))}
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  list:      { gap: 16 },
  add:       { marginTop: 18 },
  addButton: { alignSelf: 'center' },
});
