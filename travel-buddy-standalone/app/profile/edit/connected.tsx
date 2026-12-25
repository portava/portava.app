/**
 * Connected Features — Telegraph smart-suggestion toggles, Rent a Buddy,
 * admin rows, Tag Permissions, and Preferred Translation Language.
 *
 * Toggles + radio + language save IMMEDIATELY on change with inline feedback
 * (no page-level form). This differs from the legacy monolith, which batched
 * tagPermission + language on a Save button — see report note. Telegraph and
 * account/AI wiring is preserved verbatim from app/settings/index.tsx.
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  View, Text, Pressable, Modal, FlatList, ActivityIndicator, Alert, StyleSheet,
} from 'react-native'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { router } from 'expo-router';
import { useSession } from '../../../src/context/SessionContext';
import { usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey.ts';
import { Check, TriangleAlert, X } from 'lucide-react-native';
import { supabase } from '../../../src/lib/supabase';
import { adminGet } from '../../../src/services/adminApi';
import {
  applyDriftLoadResult,
  driftCount,
  type SchemaDriftReport,
} from '../../../src/screens/admin/schemaDrift.machine';
import {
  SettingsScreen, SettingsSection, SettingsRow, SettingsDivider, ToggleRow,
} from '../../../src/components/settings/SettingsUI';
import { ErrorState } from '../../../src/components/ui/ErrorState';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t, icon, dot} from '../../../src/theme/tokens';
import { useTelegraphSettings } from '../../../src/components/settings/TelegraphSettings.tsx';
import {
  getTagPermission, updateTagPermission,
  type TagPermission, tagPermissionOptions, fetchPendingTags, withoutPendingTag, type PendingTag,
} from '../../../src/services/tagging'; import { PendingTagInbox } from '../../../src/components/PendingTagInbox';
import { useLanguagePreference } from '../../../src/context/LanguagePreferenceContext';
import { useRentABuddyFlag } from '../../../src/hooks/useRentABuddyFlag'; import { errorCopy } from '../../../src/lib/errorCopy.ts'; import { tr } from '../../../src/i18n/index.ts';

// Language options + label — copied verbatim from the legacy monolith.
const LANGUAGE_OPTIONS: { code: string; label: string }[] = [
  { code: 'en', label: tr('profile.english') },
  { code: 'es', label: tr('profile.spanish') },
  { code: 'fr', label: tr('profile.french') },
  { code: 'de', label: tr('profile.german') },
  { code: 'pt', label: tr('profile.portuguese') },
  { code: 'it', label: tr('profile.italian') },
  { code: 'nl', label: tr('profile.dutch') },
  { code: 'sv', label: tr('profile.swedish') },
  { code: 'pl', label: tr('profile.polish') },
  { code: 'ru', label: tr('profile.russian') },
  { code: 'tr', label: tr('profile.turkish') },
  { code: 'ar', label: tr('profile.arabic') },
  { code: 'hi', label: tr('profile.hindi') },
  { code: 'ja', label: tr('profile.japanese') },
  { code: 'ko', label: tr('profile.korean') },
  { code: 'zh', label: tr('profile.chineseSimplified') },
  { code: 'th', label: tr('profile.thai') },
  { code: 'vi', label: tr('profile.vietnamese') },
  { code: 'id', label: tr('profile.indonesian') },
  { code: 'tl', label: tr('profile.filipino') },
];

function languageLabel(code: string | null): string {
  if (!code) return tr('profile.sameAsMessageSettings');
  return LANGUAGE_OPTIONS.find((l) => l.code === code)?.label ?? code;
}

// ── Schema drift warning (cached check, fetched once per screen visit) ────────

/** Fetch the cached drift report (no ?refresh — never triggers a live probe). */
async function fetchCachedDriftReport(): Promise<SchemaDriftReport | null> {
  const res = await adminGet<unknown>('/api/admin/health/schema-drift');
  if (!res.ok) return null;
  const { report } = applyDriftLoadResult({ ok: true, data: res.data });
  return report;
}

export default function ConnectedFeaturesScreen() {
  const { userId } = useSession();
  const scope = usePrivateSurfaceKey();
  return <ViewerConnected key={JSON.stringify([scope,userId])} userId={userId} />;
}

