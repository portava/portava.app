import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useVisualStatusChannel } from '../useVisualStatusChannel.ts';
import { supabase } from '../../lib/supabase.ts';

// NOTE: intentionally exhaustive — the hook opens and closes one channel, and nothing here may reach a real client.
jest.mock('../../lib/supabase.ts', () => ({
  ...jest.requireActual('../../lib/supabase.ts'),
  isSupabaseConfigured: true,
  supabase: { channel: jest.fn(), removeChannel: jest.fn() },
}));

const topics = new Map<string, any>();
const status = new Set<(next: AppStateStatus) => void>();
const ready = { new: { id: '1', entity_type: 'event', status: 'ready', hero_path: 'https://example.test/banner' } };
const listen = (onReady: () => void) =>
  renderHook(() => useVisualStatusChannel({ entityType: 'event', entityId: 'one', onReady }));

beforeEach(() => {
  topics.clear();
  status.clear();
  jest.clearAllMocks();
  AppState.currentState = 'active';
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, cb) => {
    status.add(cb);
    return { remove: () => { status.delete(cb); } };
  });
  // Keep closing channels discoverable until their async removal finishes.
  (supabase.removeChannel as jest.Mock).mockImplementation(() => new Promise(() => {}));
  (supabase.channel as jest.Mock).mockImplementation((topic: string) => {
    if (topics.has(topic)) return topics.get(topic);
    const ch = {
      subscribed: false,
      receive: (_value: unknown) => {},
      on(_kind: string, filter: any, handler: (value: unknown) => void) {
        if (this.subscribed) throw Error('cannot add postgres_changes after subscribe');
        expect(filter.filter).toBe('entity_id=eq.one');
        this.receive = handler;
        return this;
      },
      subscribe() { this.subscribed = true; return this; },
    };
    topics.set(topic, ch);
    return ch;
  });
});

afterEach(() => { jest.restoreAllMocks(); });

it('shares one subscription for two screens and releases it only after the last leaves', async () => {
  const a = jest.fn(), b = jest.fn();
  const one = await listen(a), two = await listen(b);
  expect(supabase.channel).toHaveBeenCalledTimes(1);
  const [ch] = topics.values();
  ch.receive(ready);
  await one.unmount();
  expect(supabase.removeChannel).not.toHaveBeenCalled();
  ch.receive(ready);
  expect(a).toHaveBeenCalledTimes(1);
  expect(b).toHaveBeenCalledTimes(2);
  await two.unmount();
  expect(supabase.removeChannel).toHaveBeenCalledTimes(1);
  ch.receive(ready);
  expect(b).toHaveBeenCalledTimes(2);
});

it('handles duplicate foreground events and immediate return during asynchronous cleanup', async () => {
  const a = jest.fn();
  const one = await listen(a);
  for (const s of ['active', 'background', 'active', 'active'] as const) {
    await act(() => { status.forEach(update => update(s)); });
  }
  expect(topics.size).toBe(2);
  const [old, current] = topics.values();
  old.receive(ready);
  expect(a).not.toHaveBeenCalled();
  current.receive(ready);
  expect(a).toHaveBeenCalledTimes(1);
  await one.unmount();
  expect(status.size).toBe(0);
  expect(supabase.removeChannel).toHaveBeenCalledTimes(2);
});
