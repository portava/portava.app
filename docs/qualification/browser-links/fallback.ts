// Appended to the browser routing suite. A device cancellation stays local.
it('keeps a cancelled system browser fallback out of the app router and allows a later retry', async () => {
  jest.mocked(supportsRumaziBrowser).mockReturnValue(false);
  jest.mocked(WebBrowser.openBrowserAsync).mockResolvedValueOnce({ type: WebBrowser.WebBrowserResultType.CANCEL });
  const url = 'https://dinner.example/river';
  const source = jest.fn();
  await openInAppBrowser(url, { beforeNavigate: source });
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(url, expect.any(Object));
  expect(source).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(browserSessionStore.getSnapshot()).toBeNull();
  await openInAppBrowser(url);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledTimes(2);
});
