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
import { Alert, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, Clock, Search, X, type LucideIcon } from 'lucide-react-native';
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
import { KeyboardSafeView } from '../src/components/ui/KeyboardSafeView'; import { AppHeader } from '../src/components/ui/AppHeader.tsx';
import { FieldHint, FieldLabel, SettingsButton, SettingsNote, TextField } from '../src/components/settings/SettingsUI';
import { RowsWaiting } from '../src/components/compass/CompassPage';
import { Pill } from '../src/components/compass/compassLook';
import { space } from '../src/theme/tokens';
import { brand, corner, voice } from '../src/theme/brand';
import { errorCopy } from '../src/lib/errorCopy';

// ── State badge ───────────────────────────────────────────────────────────────

/** Where an appeal stands. The word says it; the mark only helps to find it again. */
const STATE_CONFIG: Record<AppealState, { label: string; Icon: LucideIcon; tone: string }> = {
  submitted:    { label: 'Submitted',    Icon: Clock,  tone: brand.ink },
  under_review: { label: 'Under Review', Icon: Search, tone: brand.ink },
  approved:     { label: 'Approved',     Icon: Check,  tone: '#25694B' },
  denied:       { label: 'Denied',       Icon: X,      tone: '#B3261E' },
};

function StateBadge({ state }: { state: AppealState }) {
  const { label, Icon, tone } = STATE_CONFIG[state] ?? STATE_CONFIG.submitted;
  return (
    <View style={s.badge}>
      <Icon size={20} strokeWidth={2.4} color={tone} />
      <Text style={[s.badgeText, { color: tone }]}>{label}</Text>
    </View>
  );
}

// ── Appeal card ───────────────────────────────────────────────────────────────

const what = (type: string) => { const words = type.replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };

