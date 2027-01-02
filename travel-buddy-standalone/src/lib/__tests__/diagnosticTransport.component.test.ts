import { diagnosticOptions } from '../sentryPrivacy.ts';
import { ReactNativeClient } from '@sentry/react-native/dist/js/client';
import { createTransport, Scope } from '@sentry/core';
import { defaultStackParser } from '@sentry/browser';

// Use the installed JS client and an in-memory transport. Do not initialize
// native crash collection or depend on the application's Sentry test stub.
test('mobile crash envelopes preserve frames and status without private breadcrumb or exception text', async () => {
  const bodies: string[] = [];
  const client = new ReactNativeClient({
    ...diagnosticOptions,
    enableNative: false, dsn: 'https://synthetic@example.invalid/1',
    stackParser: defaultStackParser, integrations: [],
    transport: options => createTransport(options, async ({body}) => {
      bodies.push(Buffer.from(body).toString());
      return { statusCode: 200 };
    }),
  });
  const scope = new Scope();
  const url = 'https://example.invalid/api/invite/PRIVATE_LINK/accept?query=PRIVATE_QUERY';
  scope.addBreadcrumb({category:'console',message:'PRIVATE_LOG',data:{arguments:['PRIVATE_LOG']}});
  scope.addBreadcrumb({category:'fetch',data:{url,status_code:409,method:'POST'}});
  scope.addBreadcrumb({category:'xhr',data:{url,status_code:409,method:'POST'}});
  scope.setUser({id:'249ee82b-889e-44bc-95bb-d0a1ea6c84c0',email:'PRIVATE_EMAIL@example.invalid'});
  const err = new TypeError('PRIVATE_ERROR');
  err.stack = 'TypeError: PRIVATE_ERROR\n    at render (app:///main.jsbundle:42:3)';
  client.captureException(err, {}, scope);
  expect(await client.flush(3000)).toBe(true);
  expect(bodies).toHaveLength(1);
  const body = bodies[0]!;
  expect(body).toContain('TypeError');
  expect(body).toContain('main.jsbundle');
  expect(body).toContain('249ee82b-889e-44bc-95bb-d0a1ea6c84c0');
  expect(body).toContain('409');
  expect(body).toContain('POST');
  expect(Array.from(new Set(body.match(/PRIVATE_[A-Z]+/g)))).toEqual([]);
});
