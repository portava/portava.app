/**
 * Shared pieces of the testing-mode admin console screens (WP-21). They are the parts of the staff kit (AdminKit.tsx)
 * under the names these screens have always used, with one addition: the way back to the console.
 *
 * The states are the point. A queue that failed to load renders as an ERROR
 * with a retry (announced to screen readers), and only a queue that loaded
 * with nothing in it renders as EMPTY — an admin must never read "nothing to
 * review" off a request that did not answer.
 */
import React from 'react';
import { returnToPreviousScreen } from '../ui/RouteBackButton.tsx';
import { AdminPage } from './AdminKit.tsx';

export { AdminButton, AdminEmpty, AdminError, AdminLoading } from './AdminKit.tsx';

/** A page that belongs to the console, or to the settings page that opens it. */
export function ConsolePage({ parent = '/admin/console', ...page }: Omit<React.ComponentProps<typeof AdminPage>, 'onBack'> & { parent?: '/admin/console' | '/profile/edit/connected' }) {
  return <AdminPage {...page} onBack={() => returnToPreviousScreen(parent)} />;
}
