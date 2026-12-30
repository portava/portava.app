export type BrowserPageHandle = {
  goBack(): void;
  goForward(): void;
  reload(): void;
  stopLoading(): void;
  /** Validated, explicit GET navigation, including repeated popup targets. */
  loadUrl(url: string): void;
};

export type BrowserNavigation = {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
};

export type BrowserPageProps = {
  url: string;
  onNavigation: (state: BrowserNavigation) => void;
  onRequest: (url: string, isTopFrame?: boolean) => boolean;
  onOpenWindow: (url: string) => void;
  onLoadStart: (url: string) => void;
  onLoadEnd: () => void;
  onProgress: (progress: number) => void;
  onFailure: (kind: 'network' | 'http' | 'process', url?: string) => void;
  onDownload: (url: string) => void;
};
