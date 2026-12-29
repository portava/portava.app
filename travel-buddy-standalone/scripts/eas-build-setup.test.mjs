import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Runs the hook with only `env` and a stand-in for EAS's set-env; answers its exit code and what was passed on. */
function configure(env, { withSetEnv = true } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'eas-set-env-'));
  try {
    const log = join(bin, 'passed-on');
    if (withSetEnv) {
      writeFileSync(join(bin, 'set-env'), `#!/bin/sh\necho "$1=$2" >> '${log}'\n`);
      chmodSync(join(bin, 'set-env'), 0o755);
    }
    const run = spawnSync('/bin/bash', [join(app, 'scripts/eas-configure-sentry.sh')],
      { env: { PATH: `${bin}:/usr/bin:/bin`, ...env }, encoding: 'utf8' });
    return { status: run.status, passedOn: existsSync(log) ? readFileSync(log, 'utf8').trim() : '', output: run.stdout, error: run.stderr };
  } finally { rmSync(bin, { recursive: true, force: true }); }
}

test('an app build without a crash service switches the upload off, and says so', () => {
  const run = configure({ EAS_BUILD: 'true' });
  assert.deepEqual([run.status, run.passedOn], [0, 'SENTRY_DISABLE_AUTO_UPLOAD=true']);
  assert.match(run.output, /will NOT be uploaded/);
});

test('a crash service that is configured, even in part, is never switched off', () => {
  for (const name of ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT']) {
    const run = configure({ EAS_BUILD: 'true', [name]: 'set' });
    assert.deepEqual([run.status, run.passedOn], [0, ''], name);
  }
});

test('a choice already made is kept, and nothing happens outside an EAS build', () => {
  for (const env of [{ EAS_BUILD: 'true', SENTRY_DISABLE_AUTO_UPLOAD: 'false' }, {}]) {
    const run = configure(env);
    assert.deepEqual([run.status, run.passedOn], [0, '']);
  }
});

test('the hook fails, and claims nothing, when the setting cannot be passed on', () => {
  const run = configure({ EAS_BUILD: 'true' }, { withSetEnv: false });
  assert.equal(run.status, 127);
  assert.equal(run.output, '');
  assert.match(run.error, /set-env/);
});

test('EAS runs the hook after the install, behind the check of the native packages', () => {
  assert.equal(json(join(app, 'package.json')).scripts['eas-build-post-install'],
    'node scripts/check-native-package-config.mjs && bash scripts/eas-configure-sentry.sh');
});

test('the app and the repository name the same package manager', () => {
  const root = json(join(app, '../package.json')).packageManager;
  assert.match(root, /^pnpm@\d+\.\d+\.\d+$/);
  assert.equal(json(join(app, 'package.json')).packageManager, root);
});

test('an app that reports crashes never loses the upload silently when its three settings are missing', () => {
  for (const dsn of ['https://key@crash.example/5', ' HTTPS://key@crash.example/5\n']) {
    const run = configure({ EAS_BUILD: 'true', EAS_BUILD_PROFILE: 'production', EXPO_PUBLIC_SENTRY_DSN: dsn });
    assert.deepEqual([run.status, run.passedOn], [0, ''], dsn); // the upload stays on, and its own step fails the build
    assert.match(run.output, /SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT are missing/);
    assert.doesNotMatch(run.output, /No crash service|will NOT be uploaded/);
    assert.ok(!run.output.includes('key@'), 'the address itself is not printed');
  }
  const chosen = configure({ EAS_BUILD: 'true', EXPO_PUBLIC_SENTRY_DSN: 'https://key@crash.example/5', SENTRY_DISABLE_AUTO_UPLOAD: 'true' });
  assert.deepEqual([chosen.status, chosen.passedOn, chosen.output], [0, '', '']); // a choice made on purpose
});

test('an app that reports none still builds: no address, an empty one, and what the beta profiles say', () => {
  const { beta, 'beta-store': store } = json(join(app, 'eas.json')).build;
  for (const env of [{}, { EXPO_PUBLIC_SENTRY_DSN: '' }, beta.env, store.env]) {
    const run = configure({ ...env, EAS_BUILD: 'true' });
    assert.deepEqual([run.status, run.passedOn], [0, 'SENTRY_DISABLE_AUTO_UPLOAD=true']);
  }
});
