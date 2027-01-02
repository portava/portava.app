/**
 * GenerateHeaderSheet — a preview and its acceptance stay on the item they were
 * made for.
 *
 * The sheet stays mounted while its parent toggles `visible` and can be handed a
 * different entity, so a reply can arrive after the sheet moved on. Every reply
 * here is held and released by hand; the visuals service is synthetic and no
 * image provider is involved.
 *
 * RED before the fix: a late generation for A replaced B's preview, a late
 * acceptance for A applied and dismissed B, and `{ ok: true, data: { ok: false } }`
 * was treated as applied.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, act } from '@testing-library/react-native';

jest.mock('react-native', () => {
  const real = jest.requireActual('react-native');
  const R = require('react');
  const Sheet = ({ visible, children }: any) => (visible ? R.createElement(real.View, null, children) : null);
  return new Proxy(real, { get: (t, p, r) => (p === 'Modal' ? Sheet : Reflect.get(t, p, r)) });
});
// NOTE: exhaustive by design — renders the image URL as text so a test can read which preview is shown.
jest.mock('../../CachedImage.tsx', () => ({
  CachedImage: ({ source }: any) => require('react').createElement(require('react-native').Text, null, source.uri),
}));
let mockViewer: string | null = 'host-1';
let mockSessionRevision = 1;
// NOTE: exhaustive by design — the sheet reads the viewer and session revision.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockViewer, sessionRevision: mockSessionRevision }) }));
const mockGenerate = jest.fn();
const mockGet = jest.fn();
const mockAccept = jest.fn();
const mockRegenerate = jest.fn();
// NOTE: exhaustive by design — these four calls are the sheet's whole network surface.
jest.mock('../../../services/visuals.ts', () => ({
  generateVisual: (...a: any[]) => mockGenerate(...a),
  getVisual: (...a: any[]) => mockGet(...a),
  acceptVisual: (...a: any[]) => mockAccept(...a),
  regenerateVisual: (...a: any[]) => mockRegenerate(...a),
}));

import { GenerateHeaderSheet } from '../GenerateHeaderSheet.tsx';

const onDismiss = jest.fn();
const onAccepted = jest.fn();
const ready = (id: string) => ({ ok: true, data: { id, status: 'ready', imageUrl: `fixture-${id}` } });
const queued = (id: string) => ({ ok: true, data: { id, status: 'queued', imageUrl: null } });
const polled = (id: string, entityId: string, status = 'ready', entityType = 'event') => ({
  ok: true,
  data: { visual: { id, entity_type: entityType, entity_id: entityId, status, source_image_url: status === 'ready' ? `fixture-${id}` : null } },
});
const sheet = (entityId: string, visible = true, entityType: 'event' | 'place' = 'event') => (
  <GenerateHeaderSheet entityId={entityId} entityType={entityType} visible={visible} onDismiss={onDismiss} onAccepted={onAccepted} />
);
function held() {
  let resolve!: (r: any) => void;
  const promise = new Promise<any>((r) => { resolve = r; });
  return { promise, release: (r: any) => act(async () => { resolve(r); }) };
}
const advance = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const press = (text: string) => fireEvent.press(screen.getByText(text));
/** Press without awaiting the handler: fireEvent waits for it, and its reply is being held. */
const begin = (text: string) => act(async () => { void fireEvent.press(screen.getByText(text)); });
/** The intro sentence repeats the label, so take the button (the last match). */
const generateNow = () => screen.getAllByText('Generate now').at(-1)!;
const outcome = () => ({ applied: onAccepted.mock.calls, dismissed: onDismiss.mock.calls.length });
const UNTOUCHED = { applied: [], dismissed: 0 };
let alert: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.resetAllMocks();
  mockViewer = 'host-1';
  mockSessionRevision = 1;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockGenerate.mockImplementation(({ entityId }: any) => Promise.resolve(ready(entityId)));
  mockAccept.mockResolvedValue({ ok: true, data: { ok: true } });
});
afterEach(() => { alert.mockRestore(); jest.useRealTimers(); });

