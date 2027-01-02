/**
 * TripHeartbeatCard — Phase 13 Trip Autopilot health view.
 *
 * Shows trip health at a glance (healthy / attention / at risk), active
 * issues with concrete reasons, upcoming risks (e.g. weather), and pending
 * Autopilot proposals the user can confirm or decline. Autopilot only ever
 * proposes — nothing changes without an explicit confirm here.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet, Switch } from 'react-native'; import { WebSwitchStyle, webSwitch } from '../ui/webSwitch.tsx'; import { switchLook } from '../../features/trips/shared/tripLook.tsx';
import { notDone as sayNotDone } from '../../lib/notDone.ts';
import { AlertTriangle, CheckCircle2, CircleHelp, RefreshCw, Settings2, type LucideIcon } from 'lucide-react-native';
import { avatar, dot } from '../../theme/tokens.ts';
import { brand, voice } from '../../theme/brand.ts';
import { webState } from '../../lib/spokenOnWeb.ts';
import { CardWaiting, tripCard } from '../../features/trips/shared/tripLook.tsx';
import {
  fetchTripHeartbeat,
  runTripAutopilotCheck,
  fetchAutopilotProposals,
  resolveAutopilotProposal,
  fetchAutopilotSettings,
  putAutopilotSettings,
  type TripHeartbeat,
  type AutopilotProposal,
  type AutopilotSettings,
} from '../../services/compass.ts';

const STATUS_META: Record<TripHeartbeat['status'], { label: string; icon: LucideIcon }> = {
  healthy: { label: 'On track', icon: CheckCircle2 },
  attention: { label: 'Needs attention', icon: AlertTriangle },
  at_risk: { label: 'At risk', icon: AlertTriangle },
  unknown: { label: 'Could not check', icon: CircleHelp },
};

export function TripHeartbeatCard({ tripId }: { tripId: string }) {
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [heartbeat, setHeartbeat] = useState<TripHeartbeat | null>(null);
  const [proposals, setProposals] = useState<AutopilotProposal[]>([]);
  const [resolving, setResolving] = useState<string | null>(null); const [notDone, setNotDone] = useState<string[]>([]);
  const [settings, setSettings] = useState<AutopilotSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [savingKey, setSavingKey] = useState<keyof AutopilotSettings | null>(null);

  const load = useCallback(async () => {
    const hb = await fetchTripHeartbeat(tripId);
    if (hb.ok && hb.compassEnabled === false) {
      setEnabled(false);
      setLoading(false);
      return;
    }
    if (hb.ok && hb.heartbeat) setHeartbeat(hb.heartbeat);
    const st = await fetchAutopilotSettings(tripId);
    if (st.ok && st.settings) setSettings(st.settings);
    const pr = await fetchAutopilotProposals(tripId);
    if (pr.ok && pr.proposals) setProposals(pr.proposals.filter((p) => p.status === 'pending'));
    setLoading(false);
  }, [tripId]);

  useEffect(() => {
    load();
  }, [load]);

  const onCheckNow = useCallback(async () => {
    setChecking(true); setNotDone([]);
    const checked = await runTripAutopilotCheck(tripId);
    await load();
    setChecking(false);
    if (!checked.ok) sayNotDone('check this trip');
  }, [tripId, load]);

  const onToggleSetting = useCallback(
    async (key: keyof AutopilotSettings, value: boolean) => {
      setSavingKey(key);
      const prev = settings;
      setSettings((s) => (s ? { ...s, [key]: value } : s));
      const r = await putAutopilotSettings(tripId, { [key]: value });
      if (r.ok && r.settings) setSettings(r.settings);
      else { setSettings(prev ?? null); sayNotDone('change this setting'); }
      setSavingKey(null);
    },
    [tripId, settings],
  );

  const onResolve = useCallback(
    async (id: string, action: 'confirm' | 'decline') => {
      setResolving(id); setNotDone([]);
      setNotDone(whatWasNotDone(action, await resolveAutopilotProposal(id, action)));
      await load();
      setResolving(null);
    },
    [load],
  );

  if (!enabled) return null;
  if (loading) {
    return <CardWaiting testID="trip-heartbeat-loading" />;
  }
  if (!heartbeat) return null;

  const reportedMeta = typeof heartbeat.status === 'string' && Object.prototype.hasOwnProperty.call(STATUS_META, heartbeat.status)
    ? STATUS_META[heartbeat.status]
    : STATUS_META.unknown;
  const incomplete = reportedMeta === STATUS_META.unknown
    || !Array.isArray(heartbeat.unreadSources)
    || heartbeat.unreadSources.length > 0
    || heartbeat.itemCounts == null
    || heartbeat.pendingProposals == null;
  const meta = incomplete && reportedMeta === STATUS_META.healthy ? STATUS_META.unknown : reportedMeta;
  const alarm = meta === STATUS_META.attention || meta === STATUS_META.at_risk;

  return (
    <View style={[styles.card, alarm && styles.cardAlarm]} testID="trip-heartbeat-card">
      <View style={styles.headerRow}>
        <View style={styles.names}>
          <Text accessibilityRole="header" style={styles.title}>Trip Heartbeat</Text>
          <View style={styles.status} testID="trip-heartbeat-status">
            <meta.icon size={24} strokeWidth={2.3} color={alarm ? brand.strong : brand.ink} />
            <Text style={styles.statusText}>{meta.label}</Text>
          </View>
        </View>
        <Pressable
          onPress={() => setShowSettings((v) => !v)}
          style={({ pressed }) => [styles.round, pressed && styles.pressed]}
          testID="autopilot-settings-toggle"
          accessibilityRole="button" accessibilityLabel="Autopilot permissions" accessibilityState={{ expanded: showSettings }} {...webState({ expanded: showSettings })}
        >
          <Settings2 size={20} strokeWidth={2.2} color={brand.ink} />
        </Pressable>
      </View>

      {showSettings && settings ? (
        <View style={styles.settingsPanel} testID="autopilot-settings-panel">
          <Text style={styles.settingsTitle}>What Autopilot may touch</Text>
          {(
            [
              { key: 'enabled', label: 'Autopilot on', hint: 'Watch this trip and suggest fixes' },
              { key: 'allowMoveFlexible', label: 'Move flexible plans', hint: 'May propose new times for Flexible items' },
              { key: 'allowMoveOptional', label: 'Move optional plans', hint: 'May propose new times for Optional items' },
              { key: 'allowRemoveOptional', label: 'Remove optional plans', hint: 'May propose dropping Optional items' },
            ] as { key: keyof AutopilotSettings; label: string; hint: string }[]
          ).map(({ key, label, hint }) => {
            const grantDisabled = key !== 'enabled' && !settings.enabled;
            return (
              <View key={key} style={styles.settingRow} testID={`autopilot-setting-${key}`}>
                <View style={styles.settingText}>
                  <Text style={[styles.settingLabel, grantDisabled && styles.settingLabelDisabled]}>{label}</Text>
                  <Text style={styles.settingHint}>{hint}</Text>
                </View>
                <WebSwitchStyle /><Switch {...webSwitch} {...switchLook}
                  accessibilityState={{ checked: settings[key], disabled: savingKey !== null || grantDisabled }}
                  accessibilityLabel={label}
                  value={settings[key]}
                  onValueChange={(v) => onToggleSetting(key, v)}
                  disabled={savingKey !== null || grantDisabled}
                  testID={`autopilot-switch-${key}`}
                />
              </View>
            );
          })}
          <Text style={styles.settingsFootnote}>
            Fixed plans are never touched. Autopilot only proposes. Nothing changes without your confirm.
          </Text>
        </View>
      ) : null}

      {incomplete ? (
        <Text style={styles.okText} testID="trip-heartbeat-incomplete">
          Some trip information could not be read. This check is incomplete.
        </Text>
      ) : null}

      {heartbeat.status === 'healthy' && !incomplete && heartbeat.issues.length === 0 && heartbeat.risks.length === 0 ? (
        <Text style={styles.okText}>No conflicts or risks detected. Everything looks workable.</Text>
      ) : null}

      {heartbeat.issues.map((issue, idx) => (
        <View key={`issue-${idx}`} style={styles.issueRow} testID={`trip-heartbeat-issue-${idx}`}>
          <View style={[styles.dot, (issue.severity === 'high' || issue.severity === 'attention') && styles.dotAlarm]} />
          <Text style={styles.issueText}>{issue.reason}</Text>
        </View>
      ))}

      {heartbeat.risks.map((risk, idx) => (
        <View key={`risk-${idx}`} style={styles.issueRow} testID={`trip-heartbeat-risk-${idx}`}>
          <View style={styles.dot} />
          <Text style={styles.issueText}>
            {risk.label}. {risk.detail}
          </Text>
        </View>
      ))}

      {proposals.map((p) => (
        <View key={p.id} style={styles.proposal} testID={`autopilot-proposal-${p.id}`}>
          <Text style={styles.proposalReason}>{p.reason}</Text>
          <View style={styles.proposalActions}>
            <Pressable
              style={({ pressed }) => [styles.actionBtn, styles.confirmBtn, resolving === p.id && styles.off, pressed && styles.pressed]}
              onPress={() => onResolve(p.id, 'confirm')}
              disabled={resolving === p.id}
              testID={`autopilot-confirm-${p.id}`} accessibilityRole="button" accessibilityLabel="Apply" accessibilityState={{ busy: resolving === p.id }}
            >
              <Text style={[styles.confirmText, resolving === p.id && styles.offText]}>Apply</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [styles.actionBtn, resolving === p.id && styles.off, pressed && styles.pressed]}
              onPress={() => onResolve(p.id, 'decline')}
              disabled={resolving === p.id}
              testID={`autopilot-decline-${p.id}`} accessibilityRole="button" accessibilityLabel="Keep as is" accessibilityState={{ busy: resolving === p.id }}
            >
              <Text style={[styles.declineText, resolving === p.id && styles.offText]}>Keep as is</Text>
            </Pressable>
          </View>
        </View>
      ))}

      {notDone.length > 0 ? (
        <View accessibilityRole="alert" accessibilityLiveRegion="polite" testID="autopilot-not-done">
          {notDone.map((line, idx) => <Text key={`not-done-${idx}`} style={styles.notDoneText}>{line}</Text>)}
        </View>
      ) : null}

      {settings?.enabled === false ? (
        <Text style={styles.autopilotOffText} testID="autopilot-off-note">
          Autopilot is off for this trip. You still see honest health above. No new proposals will be created.
        </Text>
      ) : (
        <Pressable style={({ pressed }) => [styles.checkBtn, pressed && styles.pressed]} onPress={onCheckNow} disabled={checking} testID="trip-heartbeat-check" accessibilityRole="button" accessibilityLabel={checking ? 'Checking…' : 'Check my trip now'} accessibilityState={{ busy: checking }}>
          {checking ? <ActivityIndicator size="small" color={brand.ink} /> : <RefreshCw size={18} strokeWidth={2.3} color={brand.ink} />}
          <Text style={styles.checkText}>{checking ? 'Checking…' : 'Check my trip now'}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** What to tell somebody whose answer to a suggestion was not carried out, or only in part. */
