import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import type { SuggestGroup } from '../services/discovery.ts';
import type { InputSuggestion } from '../platform/input-assistance/types/inputSuggestion.ts';

/** People can withdraw from Discovery after an answer was served. */
export function isPeopleSearchType(type?: string): boolean {
  return type === 'user' || type === 'traveler' || type === 'travelers' || type === 'buddy' || type === 'buddies';
}

export function isPeopleSuggestion(row: InputSuggestion): boolean {
  return isPeopleSearchType(row.entityType) || isPeopleSearchType(row.destination?.entityType)
    || (row.action?.type === 'open_entity' && isPeopleSearchType(row.action.entityType));
}

export function withoutPeopleGroups(groups: SuggestGroup[]): SuggestGroup[] {
  if (!groups.some(group => isPeopleSearchType(group.type) || group.items.some(item => isPeopleSearchType(item.type)))) return groups;
  return groups.flatMap(group => {
    if (isPeopleSearchType(group.type)) return [];
    const items = group.items.filter(item => !isPeopleSearchType(item.type));
    return items.length === group.items.length ? [group] : items.length ? [{ ...group, items }] : [];
  });
}

/** Re-read a mounted people-capable query on return or reconnect. The low-rate
 * foreground check also recovers native connections without a network event. */
export function usePeopleSearchActivity(watch: boolean) {
  const navigation = useContext(NavigationContext);
  const [view, setView] = useState(() => ({
    available: AppState.currentState !== 'background' && AppState.currentState !== 'inactive'
      && globalThis.navigator?.onLine !== false && (navigation?.isFocused() ?? true),
    generation: 0,
  }));
  const current = useRef(view);
  const watching = useRef(false);
  const isCurrent = useCallback((generation: number) => watching.current &&
    current.current.available && current.current.generation === generation, []);
  useEffect(() => {
    if (!watch) return;
    watching.current = true;
    let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let online = globalThis.navigator?.onLine !== false;
    const available = () => foreground && online && (navigation?.isFocused() ?? true);
    function update() {
      const next = { available: available(), generation: current.current.generation + 1 };
      current.current = next;
      setView(next);
    }
    if (current.current.available !== available()) update();
    else setView(current.current);
    const onFocus = navigation?.addListener('focus', update);
    const onBlur = navigation?.addListener('blur', update);
    const app = AppState.addEventListener('change', state => {
      const next = state === 'active';
      if (foreground !== next) { foreground = next; update(); }
    });
    const connected = () => { online = true; update(); };
    const disconnected = () => { online = false; update(); };
    globalThis.addEventListener?.('online', connected); globalThis.addEventListener?.('offline', disconnected);
    const timer = setInterval(() => { if (available()) update(); }, 20_000);
    return () => {
      watching.current = false;
      current.current = { available: false, generation: current.current.generation + 1 };
      clearInterval(timer); app.remove(); onFocus?.(); onBlur?.();
      globalThis.removeEventListener?.('online', connected); globalThis.removeEventListener?.('offline', disconnected);
    };
  }, [watch, navigation]);
  return { ...view, isCurrent };
}
