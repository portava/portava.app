/** Offline cross-branch rehearsal. Nothing is checked out, installed or launched. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('./', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const site = process.env.RUMAZI_SITE_REPO || join(homedir(), 'rumazi-site');
const mobile = 'travel-buddy-standalone';
const base = 'ed3b7b8a6cbf097928f62cc17c7fa1b4dc310702';
const tour = '93e30a06f6e7ac59d93ea043102f049b938be5ba';
const browser = 'eb539d7f1c6aa90cd1a188fa0de3053140bad2cb';
const tools = '793def7508d326691b03582c982fd0670c4c5992';
const modules = join(repo, mobile, 'node_modules');
const read = path => readFileSync(path, 'utf8');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, maxBuffer: 128 * 1024 ** 2 });
const scratch = mkdtempSync(join(tmpdir(), 'rumazi-browser-links-'));
const app = join(scratch, mobile);

function extract(root, ref, ...paths) {
  const input = git(root, 'archive', ref, '--', ...paths);
  execFileSync('tar', ['-xf', '-'], { cwd: scratch, input });
}

function node(...args) {
  // Only package-local binaries. No credentials, Expo env or package manager.
  execFileSync(process.execPath, args, {
    cwd: app, stdio: 'inherit',
    env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, NODE_ENV: 'test', CI: '1', EXPO_NO_DOTENV: '1' },
  });
}

try {
  console.log({ base, tour, browser, tools });
  git(repo, 'merge-base', '--is-ancestor', browser, tools);
  extract(site, tour, 'public-tour/index.html', 'public-tour/open-rumazi.js', 'scripts/ios-launch.test.mjs');
  extract(repo, base, ...['app', 'src', 'constants', '__mocks__', 'app.json', 'package.json', 'babel.config.js', 'jest.config.js', 'tsconfig.json']
    .map(file => mobile + '/' + file));
  // Keep the integration's canonical URL helpers, current auth and navigation.
  // Overlay only the browser implementation and its own tests.
  extract(repo, tools, ...[
    'components/browser', 'lib/browser*.ts', 'lib/inAppBrowser.ts',
    'lib/__tests__/browser*.test.ts', 'lib/__tests__/inAppBrowser.component.test.ts',
  ].map(file => mobile + '/src/' + file));
  const wiring = git(repo, 'diff', '--no-ext-diff', '-U1', browser + '~4', tools, '--',
    mobile + '/app/_layout.tsx', mobile + '/src/context/SessionContext.tsx');
  execFileSync('git', ['apply', '-'], { cwd: scratch, input: wiring });
  assert.match(read(join(app, 'app/_layout.tsx')), /<BrowserHost \/>/);
  assert.match(read(join(app, 'src/context/SessionContext.tsx')), /if \(replaced\) \{\s+browserSessionStore.invalidate\(\)/);
  // The integration may have an older transitive tr46 at the top level.
  const version = JSON.parse(git(repo, 'show', tools + ':' + mobile + '/package.json')).dependencies.tr46;
  const tr46 = [join(modules, 'tr46'), join(modules, 'whatwg-url/node_modules/tr46')].find(path =>
    existsSync(join(path, 'package.json')) && JSON.parse(read(join(path, 'package.json'))).version === version);
  assert.ok(tr46, 'Browser tests need a local copy of tr46 ' + version);
  mkdirSync(join(app, 'node_modules'));
  for (const name of readdirSync(modules)) {
    if (!name.startsWith('.') && name !== 'tr46') symlinkSync(join(modules, name), join(app, 'node_modules', name));
  }
  symlinkSync(tr46, join(app, 'node_modules/tr46'), 'dir');
  console.log('Using tr46', version, 'from', tr46);

  // Extend copied suites to retain their native boundaries and the real screen,
  // SDK event handler, store, link policy, redirect logic and browser host.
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
  // The full tsx loader keeps tr46's CommonJS JSON mapping table intact on Node 24.
  node('--import', 'tsx', '--test', '--test-reporter=spec', '../scripts/ios-launch.test.mjs', 'landing.test.ts',
    'src/constants/__tests__/appLinks.test.ts', 'src/lib/__tests__/nativeIntent.test.ts',
    'src/lib/__tests__/browserLinkPolicy.test.ts', 'src/lib/__tests__/browserSessionStore.test.ts',
    'src/lib/__tests__/browserTools.test.ts');
  const fallback = join(app, checks['fallback.ts']);
  const common = read(fallback);
  appendFileSync(fallback, '\n' + read(join(here, 'pending-control.ts')));
  const runJest = (...suites) => node('node_modules/jest/bin/jest.js', '--runInBand', '--watchman=false',
    '--forceExit', '--runTestsByPath', ...suites);
  console.log('Original browser, including the occupied presentation control');
  runJest(...Object.values(checks), 'src/lib/__tests__/browserPreferences.component.test.ts',
    'app/(auth)/__tests__/sign-in.component.test.tsx');

  // Drop only the characterization in this temporary copy. The proposed patch
  // updates the branch assertion that explicitly accepts a dropped second URL.
  writeFileSync(fallback, common);
  const proposal = read(join(here, 'pending-browser.patch'));
  execFileSync('git', ['apply', '-'], { cwd: scratch, input: proposal });
  console.log('Proposed pending browser fix in scratch');
  runJest(...Object.values(checks));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
