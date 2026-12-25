/**
 * What the native projects are told about the languages of the app, read from the config the way `expo prebuild`
 * resolves it: with every plugin, because plugins add permission questions of their own.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
import { APP_LOCALES, localeOf, SOURCE_LOCALE } from '../../i18n/locales.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const translated = APP_LOCALES.filter((locale) => locale !== SOURCE_LOCALE);

interface Resolved {
  locales?: Record<string, string>; plugins: (string | [string, { supportedLocales?: { android: string[] } }])[];
  _internal: { modResults: {
    ios: { infoPlist: Record<string, unknown> };
    android: { manifest: { manifest: { application: { $: Record<string, string>; activity: { $: Record<string, string> }[] }[] } }; strings: unknown };
  } };
}
let config: Resolved;
let plist: Record<string, unknown>;
before(() => {
  const { PORTAVA_PERSONAL_TEAM: _off, ...env } = process.env;
  config = JSON.parse(execFileSync(process.execPath, ['node_modules/expo/bin/cli', 'config', '--type', 'introspect', '--json'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...env, CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1' },
  })) as Resolved;
  plist = config._internal.modResults.ios.infoPlist;
});

describe('the languages in the native projects', () => {
  it("are the app's own, so that the phone offers them in its settings", () => {
    const onIphone = plist.CFBundleLocalizations as string[];
    assert.deepEqual(onIphone.map(localeOf).sort(), [...APP_LOCALES].sort());
    assert.ok(onIphone.includes('zh-Hans'), 'an iPhone knows Chinese by its script only: there is no zh.lproj');
    const [application] = config._internal.modResults.android.manifest.manifest.application;
    assert.equal(application.$['android:localeConfig'], '@xml/locales_config');
    // Without these Android would throw the screen away when a language is changed; boot.ts takes care of it.
    assert.deepEqual(['locale', 'layoutDirection'].filter((name) => !application.activity[0].$['android:configChanges'].split('|').includes(name)), []);
  });

  it('are named for Gradle without a region: it wants "zh-rCN", which expo-localization takes for no language, and "zh-CN" ends the build', () => {
    const [, options] = config.plugins.find((plugin): plugin is [string, { supportedLocales?: { android: string[] } }] => plugin[0] === 'expo-localization')!;
    assert.deepEqual([...options.supportedLocales!.android].sort(), [...APP_LOCALES].sort());
    assert.throws(() => new Intl.Locale('zh-rCN'));
  });

  it('keep the words of the Android libraries: each has a folder with the bare name there, Chinese apart', () => {
    const folders = readdirSync(join(ROOT, 'node_modules/react-native/ReactAndroid/src/main/res/views/uimanager'));
    assert.deepEqual(translated.filter((locale) => !folders.includes(`values-${locale}`)), ['zh']);
    // The Portuguese of Portugal has a folder of its own, so the bare one holds that of Brazil.
    assert.ok(folders.includes('values-pt-rPT') && !folders.includes('values-pt-rBR'));
    assert.ok((plist.CFBundleLocalizations as string[]).includes('pt-BR'));
  });

  it('keep the Chinese words of the Android libraries, whose folders are called values-zh-rCN', () => {
    const { keepChineseResources } = createRequire(import.meta.url)('../../../plugins/withAndroidChineseResources.js') as { keepChineseResources: (gradle: string) => string };
    assert.ok(config.plugins.includes('./plugins/withAndroidChineseResources'));
    const once = keepChineseResources(execFileSync('tar', ['-xOzf', join(ROOT, 'node_modules/expo/template.tgz'), 'package/android/app/build.gradle'], { encoding: 'utf8' }));
    assert.match(once, /defaultConfig \{\n\s+resourceConfigurations \+= \["zh-rCN"\]\n\s+applicationId/);
    assert.equal(keepChineseResources(once), once, 'a second prebuild adds nothing');
    assert.throws(() => keepChineseResources('android { }'), /no defaultConfig/);
  });

  it('have a translation of every permission question, also of those that a plugin adds', () => {
    const questions = Object.keys(plist).filter((key) => key.endsWith('UsageDescription')).sort();
    assert.ok(questions.length >= 13, `only ${questions.length} questions were found`);
    const files = Object.keys(config.locales ?? {});
    assert.deepEqual(files.map(localeOf).sort(), [...translated].sort());
    assert.deepEqual([...files, SOURCE_LOCALE].sort(), [...plist.CFBundleLocalizations as string[]].sort(), 'the names an iPhone knows');
    for (const locale of files) {
      const { ios: texts } = JSON.parse(readFileSync(join(ROOT, config.locales![locale]), 'utf8')) as { ios: Record<string, string> };
      assert.deepEqual(Object.keys(texts).sort(), questions, locale);
      for (const [key, text] of Object.entries(texts)) {
        assert.ok(text.trim() && text !== plist[key], `${locale} ${key}`);
        assert.doesNotMatch(text, /["\\\n]|\$\(/, `${locale} ${key}: Expo writes it between quotes as it is, and nothing fills in $(…)`);
      }
    }
  });

  it('leave the direction to boot.ts: with the switches of expo-localization, iOS would undo it at every start', () => {
    for (const name of ['ExpoLocalization_supportsRTL', 'ExpoLocalization_forcesRTL']) {
      assert.ok(!(name in plist), name);
      assert.doesNotMatch(JSON.stringify(config._internal.modResults.android.strings), new RegExp(name));
    }
  });

  it('allow Android to lay out from right to left', () => {
    // Without supportsRtl React Native ignores every switch. It comes from the template that Expo builds android/ from.
    const manifest = execFileSync('tar', ['-xOzf', join(ROOT, 'node_modules/expo/template.tgz'), 'package/android/app/src/main/AndroidManifest.xml'], { encoding: 'utf8' });
    assert.match(manifest, /<application [^>]*android:supportsRtl="true"/);
    assert.equal(config._internal.modResults.android.manifest.manifest.application[0].$['android:supportsRtl'], 'true');
  });
});
