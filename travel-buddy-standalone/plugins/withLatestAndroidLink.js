const { withMainActivity } = require('expo/config-plugins');

// singleTask can restore an old VIEW intent before React has installed its
// link listener. Keep the activity's initial URL in sync with the new intent.
function latestLink(source) {
  const marker = '// Rumazi: keep the incoming VIEW intent for React Native';
  if (source.includes(marker)) return source;
  const activity = /class MainActivity\s*:\s*ReactActivity\(\)\s*\{/;
  if (!activity.test(source) || /override fun onNewIntent\s*\(/.test(source)) {
    throw new Error('Review MainActivity.onNewIntent before generating the Android project');
  }
  return source.replace(activity, header => header + `
  ${marker}
  override fun onNewIntent(intent: android.content.Intent) {
    if (intent.action == android.content.Intent.ACTION_VIEW && intent.data != null) {
      setIntent(intent)
    }
    super.onNewIntent(intent)
  }
`);
}
module.exports = config => withMainActivity(config, mod => {
  if (mod.modResults.language !== 'kt') throw new Error('Expected MainActivity.kt');
  mod.modResults.contents = latestLink(mod.modResults.contents);
  return mod;
});
module.exports.latestLink = latestLink;
