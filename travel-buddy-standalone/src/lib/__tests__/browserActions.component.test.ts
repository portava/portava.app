import { askAboutText } from '../browserCompass.ts';
import { destinations, saveStop, shareToThread } from '../browserActions.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { getMyThreads, sendMessage } from '../../services/messaging.ts';
import { createPlanItem } from '../../features/trips/planning/tripPlan.ts';
import { postCompassAsk } from '../../services/compass.ts';

// NOTE: replace the account and outbound service boundaries. No real messages,
// itinerary mutations or AI requests should result from a test.
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: jest.fn() }));
jest.mock('../../services/messaging.ts', () => ({ getMyThreads: jest.fn(), sendMessage: jest.fn() }));
jest.mock('../../services/trips.ts', () => ({ listMyTrips: jest.fn() }));
// NOTE: the real plan service initializes Supabase and can write itinerary stops.
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({ createPlanItem: jest.fn() }));
// NOTE: isolate the real Compass network and streaming clients from the test.
jest.mock('../../services/compass.ts', () => ({ postCompassAsk: jest.fn() }));

const owner = { ownerId: 'a', sessionId: 'a1', isCurrent: () => true, invalidate: () => {} };
const ctx = { ownerId: 'a', current: () => true };
const choice = { id: 'b', name: 'Dinner', detail: 'group' };
const url = 'https://example.org/menu';
const threads = (isE2ee?: boolean) => ({ ok: true, data: { threads: [
  { id: 'b', threadType: 'group', title: 'Dinner', otherMembers: [], isE2ee },
] } } as unknown as Awaited<ReturnType<typeof getMyThreads>>);
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue(owner);
});
it('labels untitled chat recipients without repeating handles or exposing a deleted identity', async () => {
  const result = threads(true);
  Object.assign(result.data!.threads[0]!, { title: null, otherMembers: [
    { name: 'river', handle: 'river' },
    { name: 'Ada', handle: '@ada_travels' },
    { name: '', handle: 'deleted_0123456789abcdef0123456789abcdef' },
  ] });
  jest.mocked(getMyThreads).mockResolvedValue(result);
  expect(await destinations(ctx, true)).toEqual([
    { id: 'b', name: '@river, Ada, Traveler', detail: 'group · @ada_travels' },
  ]);
});
it('only sends to the selected thread using its current encryption setting', async () => {
  jest.mocked(getMyThreads).mockResolvedValueOnce(threads(false)).mockResolvedValueOnce(threads(true));
  const [selected] = await destinations(ctx, true);
  expect(sendMessage).not.toHaveBeenCalled();
  jest.mocked(sendMessage).mockResolvedValue({ ok: true } as Awaited<ReturnType<typeof sendMessage>>);
  await shareToThread(ctx, selected, url, 'c_1');
  expect(sendMessage).toHaveBeenCalledWith('b', url, { isE2ee: true, clientId: 'c_1' }, owner);
});
it('will not downgrade unknown encryption or send from a changed account', async () => {
  jest.mocked(getMyThreads).mockResolvedValue(threads());
  await expect(shareToThread(ctx, choice, url, 'c_1')).rejects.toThrow();
  await expect(shareToThread({ ...ctx, ownerId: 'c' }, choice, url, 'c_1')).rejects.toThrow();
  expect(sendMessage).not.toHaveBeenCalled();
});
it('creates private stops only with a reviewed date and account', async () => {
  await expect(saveStop(ctx, choice, 'Cafe', url, '2026-02-30', true)).rejects.toThrow();
  await expect(saveStop({ ...ctx, current: () => false }, choice, 'Cafe', url, '', true)).rejects.toThrow();
  expect(createPlanItem).not.toHaveBeenCalled();
  await saveStop(ctx, choice, 'Cafe', url, '2026-12-30', false);
  expect(createPlanItem).toHaveBeenCalledWith('b', expect.objectContaining({
    title: 'Cafe', privacyScope: 'private', status: 'tentative', notes: url, dayDate: '2026-12-30',
  }), { owner, isCurrent: ctx.current });
});
it('sends only the reviewed quotation, question and domain to Compass', async () => {
  jest.mocked(postCompassAsk).mockResolvedValue({ ok: true, data: { message: 'Tea' } } as Awaited<ReturnType<typeof postCompassAsk>>);
  expect(await askAboutText(ctx, 'example.org', 'Trà', 'English', true)).toBe('Tea');
  const [prompt] = jest.mocked(postCompassAsk).mock.calls[0];
  expect(prompt).toContain('example.org');
  expect(prompt).toContain('Trà');
  expect(prompt).not.toContain('/menu');
  await expect(askAboutText(ctx, 'example.org', 'x'.repeat(1100), 'English', true)).rejects.toThrow();
  expect(postCompassAsk).toHaveBeenCalledTimes(1);
});
