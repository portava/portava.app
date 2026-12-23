import { shareCardRead } from '../../features/trips/planning/shareCardRead.ts';

it('shares sibling reads only within one trip and mounted viewer scope', async () => {
  const load = jest.fn(async (id: string) => id);
  const one = shareCardRead(load);
  const two = shareCardRead(load);
  const a = one('trip');
  expect(one('trip')).toBe(a);
  expect(two('trip')).not.toBe(a);
  expect(one('other')).not.toBe(a);
  expect(load).toHaveBeenCalledTimes(3);
  await expect(a).resolves.toBe('trip');
});

it('does not reuse an unfinished read after a write or on a later refresh', async () => {
  let finish!: (value: string) => void;
  const prior = new Promise<string>(resolve => { finish = resolve; });
  const load = jest.fn(async (_id: string) => 'new').mockReturnValueOnce(prior);
  const read = shareCardRead(load);
  const before = read('trip');
  await Promise.resolve();
  await expect(read('trip')).resolves.toBe('new');
  finish('old');
  await expect(before).resolves.toBe('old');
  expect(load).toHaveBeenCalledTimes(2);
});

it('lets the viewer retry after a failed read', async () => {
  const load = jest.fn(async (_id: string) => 'ok').mockRejectedValueOnce(new Error('offline'));
  const read = shareCardRead(load);
  await expect(read('trip')).rejects.toThrow('offline');
  await expect(read('trip')).resolves.toBe('ok');
});
