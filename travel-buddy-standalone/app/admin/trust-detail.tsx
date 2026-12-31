import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Check, ChevronDown, ChevronUp, Home, LockKeyhole, MapPin, MessageCircle, ShieldAlert, Undo2, X } from 'lucide-react-native';
import {
  AdminActions, AdminBars, AdminButton, AdminError, AdminFigures, AdminLine, AdminLoading, AdminNotice, AdminPage, AdminPanel, AdminRow, AdminScroll, AdminSection, AdminSheet, AdminField, AdminEmpty, StatusWord,
  adminLook, inWords,
} from '../../src/components/admin/AdminKit';
import { space } from '../../src/theme/tokens';
import { ReportQueueGate, FocusedAdminRecord, type ReportQueueProps } from '../../src/screens/admin/reportQueue.tsx';
import type { OwnedApiContext } from '../../src/services/ownedApiRequest.ts';
import {
  fetchUserTrustDetail,
  confirmTrustEvent,
  dismissTrustEvent,
  applyTrustRestriction,
  liftTrustRestriction,
  liftTrustCap,
  type TrustUserDetail,
  type TrustEvent,
  type TrustCap,
  type TrustRestriction,
} from '../../src/services/trustAdmin';
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal'; import { dayOnly } from '../../src/lib/dateTime/dayTime.ts';

const RESTRICTION_TYPES = [
  { value: 'hosting',              label: 'Hosting',        icon: Home },
  { value: 'private_plan_access',  label: 'Private plans',  icon: LockKeyhole },
  { value: 'messaging',            label: 'Messaging',      icon: MessageCircle },
  { value: 'location_plan_join',   label: 'Location plans', icon: MapPin },
];

const CAT_SHORT: Record<string, string> = {
  plan_attendance:    'Attendance',
  host_quality:       'Hosting',
  communication:      'Communication',
  respect_safety:     'Respect and safety',
  location_honesty:   'Location honesty',
  content_quality:    'Content',
  community_value:    'Community',
  guide_accuracy:     'Guides',
  passport_authenticity: 'Passport',
};
const category = (code: string) => CAT_SHORT[code] ?? inWords(code);
const lower = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);
const signed = (delta: number) => `${delta > 0 ? '+' : ''}${delta}`;
/** One event among many, for the buttons and the form of its decision. The sign is a word: many screen readers leave a hyphen out, and then "-8" is heard as "8". */
const eventWords = (e: TrustEvent) => `${inWords(e.event_type)}, ${category(e.category)} ${e.delta < 0 ? 'minus ' : e.delta > 0 ? 'plus ' : ''}${Math.abs(e.delta)}, ${dayOnly(e.created_at)}`;

const FIRST_EVENTS = 20;
/** The server sends the newest events up to this number, and does not say how many there are (trust-admin.ts). */
const SENT_EVENTS = 50;

// ── Event row ─────────────────────────────────────────────────────────────────

function EventRow({
  item,
  onConfirm,
  onDismiss,
}: {
  item: TrustEvent;
  /** Absent on the administrator's own record: another one decides there. */
  onConfirm?: () => void;
  onDismiss?: () => void;
}) {
  const isPending = item.status === 'pending_review';

  return (
    <AdminRow
      title={inWords(item.event_type)} status={<StatusWord state={item.status} tone={item.status === 'confirmed' ? 'good' : undefined} />}
      sub={`${category(item.category)} · ${signed(item.delta)} · ${item.severity} · ${dayOnly(item.created_at)}`}
    >
      {isPending && onConfirm && onDismiss && (
        <AdminActions style={look.flat}>
          <AdminButton tone="primary" icon={Check} label="Confirm" accessibilityLabel={`Confirm. ${eventWords(item)}`} onPress={onConfirm} />
          <AdminButton icon={X} label="Dismiss" accessibilityLabel={`Dismiss. ${eventWords(item)}`} onPress={onDismiss} />
        </AdminActions>
      )}
    </AdminRow>
  );
}

// ── Restrict modal ────────────────────────────────────────────────────────────

