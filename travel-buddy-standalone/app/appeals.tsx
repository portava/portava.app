/**
 * Appeals screen.
 *
 * Reached from Settings (app/settings/index.tsx pushes '/appeals') and by deep
 * link: the API server's notification handlers (src/routes/appeals.ts) send
 * `action_url: "/appeals"`. It must stay registered as a route.
 *
 * It also lists the person's active Trust restrictions with the server's
 * sentence for each, when it ends, and an "Appeal this restriction" action
 * (OD-TRUST-4; lead ruling D-24; GET /api/appeals/me/restrictions, 3933).
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  appealFromLink,
  submitAppeal,
  getMyAppeals,
  getMyRestrictions,
  type Appeal,
  type AppealTargetType,
  type AppealState,
  type MyRestriction,
} from '../src/services/appeals';
import { restrictionUntilLabel } from '../src/services/appealRestrictions';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../src/hooks/useBottomInset';
import { KeyboardSafeView } from '../src/components/ui/KeyboardSafeView'; import { AppHeader } from '../src/components/ui/AppHeader.tsx'; import { errorCopy } from '../src/lib/errorCopy';

// ── State badge ───────────────────────────────────────────────────────────────

const STATE_CONFIG: Record<AppealState, { label: string; color: string; bg: string }> = {
  submitted:    { label: 'Submitted',    color: '#92400E', bg: '#FEF3C7' },
  under_review: { label: 'Under Review', color: '#1E40AF', bg: '#DBEAFE' },
  approved:     { label: 'Approved',     color: '#065F46', bg: '#D1FAE5' },
  denied:       { label: 'Denied',       color: '#991B1B', bg: '#FEE2E2' },
};

function StateBadge({ state }: { state: AppealState }) {
  const cfg = STATE_CONFIG[state] ?? STATE_CONFIG.submitted;
  return (
    <View style={[s.badge, { backgroundColor: cfg.bg }]}>
      <Text style={[s.badgeText, { color: cfg.color }]}>{cfg.label}</Text>
    </View>
  );
}

// ── Appeal card ───────────────────────────────────────────────────────────────

function AppealCard({ appeal }: { appeal: Appeal }) {
  return (
    <View style={s.card}>
      <View style={s.cardHeader}>
        <Text style={s.cardType}>{appeal.targetType.replace(/_/g, ' ')}</Text>
        <StateBadge state={appeal.state} />
      </View>
      <Text style={s.cardReason} numberOfLines={3}>{appeal.reason}</Text>
      {appeal.resolutionNote && (
        <View style={s.resolution}>
          <Text style={s.resolutionLabel}>Moderator note</Text>
          <Text style={s.resolutionText}>{appeal.resolutionNote}</Text>
        </View>
      )}
      <Text style={s.cardDate}>{new Date(appeal.createdAt).toLocaleDateString()}</Text>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function AppealsScreen() {
  const params = useLocalSearchParams<{
    targetType?: string;
    targetId?: string;
  }>();

  const linked = appealFromLink(params.targetType, params.targetId);
  return <AppealHistory key={linked ? `${linked.type}/${linked.id}` : 'history'} linked={linked} />;
}

type Target = { type: AppealTargetType; id: string };

function AppealHistory({ linked }: { linked: Target | null }) {
  const [appeals, setAppeals]         = useState<Appeal[]>([]);
  const [loading, setLoading]         = useState(true);
  const [appealsFailed, setAppealsFailed] = useState(false);
  const [submitting, setSubmitting]   = useState(false);
  // OD-TRUST-4: the person's active Trust restrictions. `null` until loaded;
  // a failed load is its own state, never shown as "no restrictions".
  const [restrictions, setRestrictions]         = useState<MyRestriction[] | null>(null);
  const [restrictionsFailed, setRestrictionsFailed] = useState(false);
  const [formTarget, setFormTarget] = useState<Target | null>(linked);

  const [reason, setReason]           = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');

  const navBarScrollHandler = useNavBarScrollHandler();

  const changeTarget = (next: Target | null) => {
    if (next?.type === formTarget?.type && next?.id === formTarget?.id) return;
    setReason('');
    setEvidenceUrl('');
    setFormTarget(next);
  };

  const loadAppeals = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMyAppeals();
      if (!Array.isArray(res.appeals)) throw new Error('Appeal history unavailable');
      setAppeals(res.appeals);
      setAppealsFailed(false);
    } catch {
      setAppealsFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    await loadAppeals();
    try {
      setRestrictions(await getMyRestrictions());
      setRestrictionsFailed(false);
    } catch {
      setRestrictionsFailed(true);
    }
  }, [loadAppeals]);

  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    if (!formTarget || submitting) return;
    const { type: targetType, id: targetId } = formTarget;
    if (reason.trim().length < 10) {
      Alert.alert('Too short', 'Please explain your appeal in at least 10 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await submitAppeal({
        targetType,
        targetId,
        reason: reason.trim(),
        evidenceUrl: evidenceUrl.trim() || undefined,
      });
      changeTarget(null);
      Alert.alert('Appeal submitted', 'We will review your appeal and notify you of the outcome.');
      await load();
    } catch (e: any) {
      const code = (e as any).code;
      if (code === 'appeal_target_unavailable') {
        Alert.alert('Not available yet', errorCopy(e, 'This cannot be appealed here yet. Please try again later.'));
      } else if (code === 'appeal_already_active') {
        Alert.alert('Already appealed', 'You already have an active appeal for this. Check below for its status.');
        changeTarget(null);
        await load();
      } else {
        Alert.alert('Error', errorCopy(e, 'Could not submit appeal. Please try again.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={s.container}>
    <AppHeader variant="detail" title="Appeals" onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as never))} />
    <KeyboardSafeView
      contentContainerStyle={s.content}
      scrollViewProps={{ onScroll: navBarScrollHandler, scrollEventThrottle: 16 }}
    >

      {/* What this page is for; its title stands in the bar above, clear of the clock */}
      <View style={s.header}>
        <Text style={s.subtitle}>
          Appeal a moderation decision — we review every appeal carefully.
        </Text>
      </View>

      {/* New appeal form */}
      {formTarget ? (
        <View style={s.form}>
          <Text style={s.formTitle}>
            Submit Appeal
            {` · ${formTarget.type.replace(/_/g, ' ')}`}
          </Text>

          <Text style={s.fieldLabel}>Explanation *</Text>
          <TextInput
            style={s.textArea}
            value={reason}
            onChangeText={setReason}
            multiline
            numberOfLines={6}
            maxLength={3000}
            accessibilityLabel="Explanation" placeholder="Explain why you believe this decision was incorrect. Include any relevant context or details."
            placeholderTextColor="#9CA3AF"
            textAlignVertical="top"
          />
          <Text style={s.charCount}>{reason.length}/3000</Text>

          <Text style={[s.fieldLabel, { marginTop: 12 }]}>Evidence URL (optional)</Text>
          <TextInput
            style={s.input}
            value={evidenceUrl}
            onChangeText={setEvidenceUrl}
            placeholder="https://…" accessibilityLabel="Evidence URL (optional)"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
            keyboardType="url"
          />

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Submit Appeal"
            accessibilityState={{ busy: Boolean(submitting) }}
            style={[s.submitBtn, (submitting || reason.trim().length < 10) && s.submitBtnDisabled]}
            onPress={submit}
            disabled={submitting || reason.trim().length < 10}
          >
            {submitting ? (
              <ActivityIndicator color="#FAF9F6" />
            ) : (
              <Text style={s.submitBtnText}>Submit Appeal</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity accessibilityRole="button" style={s.cancelFormBtn} disabled={submitting} onPress={() => changeTarget(null)}>
            <Text style={s.cancelFormText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      ) : linked ? (
        <TouchableOpacity style={s.newAppealBtn} accessibilityRole="button" onPress={() => changeTarget(linked)}>
          <Text style={s.newAppealBtnText}>+ New Appeal</Text>
        </TouchableOpacity>
      ) : null}

      {/* Active Trust restrictions: what is restricted, for how long, and how to appeal (OD-TRUST-4) */}
      {restrictionsFailed ? (
        <View style={s.historySection}>
          <Text style={s.sectionTitle}>Your restrictions</Text>
          <Text style={s.emptyBody}>We couldn't load your restrictions right now. Please try again shortly.</Text>
        </View>
      ) : restrictions && restrictions.length > 0 ? (
        <View style={s.historySection}>
          <Text style={s.sectionTitle}>Your restrictions</Text>
          {restrictions.map((r) => (
            <View key={r.id} style={s.card}>
              <Text style={s.cardReason}>{r.summary}</Text>
              <Text style={s.cardDate}>{restrictionUntilLabel(r.until)}</Text>
              <TouchableOpacity
                style={[s.newAppealBtn, { marginTop: 10, marginBottom: 0 }]}
                disabled={submitting}
                accessibilityRole="button"
                onPress={() => changeTarget({ type: 'trust_restriction', id: r.id })}
                accessibilityLabel="Appeal this restriction"
              >
                <Text style={s.newAppealBtnText}>Appeal this restriction</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : null}

      {/* Appeal history */}
      <View style={s.historySection}>
        <Text style={s.sectionTitle}>Your Appeals</Text>

        {loading ? (
          <ActivityIndicator color="#11110F" style={{ marginTop: 24 }} />
        ) : appealsFailed ? (
          <View style={s.emptyState}>
            <Text style={s.emptyBody}>We couldn't load your appeals right now.</Text>
            <TouchableOpacity accessibilityRole="button" style={s.newAppealBtn} onPress={loadAppeals} accessibilityLabel="Retry appeal history">
              <Text style={s.newAppealBtnText}>Try again</Text>
            </TouchableOpacity>
          </View>
        ) : appeals.length === 0 ? (
          <View style={s.emptyState}>
            <Text style={s.emptyIcon}>📋</Text>
            <Text style={s.emptyTitle}>No appeals yet</Text>
            <Text style={s.emptyBody}>
              To appeal a decision, open its notification or choose an active restriction.
            </Text>
          </View>
        ) : (
          appeals.map((a) => <AppealCard key={a.id} appeal={a} />)
        )}
      </View>

      <PlainBottomFiller />

    </KeyboardSafeView>
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F6' },
  content:   { padding: 20, paddingBottom: 60 },

  header:   { marginBottom: 20 },
  subtitle: { fontSize: 14, color: '#6B7280', lineHeight: 20 },

  form:       {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 16,
    marginBottom: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  formTitle:  { fontSize: 16, fontWeight: '700', color: '#11110F', marginBottom: 14 },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: '#374151', marginBottom: 6 },
  textArea:   {
    borderWidth: 1,
    borderColor: '#E8E5DE',
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: '#11110F',
    minHeight: 140,
    backgroundColor: '#FAF9F6',
  },
  input:      {
    borderWidth: 1,
    borderColor: '#E8E5DE',
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: '#11110F',
    backgroundColor: '#FAF9F6',
  },
  charCount:  { fontSize: 11, color: '#9CA3AF', textAlign: 'right', marginTop: 4 },

  submitBtn:          {
    backgroundColor: '#11110F',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 16,
  },
  submitBtnDisabled:  { opacity: 0.4 },
  submitBtnText:      { color: '#FAF9F6', fontSize: 15, fontWeight: '700' },
  cancelFormBtn:      { alignItems: 'center', paddingVertical: 10, marginTop: 4 },
  cancelFormText:     { fontSize: 14, color: '#6B7280' },

  newAppealBtn:     {
    borderWidth: 1,
    borderColor: '#11110F',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 20,
  },
  newAppealBtnText: { fontSize: 14, fontWeight: '600', color: '#11110F' },

  historySection: { marginTop: 8 },
  sectionTitle:   { fontSize: 16, fontWeight: '700', color: '#11110F', marginBottom: 12 },

  card:       {
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 14,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  cardType:   { fontSize: 13, fontWeight: '600', color: '#11110F', textTransform: 'capitalize' },
  cardReason: { fontSize: 13, color: '#374151', lineHeight: 18, marginBottom: 8 },
  cardDate:   { fontSize: 11, color: '#9CA3AF', marginTop: 4 },

  resolution:      {
    backgroundColor: '#F0FDF4',
    borderRadius: 6,
    padding: 10,
    marginBottom: 6,
  },
  resolutionLabel: { fontSize: 11, fontWeight: '600', color: '#065F46', marginBottom: 3 },
  resolutionText:  { fontSize: 13, color: '#065F46', lineHeight: 17 },

  badge:     {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgeText: { fontSize: 11, fontWeight: '700' },

  emptyState: { alignItems: 'center', paddingVertical: 40 },
  emptyIcon:  { fontSize: 40, marginBottom: 12 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: '#11110F', marginBottom: 6 },
  emptyBody:  { fontSize: 13, color: '#6B7280', textAlign: 'center', lineHeight: 18, maxWidth: 280 },
});
