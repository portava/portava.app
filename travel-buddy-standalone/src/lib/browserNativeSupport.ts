/**
 * Stock Expo Go and older dev clients must not run the custom browser with an
 * unpatched native WebView. A JS package version cannot prove native support.
 */
export function supportsRumaziBrowser(): boolean {
  try {
    const imported = require('react-native-webview/lib/NativeRNCWebViewModule');
    const native = imported.default ?? imported;
    return typeof native.getBrowserPolicyVersion === 'function' && native.getBrowserPolicyVersion() === 1;
  } catch {
    return false;
  }
}
