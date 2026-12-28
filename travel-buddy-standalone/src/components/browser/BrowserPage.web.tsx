import React, { forwardRef, useImperativeHandle } from 'react';
import type { BrowserPageHandle, BrowserPageProps } from './BrowserPage.types.ts';

/** Web links open in a browser tab through openInAppBrowser, never an iframe. */
export const BrowserPage = forwardRef<BrowserPageHandle, BrowserPageProps>(function BrowserPage(_props, ref) {
  useImperativeHandle(ref, () => ({ goBack() {}, goForward() {}, reload() {}, stopLoading() {}, loadUrl() {} }), []);
  return null;
});
