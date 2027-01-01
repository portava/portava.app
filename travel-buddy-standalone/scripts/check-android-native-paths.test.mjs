import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativePaths } from '../plugins/withAndroidNativePaths.js';
import { compareLibraries, libraries } from './check-android-native-paths.mjs';

test('Expo adds both release mappings once and preserves existing compiler flags', () => {
  const original = 'android { defaultConfig { externalNativeBuild { cmake { cppFlags "-Wall" } } } }';
  const result = nativePaths(original);
  assert.equal(nativePaths(result), result);
  assert.ok(result.startsWith(original));
  assert.match(result, /getByName\("release"\).*cppFlags\.addAll/);
  assert.match(result, /-fmacro-prefix-map=.*rootDir\.parentFile/);
  assert.match(result, /-fmacro-prefix-map=.*gradle\.gradleUserHomeDir/);
});

test('release uses a stable Metro host without changing debug or duplicating existing path flags', () => {
  const debug = 'android { buildTypes { debug { resValue "string", "react_native_dev_server_ip", "developer" } } }';
  const fresh = nativePaths(debug);
  const previous = fresh.slice(0, fresh.indexOf('\n// Rumazi: stable Metro host'));
  assert.ok(previous.startsWith(debug));
  assert.match(previous, /-fmacro-prefix-map/);
  const upgraded = nativePaths(previous);
  assert.equal(upgraded, fresh);
  assert.equal(nativePaths(upgraded), fresh);
  assert.match(fresh.slice(previous.length),
    /android\.buildTypes\.getByName\("release"\)\.resValue\("string", "react_native_dev_server_ip", "localhost"\)/);
});

test('only explicit reproducible APK builds opt out of the Play SDK metadata block', () => {
  const fresh = nativePaths('android {}');
  const previous = fresh.slice(0, fresh.indexOf('\n// Rumazi: reproducible APK comparisons'));
  assert.match(previous, /react_native_dev_server_ip/);
  assert.equal(nativePaths(previous), fresh);
  assert.equal(nativePaths(fresh), fresh);
  assert.match(fresh, /if \(providers\.gradleProperty\("rumazi\.reproducibleApk"\)\.orNull == "true"\) \{\s*android\.dependenciesInfo\.includeInApk = false\s*\}/);
  assert.equal(fresh.match(/includeInApk/g)?.length, 1);
  assert.doesNotMatch(fresh, /includeInBundle/);
});

test('native comparison rejects missing files, differing bytes and shared host paths', t => {
  const root = mkdtempSync(join(tmpdir(), 'native-paths-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, 'a');
  const b = join(root, 'longer');
  for (const dir of [a, b]) mkdirSync(dir);
  assert.throws(() => compareLibraries(a, b), /ENOENT/);
  assert.throws(() => compareLibraries(a, a), /independent/);
  const header = Buffer.alloc(64);
  header.write('\x7fELF\x02\x01', 'latin1');
  header.writeUInt16LE(3, 16);
  header.writeUInt16LE(183, 18);
  for (const dir of [a, b]) {
    for (const name of libraries) writeFileSync(join(dir, name), header);
  }
  compareLibraries(a, b);
  writeFileSync(join(a, 'libappmodules.so'), Buffer.alloc(64));
  assert.throws(() => compareLibraries(a, b), /ARM64/);
  writeFileSync(join(a, 'libappmodules.so'), Buffer.concat([header, Buffer.of(255)]));
  assert.throws(() => compareLibraries(a, b), /libappmodules\.so differs/);
  const leaked = Buffer.concat([header, Buffer.from('/Users/test/.gradle/file.h')]);
  for (const dir of [a, b]) writeFileSync(join(dir, 'libappmodules.so'), leaked);
  assert.throws(() => compareLibraries(a, b), /local build path/);
});
