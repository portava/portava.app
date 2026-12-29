import { ReactNativeClient } from '@sentry/react-native/dist/js/client';
import { createTransport, Scope } from '@sentry/core';
import { defaultStackParser } from '@sentry/browser';
import { AppState } from 'react-native';
import { reportCrash, retryPendingCrash } from '../crashReporter.ts';
import { redactCrashBreadcrumb, redactCrashEvent } from '../crashInputPrivacy.ts';

const mockUser = jest.fn();
const mockExtra = jest.fn();
const mockCapture = jest.fn();
const mockSpySentry = {
  withScope: (callback: (scope: unknown) => void) => callback({setUser:mockUser, setExtra:mockExtra}),
  captureException: mockCapture as (error: unknown) => unknown,
};
let mockSentry: typeof mockSpySentry | null = mockSpySentry;
jest.mock('../sentry.ts', () => ({
  ...jest.requireActual('../sentry.ts'),
  getSentry: () => mockSentry,
}));

const originalDev = __DEV__;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const id = '249ee82b-889e-44bc-95bb-d0a1ea6c84c0';
afterEach(() => {
  Object.assign(globalThis, { __DEV__: true });
  retryPendingCrash();
  mockSentry = mockSpySentry;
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
  expect(JSON.stringify(write.mock.calls)).not.toContain(id);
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

// ── Production reports through every destination ─────────────────────────────

const other = '7c1d5b0e-3f42-4a8b-9d6c-5e2f8a901b34';
const bundleStack = 'Error: PRIVATE_STACK_MESSAGE\n    at screen (app:///index.android.bundle:42:13)\nPRIVATE_STACK_TAIL';

function production() {
  Object.assign(globalThis, {__DEV__:false});
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  return {
    write: jest.spyOn(console, 'error').mockImplementation(() => {}),
    post: jest.spyOn(globalThis, 'fetch').mockResolvedValue({ok:true} as Response),
  };
}
const posted = (post: jest.SpyInstance, call = 0) => JSON.parse(String(post.mock.calls[call]?.[1]?.body));

/** The installed SDK client with the hooks app/_layout.tsx gives Sentry.init,
 *  an in-memory transport, and `ambient` standing in for the global scope. */
function installedClient(ambient: Scope) {
  const bodies: string[] = [];
  const client = new ReactNativeClient({
    enableNative: false, dsn: 'https://synthetic@example.invalid/1', sendDefaultPii: false,
    beforeBreadcrumb: redactCrashBreadcrumb, beforeSend: redactCrashEvent, beforeSendTransaction: redactCrashEvent,
    stackParser: defaultStackParser, integrations: [],
    transport: options => createTransport(options, async ({body}) => {
      bodies.push(Buffer.from(body).toString());
      return {statusCode:200};
    }),
  });
  let active = ambient;
  mockSentry = {
    withScope: callback => {
      active = ambient.clone();
      try { callback(active); } finally { active = ambient; }
    },
    captureException: error => client.captureException(error, {}, active),
  };
  return {bodies, client};
}

it('nested errors, route parameters, breadcrumbs and attachments stay on the device', async () => {
  const {write, post} = production();
  const ambient = new Scope();
  ambient.setUser({id:other, email:'PRIVATE_EMAIL@example.invalid'});
  ambient.setTag('route', 'PRIVATE_ROUTE_TAG');
  ambient.setExtra('params', {inviteToken:'PRIVATE_ROUTE_PARAM'});
  ambient.setContext('route', {params:{tripId:'PRIVATE_ROUTE_CONTEXT'}});
  ambient.addBreadcrumb({category:'navigation', message:'PRIVATE_CRUMB_MESSAGE', data:{to:'/invite/PRIVATE_CRUMB_ROUTE'}});
  ambient.addAttachment({filename:'PRIVATE_ATTACHMENT_NAME.txt', data:'PRIVATE_ATTACHMENT_BODY'});
  const {bodies, client} = installedClient(ambient);

  const root = Object.assign(new Error('PRIVATE_ROOT_CAUSE'), {response:{body:'PRIVATE_RESPONSE'}});
  const middle = new AggregateError([new Error('PRIVATE_AGGREGATE_MEMBER')], 'PRIVATE_MIDDLE_CAUSE', {cause:root});
  const error = Object.assign(new TypeError('PRIVATE_OUTER /invite/PRIVATE_PATH?token=PRIVATE_QUERY', {cause:middle}), {params:{id:'PRIVATE_PROPERTY'}});
  error.stack = bundleStack + '\nCaused by: PRIVATE_CAUSED_BY\n    at PRIVATE_FUNCTION (/Users/PRIVATE_PERSON/PRIVATE_FILE.tsx:7:9)';
  reportCrash(error, '    at PRIVATE_COMPONENT (app:///index.android.bundle:22:3)\n    in Screen (route: /trip/PRIVATE_STACK_ROUTE)', {userId:id});
  expect(await client.flush(3000)).toBe(true);

  expect(bodies).toHaveLength(1);
  const leaks = [...bodies, ...[write, post].map(sink => JSON.stringify(sink.mock.calls))]
    .flatMap(text => text.match(/PRIVATE_[A-Z_]+/g) ?? []);
  expect(leaks).toEqual([]);
  expect(bodies[0]).not.toContain('"type":"attachment"');
  // The ambient scope belonged to someone else. No report may name them.
  expect(bodies[0] + JSON.stringify(post.mock.calls)).not.toContain(other);

  // Positive control: what is left still locates the crash.
  expect(posted(post)).toEqual({
    timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
    errorMessage: 'TypeError',
    errorStack: 'TypeError\n    at app:///index.android.bundle:42:13\n    at app:///source.js:7:9',
    componentStack: '    at app:///index.android.bundle:22:3',
    userId: id,
  });
  expect(JSON.parse(String(write.mock.calls[0]?.[1]))).toEqual({ ...posted(post), userId: undefined });
  const event = JSON.parse(bodies[0]!.trim().split('\n').pop()!);
  expect(event.exception.values).toHaveLength(1);
  expect(event.exception.values[0].type).toBe('TypeError');
  expect(event.exception.values[0].stacktrace.frames)
    .toContainEqual(expect.objectContaining({filename:'index.android.bundle', lineno:42, colno:13}));
  expect(event.breadcrumbs).toEqual([expect.objectContaining({category:'navigation'})]);
  // Reporting works on a copy. The screen's own error keeps its cause.
  expect(error.cause).toBe(middle);
});

it('the API request carries no session material', () => {
  const {post} = production();
  reportCrash(new Error('PRIVATE_NOTE'), '', {userId:id});
  const [url, init] = post.mock.calls[0]!;
  expect(url).toBe('https://example.invalid/api/crash-report');
  expect(init).toEqual({method:'POST', headers:{'Content-Type':'application/json'}, body:expect.any(String)});
});

it.each([
  ['rejects', () => Promise.reject(new Error('PRIVATE_OFFLINE'))],
  ['throws', () => { throw new Error('PRIVATE_OFFLINE'); }],
  ['never settles', () => new Promise<Response>(() => {})],
] as const)('an offline request that %s is attempted once and stays silent', async (_name, request) => {
  const {write, post} = production();
  post.mockImplementation(request as typeof fetch);
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  try {
    expect(() => reportCrash(new Error('PRIVATE_NOTE'), '', {userId:id})).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally { process.off('unhandledRejection', unhandled); }
  expect(unhandled).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(mockCapture).toHaveBeenCalledTimes(1);
});

it('an error that fails while being read is still reported', () => {
  const {post} = production();
  const error = new Error('PRIVATE_NOTE');
  Object.defineProperty(error, 'stack', {get() { throw new Error('PRIVATE_GETTER'); }});
  (error as Error & {cause:unknown}).cause = error;
  expect(() => reportCrash(error, '')).not.toThrow();
  expect(() => reportCrash('PRIVATE_THROWN_STRING' as unknown as Error, undefined as unknown as string)).not.toThrow();
  expect(post).toHaveBeenCalledTimes(2);
  expect(posted(post)).toMatchObject({errorMessage:'Error', componentStack:''});
  expect(JSON.stringify(post.mock.calls)).not.toContain('PRIVATE_');
});

it.each(['console', 'sentry', 'fetch'] as const)('a crash raised from the %s destination does not report itself again', sink => {
  const {write, post} = production();
  let entries = 0;
  // Bounded so that an unguarded reporter fails here instead of exhausting memory.
  const again = () => { if (++entries < 10) reportCrash(new Error('PRIVATE_NESTED'), ''); };
  if (sink === 'console') write.mockImplementation(again);
  if (sink === 'sentry') mockCapture.mockImplementation(again);
  if (sink === 'fetch') post.mockImplementation(() => { again(); return Promise.reject(new Error('offline')); });
  try {
    reportCrash(new Error('PRIVATE_NOTE'), '', {userId:id});
    expect([write, mockCapture, post].map(spy => spy.mock.calls.length)).toEqual([1, 1, 1]);
    // The next, separate crash is still reported.
    entries = 10;
    reportCrash(new RangeError('PRIVATE_NEXT'), '', {userId:id});
    expect(post).toHaveBeenCalledTimes(2);
    expect(posted(post, 1).errorMessage).toBe('RangeError');
  } finally { mockCapture.mockReset(); }
});

it('each report names only the account it was given', () => {
  const {write, post} = production();
  reportCrash(new Error('first'), '', {userId:id});
  reportCrash(new Error('second'), '', {userId:other});
  reportCrash(new Error('signed out'), '');
  expect(post.mock.calls.map((_, call) => posted(post, call).userId)).toEqual([id, other, undefined]);
  expect(write.mock.calls.map(call => JSON.parse(String(call[1])).userId)).toEqual([undefined, undefined, undefined]);
  expect(mockUser.mock.calls).toEqual([[{id}], [{id:other}]]);
});

it('a missing API address or Sentry client disables only that destination', () => {
  const {write, post} = production();
  delete process.env.EXPO_PUBLIC_API_BASE_URL;
  reportCrash(new Error('PRIVATE_NOTE'), '', {userId:id});
  expect(post).not.toHaveBeenCalled();
  expect(mockCapture).toHaveBeenCalledTimes(1);
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  mockSentry = null;
  reportCrash(new Error('PRIVATE_NOTE'), '', {userId:id});
  expect(post).toHaveBeenCalledTimes(1);
  expect(mockCapture).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(2);
});

it.each(['main.jsbundle', 'index.android.bundle'])('a release crash in %s keeps its file and position in Sentry', async bundle => {
  production();
  const {bodies, client} = installedClient(new Scope());
  const error = new TypeError('PRIVATE_NOTE');
  error.stack = `TypeError: PRIVATE_NOTE\n    at screen (/var/PRIVATE_USER/${bundle}:42:13)`;
  reportCrash(error, '', {userId:id});
  expect(await client.flush(3000)).toBe(true);
  const event = JSON.parse(bodies[0]!.trim().split('\n').pop()!);
  expect(event.exception.values[0].stacktrace.frames)
    .toEqual([expect.objectContaining({filename:bundle, lineno:42, colno:13})]);
  expect(bodies[0]).not.toContain('PRIVATE_');
});

it('retries one anonymous report on foreground, without repeating console, Sentry or a failed retry', async () => {
  const { write, post } = production();
  const remove = jest.fn();
  const subscribed = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove });
  post.mockRejectedValue(new Error('offline'));
  reportCrash(new RangeError('PRIVATE_TEXT'), 'at View (/PRIVATE_PATH/view.tsx:12:5)', {userId:id});
  await Promise.resolve();
  const resume = subscribed.mock.calls[0]![1] as (state: string) => void;
  resume('background');
  expect(post).toHaveBeenCalledTimes(1);
  resume('active');
  await Promise.resolve();
  resume('active');
  expect(remove).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1]![1]?.credentials).toBe('omit');
  expect(posted(post, 1)).toEqual({ ...posted(post), userId: undefined });
  expect(post.mock.calls[1]![1]?.body).not.toContain('PRIVATE');
  expect(write).toHaveBeenCalledTimes(1);
  expect(mockCapture).toHaveBeenCalledTimes(1);
});

