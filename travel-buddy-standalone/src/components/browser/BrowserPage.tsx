import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import { View } from 'react-native';
import type { WebView as NativeWebView } from 'react-native-webview';
import type { BrowserPageHandle, BrowserPageProps } from './BrowserPage.types.ts';

/** Native content renderer only. No automatic injection or message bridge. BrowserControl reads an excerpt only on request. */
export const BrowserPage = forwardRef<BrowserPageHandle, BrowserPageProps>(function BrowserPage(props, ref) {
  // Only resolved after supportsRumaziBrowser() approves the installed native
  // build. Importing the native module eagerly can crash older dev clients.
  const WebView = (require('react-native-webview') as typeof import('react-native-webview')).WebView;
  const web = useRef<NativeWebView>(null);
  useImperativeHandle(ref, () => ({
    goBack: () => web.current?.goBack(),
    goForward: () => web.current?.goForward(),
    reload: () => web.current?.reload(),
    stopLoading: () => web.current?.stopLoading(),
    loadUrl: url => web.current?.loadUrl(url),
  }), []);

  return (
    <WebView
      ref={web}
      testID="rumazi-browser-webview"
      source={{ uri: props.url }}
      style={{ flex: 1, backgroundColor: '#FAF9F6' }}
      // '*' routes ALL schemes through our policy. Otherwise WebView itself
      // hands schemes outside originWhitelist to the OS without our consent UI.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={request => props.onRequest(request.url, request.isTopFrame)}
      onNavigationStateChange={props.onNavigation}
      onLoadStart={event => props.onLoadStart(event.nativeEvent.url)}
      onLoadEnd={props.onLoadEnd}
      onLoadProgress={event => props.onProgress(event.nativeEvent.progress)}
      onError={event => {
        if (event.nativeEvent.code !== -999) props.onFailure('network', event.nativeEvent.url);
      }}
      onHttpError={event => props.onFailure('http', event.nativeEvent.url)}
      onContentProcessDidTerminate={() => props.onFailure('process')}
      onRenderProcessGone={() => props.onFailure('process')}
      onOpenWindow={event => props.onOpenWindow(event.nativeEvent.targetUrl)}
      onFileDownload={event => props.onDownload(event.nativeEvent.downloadUrl)}
      renderError={() => <View />}
      javaScriptEnabled
      domStorageEnabled
      javaScriptCanOpenWindowsAutomatically={false}
      setSupportMultipleWindows
      allowsBackForwardNavigationGestures
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction
      mediaCapturePermissionGrantType="deny"
      geolocationEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      incognito
      cacheEnabled={false}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never"
      webviewDebuggingEnabled={false}
      minimumFontSize={12}
      // No app headers, tokens, injectedJavaScript, onMessage or native bridge.
    />
  );
});
