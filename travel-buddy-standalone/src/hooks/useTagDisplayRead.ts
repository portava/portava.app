import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusEffect } from 'expo-router';
import { subscribeTagDisplay, tagDisplayState } from '../services/tagDisplayPrivacy.ts';
import { onTagDisplayRevision, retainTagDisplayWatch } from '../services/tagDisplayWatch.ts';

type Result<T> = { ok: true; data: T; grant: string | null | undefined } | { ok: false; message: string };

interface GrantOptions {
  grant?: string | null;
  /** Account that made the read. Capture this at request time. */
  viewerId: string | null;
  /** Replace on every successful read, including a reread with the same grant. */
  receipt: unknown;
  refresh: () => void;
  invalidatePending?: () => void;
}

/** Bind an existing projection to the shared watcher. A lost watch retires
 * the mounted receipt. Even if the server returns the same grant on recovery,
 * a fresh projection must arrive before its saved people can display again. */
export function useTagDisplayGrant(options: GrantOptions) {
  const display = useSyncExternalStore(subscribeTagDisplay, tagDisplayState, tagDisplayState);
  const latest = useRef(options);
  useLayoutEffect(() => { latest.current = options; });
  const [retired, setRetired] = useState<{ receipt: unknown } | null>(null);
  const retiredRef = useRef(retired);
  const [focused, setFocused] = useState(false);
  const focusRef = useRef(false);

  const retire = useCallback(() => {
    const current = latest.current;
    if (!current.grant) return;
    const next = { receipt: current.receipt };
    retiredRef.current = next;
    setRetired(next);
    current.invalidatePending?.();
  }, []);
  useFocusEffect(useCallback(() => {
    focusRef.current = true;
    setFocused(true);
    if (retiredRef.current && latest.current.grant) latest.current.refresh();
    return () => { focusRef.current = false; setFocused(false); retire(); };
  }, [retire]));

  const grant = typeof options.grant === 'string' && /^[a-f0-9]{64}$/.test(options.grant) ? options.grant : null;
  const owner = options.viewerId;
  useEffect(() => {
    if (!focused || !grant || !owner || owner !== tagDisplayState().ownerId) return;
    let last = tagDisplayState().grant;
    let interrupted = false;
    if (last && last !== grant) { retire(); latest.current.refresh(); }
    const unsubscribe = subscribeTagDisplay(() => {
      const state = tagDisplayState();
      if (last === state.grant && state.ownerId === owner) return;
      if (last && state.grant && last !== state.grant && state.grant !== grant) retire();
      const lost = (last !== null && state.grant === null) || state.ownerId !== owner;
      last = state.grant;
      if (lost) { interrupted = true; retire(); }
      if (last && interrupted && state.ownerId === owner) {
        interrupted = false;
        retire();
        latest.current.refresh();
      }
    });
    const unwatch = onTagDisplayRevision(() => latest.current.refresh());
    const release = retainTagDisplayWatch([grant]);
    return () => { unsubscribe(); unwatch(); release(); };
  }, [focused, grant, owner, display.ownerId, retire]);

  const tagsVisible = focused && !!owner && owner === display.ownerId && !!grant && grant === display.grant &&
    (!retired || !Object.is(retired.receipt, options.receipt));
  const canDisplayNow = () => {
    const current = tagDisplayState();
    return tagsVisible && focusRef.current && latest.current.receipt === options.receipt && !!owner &&
      owner === current.ownerId && grant === current.grant && (!retiredRef.current || !Object.is(retiredRef.current.receipt, options.receipt));
  };
  return { tagsVisible, canDisplayNow, viewerId: display.ownerId, ownTagsVisible: display.ownTagsVisible };
}

/** The ordinary content may remain readable while saved tags await a current
 * grant. A focus or account change ends pending reads. */
export function useTagDisplayRead<T>(source: string, read: () => Promise<Result<T>>) {
  const display = useSyncExternalStore(subscribeTagDisplay, tagDisplayState, tagDisplayState);
  const scope = useMemo(() => ({ viewerId: display.ownerId }), [source, display.ownerId]);
  const [response, setResponse] = useState<{ scope: typeof scope; result: Result<T>; receipt: object } | null>(null);
  const focused = useRef(false);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    if (!focused.current) return;
    const turn = ++generation.current;
    let result: Result<T>;
    try { result = await read(); } catch { result = { ok: false, message: 'Could not load this information.' }; }
    if (turn !== generation.current || !focused.current) return;
    setResponse({ scope, result, receipt: {} });
  }, [scope, read]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    setResponse(null);
    void reload();
    return () => { focused.current = false; generation.current++; setResponse(null); };
  }, [reload]));

  const result = response?.scope === scope ? response.result : null;
  const grant = useTagDisplayGrant({
    grant: result?.ok ? result.grant : null, viewerId: response?.scope.viewerId ?? null,
    receipt: response?.receipt, refresh: reload, invalidatePending: () => { generation.current++; },
  });
  const update = useCallback((change: (value: T) => T | null) => {
    setResponse(previous => {
      if (previous?.scope !== scope || !previous.result.ok) return previous;
      const data = change(previous.result.data);
      return data === null ? previous : { ...previous, result: { ...previous.result, data } };
    });
  }, [scope]);

  return {
    data: result?.ok ? result.data : null, loading: !result,
    error: result && !result.ok ? result.message : '', ...grant, reload, update,
  };
}
