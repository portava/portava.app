/**
 * Shared frame for the Rent-a-Buddy admin screens added in testing mode
 * (lane tm-rab, WP-01): the page of the staff kit with the way back to the hub,
 * an optional row of status tabs, and the honest body states every admin list
 * needs — loading, "admin only", an error with retry, and a true empty.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { ADMIN_WIDTH, AdminEmpty, AdminError, AdminFilters, AdminLoading, AdminNoAccess, AdminPage } from '../admin/AdminKit.tsx';
import { StaleNote } from './StaleNote.tsx';
import { bookingErrorCopy } from '../../services/rentABuddyBookingErrors.ts';

const toHub = () => (router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/admin' as any));

export function RabAdminScaffold({
  title,
  subtitle,
  tabs,
  activeTab,
  onTab,
  top,
  back = toHub,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  tabs?: ReadonlyArray<{ key: string; label: string }>;
  activeTab?: string;
  onTab?: (key: string) => void;
  /** More that stays above the list, under the tabs. */
  top?: React.ReactNode;
  /** Where the back button goes, for the hub itself. */
  back?: () => void;
  /** Beside the title. */
  actions?: React.ComponentProps<typeof AdminPage>['actions'];
  children: React.ReactNode;
}) {
  return (
    <AdminPage
      title={title} subtitle={subtitle} onBack={back} actions={actions}
      top={tabs && tabs.length > 0 || top ? <>
        {tabs && tabs.length > 0 ? <AdminFilters role="tab" choices={tabs.map((tab) => ({ ...tab, testID: `tab-${tab.key}` }))} value={activeTab} onChange={(key) => onTab?.(key)} /> : null}
        {top}
      </> : undefined}
    >
      {children}
    </AdminPage>
  );
}

/** The whole page when the server refused, or when the marketplace is off here. */
export function RabAdminClosed({ forbidden }: { forbidden: boolean }) {
  return forbidden
    ? <AdminNoAccess title="Admin access required." message="Your account does not have admin privileges." onBack={toHub} />
    : <AdminNoAccess title="Rent a Buddy is not enabled in this environment." onBack={toHub} />;
}

/** The note above rows that could not be read again, in line with them: it keeps a distance from the edge by itself. */
export function RabAdminStale({ show, onRetry, inPage }: { show: boolean; onRetry: () => void; /** Above the list, not in it. */ inPage?: boolean }) {
  return show ? <View style={inPage ? look.page : look.stale}><StaleNote show onRetry={onRetry} /></View> : null;
}

/** The body for a list read: loading, admin-only, failed (with retry), empty — or null when there are rows. */
export function adminListState(opts: {
  loading: boolean;
  error: string | null;
  count: number;
  onRetry: () => void;
  loadingLabel: string;
  emptyTitle: string;
  emptySub: string;
}): React.ReactNode | null {
  if (opts.loading) return <AdminLoading label={opts.loadingLabel} />;
  if (opts.error === 'forbidden') {
    return <AdminError title="Admin only" message="This account is not an admin, so the server refused the read." />;
  }
  if (opts.error) {
    return (
      <AdminError
        title="Couldn't load this list"
        message={bookingErrorCopy(opts.error, 'The read failed. This is not an empty list. Try again.')}
        onRetry={opts.onRetry}
      />
    );
  }
  if (opts.count === 0) return <AdminEmpty message={opts.emptyTitle} detail={opts.emptySub} />;
  return null;
}

const look = StyleSheet.create({ stale: { marginHorizontal: -20 }, page: { width: '100%', maxWidth: ADMIN_WIDTH, alignSelf: 'center' } });
