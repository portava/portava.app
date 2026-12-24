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
  submitAppeal,
  getMyAppeals,
  getMyRestrictions,
  type Appeal,
  type AppealTargetType,
  type AppealState,
  type MyRestriction,
} from '../src/services/appeals'; import { ltrInput } from '../src/i18n/direction';
import { restrictionUntilLabel } from '../src/services/appealRestrictions';
import { useNavBarScrollHandler } from '../src/hooks/useNavBarCollapse';
import { PlainBottomFiller } from '../src/hooks/useBottomInset';
import { KeyboardSafeView } from '../src/components/ui/KeyboardSafeView'; import { appLocale, codeText, formatDate, tr } from '../src/i18n/index.ts';

// ── State badge ───────────────────────────────────────────────────────────────

const STATE_CONFIG: Record<AppealState, { label: string; color: string; bg: string }> = {
  submitted:    { label: tr('profile.submitted'),    color: '#92400E', bg: '#FEF3C7' },
  under_review: { label: tr('profile.underReview'), color: '#1E40AF', bg: '#DBEAFE' },
  approved:     { label: tr('profile.approved'),     color: '#065F46', bg: '#D1FAE5' },
  denied:       { label: tr('profile.denied'),       color: '#991B1B', bg: '#FEE2E2' },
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
        <Text style={s.cardType}>{targetText(appeal.targetType)}</Text>
        <StateBadge state={appeal.state} />
      </View>
      <Text style={s.cardReason} numberOfLines={3}>{appeal.reason}</Text>
      {appeal.resolutionNote && (
        <View style={s.resolution}>
          <Text style={s.resolutionLabel}>{tr('profile.moderatorNote')}</Text>
          <Text style={s.resolutionText}>{appeal.resolutionNote}</Text>
        </View>
      )}
      <Text style={s.cardDate}>{formatDate(appeal.createdAt)}</Text>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function AppealsScreen() {
  const params = useLocalSearchParams<{
    targetType?: string;
    targetId?: string;
  }>();

  const [appeals, setAppeals]         = useState<Appeal[]>([]);
  const [loading, setLoading]         = useState(true);
  const [appealsFailed, setAppealsFailed] = useState(false);
  const [submitting, setSubmitting]   = useState(false);
  const [showForm, setShowForm]       = useState(!!params.targetType);
  // OD-TRUST-4: the person's active Trust restrictions. `null` until loaded;
  // a failed load is its own state, never shown as "no restrictions".
  const [restrictions, setRestrictions]         = useState<MyRestriction[] | null>(null);
  const [restrictionsFailed, setRestrictionsFailed] = useState(false);
  const [formTarget, setFormTarget] = useState<{ type: AppealTargetType; id: string } | null>(null);

  const [reason, setReason]           = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');

  const navBarScrollHandler = useNavBarScrollHandler();

  const targetType  = formTarget?.type ?? (params.targetType as AppealTargetType | undefined) ?? 'account_warning';
  const targetId    = formTarget?.id ?? params.targetId ?? '';

  const loadAppeals = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMyAppeals();
      if (!Array.isArray(res.appeals)) throw new Error('Appeal history unavailable'); // i18n-ignore: caught below, never shown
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
    if (reason.trim().length < 10) {
      Alert.alert(tr('profile.tooShort'), tr('profile.pleaseExplainAppealLeast10Characters'));
      return;
    }
    if (!targetId) {
      Alert.alert(tr('common.error'), tr('profile.noTargetSpecifiedPleaseGoBackTry'));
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
      setReason('');
      setEvidenceUrl('');
      setShowForm(false);
      Alert.alert(tr('profile.appealSubmitted'), tr('profile.weWillReviewAppealNotifyOutcome'));
      await load();
    } catch (e: any) {
      const code = (e as any).code;
      if (code === 'appeal_target_unavailable') {
        Alert.alert(tr('profile.notAvailableYet'), e?.message ?? tr('profile.appealingRestrictionNotAvailableYet'));
      } else if (code === 'appeal_already_active') {
        Alert.alert(tr('profile.alreadyAppealed'), tr('profile.youAlreadyHaveActiveAppealCheckBelow'));
        setShowForm(false);
        await load();
      } else {
        Alert.alert(tr('common.error'), e?.message ?? tr('profile.couldNotSubmitAppealPleaseTryAgain'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardSafeView
      style={s.container}
      contentContainerStyle={s.content}
      scrollViewProps={{ onScroll: navBarScrollHandler, scrollEventThrottle: 16 }}
    >

      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn}>
          <Text style={s.backText}>{tr('profile.back')}</Text>
        </TouchableOpacity>
        <Text style={s.title}>{tr('profile.appeals')}</Text>
        <Text style={s.subtitle}>
          {tr('profile.appealModerationDecisionWeReviewEvery')}
        </Text>
      </View>

      {/* New appeal form */}
      {showForm ? (
        <View style={s.form}>
          <Text style={s.formTitle}>
            {tr('profile.submitAppealAbout', { target: targetText(targetType) })
}
          </Text>

          <Text style={s.fieldLabel}>{tr('profile.explanation')}</Text>
          <TextInput
            style={s.textArea}
            value={reason}
            onChangeText={setReason}
            multiline
            numberOfLines={6}
            maxLength={3000}
            placeholder={tr('profile.explainWhyBelieveDecisionIncorrectInclude')}
            placeholderTextColor="#9CA3AF"
            textAlignVertical="top"
          />
          <Text style={s.charCount}>{reason.length}/3000</Text>

          <Text style={[s.fieldLabel, { marginTop: 12 }]}>{tr('profile.evidenceUrlOptional')}</Text>
          <TextInput
            style={[s.input, ltrInput()]}
            value={evidenceUrl}
            onChangeText={setEvidenceUrl}
            placeholder="https://…"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
            keyboardType="url"
          />

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={tr('profile.submitAppeal2')}
            accessibilityState={{ busy: Boolean(submitting) }}
            style={[s.submitBtn, (submitting || reason.trim().length < 10) && s.submitBtnDisabled]}
            onPress={submit}
            disabled={submitting || reason.trim().length < 10}
          >
            {submitting ? (
              <ActivityIndicator color="#FAF9F6" />
            ) : (
              <Text style={s.submitBtnText}>{tr('profile.submitAppeal2')}</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity style={s.cancelFormBtn} onPress={() => setShowForm(false)}>
            <Text style={s.cancelFormText}>{tr('common.cancel')}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity style={s.newAppealBtn} onPress={() => setShowForm(true)}>
          <Text style={s.newAppealBtnText}>{tr('profile.newAppeal')}</Text>
        </TouchableOpacity>
      )}

      {/* Active Trust restrictions: what is restricted, for how long, and how to appeal (OD-TRUST-4) */}
      {restrictionsFailed ? (
        <View style={s.historySection}>
          <Text style={s.sectionTitle}>{tr('profile.yourRestrictions')}</Text>
          <Text style={s.emptyBody}>{tr('profile.weCouldntLoadRestrictionsRightNowPlease')}</Text>
        </View>
      ) : restrictions && restrictions.length > 0 ? (
        <View style={s.historySection}>
          <Text style={s.sectionTitle}>{tr('profile.yourRestrictions')}</Text>
          {restrictions.map((r) => (
            <View key={r.id} style={s.card}>
              <Text style={s.cardReason}>{r.summary}</Text>
              <Text style={s.cardDate}>{restrictionUntilLabel(r.until)}</Text>
              <TouchableOpacity
                style={[s.newAppealBtn, { marginTop: 10, marginBottom: 0 }]}
                onPress={() => { setFormTarget({ type: 'trust_restriction', id: r.id }); setShowForm(true); }}
                accessibilityLabel={tr('profile.appealThisRestriction')}
              >
                <Text style={s.newAppealBtnText}>{tr('profile.appealThisRestriction')}</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : null}

      {/* Appeal history */}
      <View style={s.historySection}>
        <Text style={s.sectionTitle}>{tr('profile.yourAppeals')}</Text>

        {loading ? (
          <ActivityIndicator color="#11110F" style={{ marginTop: 24 }} />
        ) : appealsFailed ? (
          <View style={s.emptyState}>
            <Text style={s.emptyBody}>{tr('profile.weCouldntLoadAppealsRightNow')}</Text>
            <TouchableOpacity style={s.newAppealBtn} onPress={loadAppeals} accessibilityLabel={tr('profile.retryAppealHistory')}>
              <Text style={s.newAppealBtnText}>{tr('common.tryAgain')}</Text>
            </TouchableOpacity>
          </View>
        ) : appeals.length === 0 ? (
          <View style={s.emptyState}>
            <Text style={s.emptyIcon}>📋</Text>
            <Text style={s.emptyTitle}>{tr('profile.noAppealsYet')}</Text>
            <Text style={s.emptyBody}>
              {tr('profile.ifBelieveModerationActionMadeErrorCan')}
            </Text>
          </View>
        ) : (
          appeals.map((a) => <AppealCard key={a.id} appeal={a} />)
        )}
      </View>

      <PlainBottomFiller />

    </KeyboardSafeView>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FAF9F6' },
  content:   { padding: 20, paddingBottom: 60 },

  header:   { marginBottom: 20 },
  backBtn:  { marginBottom: 12 },
  backText: { fontSize: 16, color: '#6B7280' },
  title:    { fontSize: 24, fontWeight: '700', color: '#11110F', marginBottom: 6 },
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
  cardType:   { fontSize: 13, fontWeight: '600', color: '#11110F', textTransform: appLocale() === 'en' ? 'capitalize' : 'none' }, // Vietnamese does not write every word with a capital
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

/** What an appeal is about, as a person reads it. A kind that this version does not know is shown by its own name. */
const TARGETS: Record<string, string> = {
  post: tr('profile.appealPost'), memory: tr('profile.appealMemory'), highlight: tr('profile.appealHighlight'),
  account_warning: tr('profile.appealAccountWarning'), trust_score_event: tr('profile.appealTrustScoreEvent'),
  no_show: tr('profile.appealNoShow'), event: tr('profile.appealEvent'), event_membership: tr('profile.appealEventMembership'),
  trip: tr('profile.appealTrip'), trip_membership: tr('profile.appealTripMembership'), review: tr('profile.appealReview'),
  trust_restriction: tr('profile.appealTrustRestriction'),
};
function targetText(type: string): string {
  return TARGETS[type] ?? codeText(type);
}
