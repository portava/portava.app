/** Rehearse the working tree in a disposable copy. No checkout, app or network. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('./', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const mobile = 'travel-buddy-standalone';
const modules = join(repo, mobile, 'node_modules');
const read = path => readFileSync(path, 'utf8');
const scratch = mkdtempSync(join(tmpdir(), 'rumazi-browser-links-'));
const app = join(scratch, mobile);

function node(...args) {
  execFileSync(process.execPath, args, {
    cwd: app, stdio: 'inherit',
    env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, NODE_ENV: 'test', CI: '1', EXPO_NO_DOTENV: '1' },
  });
}

try {
  // Use the files being reviewed, including uncommitted edits. Never overwrite
  // the implementation from an older Git snapshot or patch it during the test.
  const files = ['app', 'src', 'constants', '__mocks__', 'app.json', 'package.json', 'babel.config.js',
    'jest.config.js', 'tsconfig.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'patches'];
  for (const name of ['public-tour/index.html', 'public-tour/open-rumazi.js', 'scripts/ios-launch.test.mjs',
    'artifacts/api-server/src/routes/telegraphLinkPreview.ts', // The real preview flag read by both routes
    ...files.map(file => mobile + '/' + file)]) {
    cpSync(join(repo, name), join(scratch, name), { recursive: true });
  }
  symlinkSync(modules, join(app, 'node_modules'), 'dir');
  const dependencies = JSON.parse(read(join(app, 'package.json'))).dependencies;
  for (const name of ['tr46', 'react-native-webview']) {
    assert.equal(JSON.parse(read(join(modules, name, 'package.json'))).version, dependencies[name],
      'Install the locked standalone dependencies for ' + name);
  }
  assert.match(read(join(app, 'app/_layout.tsx')), /<BrowserHost \/>/);
  assert.match(read(join(app, 'src/context/SessionContext.tsx')), /if \(replaced\) \{\s+browserSessionStore.invalidate\(\)/);

  const checks = {
    'invite.tsx': 'app/invite/__tests__/tripInviteSession.component.test.tsx',
    'session.tsx': 'src/context/__tests__/SessionContext.discoveryViewer.component.test.tsx',
    'host.tsx': 'src/components/browser/__tests__/BrowserHost.component.test.tsx',
    'fallback.ts': 'src/lib/__tests__/inAppBrowser.component.test.ts',
  };
  for (const [source, suite] of Object.entries(checks)) {
    appendFileSync(join(app, suite), '\n' + read(join(here, source)));
  }
  copyFileSync(join(here, 'landing.test.ts'), join(app, 'landing.test.ts'));
  node('--import', 'tsx', '--test', '--test-reporter=spec', '../scripts/ios-launch.test.mjs', 'landing.test.ts',
    'src/constants/__tests__/appLinks.test.ts', 'src/lib/__tests__/nativeIntent.test.ts',
    'src/lib/__tests__/browserLinkPolicy.test.ts', 'src/lib/__tests__/browserSessionStore.test.ts',
    'src/lib/__tests__/browserTools.test.ts', 'src/lib/__tests__/browserNativePatch.test.ts');
  node('node_modules/jest/bin/jest.js', '--runInBand', '--watchman=false', '--runTestsByPath', ...Object.values(checks),
    'src/lib/__tests__/browserPreferences.component.test.ts', 'app/(auth)/__tests__/sign-in.component.test.tsx',
    'src/lib/__tests__/browserActions.component.test.ts', 'src/components/__tests__/AboveSheets.component.test.tsx',
    'src/features/telegraph/__tests__/linkPreviews.component.test.tsx',
    'src/components/browser/__tests__/BrowserFrame.component.test.tsx');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
