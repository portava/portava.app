import { onTagDisplayRevision } from '../services/tagDisplayWatch.ts';
import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { expireTagLists } from '../services/tagDisplayPrivacy.ts';

type TagLists = readonly (readonly { type: string }[] | undefined)[];

/** Refresh only through the original content reader. A blur or background
 * transition retires its linked user spans until that reader returns again. */
export function useTagContentRefresh(lists: TagLists, reload: () => void) {
  const latest = useRef({ lists, reload });
  latest.current = { lists, reload };
  const needsRead = useRef(false);
  useFocusEffect(useCallback(() => {
    const retire = () => {
      if (expireTagLists(latest.current.lists)) needsRead.current = true;
    };
    const refresh = () => {
      if (needsRead.current) { needsRead.current = false; expireTagLists(latest.current.lists); latest.current.reload(); }
    };
    refresh();
    // All three feed readers request 20 rows. Periodically re-read the first
    // page only; a silent recheck must never discard a later reading position.
    const unwatch = onTagDisplayRevision(() => {
      if (AppState.currentState === 'active' && latest.current.lists.length <= 20 && latest.current.lists.some(list => list?.some(tag => tag.type === 'user'))) latest.current.reload();
    });
    const interval = setInterval(() => {
      if (AppState.currentState !== 'active' || latest.current.lists.length > 20) return;
      if (expireTagLists(latest.current.lists)) latest.current.reload();
    }, 60_000);
    const app = AppState.addEventListener('change', next => {
      if (next === 'active') refresh(); else retire();
    });
    return () => { unwatch(); clearInterval(interval); app.remove(); retire(); };
  }, []));
}
