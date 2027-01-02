import { ensureProfile, _setTestSessionToken, reportEnsureProfileFailure } from '../auth.ts';

const mockCapture = jest.fn();
const mockTag = jest.fn();
const mockUser = jest.fn();
jest.mock('../../lib/sentry.ts', () => ({
  ...jest.requireActual('../../lib/sentry.ts'),
  getSentry: () => ({
    withScope: (callback: (scope: unknown) => void) => callback({setUser:mockUser, setTag:mockTag}),
    captureException: mockCapture,
  }),
}));

const id = '6e7a53c1-0f0b-461f-823a-e1306b189b81';
afterEach(() => {
  _setTestSessionToken(null);
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('reports the failed bootstrap stage without forwarding the server response', async () => {
  const prior = process.env.EXPO_PUBLIC_API_BASE_URL;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  _setTestSessionToken('fixture');
  const request = jest.spyOn(globalThis,'fetch').mockResolvedValue({
    ok:false,status:409,json: async () => ({message:'PRIVATE_SERVER_TEXT'}),
  } as Response);
  try {
    await ensureProfile(id, 'PRIVATE_EMAIL@example.invalid').catch(e => reportEnsureProfileFailure('signIn',id,e));
    expect(request).toHaveBeenCalledTimes(1);
    expect(mockUser).toHaveBeenCalledWith({id});
    expect(mockTag).toHaveBeenCalledWith('ensureProfile_stage','signIn');
    expect(mockTag).toHaveBeenCalledWith('ensureProfile_status','409');
    expect(mockCapture).toHaveBeenCalledTimes(1);
    const diagnostic = mockCapture.mock.calls[0]![0];
    expect(diagnostic).toBeInstanceOf(Error);
    expect(diagnostic.message).not.toContain('PRIVATE_');
    expect(diagnostic.stack ?? '').not.toContain('PRIVATE_');
  } finally {
    if (prior === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = prior;
  }
});

it('a reporting failure never blocks sign-in', () => {
  mockCapture.mockImplementationOnce(() => { throw new Error('unavailable'); });
  expect(() => reportEnsureProfileFailure('signIn',id,new Error('offline'))).not.toThrow();
});
