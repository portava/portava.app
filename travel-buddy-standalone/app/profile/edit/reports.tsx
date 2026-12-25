/**
 * "Your reports" screen — /profile/edit/reports
 *
 * Shows the reporter's own moderation report history via RLS-filtered
 * GET /api/moderation/reports/mine.
 *
 * Each row: relative date, subject type label, category label, status chip.
 * Empty state: "No reports submitted."
 */
import React, { useEffect, useState } from 'react';
import { View, Text, FlatList, StyleSheet, ActivityIndicator } from 'react-native';
import { Flag } from 'lucide-react-native';
import {
  SettingsScreen,
  SettingsSection,
} from '../../../src/components/settings/SettingsUI';
import { PP } from '../../../src/theme/passportTokens';
import { space, radius, type as t } from '../../../src/theme/tokens'; import { errorCopy } from '../../../src/lib/errorCopy'; import { TryAgain } from '../../../src/components/ui/TryAgain';
import {
  getMyModerationReports,
  MODERATION_CATEGORY_LABELS,
  MODERATION_SUBJECT_LABELS,
  type ModerationReport,
  type ModerationCategory,
  type ModerationSubjectType,
} from '../../../src/services/moderation'; import { codeText, formatDate, justNow, formatAgo, tr } from '../../../src/i18n/index.ts';

// ── Status chip ───────────────────────────────────────────────────────────────

const STATUS_CHIP: Record<string, { label: string; bg: string; fg: string }> = {
  open:       { label: tr('profile.underReview2'),  bg: '#EFF6FF', fg: '#2563EB' },
  reviewing:  { label: tr('profile.reviewing'),     bg: '#FEF9C3', fg: '#854D0E' },
  actioned:   { label: tr('profile.actioned'),      bg: '#DCFCE7', fg: '#166534' },
  dismissed:  { label: tr('profile.dismissed'),     bg: '#F3F4F6', fg: '#6B7280' },
};

function StatusChip({ status }: { status: string }) {
  const chip = STATUS_CHIP[status] ?? STATUS_CHIP.open;
  return (
    <View style={[sx.chip, { backgroundColor: chip.bg }]}>
      <Text style={[sx.chipText, { color: chip.fg }]}>{chip.label}</Text>
    </View>
  );
}

// ── Relative date ─────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms)) return '—';
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return justNow('alone');
  const m = Math.floor(secs / 60);
  if (m < 60) return formatAgo(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24) return formatAgo(h, 'hour');
  const d = Math.floor(h / 24);
  if (d < 30) return formatAgo(d, 'day');
  return formatDate(iso, { month: 'short', day: 'numeric', year: 'numeric' });
}

// ── Report row ────────────────────────────────────────────────────────────────

function ReportRow({ report }: { report: ModerationReport }) {
  'use no memo'; const subjectLabel = MODERATION_SUBJECT_LABELS[report.subject_type as ModerationSubjectType]
    ?? codeText(report.subject_type);
  const categoryLabel = MODERATION_CATEGORY_LABELS[report.category as ModerationCategory]
    ?? codeText(report.category);

  return (
    <View style={sx.row}>
      <View style={sx.rowLeft}>
        <Flag size={14} color={PP.inkMuted} />
        <View style={{ flex: 1 }}>
          <Text style={sx.rowTitle}>{subjectLabel} · {categoryLabel}</Text>
          <Text style={sx.rowDate}>{timeAgo(report.created_at)}</Text>
        </View>
      </View>
      <StatusChip status={report.status} />
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

export default function YourReportsScreen() {
  const [reports, setReports]   = useState<ModerationReport[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);
  const [attempt, setAttempt]   = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null);
    (async () => {
      const res = await getMyModerationReports(50);
      if (!alive) return;
      setLoading(false);
      if (res.ok) setReports(res.reports);
      else setError(errorCopy(res.error, tr('profile.couldNotLoadReports')));
    })();
    return () => { alive = false; };
  }, [attempt]);

  return (
    <SettingsScreen
      title={tr('profile.yourReports')}
      subtitle={tr('profile.reportsYouveSubmittedReview')}
    >
      <SettingsSection title={tr('profile.reportHistory')}>
        {loading ? (
          <View style={sx.center}><ActivityIndicator color={PP.ink} /></View>
        ) : error ? (
          <View style={sx.center}><Text style={sx.errorText}>{error}</Text><TryAgain onPress={() => setAttempt((n) => n + 1)} /></View>
        ) : reports.length === 0 ? (
          <View style={sx.center}>
            <Flag size={28} color={PP.inkMuted} />
            <Text style={sx.emptyText}>{tr('profile.noReportsSubmitted')}</Text>
          </View>
        ) : (
          <FlatList
            data={reports}
            keyExtractor={(r) => r.id}
            renderItem={({ item }) => <ReportRow report={item} />}
            scrollEnabled={false}
            ItemSeparatorComponent={() => <View style={sx.divider} />}
          />
        )}
      </SettingsSection>
    </SettingsScreen>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const sx = StyleSheet.create({
  center: {
    padding: space.xl,
    alignItems: 'center',
    gap: space.sm,
  },
  errorText: { ...t.body, color: PP.inkMuted, textAlign: 'center' },
  emptyText: { ...t.body, color: PP.inkMuted, textAlign: 'center', marginTop: space.sm },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.md,
    paddingHorizontal: space.md,
    minHeight: 52,
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    flex: 1,
    paddingEnd: space.sm,
  },
  rowTitle: { ...t.small, fontWeight: '600', color: PP.ink },
  rowDate:  { ...t.small, color: PP.inkMuted, marginTop: 2 },

  chip: {
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  chipText: { fontSize: 11, fontWeight: '700' },

  divider: {
    height: 1,
    backgroundColor: PP.paper,
    marginHorizontal: space.md,
  },
});
