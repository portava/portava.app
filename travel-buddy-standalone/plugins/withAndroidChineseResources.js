/**
 * withAndroidChineseResources — Expo config plugin: keeps the Simplified Chinese words of Android's own libraries (what a
 * screen reader says for a button, the answer button of a call notice) in the app.
 *
 * expo-localization writes its list of languages twice: into locales_config.xml, which wants "zh-CN", and into
 * `resourceConfigurations`, which names resource folders and wants "zh-rCN"; "zh-CN" there ends the build. So app.json has
 * the bare "zh" for Android, which is right in both places. But that keeps only folders called values-zh, and the
 * libraries call theirs values-zh-rCN. This adds that folder's name to the second list alone.
 */
'use strict';

const { withAppBuildGradle } = require('expo/config-plugins');

const LINE = 'resourceConfigurations += ["zh-rCN"]';

function keepChineseResources(gradle) {
  if (gradle.includes(LINE)) return gradle;
  const at = /^([ \t]*)defaultConfig\s*\{[ \t]*$/m.exec(gradle);
  if (!at) throw new Error('withAndroidChineseResources: no defaultConfig in app/build.gradle');
  const end = at.index + at[0].length;
  return `${gradle.slice(0, end)}\n${at[1]}    ${LINE}${gradle.slice(end)}`;
}

const withAndroidChineseResources = (config) =>
  withAppBuildGradle(config, (c) => {
    c.modResults.contents = keepChineseResources(c.modResults.contents);
    return c;
  });

module.exports = withAndroidChineseResources;
module.exports.keepChineseResources = keepChineseResources;
