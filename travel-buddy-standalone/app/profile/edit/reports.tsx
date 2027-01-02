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
  PanelMessage,
  SettingsDivider,
  SettingsScreen,
  SettingsSection,
} from '../../../src/components/settings/SettingsUI';
import { brand } from '../../../src/theme/brand.ts';
import { space, radius } from '../../../src/theme/tokens'; import { errorCopy } from '../../../src/lib/errorCopy';
import {
  getMyModerationReports,
  MODERATION_CATEGORY_LABELS,
  MODERATION_SUBJECT_LABELS,
  type ModerationReport,
  type ModerationCategory,
  type ModerationSubjectType,
} from '../../../src/services/moderation';

// ── Status chip ───────────────────────────────────────────────────────────────

const STATUS_CHIP: Record<string, { label: string; bg: string; fg: string }> = {
  open:       { label: 'Under review',  bg: brand.paper, fg: brand.ink },
  reviewing:  { label: 'Reviewing',     bg: brand.tint, fg: brand.ink },
  actioned:   { label: 'Actioned',      bg: '#DDF2E5', fg: '#1B5E43' },
  dismissed:  { label: 'Dismissed',     bg: brand.paper, fg: brand.secondary },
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
  if (secs < 60) return 'Just now';
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ── Report row ────────────────────────────────────────────────────────────────

function ReportRow({ report }: { report: ModerationReport }) {
  'use no memo'; const subjectLabel = MODERATION_SUBJECT_LABELS[report.subject_type as ModerationSubjectType]
    ?? report.subject_type;
  const categoryLabel = MODERATION_CATEGORY_LABELS[report.category as ModerationCategory]
    ?? report.category;

  return (
    <View style={sx.row}>
      <View style={sx.rowLeft}>
        <View style={sx.rowIcon}><Flag size={19} color={brand.ink} strokeWidth={2.2} /></View>
        <View style={sx.rowWords}>
          <Text style={sx.rowTitle}>{subjectLabel} · {categoryLabel}</Text>
          <Text style={sx.rowDate}>{timeAgo(report.created_at)}</Text>
          <StatusChip status={report.status} />
        </View>
      </View>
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
      else setError(errorCopy(res.error, 'Your reports could not be loaded.'));
    })();
    return () => { alive = false; };
  }, [attempt]);

  return (
    <SettingsScreen
      title="Your Reports"
      subtitle="Reports you've submitted for review"
    >
      <SettingsSection title="Report history">
        {loading ? (
          <View style={sx.center}><ActivityIndicator color={brand.ink} /></View>
        ) : error ? (
          <PanelMessage onRetry={() => setAttempt((n) => n + 1)}>{error}</PanelMessage>
        ) : reports.length === 0 ? (
          <View style={sx.empty}>
            <View style={sx.rowIcon}><Flag size={19} color={brand.ink} strokeWidth={2.2} /></View>
            <Text style={sx.emptyText}>No reports submitted.</Text>
          </View>
        ) : (
          <FlatList
            data={reports}
            keyExtractor={(r) => r.id}
            renderItem={({ item }) => <ReportRow report={item} />}
            scrollEnabled={false}
            ItemSeparatorComponent={SettingsDivider}
          />
        )}
      </SettingsSection>
    </SettingsScreen>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const sx = StyleSheet.create({
  center: { padding: space.xl, alignItems: 'center' },
  empty: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  emptyText: { flex: 1, fontSize: 16, lineHeight: 21, color: brand.secondary },

  row: { padding: space.lg },
  rowLeft: { flexDirection: 'row', gap: space.md },
  rowIcon: { width: 40, height: 40, borderRadius: 13, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  rowWords: { flex: 1 },
  rowTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  rowDate: { fontSize: 14, lineHeight: 19, color: brand.secondary, marginTop: 2 },

  chip: { alignSelf: 'flex-start', marginTop: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
  chipText: { fontSize: 13, lineHeight: 17, fontWeight: '700' },
});
