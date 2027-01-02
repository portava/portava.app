/**
 * The name by which the app asks for the native half of expo-notifications is one that the installed package has, on both
 * systems. The check before this one asked React Native for two names that the package does not have. It found nothing in
 * any build, so no notification ever worked, and every test passed: each of them brought a stub with the wrong name.
 *
 * Run: node --import tsx/esm --test src/lib/__tests__/safeNotifications.nativeName.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const pkg = path.join(app, 'node_modules/expo-notifications');
const wrapper = readFileSync(path.join(app, 'src/lib/safeNotifications.ts'), 'utf8');

function sources(dir: string, ending: string): string[] {
  return readdirSync(path.join(pkg, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith(ending))
    .map((f) => readFileSync(path.join(pkg, dir, f), 'utf8'));
}

test('the native module that the wrapper asks for is in the installed package, on iOS, on Android and in its own code', () => {
  const name = wrapper.match(/NOTIFICATIONS_NATIVE_MODULE = '(\w+)'/)?.[1];
  assert.ok(name, 'the wrapper names a module');
  assert.ok(sources('ios', '.swift').some((s) => s.includes(`Name("${name}")`)), `iOS has no ${name}`);
  assert.ok(sources('android', '.kt').some((s) => s.includes(`Name("${name}")`)), `Android has no ${name}`);
  assert.ok(sources('build', '.native.js').some((s) => s.includes(`requireNativeModule('${name}')`)), `the package itself does not ask for ${name}`);
});

test('it asks the registry of Expo, not the one of React Native, which does not list the modules of Expo', () => {
  assert.match(wrapper, /requireOptionalNativeModule\(NOTIFICATIONS_NATIVE_MODULE\)/);
  assert.doesNotMatch(wrapper, /import \{[^}]*NativeModules[^}]*\} from 'react-native'/);
});
