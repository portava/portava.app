/**
 * While the phone's share sheet lies above a highlight, the viewer below it has to stay. An iPhone would close the share
 * sheet instead of the viewer, and the app would then take no more touches until it is started again.
 *
 * So everything that could take the viewer away keeps its last answer until the share sheet has closed: a list that runs
 * empty, a page that hides when the app is not in front, and a page that starts anew when a login cannot be renewed.
 * Only another account does not wait, nor a login that has really ended. What the earlier one saw goes at once, also when
 * an iPhone then has to start the app again.
 */
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { currentAccountKey } from '../services/observedOwnerSnapshot.ts';

let sheet: { account: string | undefined } | null = null;
const listeners = new Set<() => void>();
const subscribe = (changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; };
const current = () => sheet;

/** For the share button: right before it asks for the share sheet, and when that has closed. */
export function noteShareSheet(open: boolean): void {
  sheet = open ? { account: currentAccountKey() } : null;
  for (const changed of [...listeners]) changed();
}

/**
 * For a sheet of our own inside a viewer that somebody writes in: a report about what is shown. What lies below keeps the
 * viewer for so long, so that the words and an added photo are not lost, and it does not go while the sheet comes up.
 */
export function useKeepsViewerBelow(open: boolean): void {
  useLayoutEffect(() => {
    if (!open) return;
    noteShareSheet(true);
    return () => noteShareSheet(false);
  }, [open]);
}

/** The value, and under the share sheet the one it had when that came up. */
export function useUnderShareSheet<T>(value: T): T {
  'use no memo'; // reads what React does not know of
  const open = useSyncExternalStore(subscribe, current, current);
  const holds = open !== null && open.account === currentAccountKey();
  const [kept, setKept] = useState<{ value: T } | null>(null);
  if (holds !== (kept !== null)) setKept(holds ? { value } : null);
  return holds && kept ? kept.value : value;
}