describe('current preview', () => {
  it('is applied once on an explicit accept, for the viewer who opened it', async () => {
    await render(sheet('B'));
    expect(screen.getByText('fixture-B')).toBeTruthy();
    await press('Use this image');
    expect(mockAccept).toHaveBeenCalledTimes(1);
    expect(mockAccept).toHaveBeenCalledWith('B', expect.objectContaining({ viewerId: 'host-1' }));
    expect(outcome()).toEqual({ applied: [['fixture-B']], dismissed: 1 });
  });

  it('is sent once when the button is pressed twice before the sheet re-renders', async () => {
    const reply = held();
    mockAccept.mockReturnValue(reply.promise);
    await render(sheet('B'));
    const button = screen.getByText('Use this image');
    await act(async () => { void fireEvent.press(button); void fireEvent.press(button); });
    expect(mockAccept).toHaveBeenCalledTimes(1);
    await reply.release({ ok: true, data: { ok: true } });
    expect(outcome()).toEqual({ applied: [['fixture-B']], dismissed: 1 });
  });

  it.each([
    ['a negative acknowledgement', async () => ({ ok: true, data: { ok: false } })],
    ['an empty acknowledgement', async () => ({ ok: true, data: {} })],
    ['a refusal', async () => ({ ok: false, message: 'nope', failure: 'refused' })],
    ['a lost reply', async () => { throw new Error('network'); }],
  ])('%s is never shown as applied and can be retried', async (_name, reply) => {
    mockAccept.mockImplementationOnce(reply);
    await render(sheet('B'));
    await press('Use this image');
    expect(outcome()).toEqual(UNTOUCHED);
    expect(alert).toHaveBeenCalledWith('Could not apply', expect.any(String));
    await press('Use this image');
    expect(outcome()).toEqual({ applied: [['fixture-B']], dismissed: 1 });
  });

  it('cannot be accepted while it is being regenerated', async () => {
    const regen = held();
    mockRegenerate.mockReturnValue(regen.promise);
    await render(sheet('B'));
    await begin('Regenerate');
    await press('Use this image');
    expect(mockAccept).not.toHaveBeenCalled();
    await regen.release({ ok: true, data: { id: 'B2', status: 'queued' } });
  });
});

