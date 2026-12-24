import { useEffect, useRef } from 'react';
import { useNavigationContainerRef } from 'expo-router';
import type { NavigationState } from '@react-navigation/native';
import { useSession } from '../context/SessionContext.tsx';
import { onlySignIn } from './onlySignIn.ts';

/**
 * Beside the root stack: leads to the sign-in page when a login ends in an app that a link had opened. There are no
 * tabs below such a page, and the tabs are what does it otherwise (app/(tabs)/_layout.tsx).
 *
 * Only after a login that was there: a page that a link opens for somebody who is not signed in stays.
 */
export function EndedLogin() {
  const { configured, loading, isAuthed } = useSession(), container = useNavigationContainerRef(), wasIn = useRef(false);
  useEffect(() => {
    if (isAuthed) wasIn.current = true;
    if (isAuthed || loading || !configured || !wasIn.current) return;
    wasIn.current = false;
    void Promise.resolve().then(() => { // not at once: a page with unsaved edits first has to take its question back
      const pages = container.getRootState()?.routes[0]?.state as NavigationState | undefined;
      if (pages?.key && (pages.routes.length > 1 || pages.routes[0]!.name !== '(auth)')) container.dispatch({ ...onlySignIn(pages), target: pages.key });
    });
  }, [configured, loading, isAuthed, container]);
  return null;
}
