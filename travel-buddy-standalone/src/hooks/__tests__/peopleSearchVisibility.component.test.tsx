import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useSearchSuggestions } from '../useSearchSuggestions.ts';
import { useInputAssistance } from '../../platform/input-assistance/hooks/useInputAssistance.ts';
import { registerField, unregisterField } from '../../platform/input-assistance/contexts/fieldRegistry.ts';
import { _seedPolicyForTests } from '../../platform/input-assistance/services/policyStore.ts';
import { sharedSuggestionCache } from '../../platform/input-assistance/services/suggestionCache.ts';
import { resetTelemetrySink, setTelemetrySink } from '../../platform/input-assistance/services/inputTelemetry.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const mockLegacy = jest.fn();
const mockGateway = jest.fn();
// NOTE: these are the only two HTTP dependencies. The mounted hooks, their caches and account transitions are real.
jest.mock('../../services/discovery.ts', () => ({ getSearchSuggestions: (...args: unknown[]) => mockLegacy(...args) }));
// NOTE: returns the normal typed suggestion response without native credentials.
jest.mock('../../platform/input-assistance/services/inputAssistance.ts', () => ({ requestSuggestions: (...args: unknown[]) => mockGateway(...args) }));

const field = 'test.global-search.people-eligibility';
const stateListeners = new Set<(state: AppStateStatus) => void>();
const tick = async (ms = 280) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
const lifecycle = async (state: AppStateStatus) => { await act(() => { stateListeners.forEach(fn => fn(state)); }); };
const rows = (visible: boolean) => [
  { id: 'riverside-park', type: 'entity', label: 'Riverside Park', entityType: 'place', source: 'canonical', context: 'global_search', policyVersion: 'test' },
  ...(visible ? [{ id: 'riverside-person', type: 'entity', label: 'Riverside Person', entityType: 'user', source: 'canonical', context: 'global_search', policyVersion: 'test' }] : []),
];
let visible = true;
let outage = false;

beforeEach(() => {
  jest.useFakeTimers({now: new Date('2026-12-02T12:00:00Z')}); visible = true; outage = false;
  setDiscoveryViewerFromSession('one'); _seedPolicyForTests(['global_search'], {global_search:{privacyClass:'public'}});
  registerField(field, 'global_search', { debounceMs: 100 }); sharedSuggestionCache.clear();
  setTelemetrySink(() => {}); stateListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_name, cb) => {
    stateListeners.add(cb); return {remove: () => stateListeners.delete(cb)};
  }) as typeof AppState.addEventListener);
  mockGateway.mockReset().mockImplementation(async () => outage ? {ok:false,unavailable:true,error:'Network error'} :
    {ok:true, requestId:'answer', policyVersion:'test', suggestions:rows(visible)});
  mockLegacy.mockReset().mockImplementation(async () => outage ? {ok:false,aborted:false,error:'Network error'} :
    {ok:true, groups:rows(visible).map(row=>({type:row.entityType==='user'?'travelers':'places', label:row.label, items:[row]}))});
});

afterEach(() => {
  setDiscoveryViewerFromSession(null); unregisterField(field); sharedSuggestionCache.clear(); resetTelemetrySink();
  jest.restoreAllMocks(); jest.useRealTimers();
});

function useBoth(query: string) {
  const legacy = useSearchSuggestions(query);
  const gateway = useInputAssistance({fieldId:field,context:'global_search',text:query});
  return {legacy:legacy.groups.map(group=>group.label), gateway:gateway.suggestions.map(row=>row.label)};
}

it('keeps places usable on warm exact and prefix lookups while requiring fresh approval for people, including a restored person', async () => {
  const hook = await renderHook(({q}: {q: string}) => useBoth(q), {initialProps:{q:'river'}});
  await tick();
  expect(hook.result.current.legacy).toContain('Riverside Person');
  expect(hook.result.current.gateway).toContain('Riverside Person');
  visible = false;
  await hook.rerender({q:'rivers'});
  expect(hook.result.current.legacy).not.toContain('Riverside Person');
  expect(hook.result.current.gateway).toEqual(['Riverside Park']);
  await tick();
  await hook.rerender({q:'river'});
  expect(hook.result.current).toEqual({legacy:['Riverside Park'], gateway:['Riverside Park']});
  await tick();
  expect(mockLegacy).toHaveBeenCalledTimes(3); expect(mockGateway).toHaveBeenCalledTimes(3);
  visible = true;
  await hook.rerender({q:'rivers'}); await tick();
  expect(hook.result.current.legacy).toContain('Riverside Person');
  expect(hook.result.current.gateway).toContain('Riverside Person');
  await hook.unmount();
});

