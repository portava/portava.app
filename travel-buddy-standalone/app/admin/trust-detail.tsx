import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Modal, DraftInput } from '../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../src/components/ui/ClockRoom.tsx'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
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
import { ReasonPromptModal } from '../../src/components/ReasonPromptModal';

const LEVEL_COLORS: Record<string, string> = {
  new_traveler:      '#9CA3AF',
  building_trust:    '#F59E0B',
  reliable_traveler: '#3B82F6',
  trusted_traveler:  '#8B5CF6',
  highly_trusted:    '#10B981',
  city_trusted:      '#F97316',
};

const RESTRICTION_TYPES = [
  { value: 'hosting',              label: '🏠 Hosting' },
  { value: 'private_plan_access',  label: '🔒 Private Plans' },
  { value: 'messaging',            label: '💬 Messaging' },
  { value: 'location_plan_join',   label: '📍 Location Plans' },
];

const CAT_SHORT: Record<string, string> = {
  plan_attendance:    'Attend',
  host_quality:       'Host',
  communication:      'Comms',
  respect_safety:     'Safety',
  location_honesty:   'GPS',
  content_quality:    'Content',
  community_value:    'Community',
  guide_accuracy:     'Guide',
  passport_authenticity: 'Passport',
};

// ── Score bar ─────────────────────────────────────────────────────────────────

function ScoreBar({ label, score }: { label: string; score: number | null }) {
  if (score===null) return <View style={s.scoreRow}>
    <Text style={s.scoreLabel}>{label}</Text><Text>Not measured</Text>
  </View>;
  const pct = Math.max(0, Math.min(100, score));
  const color = pct >= 65 ? '#10B981' : pct >= 40 ? '#F59E0B' : '#EF4444';
  return (
    <View style={s.scoreRow}>
      <Text style={s.scoreLabel}>{label}</Text>
      <View style={s.barTrack}>
        <View style={[s.barFill, { width: `${pct}%` as any, backgroundColor: color }]} />
      </View>
      <Text style={[s.scoreNum, { color }]}>{pct.toFixed(0)}</Text>
    </View>
  );
}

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
  const statusColor = isPending ? '#F59E0B'
    : item.status === 'confirmed' ? '#10B981'
    : item.status === 'dismissed' ? '#9CA3AF'
    : '#6B7280';

  return (
    <View style={s.eventRow}>
      <View style={s.eventTop}>
        <Text style={s.eventType}>{item.event_type}</Text>
        <View style={[s.badge, { borderColor: statusColor, backgroundColor: statusColor + '22' }]}>
          <Text style={[s.badgeText, { color: statusColor }]}>{item.status}</Text>
        </View>
      </View>
      <Text style={s.eventMeta}>
        {CAT_SHORT[item.category] ?? item.category} · {item.delta > 0 ? '+' : ''}{item.delta} · {item.severity}
      </Text>
      <Text style={s.eventDate}>{new Date(item.created_at).toLocaleDateString()}</Text>
      {isPending && onConfirm && onDismiss && (
        <View style={s.eventActions}>
          <TouchableOpacity accessibilityRole="button" style={s.confirmBtn} onPress={onConfirm}>
            <Text style={s.confirmBtnText}>Confirm</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" style={s.dimissBtn} onPress={onDismiss}>
            <Text style={s.dimissBtnText}>Dismiss</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

// ── Restrict modal ────────────────────────────────────────────────────────────

function RestrictModal({onClose,onApply}:{
  onClose:()=>void;
  onApply:(type:string,reason:string)=>void;
}) {
  const insets = useSafeAreaInsets(); const [type,setType]=useState('hosting');
  const [reason,setReason]=useState('');

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet ground="#fff" />
      <View style={s.modalContainer}>
        <View style={s.modalHeader}>
          <Text style={s.modalTitle}>Apply Restriction</Text>
          <TouchableOpacity accessibilityRole="button" onPress={onClose}><Text style={s.modalClose}>Cancel</Text></TouchableOpacity>
        </View>

        <FormScrollView sheetTop={insets.top} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 16, gap: 16 }}>
          <Text style={s.fieldLabel}>Restriction Type</Text>
          {RESTRICTION_TYPES.map((rt) => (
            <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: type === rt.value }}
              key={rt.value}
              style={[s.typeChip, type === rt.value && s.typeChipActive]}
              onPress={() => setType(rt.value)}
            >
              <Text style={[s.typeChipText, type === rt.value && s.typeChipTextActive]}>{rt.label}</Text>
            </TouchableOpacity>
          ))}

          <Text style={[s.fieldLabel, { marginTop: 8 }]}>Reason (required)</Text>
          <DraftInput
            style={s.textArea}
            value={reason}
            onChangeText={setReason}
            multiline
            numberOfLines={4}
            placeholder="Explain why this restriction is being applied…" accessibilityLabel="Reason (required)"
            placeholderTextColor="#9CA3AF"
          />

          <TouchableOpacity accessibilityRole="button"
            testID="trust-apply-restriction"
            style={[s.applyBtn, !reason.trim() && s.applyBtnDisabled]}
            onPress={()=>onApply(type,reason.trim())}
            disabled={!reason.trim()}
          >
            <Text style={s.applyBtnText}>Apply Restriction</Text>
          </TouchableOpacity>
        </FormScrollView>
      </View>
    </Modal>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function TrustDetailScreen() {
  return <ReportQueueGate queue={DetailPage}/>;
}
function DetailPage({operator}:ReportQueueProps) {
  const { userId } = useLocalSearchParams<{userId:string}>();
  if (!userId || typeof userId!=='string') return <Text accessibilityRole="alert">Select a review to open its record.</Text>;
  return <FocusedAdminRecord key={userId} operator={operator}>
    {context=><TrustRecord userId={userId} context={context}/>}
  </FocusedAdminRecord>;
}

