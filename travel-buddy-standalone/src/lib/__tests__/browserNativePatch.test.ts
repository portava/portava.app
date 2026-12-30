/** Packaging guard for native guarantees that JS-only component tests cannot prove. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const native = dirname(require.resolve('react-native-webview/package.json'));
const read = (path: string) => readFileSync(resolve(native, path), 'utf8');
const android = 'android/src/main/java/com/reactnativecommunity/webview/';

function body(source: string, signature: string): string {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `Missing native method: ${signature}`);
  const open = source.indexOf('{', start);
  let depth = 1;
  for (let i = open + 1; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  assert.fail(`Unclosed native method: ${signature}`);
}

test('the pinned WebView dependency has a registered lockfile patch', () => {
  assert.equal(JSON.parse(read('package.json')).version, '13.15.0');
  const path = 'patches/react-native-webview@13.15.0.patch';
  assert.ok(readFileSync(resolve(app, 'pnpm-workspace.yaml'), 'utf8').includes(path));
  assert.ok(readFileSync(resolve(app, 'pnpm-lock.yaml'), 'utf8').includes(path));
  assert.ok(readFileSync(resolve(app, path), 'utf8').includes('getBrowserPolicyVersion'));
});

test('Android webpage permissions are denied independently of app grants', () => {
  const permission = body(read(`${android}RNCWebChromeClient.java`), 'public void onPermissionRequest(');
  assert.match(permission, /request\.deny\(\)/);
  assert.doesNotMatch(permission, /request\.grant\(|requestPermissions\(|checkSelfPermission/);
});

test('Android attachment responses reach JS without automatic jobs or cookie export', () => {
  const manager = read(`${android}RNCWebViewManagerImpl.kt`);
  const download = manager.slice(manager.indexOf('webView.setDownloadListener('), manager.indexOf('return RNCWebViewWrapper(context, webView)'));
  assert.match(download, /event\.putString\("downloadUrl", url\)/);
  assert.match(download, /dispatchEvent\(TopFileDownloadEvent\(reactTag, event\)\)/);
  assert.doesNotMatch(download, /DownloadManager\.Request|addRequestHeader|setDownloadRequest|module\.downloadFile|CookieManager/);
  assert.match(read(`${android}events/TopFileDownloadEvent.kt`), /EVENT_NAME = "topFileDownload"/);
  for (const arch of ['oldarch', 'newarch']) {
    assert.match(read(`android/src/${arch}/com/reactnativecommunity/webview/RNCWebViewManager.java`),
      /TopFileDownloadEvent\.EVENT_NAME, MapBuilder\.of\("registrationName", "onFileDownload"\)/);
  }
  assert.match(read('src/RNCWebViewNativeComponent.ts'), /onFileDownload\?: DirectEventHandler<WebViewDownloadEvent>/);
  assert.match(read('src/WebView.android.tsx'), /<NativeWebView[\s\S]*\{\.\.\.otherProps\}/);
});

test('Android forwards real frame provenance without inventing a main frame for legacy requests', () => {
  const client = read(`${android}RNCWebViewClient.java`);
  assert.match(client, /shouldOverrideUrlLoading\(view, url, request\.isForMainFrame\(\)\)/);
  assert.match(body(client, 'public boolean shouldOverrideUrlLoading(WebView view, String url)'), /shouldOverrideUrlLoading\(view, url, null\)/);
  assert.match(client, /if \(isTopFrame != null\)\s*\{\s*event\.putBoolean\("isTopFrame", isTopFrame\)/);
});

test('incognito cleanup is per-view and deferred loads cannot outlive its data clear', () => {
  const view = read(`${android}RNCWebView.java`);
  const create = body(view, 'public void enableIncognito()');
  const destroy = body(view, 'public void destroy()');
  assert.match(create, /mIncognito = true/);
  assert.match(create, /WebStorage\.getInstance\(\)\.deleteAllData\(\)/);
  assert.match(create, /removeAllCookies\(ignored ->/);
  assert.match(create, /if \(mDestroyed \|\| mIncognitoEpoch != sIncognitoEpoch\) return/);
  assert.ok(create.indexOf('removeAllCookies') < create.indexOf('pending.run()'));
  assert.match(destroy, /if \(mIncognito && mIncognitoEpoch == sIncognitoEpoch\)/);
  assert.match(destroy, /WebStorage\.getInstance\(\)\.deleteAllData\(\)/);
  assert.match(destroy, /removeAllCookies/);
  assert.match(body(view, 'public void stopLoading()'), /mPendingIncognitoNavigation = null/);
  const manager = read(`${android}RNCWebViewManagerImpl.kt`);
  assert.match(manager, /if \(enabled\) viewWrapper\.webView\.enableIncognito\(\)/);
  assert.match(manager, /deferNavigationForIncognito\(Runnable \{ loadSource\(viewWrapper, source\) \}\)/);
  const navigate = body(manager, 'fun loadUrl(viewWrapper: RNCWebViewWrapper, url: String)');
  assert.match(navigate, /deferNavigationForIncognito\(Runnable \{ loadUrl\(viewWrapper, url\) \}\)/);
  assert.match(navigate, /setWaitingForCommandLoadUrl\(false\)/);
  assert.ok(navigate.indexOf('deferNavigationForIncognito') < navigate.indexOf('view.loadUrl(url)'));
  assert.match(manager, /"loadUrl" -> \{[\s\S]*?loadUrl\(viewWrapper, url\)/);
  const fabric = read('android/src/newarch/com/reactnativecommunity/webview/RNCWebViewManager.java');
  assert.match(body(fabric, 'public void loadUrl(RNCWebViewWrapper view, String url)'), /mRNCWebViewManagerImpl\.loadUrl\(view, url\)/);
});

test('the explicit GET ref command is present in source, published JS and both iOS bridges', () => {
  for (const platform of ['ios', 'android']) {
    assert.match(read(`src/WebView.${platform}.tsx`), /loadUrl: \(url: string\)/);
    assert.match(read(`lib/WebView.${platform}.js`), /loadUrl:function loadUrl\(url\)/);
  }
  assert.match(read('index.d.ts'), /loadUrl: \(url: string\) => void/);
  const navigate = body(read('apple/RNCWebViewImpl.m'), '- (void)loadUrl:(NSString *)url');
  assert.match(navigate, /\[_webView loadRequest:\[NSURLRequest requestWithURL:target\]\]/);
  assert.doesNotMatch(navigate, /evaluateJS|injectJavaScript/);
  assert.match(body(read('apple/RNCWebView.mm'), '- (void)loadUrl:(nonnull NSString *)url'), /\[_view loadUrl:url\]/);
  assert.match(read('apple/RNCWebViewManager.mm'), /QUICK_RCT_EXPORT_COMMAND_METHOD_PARAMS\(loadUrl,/);
});

test('policy version 1 is a synchronous native capability on both platforms', () => {
  assert.match(read('src/NativeRNCWebViewModule.ts'), /getBrowserPolicyVersion\(\): Double/);
  assert.match(read('lib/NativeRNCWebViewModule.d.ts'), /getBrowserPolicyVersion\(\): Double/);
  for (const arch of ['oldarch', 'newarch']) {
    const module = read(`android/src/${arch}/com/reactnativecommunity/webview/RNCWebViewModule.java`);
    assert.match(body(module, 'public double getBrowserPolicyVersion()'), /return 1;/);
    if (arch === 'oldarch') assert.match(module, /@ReactMethod\(isBlockingSynchronousMethod = true\)/);
  }
  assert.match(read('apple/RNCWebViewModule.mm'), /RCT_EXPORT_SYNCHRONOUS_TYPED_METHOD\(NSNumber \*, getBrowserPolicyVersion\)\s*\{\s*return @1;/);
});
