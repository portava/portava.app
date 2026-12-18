import { appStateListeners, counters } from './bridge.ts';
export const Platform = { OS: 'android' as const, Version: 36, select: (o: Record<string, unknown>) => o['android'] ?? o['default'] };
export const AppState = {
  currentState: 'active',
  addEventListener(_type: 'change', listener: (state: string) => void) {
    appStateListeners.add(listener); counters.appStateSubscriptions++;
    return { remove() { if (appStateListeners.delete(listener)) counters.appStateSubscriptions--; } };
  },
};