function ViewerConnected({userId}: {userId:string | null}) {
  const { enabled: rentBuddyEnabled } = useRentABuddyFlag();
  const { preferredLanguage, unread: languageUnread, reload: reloadLanguage, updateLanguage } = useLanguagePreference();

  const [isAdmin, setIsAdmin] = useState(false);
  const [driftReport, setDriftReport] = useState<SchemaDriftReport | null>(null);

  const chat = useTelegraphSettings(userId);

  // Tag permission
  const [tagPermission, setTagPermission] = useState<TagPermission>('anyone');
  const [tagUnread, setTagUnread] = useState(false);
  const [tagAttempt, setTagAttempt] = useState(0);
  const [tagLoading, setTagLoading] = useState(true);
  const [tagBusy, setTagBusy] = useState(false);
  // census-discovery §95 (DV-76, §81.4 R3): "Ask me first" only when the server offers it.
  const [approvalAvailable, setApprovalAvailable] = useState(false);
  const [pendingTags, setPendingTags] = useState<PendingTag[]>([]);

  // Language picker modal
  const [langPickerVisible, setLangPickerVisible] = useState(false);
  const [langBusy, setLangBusy] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const userId = data.session?.user?.id;
      if (!userId) return;
      supabase.from('profiles').select('role').eq('id', userId).maybeSingle().then(({ data: p }) => {
        if ((p as any)?.role === 'admin') setIsAdmin(true);
      });
    });
  }, []);

  // Once we know the viewer is an admin, fetch the CACHED drift status once
  // per screen visit so the Admin section can warn proactively.
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    fetchCachedDriftReport().then((report) => {
      if (alive) setDriftReport(report);
    });
    return () => { alive = false; };
  }, [isAdmin]);

  useEffect(() => {
    let alive = true;
    setTagLoading(true);
    getTagPermission().then((res) => {
      if (!alive) return;
      if (res.ok && res.data) setTagPermission(res.data.tagPermission);
      setTagUnread(!res.ok || !res.data);
      setTagLoading(false);
    });
    fetchPendingTags().then((r) => {
      if (!alive || r.status !== 'ok') return;   // disabled or unreadable: the four options, no inbox
      setApprovalAvailable(true);
      setPendingTags(r.tags);
    });
    return () => { alive = false; };
  }, [tagAttempt]);

  const handleTagPermission = useCallback(async (next: TagPermission) => {
    if (next === tagPermission) return;
    const prev = tagPermission;
    setTagPermission(next);
    setTagBusy(true);
    const res = await updateTagPermission(next);
    setTagBusy(false);
    if (!res.ok) {
      setTagPermission(prev);
      Alert.alert(tr('common.error'), errorCopy(res.error, tr('profile.couldNotUpdateTagPermissionTryAgain')));
    }
  }, [tagPermission]);

  const handleSelectLanguage = useCallback(async (code: string | null) => {
    setLangPickerVisible(false);
    if (code === (preferredLanguage ?? null)) return;
    setLangBusy(true);
    const res = await updateLanguage(code);
    setLangBusy(false);
    if (!res.ok) {
      Alert.alert(tr('common.error'), errorCopy(res.message, tr('profile.couldNotUpdateTranslationLanguageTry')));
    }
  }, [preferredLanguage, updateLanguage]);

  return (
    <SettingsScreen title={tr('profile.connectedFeatures')} subtitle={tr('profile.telegraphTagsTranslation')}>
      {/* Telegraph smart-suggestion toggles */}
      <SettingsSection
        title={tr('profile.telegraph')}
        subtitle={tr('profile.smartSuggestionsAppearAboveComposer')}
      >
        {chat.status}
        {chat.settings && <>
          <ToggleRow
            title={tr('profile.directMessages')}
            subtitle={tr('profile.showSuggestions11Chats')}
            value={chat.settings.show_telegraph_dm}
            disabled={chat.disabled}
            onValueChange={(v) => chat.change?.('show_telegraph_dm', v)}
          />
          <SettingsDivider />
          <ToggleRow
            title={tr('profile.tripChats')}
            subtitle={tr('profile.showSuggestionsTripGroupChats')}
            value={chat.settings.show_telegraph_trip}
            disabled={chat.disabled}
            onValueChange={(v) => chat.change?.('show_telegraph_trip', v)}
          />
          <SettingsDivider />
          <ToggleRow
            title={tr('profile.circleChats')}
            subtitle={tr('profile.showSuggestionsCircleGroupChats')}
            value={chat.settings.show_telegraph_circle}
            disabled={chat.disabled}
            onValueChange={(v) => chat.change?.('show_telegraph_circle', v)}
          />
        </>}
      </SettingsSection>

      {/* Rent a Buddy — only when flag enabled */}
      {rentBuddyEnabled && (
        <SettingsSection title={tr('profile.rentABuddy')}>
          <SettingsRow
            title={tr('profile.rentABuddy')}
            subtitle={tr('profile.manageBuddyProfileReadiness')}
            onPress={() => router.push('/(rent-a-buddy)/become' as any)}
          />
        </SettingsSection>
      )}

      {/* Admin — gated exactly as settings/index does */}
      {isAdmin && (
        <SettingsSection title={tr('profile.admin')}>
          <SettingsRow
            title={tr('profile.aiVisuals')}
            subtitle={tr('profile.visualGenerationDashboardModeration')}
            onPress={() => router.push('/admin/visuals' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.featureFlags')}
            onPress={() => router.push('/admin/feature-flags' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.schemaDrift')}
            subtitle={
              driftReport?.status === 'drift'
                ? tr('profile.driftDetectedMissingObjects', { count: driftCount(driftReport) })
                : tr('profile.databaseHealthVsMigrations')
            }
            onPress={() => router.push('/admin/schema-drift' as any)}
            right={
              driftReport?.status === 'drift' ? (
                <View style={styles.driftBadge} testID="schema-drift-warning">
                  <TriangleAlert size={14} color={PP.paper} />
                  <Text style={styles.driftBadgeText}>{driftCount(driftReport)}</Text>
                </View>
              ) : undefined
            }
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.handlePosts', { handle: '@Portava' })}
            subtitle={tr('profile.createScheduleCuratedTravelContent')}
            onPress={() => router.push('/admin/portava-posts' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.placeMismatchReports')}
            subtitle={tr('profile.reviewActionWrongPlaceReports')}
            onPress={() => router.push('/admin/place-mismatch-reports' as any)}
          />
          <SettingsDivider /><SettingsRow title={tr('profile.testingConsole')} subtitle={tr('profile.gemReviewGuidesLiveScopesStampsAirports')} onPress={() => router.push('/admin/console' as any)} /><SettingsDivider />
          <SettingsRow
            title={tr('profile.stampStudio')}
            subtitle={tr('profile.stampCatalogQueueReconciler')}
            onPress={() => router.push('/admin/stamps' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.contentReports')}
            subtitle={tr('profile.userSubmittedContentReportQueue')}
            onPress={() => router.push('/admin/content-reports' as any)}
          />
          <SettingsDivider />
          {/* §24 / Table-32 intelligence observability. Four read-only
              dashboards over the one internal report endpoint. */}
          <SettingsRow
            title={tr('profile.intelTruthHealth')}
            subtitle={tr('profile.claimCoverageConflictRateSourceDiversity')}
            onPress={() => router.push('/admin/intel-truth-health' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.intelCalibration')}
            subtitle={tr('profile.densityGateCalibrationInstrumentation')}
            onPress={() => router.push('/admin/intel-calibration' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.intelDecision')}
            subtitle={tr('profile.arrivalEntryOutcomesRegretFeedback')}
            onPress={() => router.push('/admin/intel-decision' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.intelEconomy')}
            subtitle={tr('profile.qiuShadowLedgerPayoutBoundary')}
            onPress={() => router.push('/admin/intel-economy' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.trustReviews')}
            onPress={() => router.push('/admin/trust-reviews' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.trustSettings')}
            onPress={() => router.push('/admin/trust-settings' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.gamingFlags')}
            onPress={() => router.push('/admin/gaming-flags' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.hashtags')}
            onPress={() => router.push('/admin/hashtags' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.mediaModeration')}
            onPress={() => router.push('/admin/media' as any)}
          />
          <SettingsDivider />
          <SettingsRow
            title={tr('profile.placeImages')}
            onPress={() => router.push('/admin/place-images' as any)}
          />
          {rentBuddyEnabled && (
            <>
              <SettingsDivider />
              <SettingsRow
                title={tr('profile.rentABuddyAdmin')}
                onPress={() => router.push('/(rent-a-buddy)/admin' as any)}
              />
            </>
          )}
        </SettingsSection>
      )}

      {/* Tag Permissions */}
      <SettingsSection
        title={tr('profile.tagPermissions')}
        subtitle={tr('profile.chooseWhoCanMentionPostsMessages')}
      >
        {tagLoading ? (
          <View style={styles.loadRow}><ActivityIndicator color={PP.ink} /></View>
        ) : tagUnread ? (
          <ErrorState message={tr('profile.whoCanTagCouldNotLoadedSo')} onRetry={() => setTagAttempt((n) => n + 1)} />
        ) : (
          tagPermissionOptions(approvalAvailable, tagPermission).map((opt, i) => (
            <View key={opt.key}>
              {i > 0 && <SettingsDivider />}
              <Pressable
                style={({ pressed }) => [styles.radioRow, pressed && { opacity: 0.7 }]}
                onPress={() => handleTagPermission(opt.key)}
                disabled={tagBusy}
                accessibilityRole="radio"
                accessibilityState={{ selected: tagPermission === opt.key }}
              >
                <View style={[styles.radio, tagPermission === opt.key && styles.radioOn]}>
                  {tagPermission === opt.key && <View style={styles.radioDot} />}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.radioLabel}>{opt.label}</Text>
                  <Text style={styles.radioDesc}>{opt.desc}</Text>
                </View>
                {tagBusy && tagPermission === opt.key ? (
                  <ActivityIndicator size="small" color={PP.inkMuted} />
                ) : null}
              </Pressable>
            </View>
          ))
        )}
        {approvalAvailable && (pendingTags.length > 0 || tagPermission === 'approval_required') ? (
          <PendingTagInbox tags={pendingTags} onAnswered={(id) => setPendingTags((cur) => withoutPendingTag(cur, id))} />
        ) : null}
      </SettingsSection>

      {/* Preferred Translation Language */}
      <SettingsSection
        title={tr('profile.translationLanguage')}
        subtitle={tr('profile.incomingMessagesWillTranslatedIntoChosen')}
      >
        <SettingsRow
          title={tr('profile.preferredLanguage')}
          subtitle={languageUnread ? tr('profile.couldNotLoadedTapTryAgain') : languageLabel(preferredLanguage ?? null)}
          onPress={() => { if (languageUnread) reloadLanguage(); else setLangPickerVisible(true); }}
          right={langBusy ? <ActivityIndicator size="small" color={PP.inkMuted} /> : undefined}
        />
      </SettingsSection>

      <Modal
        visible={langPickerVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setLangPickerVisible(false)}
      ><ClockRoom sheet />
        <View style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>{tr('profile.translationLanguage2')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('profile.closeLanguagePicker')} onPress={() => setLangPickerVisible(false)} hitSlop={8}>
              <X size={22} color={PP.ink} />
            </Pressable>
          </View>
          <FlatList
            data={[{ code: null as string | null, label: tr('profile.sameAsMessageSettings') }, ...LANGUAGE_OPTIONS]}
            keyExtractor={(item) => item.code ?? 'default'}
            renderItem={({ item }) => {
              const selected = (preferredLanguage ?? null) === item.code;
              return (
                <Pressable
                  style={({ pressed }) => [styles.langRow, pressed && { opacity: 0.7 }]}
                  onPress={() => handleSelectLanguage(item.code)}
                >
                  <Text style={styles.langLabel}>{item.label}</Text>
                  {selected && <Check size={18} color={PP.inkLight} />}
                </Pressable>
              );
            }}
            ItemSeparatorComponent={() => <View style={styles.langSep} />}
          />
        </View>
      </Modal>
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  loadRow: { padding: space.lg, alignItems: 'center' },
  radioRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 52,
  },
  radio: {
    width: icon.s22, height: icon.s22, borderRadius: icon.s22 / 2, borderWidth: 2, borderColor: PP.border,
    alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { borderColor: PP.inkLight },
  radioDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: PP.inkLight },
  radioLabel: { ...t.body, color: PP.ink, fontWeight: '600' },
  radioDesc: { ...t.small, color: PP.inkMuted, fontSize: 12, marginTop: 1, lineHeight: 16 },

  driftBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: '#C05621', borderRadius: radius.pill ?? 999,
    paddingHorizontal: space.sm, paddingVertical: 3,
  },
  driftBadgeText: { ...t.small, color: PP.paper, fontWeight: '700', fontSize: 12 },

  modalRoot: { flex: 1, backgroundColor: PP.paper },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    padding: space.lg, borderBottomWidth: 1, borderBottomColor: PP.borderLight,
  },
  modalTitle: { ...t.heading, color: PP.ink },
  langRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 48,
  },
  langLabel: { ...t.body, color: PP.ink, flexShrink: 1 },
  langSep: { height: StyleSheet.hairlineWidth, backgroundColor: PP.borderLight, marginStart: space.lg },
});
