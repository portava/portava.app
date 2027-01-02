/**
 * Admin — Testing console (testing-mode WP-21).
 *
 * One entry point for the admin actions a tester needs to close an in-app
 * loop, reached from Settings → Connected features (admin only). Each row opens
 * a screen over routes that were API-only before this package.
 *
 * The remaining admin surfaces (Compass weights, creator ledger, Trails
 * curation, ranking config, circle, safety candidates, notification admin and
 * coverage missions) are API-only by decision: the exact calls a tester runs
 * with an admin JWT are in docs/ops/testing-mode-flows.md. They are listed here
 * so their absence reads as a decision and not as a missing screen.
 */
import React from 'react';
import { Text } from 'react-native';
import { router } from 'expo-router';
import { BadgeCheck, Banknote, Gem, PlaneTakeoff, Radio, Route, Scale, Stamp, UserRoundX, UserSearch, type LucideIcon } from 'lucide-react-native';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import { AdminChecking, AdminRow, AdminScroll, AdminSection, adminLook } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';

type Screen = { path: string; title: string; detail: string; flow: string; icon: LucideIcon };
const GROUPS: Array<{ title: string; screens: Screen[] }> = [
  { title: 'People and trust', screens: [
    { path: '/admin/appeals', title: 'Appeals', detail: 'What people say against a decision: read it, decide it, and see what is still to be restored', flow: 'TRUST-APPEAL', icon: Scale },
    { path: '/admin/returning-accounts', title: 'Back after a ban', detail: 'Decide about new accounts of people who were banned before', flow: 'TRUST-RETURN', icon: UserSearch },
    { path: '/admin/deletion-requests', title: 'Account deletions', detail: 'Run a pending deletion by hand and see every step', flow: 'PRIV-DEL', icon: UserRoundX },
    { path: '/admin/user-stamps', title: 'User stamps', detail: "Award, revoke and restore a person's stamps", flow: 'PASS-F23', icon: Stamp },
  ] },
  { title: 'Discovery and places', screens: [
    { path: '/admin/trail-reviews', title: 'Trail review', detail: 'Approve or reject new Trails before they appear in Discovery', flow: 'DISC-F23', icon: Route },
    { path: '/admin/hidden-gems', title: 'Hidden gem review', detail: 'Approve or reject submitted gems; resolve reports', flow: 'PLAT-F39', icon: Gem },
    { path: '/admin/local-guides', title: 'Local guides', detail: 'Approve or decline guide applications', flow: 'PLAT-F38', icon: BadgeCheck },
    { path: '/admin/live-scopes', title: 'Live-label scopes', detail: 'Promote or withdraw where LIVE labels may show', flow: 'SEN-F06', icon: Radio },
    { path: '/admin/airports', title: 'Airports', detail: 'Airport profiles and caution zones for layover tests', flow: 'LAY-F16', icon: PlaneTakeoff },
  ] },
  { title: 'Money', screens: [
    { path: '/admin/trail-payments', title: 'Trail payments', detail: 'Payments that somebody has to settle: ask to cancel one, or close its case', flow: 'TRIP-PAY', icon: Banknote },
  ] },
];

const API_ONLY = [
  'Compass weights, versions and rollback (COMP-F20)',
  'Creator ledger hold / release / reverse (DISC-F22)',
  'Trails curation and trend-integrity review (DISC-F23)',
  'Ranking config and metrics (DISC-F24)',
  'Circle reports, disable a context, kill switch (MAP-F15)',
  'Coverage missions (SEN-F10)',
  'Safety candidates (SEN-F12)',
  'Notification templates, notices, delivery health (PLAT-F21)',
];

export default function AdminConsoleScreen() {
  const { isAuthed, role } = useSession();
  const pending = useRequireAdmin();
  if (pending) return <AdminChecking />;
  if (!isAuthed || role !== 'admin') return null;

  return (
    <ConsolePage parent="/profile/edit/connected" title="Testing console" subtitle="Admin actions that close the in-app test loops">
      <AdminScroll style={{ gap: 28 }}>
        {GROUPS.map((group) => (
          <AdminSection key={group.title} title={group.title} style={{ gap: 4 }}>
            {group.screens.map(({ icon: Icon, ...screen }) => (
              <AdminRow
                key={screen.path} testID={`console-${screen.path.replace('/admin/', '')}`} onPress={() => router.push(screen.path as any)}
                title={screen.title} sub={screen.detail} lead={<Icon size={24} color={brand.ink} strokeWidth={2.1} />}
                cells={[{ label: 'Flow', value: screen.flow, share: 0.7 }]}
                accessibilityLabel={screen.title} accessibilityValue={{ text: `${screen.detail}, ${screen.flow}` }}
              />
            ))}
          </AdminSection>
        ))}

        <AdminSection title="API-only (admin JWT)" testID="console-api-only"
          note="These have server routes but no screen. The calls a tester runs are in docs/ops/testing-mode-flows.md. The circle kill switch is also the flag find_your_circle_disabled on the Feature Flags screen.">
          {API_ONLY.map((line) => <Text key={line} style={adminLook.bodyStrong}>{line}</Text>)}
        </AdminSection>
      </AdminScroll>
    </ConsolePage>
  );
}