function whatWasNotDone(action: 'confirm' | 'decline', result: Awaited<ReturnType<typeof resolveAutopilotProposal>>): string[] {
  if (!result.ok) {
    if (result.error === 'under_way') return ['This suggestion is being carried out just now. Look at it again in a minute.'];
    if (result.error === 'http_404' || result.error === 'http_409') return ['This suggestion is no longer open.'];
    if (result.error === 'http_403') return ['You cannot change this plan at the moment.'];
    return ['This could not be finished right now. Please try again in a moment.'];
  }
  if (action === 'decline') return [];
  if (result.expired) return ['This is no longer needed.'];
  return (result.blocked ?? []).map((line) => line.replace(/\bTRIP_[A-Z_]+/, 'this could not be changed'));
}

const styles = StyleSheet.create({
  card: { ...tripCard.wrap, padding: 20, paddingVertical: 20 }, // wrap has a paddingVertical of its own, which goes before padding
  cardAlarm: tripCard.wrapAlarm,
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  names: { flex: 1 },
  title: { ...tripCard.title, fontWeight: '600' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 6 },
  statusText: { ...voice.section, color: brand.ink, flexShrink: 1 },
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  off: { backgroundColor: brand.line },
  offText: { color: brand.secondary },
  okText: { ...tripCard.body, marginTop: 10 },
  issueRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginTop: 10 },
  dot: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2, marginTop: 7, backgroundColor: brand.ink },
  dotAlarm: { backgroundColor: brand.orange },
  issueText: { ...tripCard.body, flex: 1 },
  proposal: { marginTop: 14, padding: 18, borderRadius: 20, backgroundColor: brand.paper },
  notDoneText: { ...tripCard.body, color: brand.strong, marginTop: 10 },
  proposalReason: tripCard.title,
  proposalActions: tripCard.buttons,
  actionBtn: { ...tripCard.button, minHeight: 48, borderRadius: 24, backgroundColor: brand.soft },
  confirmBtn: tripCard.buttonInk,
  confirmText: { ...tripCard.buttonText, color: brand.paper },
  declineText: tripCard.buttonText,
  checkBtn: { ...tripCard.button, minHeight: 48, borderRadius: 24, marginTop: 16 },
  checkText: tripCard.buttonText,
  settingsPanel: { marginTop: 16, padding: 18, borderRadius: 20, backgroundColor: brand.paper },
  settingsTitle: { ...voice.card, color: brand.ink },
  settingRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12 },
  settingText: { flex: 1 },
  settingLabel: tripCard.title,
  settingLabelDisabled: { color: brand.secondary },
  settingHint: { ...tripCard.detail, marginTop: 1 },
  settingsFootnote: { ...tripCard.detail, marginTop: 6 },
  autopilotOffText: { ...tripCard.detail, marginTop: 12 },
});