it('checks mounted people again, withholds them offline and after account changes, and accepts fresh rows on reconnect', async () => {
  const hook = await renderHook(() => useBoth('river'));
  await tick(); expect(hook.result.current.gateway).toContain('Riverside Person');
  visible = false;
  await tick(20_000); await tick();
  expect(hook.result.current).toEqual({legacy:['Riverside Park'],gateway:['Riverside Park']});
  visible = true;
  const readsBeforeReturn = mockLegacy.mock.calls.length;
  await lifecycle('background'); await lifecycle('active');
  await waitFor(() => {
    expect(mockLegacy.mock.calls.length).toBeGreaterThan(readsBeforeReturn);
    expect(hook.result.current.legacy).toContain('Riverside Person');
    expect(hook.result.current.gateway).toContain('Riverside Person');
  }, {timeout: 1200});
  await lifecycle('background');
  expect(hook.result.current).toEqual({legacy:['Riverside Park'],gateway:['Riverside Park']});
  outage = true;
  await lifecycle('active'); await tick();
  expect(hook.result.current.legacy).not.toContain('Riverside Person');
  expect(hook.result.current.gateway).not.toContain('Riverside Person');
  await act(() => { setDiscoveryViewerFromSession('two'); });
  expect(hook.result.current).toEqual({legacy:[],gateway:[]});
  outage = false; visible = false;
  await act(() => { _seedPolicyForTests(['global_search'], {global_search:{privacyClass:'public'}}); });
  await tick();
  expect(hook.result.current).toEqual({legacy:['Riverside Park'],gateway:['Riverside Park']});
  await hook.unmount();
});

it('drops people on browser disconnect and rechecks the open query on reconnect', async () => {
  const events = new Map<string, Set<() => void>>();
  const savedAdd = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const savedRemove = Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener');
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    value: (name: string, fn: () => void) => {
      const listeners = events.get(name) ?? new Set();
      listeners.add(fn);
      events.set(name, listeners);
    },
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    configurable: true,
    value: (name: string, fn: () => void) => events.get(name)?.delete(fn),
  });
  try {
    const hook = await renderHook(() => useBoth('river'));
    await tick();
    expect(hook.result.current.gateway).toContain('Riverside Person');
    await act(() => events.get('offline')?.forEach(fn => fn()));
    expect(hook.result.current).toEqual({legacy:['Riverside Park'], gateway:['Riverside Park']});
    await act(() => events.get('online')?.forEach(fn => fn()));
    expect(hook.result.current.legacy).not.toContain('Riverside Person');
    expect(hook.result.current.gateway).not.toContain('Riverside Person');
    await tick();
    expect(hook.result.current.legacy).toContain('Riverside Person');
    expect(hook.result.current.gateway).toContain('Riverside Person');
    await hook.unmount();
  } finally {
    if (savedAdd) Object.defineProperty(globalThis, 'addEventListener', savedAdd);
    else Reflect.deleteProperty(globalThis, 'addEventListener');
    if (savedRemove) Object.defineProperty(globalThis, 'removeEventListener', savedRemove);
    else Reflect.deleteProperty(globalThis, 'removeEventListener');
  }
});

it('returns eligible places for an empty global field without publishing people or polling for them', async () => {
  const view = await renderHook(() => useInputAssistance({fieldId:field,context:'global_search',text:''}));
  await tick();
  expect(view.result.current.suggestions.map(row => row.label)).toEqual(['Riverside Park']);
  expect(view.result.current.answeredText).toBe('');
  expect(mockGateway).toHaveBeenCalledTimes(1);
  await tick(20_000);
  expect(mockGateway).toHaveBeenCalledTimes(1);
});