describe('a retired opening', () => {
  it.each([['a different event', 'B'], ['the same event', 'A']])(
    'late generation cannot replace the preview after reopening %s', async (_name, next) => {
      const late = held();
      mockGenerate.mockReturnValueOnce(late.promise);
      mockGenerate.mockResolvedValueOnce(ready('second'));
      const ui = await render(sheet('A'));
      await ui.rerender(sheet('A', false));
      await ui.rerender(sheet(next));
      expect(screen.getByText('fixture-second')).toBeTruthy();
      await late.release(ready('first'));
      expect(screen.queryByText('fixture-first')).toBeNull();
      expect(screen.getByText('fixture-second')).toBeTruthy();
      expect(mockGenerate).toHaveBeenCalledTimes(2);
    });

  it.each([
    ['success after reopening B', 'B', { ok: true, data: { ok: true } }],
    ['success after reopening A', 'A', { ok: true, data: { ok: true } }],
    ['failure after reopening B', 'B', { ok: false, message: 'late' }],
  ])('late acceptance: %s changes nothing', async (_name, next, reply) => {
    const late = held();
    mockAccept.mockReturnValueOnce(late.promise);
    const ui = await render(sheet('A'));
    await begin('Use this image');
    await ui.rerender(sheet('A', false));
    await ui.rerender(sheet(next));
    await late.release(reply);
    expect(outcome()).toEqual(UNTOUCHED);
    expect(alert).not.toHaveBeenCalled();
    // The new opening is not left blocked by the retired request.
    await press('Use this image');
    expect(outcome()).toEqual({ applied: [[`fixture-${next}`]], dismissed: 1 });
  });

  it('an entity change while open starts over for the new entity', async () => {
    const late = held();
    mockAccept.mockReturnValueOnce(late.promise);
    const ui = await render(sheet('A'));
    await begin('Use this image');
    await ui.rerender(sheet('B'));
    expect(screen.queryByText('fixture-A')).toBeNull();
    expect(screen.getByText('fixture-B')).toBeTruthy();
    await late.release({ ok: true, data: { ok: true } });
    expect(outcome()).toEqual(UNTOUCHED);
    expect(screen.getByText('fixture-B')).toBeTruthy();
  });

  it('an entity type change with the same id retires the event preview', async () => {
    const ui = await render(sheet('A'));
    await ui.rerender(sheet('A', true, 'place'));
    expect(screen.queryByText('fixture-A')).toBeNull();
    expect(generateNow()).toBeTruthy();
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it('a late failed regeneration starts no extra generation', async () => {
    const late = held();
    mockRegenerate.mockReturnValueOnce(late.promise);
    const ui = await render(sheet('A'));
    await begin('Regenerate');
    await ui.rerender(sheet('A', false));
    await ui.rerender(sheet('B'));
    await late.release({ ok: false, message: 'late' });
    expect(mockGenerate).toHaveBeenCalledTimes(2); // one per opening
    expect(screen.getByText('fixture-B')).toBeTruthy();
    expect(screen.getByText('Regenerate')).toBeTruthy(); // not "Requesting…"
  });

  it('unmounting drops the acceptance and every pending poll', async () => {
    const late = held();
    mockAccept.mockReturnValueOnce(late.promise);
    const accepting = await render(sheet('A'));
    await begin('Use this image');
    await accepting.unmount();
    await late.release({ ok: true, data: { ok: true } });
    expect(outcome()).toEqual(UNTOUCHED);

    mockGenerate.mockResolvedValueOnce(queued('A2'));
    const polling = await render(sheet('A'));
    await polling.unmount();
    await advance(30_000);
    expect(mockGet).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('viewer', () => {
  it('a replacement sign-in by the same viewer retires the old acceptance', async () => {
    const late = held();
    mockAccept.mockReturnValueOnce(late.promise);
    const ui = await render(sheet('A'));
    await begin('Use this image');
    mockSessionRevision++;
    await ui.rerender(sheet('A'));
    await late.release({ ok: true, data: { ok: true } });
    expect(outcome()).toEqual(UNTOUCHED);
    expect(screen.queryByText('fixture-A')).toBeNull();
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    await press('Try again');
    expect(mockGenerate).toHaveBeenCalledTimes(2);
    await press('Use this image');
    expect(outcome()).toEqual({ applied: [['fixture-A']], dismissed: 1 });
  });

  it('a switch retires the preview and never generates for an account that did not open the sheet', async () => {
    const late = held();
    mockAccept.mockReturnValueOnce(late.promise);
    const ui = await render(sheet('A'));
    await begin('Use this image');
    mockViewer = 'host-2';
    await ui.rerender(sheet('A'));
    expect(screen.queryByText('fixture-A')).toBeNull();
    expect(screen.getByText('Account changed')).toBeTruthy();
    await late.release({ ok: true, data: { ok: true } });
    expect(outcome()).toEqual(UNTOUCHED);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    await press('Try again');
    expect(mockGenerate).toHaveBeenLastCalledWith(expect.anything(), { viewerId: 'host-2' });
  });
});

describe('polling', () => {
  beforeEach(() => { mockGenerate.mockImplementation(({ entityId }: any) => Promise.resolve(queued(entityId))); });

  it('waits, never overlaps, then shows the preview and stops', async () => {
    const slow = held();
    mockGet.mockReturnValueOnce(slow.promise);
    await render(sheet('A'));
    await advance(30_000);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await slow.release(polled('A', 'A', 'generating'));
    mockGet.mockResolvedValue(polled('A', 'A'));
    await advance(3_000);
    expect(screen.getByText('fixture-A')).toBeTruthy();
    await advance(30_000);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a poll from a closed opening neither shows its image nor stops the current poll', async () => {
    const stale = held();
    mockGet.mockReturnValueOnce(stale.promise);
    const ui = await render(sheet('A'));
    await advance(3_000);
    const { signal } = mockGet.mock.calls[0][1];
    await ui.rerender(sheet('A', false));
    expect(signal.aborted).toBe(true);
    await ui.rerender(sheet('B'));
    await stale.release(polled('A', 'A'));
    expect(screen.queryByText('fixture-A')).toBeNull();
    mockGet.mockResolvedValue(polled('B', 'B'));
    await advance(3_000);
    expect(screen.getByText('fixture-B')).toBeTruthy();
  });

  it('after a regeneration only the new visual is polled and shown', async () => {
    mockGet.mockResolvedValueOnce(polled('A', 'A'));
    await render(sheet('A'));
    await advance(3_000);
    mockRegenerate.mockResolvedValue({ ok: true, data: { id: 'A2', status: 'queued' } });
    await press('Regenerate');
    // A reply about the visual that was replaced is not this one's result.
    mockGet.mockResolvedValueOnce(polled('A', 'A'));
    await advance(3_000);
    expect(screen.queryByText('fixture-A')).toBeNull();
    mockGet.mockResolvedValueOnce(polled('A2', 'A'));
    await advance(3_000);
    expect(screen.getByText('fixture-A2')).toBeTruthy();
    expect(mockGet.mock.calls.map((c) => c[0])).toEqual(['A', 'A2', 'A2']);
    await press('Use this image');
    expect(mockAccept).toHaveBeenCalledWith('A2', expect.anything());
  });

  it('ignores a visual that belongs to another entity', async () => {
    mockGet.mockResolvedValue(polled('A', 'someone-else'));
    await render(sheet('A'));
    await advance(3_000);
    expect(screen.queryByText('fixture-A')).toBeNull();
  });

  it('lost access stops polling and shows the reason; retry re-checks without a new generation', async () => {
    mockGet.mockResolvedValueOnce({ ok: false, message: 'No access', failure: 'refused' });
    await render(sheet('A'));
    await advance(3_000);
    expect(screen.getByText('No access')).toBeTruthy();
    await advance(30_000);
    expect(mockGet).toHaveBeenCalledTimes(1);
    mockGet.mockResolvedValue(polled('A', 'A'));
    await press('Try again');
    await advance(3_000);
    expect(screen.getByText('fixture-A')).toBeTruthy();
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockRegenerate).not.toHaveBeenCalled();
  });

  it('rides out a brief outage, then offers a retry that resumes the same job', async () => {
    mockGet.mockRejectedValue(new Error('offline'));
    await render(sheet('A'));
    await advance(4 * 3_000);
    expect(screen.getByText('Creating your image…')).toBeTruthy();
    await advance(3_000);
    expect(screen.getByText('Could not check progress')).toBeTruthy();
    expect(jest.getTimerCount()).toBe(0);
    mockGet.mockResolvedValue(polled('A', 'A'));
    await press('Try again');
    await advance(3_000);
    expect(screen.getByText('fixture-A')).toBeTruthy();
    expect(mockRegenerate).not.toHaveBeenCalled();
  });
});

describe('errors', () => {
  it('a failed start shows its message and one retry generates once', async () => {
    mockGenerate.mockResolvedValueOnce({ ok: false, message: 'Limit reached' });
    await render(sheet('A'));
    expect(screen.getByText('Limit reached')).toBeTruthy();
    const retry = screen.getByText('Try again');
    await act(async () => { void fireEvent.press(retry); void fireEvent.press(retry); });
    expect(mockGenerate).toHaveBeenCalledTimes(2);
    expect(screen.getByText('fixture-A')).toBeTruthy();
  });

  it('a refused regeneration does not fall back to a new generation', async () => {
    mockRegenerate.mockResolvedValue({ ok: false, message: 'Not the host', failure: 'refused' });
    await render(sheet('A'));
    await press('Regenerate');
    expect(screen.getByText('Not the host')).toBeTruthy();
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });
});

it('keeps place preferences through a failed start and the regenerate fallback', async () => {
  mockGenerate.mockResolvedValueOnce({ ok: false, message: 'Busy' });
  mockRegenerate.mockResolvedValue({ ok: false, message: 'gone', failure: 'missing' });
  await render(sheet('P', true, 'place'));
  expect(mockGenerate).not.toHaveBeenCalled();
  await press('Cinematic');
  await press('Sunset');
  await press('Illustrated');
  await fireEvent.press(generateNow());
  await press('Try again');
  await press('Regenerate');
  expect(mockGenerate).toHaveBeenCalledTimes(3);
  for (const [input] of mockGenerate.mock.calls) {
    expect(input).toEqual({
      entityType: 'place', entityId: 'P', purpose: 'place_header', style: 'cinematic',
      preferences: { timeOfDay: 'sunset', renderMode: 'illustrated' },
    });
  }
});

it('has a named close control that dismisses without applying', async () => {
  await render(sheet('A'));
  await fireEvent.press(screen.getByRole('button', { name: 'Close header image generator' }));
  expect(outcome()).toEqual({ applied: [], dismissed: 1 });
  expect(mockAccept).not.toHaveBeenCalled();
});
