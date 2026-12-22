import { readFileSync } from 'fs';
import { join } from 'path';
import { NativeModules } from 'react-native';
import { redactCrashBreadcrumb, redactCrashEvent } from '../crashInputPrivacy.ts';
import { sentryRelease } from '../sentryRelease.ts';

/** The object app/_layout.tsx really passes to Sentry.init, as in a release build. */
function layoutOptions(): Record<string, unknown> {
  const source = readFileSync(join(__dirname, '../../../app/_layout.tsx'), 'utf8');
  const start = source.indexOf('Sentry.init({') + 'Sentry.init('.length;
  const literal = source.slice(start, source.indexOf('\n});', start) + 2);
  const names = {
    sentryDsnFor: () => 'https://synthetic@example.invalid/1',
    redactCrashBreadcrumb, redactCrashEvent, sentryRelease, __DEV__: false,
    Constants: {expoConfig:{version:'1.2.3', ios:{bundleIdentifier:'com.example.app'}}, platform:{ios:{buildNumber:'45'}}},
    Platform: {OS:'ios'},
  };
  return new Function(...Object.keys(names), `return ${literal}`)(...Object.values(names));
}

const native = {
  initNativeSdk: jest.fn(async (_options: Record<string, unknown>) => true),
  captureEnvelope: jest.fn(async () => true),
  addBreadcrumb: jest.fn(), setUser: jest.fn(), setContext: jest.fn(), setExtra: jest.fn(), setTag: jest.fn(),
  fetchNativeRelease: jest.fn(async () => ({id:'native', version:'0', build:'0'})),
  fetchNativeDeviceContexts: jest.fn(async () => ({})), fetchModules: jest.fn(async () => '{}'),
  closeNativeSdk: jest.fn(async () => {}),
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
  for (const call of Object.values(native)) expect(call).not.toHaveBeenCalled();

  // JavaScript crash reports still leave, redacted, with a usable version.
  const bodies = (globalThis.fetch as jest.Mock).mock.calls.map(call => Buffer.from(call[1].body).toString());
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toContain('PRIVATE_');
  const event = JSON.parse(bodies[0]!.trim().split('\n').pop()!);
  expect(event.exception.values[0].type).toBe('TypeError');
  expect(event).toMatchObject({release:'com.example.app@1.2.3+45', dist:'45'});
});

it('names the version on each platform and never guesses a build number', () => {
  const expoConfig = {version:'1.2.3', ios:{bundleIdentifier:'com.example.ios', buildNumber:'7'}, android:{package:'com.example.android', versionCode:2}};
  expect(sentryRelease({expoConfig, platform:{ios:{buildNumber:'45'}}}, 'ios')).toEqual({release:'com.example.ios@1.2.3+45', dist:'45'});
  // The configured numbers can be older than the installed build, so they are not used.
  expect(sentryRelease({expoConfig, platform:{ios:{buildNumber:null}}}, 'ios')).toEqual({release:'com.example.ios@1.2.3'});
  expect(sentryRelease({expoConfig, platform:{}}, 'android')).toEqual({release:'com.example.android@1.2.3'});
  expect(sentryRelease({expoConfig:null}, 'ios')).toEqual({});
  expect(sentryRelease({expoConfig}, 'web')).toEqual({});
});