type ReviewAction = {
  title:string;
  message:string;
  perform:(reason:string)=>Promise<unknown>;
};

function TrustRecord({userId,context}:{userId:string;context:Required<OwnedApiContext>}) {
  const insets = useSafeAreaInsets();
  const [detail,setDetail] = useState<TrustUserDetail|null>(null);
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
    ask({title:'Confirm Event',message:'Enter reason for confirming this event:',
      perform:reason=>confirmTrustEvent(event.id,reason,context)});
  }
  function onDismissEvent(event:TrustEvent) {
    ask({title:'Dismiss Event',message:'Enter reason for dismissing this event:',
      perform:reason=>dismissTrustEvent(event.id,reason,context)});
  }
  function onLiftCap(cap:TrustCap) {
    if (cap.reasonCode!=='admin_override') return;
    ask({title:'Lift Cap',message:`Remove the ${cap.category} cap (ceiling: ${cap.ceilingScore})?`,
      perform:reason=>liftTrustCap(userId,cap.id,reason,context)});
  }
  function onLiftRestriction(restriction:TrustRestriction) {
    ask({title:'Lift Restriction',message:`Lift ${restriction.restriction_type} restriction?`,
      perform:reason=>liftTrustRestriction(restriction.id,userId,reason,context)});
  }

  // Access gate — shown before any private trust data is loaded.
  // The early return here guarantees `accessReason` is non-null for all code below.
  if (!accessReason) {
    return (
      <View style={s.container}>
        <ReasonPromptModal
          visible
          title="Enter access reason"
          message="Provide a reason for accessing this user's private trust profile. This is logged for the admin audit trail."
          placeholder="Reason for access…"
          confirmLabel="Access record"
          onCancel={() => returnToPreviousScreen('/admin/trust-reviews')}
          onSubmit={(reason) => { if (context.isCurrent() && reason.trim()) setAccessReason(reason.trim()); }}
        />
      </View>
    );
  }

  if (loading) {
    return <View style={s.centered}><ActivityIndicator size="large" color="#3B82F6" /></View>;
  }

  if (error || !detail) {
    return (
      <View
        style={s.centered}
        testID="trust-detail-error"
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
      >
        <Text style={s.errorText}>{error ?? 'Not found'}</Text>
        <TouchableOpacity accessibilityRole="button" style={s.retryBtn} onPress={() => void load()}>
          <Text style={s.retryText}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const { profile, caps, restrictions, events, openReviews } = detail;
  const levelColor = LEVEL_COLORS[profile?.public_level ?? ''] ?? '#9CA3AF';
  const pendingEvents = events.filter((e) => e.status === 'pending_review');
  const activeRestrictions = restrictions.filter((r) => !r.lifted_at);
  const own = context.owner.ownerId === userId; // the server refuses these decisions too (lib/adminOwnCases.ts)

  return (
    <>
      <ScrollView style={[s.container, { paddingTop: insets.top }]} contentContainerStyle={{ paddingBottom: 48 }}>

        {/* ── Header ── */}
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" style={s.backBtn} onPress={() => returnToPreviousScreen('/admin/trust-reviews')} hitSlop={8}>
            <ArrowLeft size={20} color="#111827" />
          </Pressable>
          <Text style={s.userId} numberOfLines={1}>{userId}</Text>
          <View style={[s.levelBadge, { backgroundColor: levelColor + '22', borderColor: levelColor }]}>
            <Text style={[s.levelText, { color: levelColor }]}>
              {profile?.public_level?.replace('_', ' ') ?? 'Unknown'}
            </Text>
          </View>
          <Text style={s.overallScore}>
            Overall: <Text style={{ fontWeight: '700' }}>{profile?.overall_score?.toFixed(1) ?? '—'}</Text>
          </Text>
        </View>

        {own ? <View style={s.section}><Text style={s.emptyText}>This is your own trust score. Another administrator has to decide its entries and caps.</Text></View> : null}

        {/* ── Quick actions ── */}
        <View style={s.quickActions}>
          <TouchableOpacity accessibilityRole="button" style={s.actionBtn} onPress={startRestriction}>
            <Text style={s.actionBtnText}>+ Restriction</Text>
          </TouchableOpacity>
        </View>

        {/* ── Category scores ── */}
        {profile && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Category Scores</Text>
            {Object.entries(profile.categories ?? {}).map(([cat, score]) => (
              <ScoreBar key={cat} label={CAT_SHORT[cat] ?? cat} score={score} />
            ))}
          </View>
        )}

        {/* ── Active caps ── */}
        {caps.length > 0 && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Active Caps ({caps.length})</Text>
            {caps.map((cap) => (
              <View key={cap.id} style={s.capRow}>
                <View style={{ flex: 1 }}>
                  <Text style={s.capCat}>{CAT_SHORT[cap.category] ?? cap.category}</Text>
                  <Text style={s.capDetail}>ceiling {cap.ceilingScore} · {cap.reasonCode}</Text>
                  {cap.expiresAt && (
                    <Text style={s.capExpiry}>expires {new Date(cap.expiresAt).toLocaleDateString()}</Text>
                  )}
                </View>
                {cap.reasonCode==='admin_override' && !own && (
                  <TouchableOpacity accessibilityRole="button" style={s.liftBtn} onPress={()=>onLiftCap(cap)}>
                    <Text style={s.liftBtnText}>Lift</Text>
                  </TouchableOpacity>
                )}
              </View>
            ))}
          </View>
        )}

        {/* ── Active restrictions ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>Restrictions ({activeRestrictions.length})</Text>
          {activeRestrictions.length > 0 && own
            ? <Text style={s.emptyText}>{activeRestrictions.length === 1 ? 'This is a restriction' : 'These are restrictions'} of your own. Another administrator has to lift {activeRestrictions.length === 1 ? 'it' : 'them'}.</Text> : null}
          {activeRestrictions.length === 0 ? (
            <Text style={s.emptyText}>None active</Text>
          ) : (
            activeRestrictions.map((r) => (
              <View key={r.id} style={s.restrictRow}>
                <View style={{ flex: 1 }}>
                  <Text style={s.restrictType}>{r.restriction_type.replace('_', ' ')}</Text>
                  <Text style={s.restrictReason} numberOfLines={2}>{r.reason}</Text>
                  {r.expires_at && (
                    <Text style={s.restrictExpiry}>expires {new Date(r.expires_at).toLocaleDateString()}</Text>
                  )}
                </View>
                {!own ? <TouchableOpacity accessibilityRole="button" style={s.liftBtn} onPress={()=>onLiftRestriction(r)}>
                  <Text style={s.liftBtnText}>Lift</Text>
                </TouchableOpacity> : null}
              </View>
            ))
          )}
        </View>

        {/* ── Open reviews ── */}
        {openReviews.length > 0 && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Open Reviews ({openReviews.length})</Text>
            {openReviews.map((r) => (
              <View key={r.id} style={s.reviewRow}>
                <Text style={s.reviewType}>{r.review_type}</Text>
                <View style={[s.badge, { borderColor: '#F59E0B', backgroundColor: '#FEF3C722' }]}>
                  <Text style={[s.badgeText, { color: '#F59E0B' }]}>{r.status}</Text>
                </View>
              </View>
            ))}
          </View>
        )}

        {/* ── Pending events ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>
            Events{pendingEvents.length > 0 ? ` · ${pendingEvents.length} pending` : ''}
          </Text>
          {events.length === 0 ? (
            <Text style={s.emptyText}>No events recorded</Text>
          ) : (
            events.slice(0, 20).map((ev) => (
              <EventRow
                key={ev.id}
                item={ev}
                onConfirm={own ? undefined : () => onConfirmEvent(ev)}
                onDismiss={own ? undefined : () => onDismissEvent(ev)}
              />
            ))
          )}
        </View>

      </ScrollView>

      {restrictModal && <RestrictModal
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
        message={reasonPrompt?.message ?? ''}
        onCancel={closePrompt}
        onSubmit={(value) => {
          if (reasonPrompt && reasonPrompt===pending.current && value.trim())
            void decide(()=>reasonPrompt.perform(value.trim()));
        }}
      />

    </>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F9FAFB' },
  centered:  { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  errorText: { color: '#EF4444', textAlign: 'center', marginBottom: 12 },
  retryBtn:  { backgroundColor: '#3B82F6', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 8 },
  retryText: { color: '#fff', fontWeight: '600' },

  header:      { padding: 16, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  backBtn:     { padding: 4, marginBottom: 8 },
  userId:      { fontSize: 13, color: '#6B7280', marginBottom: 6 },
  levelBadge:  { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, borderWidth: 1, marginBottom: 6 },
  levelText:   { fontSize: 13, fontWeight: '700', textTransform: 'capitalize' },
  overallScore:{ fontSize: 14, color: '#374151' },

  quickActions: { flexDirection: 'row', padding: 12, gap: 8 },
  actionBtn:    { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: '#3B82F6' },
  actionBtnText:{ color: '#fff', fontWeight: '600', fontSize: 13 },

  section:      { backgroundColor: '#fff', marginTop: 12, marginHorizontal: 16, borderRadius: 12, padding: 14, overflow: 'hidden' },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: '#374151', marginBottom: 10 },
  emptyText:    { fontSize: 13, color: '#9CA3AF', textAlign: 'center', paddingVertical: 8 },

  scoreRow:    { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  scoreLabel:  { width: 68, fontSize: 12, color: '#6B7280' },
  barTrack:    { flex: 1, height: 6, backgroundColor: '#F3F4F6', borderRadius: 3, overflow: 'hidden', marginHorizontal: 8 },
  barFill:     { height: '100%', borderRadius: 3 },
  scoreNum:    { width: 28, fontSize: 12, fontWeight: '600', textAlign: 'right' },

  capRow:      { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#F9FAFB' },
  capCat:      { fontSize: 13, fontWeight: '600', color: '#111827' },
  capDetail:   { fontSize: 12, color: '#6B7280', marginTop: 1 },
  capExpiry:   { fontSize: 11, color: '#F59E0B', marginTop: 1 },

  restrictRow:   { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#F9FAFB' },
  restrictType:  { fontSize: 13, fontWeight: '600', color: '#111827', textTransform: 'capitalize' },
  restrictReason:{ fontSize: 12, color: '#6B7280', marginTop: 1 },
  restrictExpiry:{ fontSize: 11, color: '#F59E0B', marginTop: 1 },

  liftBtn:         { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: '#D1D5DB', backgroundColor: '#F9FAFB', marginLeft: 8 },
  liftBtnDisabled: { opacity: 0.5 },
  liftBtnText:     { fontSize: 12, color: '#374151', fontWeight: '600' },

  reviewRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6, borderTopWidth: 1, borderTopColor: '#F9FAFB' },
  reviewType:{ fontSize: 13, color: '#374151' },

  eventRow:    { paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#F9FAFB' },
  eventTop:    { flexDirection: 'row', alignItems: 'center', marginBottom: 2 },
  eventType:   { flex: 1, fontSize: 13, fontWeight: '600', color: '#111827' },
  eventMeta:   { fontSize: 12, color: '#6B7280' },
  eventDate:   { fontSize: 11, color: '#9CA3AF', marginTop: 1 },
  eventActions:{ flexDirection: 'row', marginTop: 8, gap: 8 },
  confirmBtn:  { flex: 1, paddingVertical: 7, borderRadius: 6, backgroundColor: '#DCFCE7', alignItems: 'center', borderWidth: 1, borderColor: '#10B981' },
  confirmBtnText:{ fontSize: 13, color: '#065F46', fontWeight: '600' },
  dimissBtn:   { flex: 1, paddingVertical: 7, borderRadius: 6, backgroundColor: '#F3F4F6', alignItems: 'center' },
  dimissBtnText: { fontSize: 13, color: '#374151', fontWeight: '600' },

  badge:     { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, borderWidth: 1 },
  badgeText: { fontSize: 11, fontWeight: '600' },

  modalContainer: { flex: 1, backgroundColor: '#fff' },
  modalHeader:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  modalTitle:     { fontSize: 18, fontWeight: '700', color: '#111827' },
  modalClose:     { fontSize: 15, color: '#3B82F6' },

  fieldLabel:  { fontSize: 13, fontWeight: '600', color: '#374151', marginBottom: 6 },
  typeChip:    { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#E5E7EB', marginBottom: 6 },
  typeChipActive:    { borderColor: '#3B82F6', backgroundColor: '#EFF6FF' },
  typeChipText:      { fontSize: 14, color: '#374151' },
  typeChipTextActive:{ color: '#3B82F6', fontWeight: '600' },
  textArea:    { borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 8, padding: 10, height: 100, fontSize: 14, color: '#111827', textAlignVertical: 'top' },
  applyBtn:         { backgroundColor: '#EF4444', paddingVertical: 12, borderRadius: 8, alignItems: 'center' },
  applyBtnDisabled: { backgroundColor: '#FCA5A5' },
  applyBtnText:     { color: '#fff', fontSize: 15, fontWeight: '700' },
});