function AppealCard({ appeal }: { appeal: Appeal }) {
  return (
    <View style={s.card}>
      <StateBadge state={appeal.state} />
      <Text style={s.cardMeta}>{what(appeal.targetType)} · {new Date(appeal.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</Text>
      <Text style={s.cardText} numberOfLines={6}>{appeal.reason}</Text>
      {appeal.resolutionNote && (
        <View style={s.resolution}>
          <Text style={s.resolutionLabel}>Moderator note</Text>
          <Text style={s.cardText}>{appeal.resolutionNote}</Text>
        </View>
      )}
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

  const loadRestrictions = useCallback(async () => {
    try {
      setRestrictions(await getMyRestrictions());
      setRestrictionsFailed(false);
    } catch {
      setRestrictionsFailed(true);
    }
  }, []);

  const load = useCallback(async () => {
    await loadAppeals();
    await loadRestrictions();
  }, [loadAppeals, loadRestrictions]);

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
        Alert.alert('There was a problem', errorCopy(e, 'Could not submit appeal. Please try again.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={s.container}>
    <View style={s.bar}><AppHeader variant="detail" title="Appeals" onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as never))} /></View>
    <KeyboardSafeView
      contentContainerStyle={s.content}
      scrollViewProps={{ onScroll: navBarScrollHandler, scrollEventThrottle: 16 }}
    >

      {/* What this page is for; its title stands in the bar above, clear of the clock */}
      <Text style={s.subtitle}>
        Appeal a moderation decision. We review every appeal carefully.
      </Text>

      {/* New appeal form */}
      {formTarget ? (
        <View style={s.form}>
          <Text accessibilityRole="header" style={s.sectionTitle}>
            Submit Appeal
            {` · ${formTarget.type.replace(/_/g, ' ')}`}
          </Text>

          <View style={s.field}>
            <FieldLabel right={<Text style={s.charCount}>{reason.length}/3000</Text>}>Explanation *</FieldLabel>
            <TextField
              style={s.textArea}
              value={reason}
              onChangeText={setReason}
              multiline
              numberOfLines={6}
              maxLength={3000}
              accessibilityLabel="Explanation" placeholder="Explain why you believe this decision was incorrect. Include any relevant context or details."
              textAlignVertical="top"
            />
            {reason.trim().length < 10 ? <FieldHint>Write at least 10 characters.</FieldHint> : null}
          </View>

          <View style={s.field}>
            <FieldLabel>Evidence URL (optional)</FieldLabel>
            <TextField
              value={evidenceUrl}
              onChangeText={setEvidenceUrl}
              placeholder="https://…" accessibilityLabel="Evidence URL (optional)"
              autoCapitalize="none"
              keyboardType="url"
            />
          </View>

          <View style={s.buttons}>
            <Pill tone="main" large label="Submit Appeal" accessibilityLabel="Submit Appeal" onPress={submit} busy={submitting} disabled={submitting || reason.trim().length < 10} accessibilityState={{ disabled: submitting || reason.trim().length < 10, busy: submitting }} />
            <SettingsButton label="Cancel" disabled={submitting} onPress={() => changeTarget(null)} />
          </View>
        </View>
      ) : linked ? (
        <SettingsButton tone="ink" label="+ New Appeal" onPress={() => changeTarget(linked)} />
      ) : null}

      {/* Active Trust restrictions: what is restricted, for how long, and how to appeal (OD-TRUST-4) */}
      {restrictionsFailed ? (
        <View style={s.section}>
          <Text accessibilityRole="header" style={s.sectionTitle}>Your restrictions</Text>
          <SettingsNote alert>We couldn't load your restrictions right now. Please try again shortly.</SettingsNote>
          {/* Without them nobody can appeal a restriction here. */}
          <SettingsButton small tone="ink" label="Try again" accessibilityLabel="Retry your restrictions" onPress={loadRestrictions} />
        </View>
      ) : restrictions && restrictions.length > 0 ? (
        <View style={s.section}>
          <Text accessibilityRole="header" style={s.sectionTitle}>Your restrictions</Text>
          {restrictions.map((r) => (
            <View key={r.id} style={s.card}>
              <Text style={s.restriction}>{r.summary}</Text>
              <Text style={s.cardMeta}>{restrictionUntilLabel(r.until)}</Text>
              <SettingsButton
                small
                tone="ink"
                style={s.appealIt}
                disabled={submitting}
                onPress={() => changeTarget({ type: 'trust_restriction', id: r.id })}
                label="Appeal this restriction"
              />
            </View>
          ))}
        </View>
      ) : null}

      {/* Appeal history */}
      <View style={s.section}>
        <Text accessibilityRole="header" style={s.sectionTitle}>Your Appeals</Text>

        {loading ? (
          <View style={s.waiting}><RowsWaiting label="Loading your appeals" rows={2} /></View>
        ) : appealsFailed ? (
          <View style={s.card}>
            <Text accessibilityRole="alert" style={s.restriction}>We couldn't load your appeals right now.</Text>
            <SettingsButton small tone="ink" style={s.appealIt} label="Try again" accessibilityLabel="Retry appeal history" onPress={loadAppeals} />
          </View>
        ) : appeals.length === 0 ? (
          <View style={s.card}>
            <Text style={s.restriction}>No appeals yet</Text>
            <Text style={s.cardText}>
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
  container: { flex: 1, backgroundColor: brand.paper },
  /** On a wide screen the title stands over its page, not at the edge of the window. */
  bar: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: space.xl, paddingTop: space.sm, paddingBottom: 60, gap: 40 },
  subtitle: { fontSize: 18, lineHeight: 26, letterSpacing: -0.25, color: brand.secondary },

  form: { gap: space.xl },
  field: { gap: space.sm },
  textArea: { minHeight: 168 },
  charCount: { fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'], color: brand.secondary },
  buttons: { gap: space.sm },

  section: { gap: space.md },
  sectionTitle: { ...voice.section, color: brand.ink },

  card: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: space.xl, gap: 6 },
  cardText: { fontSize: 17, lineHeight: 25, letterSpacing: -0.2, color: brand.ink },
  cardMeta: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  restriction: { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.45, color: brand.ink },
  appealIt: { marginTop: space.md },
  waiting: { backgroundColor: brand.soft, borderRadius: corner.tile },

  resolution: { backgroundColor: brand.paper, borderRadius: 18, padding: space.lg, gap: 2, marginTop: space.sm },
  resolutionLabel: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },

  badge: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  badgeText: { fontSize: 20, lineHeight: 26, fontWeight: '800', letterSpacing: -0.5 },
});