it.each(['expired', 'endpoint changed', 'rate limited', 'superseded'])('does not repeat a report that is %s', async reason => {
  const { post } = production();
  if (reason === 'rate limited') post.mockResolvedValueOnce({ ok: false, status: 429 } as Response);
  else post.mockRejectedValueOnce(new Error('offline'));
  reportCrash(new Error('first'), '');
  await Promise.resolve();
  if (reason === 'expired') jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
  if (reason === 'endpoint changed') process.env.EXPO_PUBLIC_API_BASE_URL = 'https://other.invalid';
  if (reason === 'superseded') reportCrash(new Error('second'), '');
  const attempts = post.mock.calls.length;
  retryPendingCrash();
  expect(post).toHaveBeenCalledTimes(attempts);
});

it('a late failure cannot replace the latest pending report', async () => {
  const { post } = production();
  let fail!: () => void;
  post.mockImplementationOnce(() => new Promise<Response>((_, reject) => { fail = reject; }));
  reportCrash(new RangeError('first'), '');
  post.mockRejectedValueOnce(new Error('offline'));
  reportCrash(new TypeError('second'), '');
  await Promise.resolve();
  fail();
  await Promise.resolve();
  retryPendingCrash();
  expect(post).toHaveBeenCalledTimes(3);
  expect(posted(post, 2).errorMessage).toBe('TypeError');
});
