const { withAppBuildGradle } = require('expo/config-plugins');

// React Native builds appmodules and the autolinked C++ components in the
// app's CMake project. LOG() expands __FILE__ even in stripped release builds.
const marker = '// Rumazi: stable paths in native diagnostics';
const hostMarker = '// Rumazi: stable Metro host for release builds';
const apkMarker = '// Rumazi: reproducible APK comparisons';
function nativePaths(source) {
  if (!source.includes(marker)) {
    source += `
${marker}
android.buildTypes.getByName("release").externalNativeBuild.cmake.cppFlags.addAll([
    "-fmacro-prefix-map=" + rootDir.parentFile.canonicalPath + "=/app",
    "-fmacro-prefix-map=" + gradle.gradleUserHomeDir.canonicalPath + "=/gradle"
])
`;
  }
  // React Native puts a build-machine IP in defaultConfig. Override just
  // the release resource so debug builds can still discover Metro.
  if (!source.includes(hostMarker)) {
    source += `
${hostMarker}
android.buildTypes.getByName("release").resValue("string", "react_native_dev_server_ip", "localhost")
`;
  }
  // Play's optional encrypted SDK dependency report varies between builds.
  // Keep it for normal APKs and all bundles, including Play submissions.
  if (!source.includes(apkMarker)) {
    source += `
${apkMarker}
if (providers.gradleProperty("rumazi.reproducibleApk").orNull == "true") {
    android.dependenciesInfo.includeInApk = false
}
`;
  }
  return source;
}

module.exports = config => withAppBuildGradle(config, mod => {
  if (mod.modResults.language !== 'groovy') throw new Error('Expected Android app/build.gradle');
  mod.modResults.contents = nativePaths(mod.modResults.contents);
  return mod;
});
module.exports.nativePaths = nativePaths;
