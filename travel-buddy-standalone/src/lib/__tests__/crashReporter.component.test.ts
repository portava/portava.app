import { reportCrash } from '../crashReporter.ts';

const mockUser = jest.fn();
const mockExtra = jest.fn();
const mockCapture = jest.fn();
jest.mock('../sentry.ts', () => ({
  ...jest.requireActual('../sentry.ts'),
  getSentry: () => ({
    withScope: (callback: (scope: unknown) => void) => callback({setUser:mockUser, setExtra:mockExtra}),
    captureException: mockCapture,
  }),
}));

const originalDev = __DEV__;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const id = '249ee82b-889e-44bc-95bb-d0a1ea6c84c0';
afterEach(() => {
  Object.assign(globalThis,{__DEV__:originalDev});
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([true, false])('restricts crash text at each sink with development=%s', dev => {
  Object.assign(globalThis, {__DEV__:dev});
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  const write = jest.spyOn(console, 'error').mockImplementation(() => {});
  const post = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ok:true} as Response);
  const err = new TypeError('PRIVATE_NOTE');
  err.stack = 'TypeError: PRIVATE_NOTE\n    at screen (file:///PRIVATE_USER/main.jsbundle:42:13)\nPRIVATE_TEXT';
  reportCrash(err,'at Row (/Users/PRIVATE_PERSON/Row.tsx:22:3)', {userId:id});
  expect(write).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(dev ? 0 : 1);
  expect(mockCapture).toHaveBeenCalledTimes(dev ? 0 : 1);
  if (!dev) {
    expect(mockUser).toHaveBeenCalledWith({id});
    const report = JSON.parse(String(post.mock.calls[0]?.[1]?.body));
    expect(report).toMatchObject({errorMessage:'TypeError',userId:id});
    expect(report.errorStack).toContain('main.jsbundle:42:13');
    expect(report.componentStack).toContain(':22:3');
    expect(mockCapture.mock.calls[0]![0].stack).toContain('main.jsbundle:42:13');
    expect(mockCapture.mock.calls[0]![0].message).not.toContain('PRIVATE_');
    expect(mockCapture.mock.calls[0]![0].stack).not.toContain('PRIVATE_');
  }
  for (const sink of [write, mockExtra, mockUser, post]) {
    expect(JSON.stringify(sink.mock.calls)).not.toContain('PRIVATE_');
  }
  expect(err.message).toBe('PRIVATE_NOTE');
});

it('a reporting failure cannot break recovery or suppress the independent report', () => {
  Object.assign(globalThis,{__DEV__:false});
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  jest.spyOn(console,'error').mockImplementation(() => { throw new Error('unavailable'); });
  const post = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  mockCapture.mockImplementationOnce(() => { throw new Error('unavailable'); });
  expect(() => reportCrash(new Error('PRIVATE_NOTE'), 'PRIVATE_TEXT', {userId:'PRIVATE_EMAIL'})).not.toThrow();
  expect(mockUser).not.toHaveBeenCalled();
  expect(mockCapture).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(post.mock.calls)).not.toContain('PRIVATE_');
});
