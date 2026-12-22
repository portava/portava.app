import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../../../context/SessionContext.tsx';

type Preferences = { autoTranslate: boolean; showOriginal: boolean; hideAiSuggestions: boolean };
type Setting = keyof Preferences;
const names: Setting[] = ['autoTranslate', 'showOriginal', 'hideAiSuggestions'];

// The old thread_translation and thread_ai_hidden keys have no owner.
// Leave them untouched. Direct and group readers use the same actual thread ID.
export function useThreadPreferences(threadId: string | null | undefined) {
  const { userId, sessionRevision } = useSession();
  const scope = useMemo(() => ({
    prefix: userId && threadId ? `thread_preferences:v2:${JSON.stringify([userId, threadId])}:` : null,
    sessionRevision,
  }), [userId, threadId, sessionRevision]);
  const active = useRef(scope);
  active.current = scope;
  const [state, setState] = useState<{
    scope: typeof scope; values: Partial<Preferences>; loaded: boolean; failed: Partial<Record<Setting, boolean>>;
  } | null>(null);
  const here = state?.scope === scope ? state : null;

  useEffect(() => {
    if (!scope.prefix) return;
    let cancelled = false;
    // A slow read must not undo a toggle made while opening the conversation.
    void AsyncStorage.multiGet(names.map(name => scope.prefix + name)).then(entries => {
      if (cancelled || active.current !== scope) return;
      const stored = new Map(entries);
      const values: Partial<Preferences> = {};
      for (const name of names) {
        const value = stored.get(scope.prefix + name);
        if (value === '0' || value === '1') values[name] = value === '1';
      }
      setState(prev => prev?.scope === scope
        ? { ...prev, values: { ...values, ...prev.values }, loaded: true }
        : { scope, values, loaded: true, failed: {} });
    }).catch(() => { /* Leave suggestions hidden when device preferences are unreadable. */ });
    return () => { cancelled = true; };
  }, [scope]);

  const save = useCallback((name: Setting, value: boolean) => {
    if (!scope.prefix || scope !== active.current) return;
    setState(prev => {
      const current = prev?.scope === scope ? prev : null;
      return { scope, values: { ...current?.values, [name]: value }, loaded: !!current?.loaded,
        failed: { ...current?.failed, [name]: false } };
    });
    void AsyncStorage.setItem(scope.prefix + name, value ? '1' : '0').catch(() => {
      if (scope !== active.current) return;
      setState(prev => prev?.scope === scope && prev.values[name] === value
        ? { ...prev, failed: { ...prev.failed, [name]: true } } : prev);
    });
  }, [scope]);
  return {
    ...here?.values,
    hideAiSuggestions: here?.values.hideAiSuggestions ?? !here?.loaded,
    saveFailed: !!here && Object.values(here.failed).some(Boolean),
    save,
  };
}
