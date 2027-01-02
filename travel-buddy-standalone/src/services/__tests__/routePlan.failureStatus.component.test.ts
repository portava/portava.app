/** fetchRoutePlan says which failure is an answer about the route: the open screen drops it only for that. */
const mockToken = jest.fn();
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: () => mockToken() }));

import { fetchRoutePlan } from '../routePlan.ts';

afterEach(() => { jest.restoreAllMocks(); });
const answer = (status: number) => jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status, json: async () => ({}) } as Response);

it.each([[404, 'tok', 404], [503, 'tok', 503], [401, 'tok', 401], [401, null, undefined]])('a %s with the token %s carries the status %s', async (status, token, carried) => {
  mockToken.mockResolvedValue(token);
  answer(status);
  const error = await fetchRoutePlan('rp-1').catch((e: unknown) => e as Error & { status?: number });
  expect((error as { status?: number }).status).toBe(carried);
  expect((error as Error).message).toBe('Could not load this route. Please try again.');
});
