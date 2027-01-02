import { readFileSync } from 'fs';
import { join } from 'path';
import { NativeModules } from 'react-native';
import { redactCrashEvent } from '../crashInputPrivacy.ts';
import { jsOnlySentry } from '../jsOnlySentry.ts';

/** The object app/_layout.tsx really passes to Sentry.init, as in a release build. */
function layoutOptions(): Record<string, unknown> {
  const source = readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8');
  const start = source.indexOf('Sentry.init({') + 'Sentry.init('.length;
  const literal = source.slice(start, source.indexOf('\n});', start) + 2);
  const names = {
    sentryDsnFor: () => 'https://synthetic@example.invalid/1',
    redactCrashEvent, jsOnlySentry, __DEV__: false,
  };
  return new Function(...Object.keys(names), `return ${literal}`)(...Object.values(names));
}

const native = {
  initNativeSdk: jest.fn(async (_options: Record<string, unknown>) => true),
  captureEnvelope: jest.fn(async () => true),
  addBreadcrumb: jest.fn(), setUser: jest.fn(), setContext: jest.fn(), setExtra: jest.fn(), setTag: jest.fn(),
  fetchNativeRelease: jest.fn(async () => ({id:'com.example.app', version:'1.2.3', build:'45'})),
  fetchNativeDeviceContexts: jest.fn(async () => ({})), fetchModules: jest.fn(async () => '{}'),
  closeNativeSdk: jest.fn(async () => {}), disableNativeFramesTracking: jest.fn(),
};
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

type Sdk = {
  init: (options: unknown) => void;
  core: typeof import('@sentry/core');
  release: typeof import('@sentry/react-native/dist/js/integrations/release');
};
function loadSdk(): Sdk {
  let loaded!: Sdk;
  jest.isolateModules(() => {
    loaded = {
      init: require('@sentry/react-native/dist/js/sdk').init,
      core: require('@sentry/core'),
      release: require('@sentry/react-native/dist/js/integrations/release'),
    };
  });
  return loaded;
}

// One untouched copy of the SDK per start. A first, uncached load is slow.
const copies: Sdk[] = [];
beforeAll(() => {
  NativeModules.RNSentry = native;
  copies.push(loadSdk(), loadSdk());
}, 120_000);

/** Start the installed SDK. Tracing timers and global handlers are not under test. */
function start(options: Record<string, unknown>) {
  // Copies share global scopes, which an earlier start may have tied to native.
  (globalThis as {__SENTRY__?: unknown}).__SENTRY__ = undefined;
  const {init, core, release} = copies.shift()!;
  init({...options, defaultIntegrations:[release.nativeReleaseIntegration()]});
  return core;
}

beforeEach(() => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue({status:200, headers:{get:() => null}} as unknown as Response);
});
afterAll(() => { delete NativeModules.RNSentry; });
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

// Why the native SDK must stay off: it is started without any of the filters.
it('the SDK does not hand the redaction hooks to its native side', async () => {
  start({...layoutOptions(), enableNative:true});
  await settle();
  expect(native.initNativeSdk).toHaveBeenCalledTimes(1);
  const passed = native.initNativeSdk.mock.calls[0]![0];
  expect(passed.dsn).toBe('https://synthetic@example.invalid/1');
  for (const hook of ['beforeBreadcrumb', 'beforeSend', 'beforeSendTransaction']) expect(passed).not.toHaveProperty(hook);
});

it('the app never starts native crash or breadcrumb collection', async () => {
  const core = start(layoutOptions());
  core.addBreadcrumb({category:'navigation', message:'PRIVATE_CRUMB', data:{to:'/PRIVATE_ROUTE'}});
  core.setUser({id:'PRIVATE_USER'});
  core.captureException(new TypeError('PRIVATE_NOTE'));
  await core.getClient()!.flush(2000);
  await settle();
  // Reading the installed version is the only native call.
  const called = Object.entries(native).filter(([, call]) => call.mock.calls.length > 0).map(([name]) => name);
  expect(called).toEqual(['fetchNativeRelease']);

  // JavaScript crash reports still leave, redacted, under the name the source
  // map upload gives this build: id@version+build, with the build as dist.
  const bodies = (globalThis.fetch as jest.Mock).mock.calls.map(call => Buffer.from(call[1].body).toString());
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toContain('PRIVATE_');
  const event = JSON.parse(bodies[0]!.trim().split('\n').pop()!);
  expect(event.exception.values[0].type).toBe('TypeError');
  expect(event).toMatchObject({release:'com.example.app@1.2.3+45', dist:'45'});
});

it('a report is still sent when the installed version cannot be read', async () => {
  native.fetchNativeRelease.mockRejectedValueOnce(new Error('unavailable'));
  const event = {type:undefined, exception:{values:[{type:'Error'}]}};
  await expect(jsOnlySentry.integrations[0]!.processEvent(event)).resolves.toBe(event);
  expect(event).not.toHaveProperty('release');
});

// The plugin could start the native side before any of our code runs.
it('the build does not start Sentry natively', () => {
  const { expo } = JSON.parse(readFileSync(join(__dirname, '../../../app.json'), 'utf8'));
  const names = (expo.plugins as (string | [string, object?])[]).filter(p => JSON.stringify(p).includes('sentry'));
  expect(names).toEqual(['@sentry/react-native']); // no options, so useNativeInit keeps its default, false
});

// The owner approved crash reports only: no performance samples, and no
// tracing headers (sentry-trace, baggage) on the app's own requests.
it('the app sends crash reports only, no performance samples', () => {
  const options = layoutOptions();
  expect(options.tracesSampleRate).toBeUndefined();
  expect(options.tracesSampler).toBeUndefined();
});

it('the installed SDK sets up no tracing for the options of the app', () => {
  const { getDefaultIntegrations } = require('@sentry/react-native/dist/js/integrations/default');
  // init() adds these defaults before it asks for the integrations (dist/js/sdk.js).
  const names = (options: Record<string, unknown>): string[] => getDefaultIntegrations({
    enableAutoPerformanceTracing: true, enableAppStartTracking: true,
    enableNativeFramesTracking: true, enableStallTracking: true, ...options,
  }).map((integration: { name: string }) => integration.name);
  const tracing = ['ReactNativeTracing', 'AppRegistry', 'StallTracking', 'TimeToDisplay', 'ExpoRouter'];
  // These are the names in the installed SDK: with samples on, all are there.
  expect(names({ ...layoutOptions(), tracesSampleRate: 0.1 })).toEqual(expect.arrayContaining(tracing));
  expect(names(layoutOptions()).filter(name => tracing.includes(name))).toEqual([]);
});

it('an upload to Sentry is not recorded as app activity, and other requests are redacted', () => {
  const xhr = (url: string) => jsOnlySentry.beforeBreadcrumb({category:'xhr', type:'http', data:{url, method:'POST', status_code:200}});
  expect(xhr('https://example.invalid/api/1/envelope/?sentry_version=7&sentry_key=synthetic')).toBeNull();
  const kept = xhr('https://example.invalid/api/places?q=PRIVATE_PLACE');
  expect(kept).toMatchObject({category:'xhr'});
  expect(JSON.stringify(kept)).not.toContain('PRIVATE_');
});
