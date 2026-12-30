// Characterization of the candidate. The flag belongs to the module, not the login.
it('documents a pending device browser masking a different URL after session invalidation', async () => {
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  let dismiss!: () => void;
  jest.mocked(WebBrowser.openBrowserAsync).mockImplementationOnce(() => new Promise(resolve => {
    dismiss = () => resolve({ type: WebBrowser.WebBrowserResultType.DISMISS });
  }));
  const prior = openInAppBrowser('https://dinner.example/old');
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
  browserSessionStore.invalidate();
  const next = 'https://dinner.example/new';
  expect(await openInAppBrowser(next)).toBe(true);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(1);
  dismiss();
  await prior;
  expect(await openInAppBrowser(next)).toBe(true);
  expect(WebBrowser.openBrowserAsync).toHaveBeenNthCalledWith(2, next, expect.any(Object));
});
