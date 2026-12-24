import { useContext, useEffect, useRef } from 'react';
import { NavigationContext, usePreventRemove } from '@react-navigation/native';
import { useSession } from '../context/SessionContext.tsx';

/**
 * Asks before a page with unsaved work is left: by the iPhone's swipe, Android's back button, a header button or the
 * app itself.
 *
 * usePreventRemove() tells the native stack beforehand that the page may refuse. A `beforeRemove` listener alone does
 * not: the swipe has taken the page off the screen before the question appears, and nothing brings it back.
 *
 * `ask` gets `leave`, which goes where the person was going. It does nothing once the page is gone, so that a question
 * that is still open cannot take the next page away. After a sign-out nothing is asked: the page must make way for the
 * sign-in page.
 */
export function useLeaveQuestion(unsaved: boolean, ask: (leave: () => void) => void): void {
  const navigation = useContext(NavigationContext);
  const { configured, loading, isAuthed } = useSession();
  const signedOut = configured && !loading && !isAuthed; // on the same condition the tab bar opens the sign-in page
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  usePreventRemove(unsaved && !signedOut, ({ data }) => ask(() => {
    if (here.current) navigation?.dispatch(data.action);
  }));
}