function RestrictModal({user,onClose,onApply}:{
  user:string;
  onClose:()=>void;
  onApply:(type:string,reason:string)=>void;
}) {
  const [type,setType]=useState('hosting');
  const [reason,setReason]=useState('');

  return (
    <AdminSheet visible title="Apply a restriction" subtitle={user} closeLabel="Close the form" onClose={onClose}
      foot={<AdminActions>
        <AdminButton dismiss large label="Cancel" onPress={onClose} style={look.wide} />
        <AdminButton large tone="destroy" icon={ShieldAlert} label="Apply restriction" testID="trust-apply-restriction" style={look.wide}
          onPress={()=>onApply(type,reason.trim())}
          disabled={!reason.trim()}
        />
      </AdminActions>}
    >
      <Text style={adminLook.label}>What is restricted</Text>
      <AdminActions style={look.flat}>
        {RESTRICTION_TYPES.map((rt) => (
          <AdminButton key={rt.value} icon={rt.icon} label={rt.label} selected={type === rt.value} tone={type === rt.value ? 'primary' : 'neutral'} onPress={() => setType(rt.value)} />
        ))}
      </AdminActions>
      <AdminField draft label="Reason (required)" value={reason} onChangeText={setReason} multiline numberOfLines={4} placeholder="Explain why this restriction is being applied…" />
    </AdminSheet>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function TrustDetailScreen() {
  return <ReportQueueGate queue={DetailPage}/>;
}
const toReviews = () => returnToPreviousScreen('/admin/trust-reviews');
function DetailPage({operator}:ReportQueueProps) {
  const { userId } = useLocalSearchParams<{userId:string}>();
  if (!userId || typeof userId!=='string') return <AdminPage title="Trust record" onBack={toReviews}><AdminEmpty message="Select a review to open its record." /></AdminPage>;
  return <FocusedAdminRecord key={userId} operator={operator}>
    {context=><TrustRecord userId={userId} context={context}/>}
  </FocusedAdminRecord>;
}

type ReviewAction = {
  title:string;
  about:string;
  message:string;
  perform:(reason:string)=>Promise<unknown>;
};

function TrustRecord({userId,context}:{userId:string;context:Required<OwnedApiContext>}) {
  const user = `User ${userId.slice(0, 8)}…`;
  const [detail,setDetail] = useState<TrustUserDetail|null>(null);
  const [allEvents,setAllEvents] = useState(false); // stays as it is while a decision reloads the record
  const [error,setError] = useState<string|null>(null);
  const [loading,setLoading] = useState(true);
  const [accessReason,setAccessReason] = useState<string|null>(null);
  const [reasonPrompt,setReasonPrompt] = useState<ReviewAction|null>(null);
  const [restrictModal, setRestrictModal] = useState<symbol | null>(null);
  const openRestriction = useRef<symbol | null>(null);
  const pending = useRef<ReviewAction|null>(null);
  const current = useRef<TrustUserDetail|null>(null);
  const busy = useRef(false);
  const load = useCallback(async()=>{
    if (!accessReason || busy.current || !context.isCurrent()) return;
    busy.current=true;
    setLoading(true);
    setError(null);
    try {
      const record=await fetchUserTrustDetail(userId,accessReason,context);
      if (!context.isCurrent()) return;
      current.current=record;
      setDetail(record);
    } catch {
      if (context.isCurrent()) setError('Unable to verify the complete trust record. Check access and try again.');
    } finally {
      busy.current=false;
      if (context.isCurrent()) setLoading(false);
    }
  },[context,userId,accessReason]);
  useEffect(()=>{void load();},[load]);

  function canAct() {
    return context.isCurrent() && !!detail && current.current===detail && !busy.current;
  }
  function startRestriction() {
    if (!canAct() || pending.current || openRestriction.current) return;
    openRestriction.current = Symbol();
    setRestrictModal(openRestriction.current);
  }
  function closeRestriction() {
    if (openRestriction.current !== restrictModal) return;
    openRestriction.current = null;
    setRestrictModal(null);
  }
  function ask(action:ReviewAction) {
    if (!canAct() || pending.current || openRestriction.current) return;
    pending.current=action;
    setReasonPrompt(action);
  }
  const closePrompt=()=>{
    if (reasonPrompt!==pending.current) return;
    pending.current=null;
    setReasonPrompt(null);
  };
  async function decide(write:()=>Promise<unknown>) {
    if (!canAct()) return;
    busy.current=true;
    current.current=null;
    closePrompt();
    closeRestriction();
    setDetail(null);
    setLoading(true);
    try {
      await write();
    } catch {
      if (context.isCurrent()) {
        busy.current=false;
        setLoading(false);
        setError('Unable to confirm the decision. Reload the record to check its current status.');
      }
      return;
    }
    busy.current=false;
    if (context.isCurrent()) await load();
  }
  function onConfirmEvent(event:TrustEvent) {
    ask({title:'Confirm event',about:eventWords(event),message:'Enter reason for confirming this event:',
      perform:reason=>confirmTrustEvent(event.id,reason,context)});
  }
  function onDismissEvent(event:TrustEvent) {
    ask({title:'Dismiss event',about:eventWords(event),message:'Enter reason for dismissing this event:',
      perform:reason=>dismissTrustEvent(event.id,reason,context)});
  }
  function onLiftCap(cap:TrustCap) {
    if (cap.reasonCode!=='admin_override') return;
    ask({title:'Lift cap',about:`${category(cap.category)}, ${lower(user)}`,message:`Remove the cap on ${lower(category(cap.category))} (ceiling ${cap.ceilingScore})?`,
      perform:reason=>liftTrustCap(userId,cap.id,reason,context)});
  }
  function onLiftRestriction(restriction:TrustRestriction) {
    ask({title:'Lift restriction',about:`${inWords(restriction.restriction_type)}, ${lower(user)}`,message:`Lift the restriction on ${lower(inWords(restriction.restriction_type))}?`,
      perform:reason=>liftTrustRestriction(restriction.id,userId,reason,context)});
  }

  // Access gate — shown before any private trust data is loaded.
  // The early return here guarantees `accessReason` is non-null for all code below.
  if (!accessReason) {
    return (
      <AdminPage title="Trust record" onBack={toReviews}>
        <ReasonPromptModal
          visible
          title="Enter access reason" about={user}
          message="Provide a reason for accessing this user's private trust profile. This is logged for the admin audit trail."
          placeholder="Reason for access…"
          confirmLabel="Access record"
          onCancel={toReviews}
          onSubmit={(reason) => { if (context.isCurrent() && reason.trim()) setAccessReason(reason.trim()); }}
        />
      </AdminPage>
    );
  }

  if (loading || error || !detail) return (
    <AdminPage title="Trust record" onBack={toReviews}>
      {loading ? <AdminLoading label="Loading the record" /> : <AdminError title={error ?? 'Not found'} onRetry={() => void load()} retryLabel="Retry" testID="trust-detail-error" />}
    </AdminPage>
  );

  const { profile, caps, restrictions, events, openReviews } = detail;
  const pendingEvents = events.filter((e) => e.status === 'pending_review');
  const notAll = events.length >= SENT_EVENTS, shownEvents = allEvents ? events : events.slice(0, FIRST_EVENTS);
  const pendingBelow = pendingEvents.length - shownEvents.filter((e) => e.status === 'pending_review').length;
  const activeRestrictions = restrictions.filter((r) => !r.lifted_at);
  const own = context.owner.ownerId === userId; // the server refuses these decisions too (lib/adminOwnCases.ts)

  const scores = Object.entries(profile?.categories ?? {}), measured = scores.filter((entry): entry is [string, number] => entry[1] !== null);
  return (
    <>
      <AdminPage title="Trust record" onBack={toReviews}>
        <AdminScroll>
          <Text style={adminLook.code} numberOfLines={1} selectable>{userId}</Text>
          {own ? <AdminNotice tone="warn">This is your own trust score. Another administrator has to decide its entries and caps.</AdminNotice> : null}

          <AdminFigures figures={[
            { label: 'Overall score', value: profile?.overall_score?.toFixed(1) ?? 'None', note: profile?.public_level ? inWords(profile.public_level) : 'Level not known' },
            { label: 'Events to decide', value: pendingEvents.length, note: notAll ? `Among the newest ${events.length}` : undefined, tone: pendingEvents.length > 0 ? 'alert' : undefined },
            { label: 'Active restrictions', value: activeRestrictions.length },
          ]} />

          <AdminActions>
            <AdminButton tone="danger" label="+ Restriction" onPress={startRestriction} />
          </AdminActions>

          {/* ── Category scores ── */}
          {profile && (
            <AdminSection title="Category scores">
              <AdminPanel>
                {measured.length ? <AdminBars max={100} rows={measured.map(([cat, score]) => ({ label: category(cat), value: Math.max(0, Math.min(100, score)), words: Math.max(0, Math.min(100, score)).toFixed(0) }))} /> : null}
                {scores.filter(([, score]) => score === null).map(([cat]) => (
                  <View key={cat} style={look.unmeasured}><Text style={adminLook.body}>{category(cat)}</Text><Text style={adminLook.meta}>Not measured</Text></View>
                ))}
              </AdminPanel>
            </AdminSection>
          )}

          {/* ── Active caps ── */}
          {caps.length > 0 && (
            <AdminSection title="Active caps" count={caps.length}>
              <View>
                {caps.map((cap) => (
                  <AdminRow key={cap.id} title={category(cap.category)}
                    sub={`Ceiling ${cap.ceilingScore} · ${inWords(cap.reasonCode)}${cap.expiresAt ? ` · expires ${dayOnly(cap.expiresAt)}` : ''}`}
                    right={cap.reasonCode==='admin_override' && !own ? <AdminButton icon={Undo2} label="Lift" accessibilityLabel={`Lift. Cap on ${lower(category(cap.category))}, ceiling ${cap.ceilingScore}`} onPress={()=>onLiftCap(cap)} /> : undefined} />
                ))}
              </View>
            </AdminSection>
          )}

          {/* ── Active restrictions ── */}
          <AdminSection title="Restrictions" count={activeRestrictions.length}>
            {activeRestrictions.length > 0 && own
              ? <AdminNotice tone="warn">{activeRestrictions.length === 1 ? 'This is a restriction' : 'These are restrictions'} of your own. Another administrator has to lift {activeRestrictions.length === 1 ? 'it' : 'them'}.</AdminNotice> : null}
            {activeRestrictions.length === 0 ? <Text style={adminLook.meta}>None active</Text> : (
              <View>
                {activeRestrictions.map((r) => (
                  <AdminRow key={r.id} title={inWords(r.restriction_type)}
                    sub={<>
                      <Text style={adminLook.body} numberOfLines={2}>{r.reason}</Text>
                      {r.expires_at && <Text style={adminLook.meta}>expires {dayOnly(r.expires_at)}</Text>}
                    </>}
                    right={!own ? <AdminButton icon={Undo2} label="Lift" accessibilityLabel={`Lift. Restriction on ${lower(inWords(r.restriction_type))}`} onPress={()=>onLiftRestriction(r)} /> : undefined} />
                ))}
              </View>
            )}
          </AdminSection>

          {/* ── Open reviews ── */}
          {openReviews.length > 0 && (
            <AdminSection title="Open reviews" count={openReviews.length}>
              <View>{openReviews.map((r) => <AdminRow key={r.id} title={inWords(r.review_type)} status={<StatusWord state={r.status} />} />)}</View>
            </AdminSection>
          )}

          {/* ── Pending events ── */}
          <AdminSection title="Events" note={pendingEvents.length > 0 ? `${pendingEvents.length} pending` : undefined}>
            {events.length === 0 ? <Text style={adminLook.meta}>No events recorded</Text> : (
              <View>
                {shownEvents.map((ev) => (
                  <EventRow
                    key={ev.id}
                    item={ev}
                    onConfirm={own ? undefined : () => onConfirmEvent(ev)}
                    onDismiss={own ? undefined : () => onDismissEvent(ev)}
                  />
                ))}
                {shownEvents.length < events.length ? <Text style={[adminLook.meta, look.below]}>The newest {shownEvents.length} of {events.length} events are shown.{pendingBelow > 0 ? ` ${pendingBelow} of the others ${pendingBelow === 1 ? 'needs' : 'need'} a decision.` : ''}</Text> : null}
                {/* One button that stays: it keeps the keyboard's place, and the events to decide below the first ones are one press away. */}
                {events.length > FIRST_EVENTS ? <AdminActions style={look.below}><AdminButton icon={allEvents ? ChevronUp : ChevronDown} testID="trust-all-events" onPress={() => setAllEvents((all) => !all)}
                  label={allEvents ? `Show only the newest ${FIRST_EVENTS}` : `Show all ${events.length} events`} /></AdminActions> : null}
                {notAll ? <View style={look.below}><AdminLine testID="trust-events-cut">Only the newest {events.length} events are sent to this page. Older ones may still be waiting for a decision.</AdminLine></View> : null}
              </View>
            )}
          </AdminSection>
        </AdminScroll>
      </AdminPage>

      {restrictModal && <RestrictModal
        user={user}
        onClose={closeRestriction}
        onApply={(type, reason) => {
          if (reason && openRestriction.current === restrictModal) {
            void decide(() => applyTrustRestriction(userId, type, reason, null, context));
          }
        }}
      />}

      {/* Action-level reason prompts (confirm/dismiss events, lift caps/restrictions) */}
      <ReasonPromptModal
        visible={reasonPrompt != null}
        title={reasonPrompt?.title ?? ''}
        about={reasonPrompt?.about}
        message={reasonPrompt?.message ?? ''} confirmLabel={reasonPrompt?.title} // "Dismiss event", not "Confirm": that is the other decision about the same event
        onCancel={closePrompt}
        onSubmit={(value) => {
          if (reasonPrompt && reasonPrompt===pending.current && value.trim())
            void decide(()=>reasonPrompt.perform(value.trim()));
        }}
      />

    </>
  );
}

const look = StyleSheet.create({
  flat: { marginTop: 0 },
  wide: { flexGrow: 1 },
  below: { marginTop: space.md },
  unmeasured: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
});
