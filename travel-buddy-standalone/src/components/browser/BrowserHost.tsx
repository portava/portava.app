import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator, findNodeHandle, Keyboard, KeyboardAvoidingView, Modal, Platform,
  Pressable, ScrollView, Share, StyleSheet, Text, View,
} from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as Clipboard from 'expo-clipboard';
import { Globe, ExternalLink } from 'lucide-react-native';
import { useSession } from '../../context/SessionContext.tsx';
import { useCallActions, useCallState } from '../../context/CallContext.tsx';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { browserSessionStore, type BrowserSession } from '../../lib/browserSessionStore.ts';
import { browserDisplayHost, classifyBrowserLink, isBrowserDownloadUrl } from '../../lib/browserLinkPolicy.ts';
import { navigateFromBrowser, openBrowserExternally } from '../../lib/inAppBrowser.ts';
import { withLink } from '../../lib/shareLink.ts';
import { radius, space, typography } from '../../theme/tokens.ts';
import { BrowserFrame } from './BrowserFrame.tsx';
import { BrowserPage } from './BrowserPage';
import type { BrowserNavigation, BrowserPageHandle } from './BrowserPage.types.ts';
import { browserColor as c } from './browserTheme.ts';

type Failure = 'network' | 'http' | 'process' | 'insecure' | 'document';
type Handoff = { url: string; title: string; detail: string; internalPath?: string };

/** Mounted once beside the navigator. Closing never replaces or pops the source screen. */
export function BrowserHost() {
  const request = useSyncExternalStore(browserSessionStore.subscribe, browserSessionStore.getSnapshot, browserSessionStore.getSnapshot);
  const { userId, sessionRevision } = useSession();
  const pathname = usePathname();

  // The scope event fires before the next account is published to React.
  useLayoutEffect(() => {
    let viewer = currentDiscoveryScope().viewer;
    return onDiscoveryScopeChange(() => {
      const next = currentDiscoveryScope().viewer;
      if (next !== viewer) browserSessionStore.invalidate();
      viewer = next;
    });
  }, []);
  // A notification can navigate underneath the window overlay. Do not leave
  // its destination hidden behind an obsolete source header.
  useLayoutEffect(() => () => { browserSessionStore.invalidate(); }, [userId, sessionRevision, pathname]);

  if (!request || Platform.OS === 'web') return null;
  return <BrowserSessionView key={request.id} request={request} />;
}

/** Exported for isolated lifecycle tests; production always mounts through BrowserHost. */
export function BrowserSessionView({ request }: { request: BrowserSession }) {
  const initial = classifyBrowserLink(request.url);
  const initialFailure: Failure | null = initial.kind !== 'web' || !initial.secure
    ? 'insecure' : isBrowserDownloadUrl(request.url) ? 'document' : null;
  const web = useRef<BrowserPageHandle>(null);
  const shareAnchor = useRef<View>(null);
  const mounted = useRef(true);
  const sharing = useRef(false);
  const currentDocument = useRef(request.url);
  const [sourceUrl, setSourceUrl] = useState(request.url);
  const [pageGeneration, setPageGeneration] = useState(0);
  const [navigation, setNavigation] = useState<BrowserNavigation>({
    url: request.url, title: '', canGoBack: false, canGoForward: false, loading: !initialFailure,
  });
  const [loading, setLoading] = useState(!initialFailure);
  const [progress, setProgress] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(initialFailure);
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [suspended, setSuspended] = useState(false);
  const call = useCallState();
  const callActions = useCallActions();

  const isCurrent = useCallback(() => mounted.current
    && browserSessionStore.getSnapshot()?.id === request.id
    && !browserSessionStore.isBlocked(), [request.id]);
  const close = useCallback(() => { browserSessionStore.close(request.id); }, [request.id]);

  useEffect(() => {
    mounted.current = true;
    Keyboard.dismiss();
    const keyboard = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setExpanded(true));
    return () => { mounted.current = false; keyboard.remove(); };
  }, []);

  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => {
      if (isCurrent()) setNotice('Taking longer than usual. You can reload or open this page in your browser.');
    }, 20_000);
    return () => clearTimeout(timer);
  }, [loading, sourceUrl, isCurrent]);

  const external = useCallback(async (url = navigation.url) => {
    if (!isCurrent()) return;
    const opened = await openBrowserExternally(url);
    if (!isCurrent()) return;
    if (opened) setHandoff(null);
    else setNotice('Could not open that link. Check that an app is available, then try again.');
  }, [isCurrent, navigation.url]);

  const askToLeave = useCallback((url: string, document = false) => {
    if (!isCurrent()) return;
    setMenuOpen(false);
    setHandoff({
      url,
      title: document ? 'Open this file in your browser' : 'Continue in another app?',
      detail: document
        ? 'Your browser can open or download this file. Your place in Rumazi will stay here.'
        : 'This website wants to open a phone, mail or messaging app. Continue only if you intended to.',
    });
  }, [isCurrent]);

  const allowNavigation = useCallback((raw: string, isTopFrame?: boolean) => {
    if (!isCurrent()) return false;
    const target = classifyBrowserLink(raw);
    // Subframes cannot trigger OS handoffs, Rumazi navigation or browser UI.
    if (isTopFrame === false) return target.kind === 'web' && target.secure || raw === 'about:blank';
    if (target.kind === 'internal') {
      // Older Android callbacks and popups have no frame provenance. They
      // cannot dismiss the source screen without an explicit user action.
      if (isTopFrame === true) navigateFromBrowser(target.path, request.beforeNavigate);
      else setHandoff({ url: target.url, internalPath: target.path, title: 'Open this page in Rumazi?', detail: 'This website is linking to a Rumazi page. You can stay here or open it in the app.' });
      return false;
    }
    if (target.kind === 'external') {
      askToLeave(target.url);
      return false;
    }
    if (target.kind === 'blocked') {
      setNotice('This link cannot be opened here. The current page is still available.');
      return false;
    }
    if (!target.secure) {
      setHandoff({ url: target.url, title: 'Open this site in your browser', detail: 'This link uses an unencrypted HTTP connection. Rumazi keeps this page on HTTPS.' });
      return false;
    }
    if (isBrowserDownloadUrl(target.url)) {
      askToLeave(target.url, true);
      return false;
    }
    return true;
  }, [isCurrent, request.beforeNavigate, askToLeave]);

  const openWindow = useCallback((raw: string) => {
    if (!allowNavigation(raw)) return;
    const target = classifyBrowserLink(raw);
    if (target.kind !== 'web') return;
    setFailure(null);
    setNotice(null);
    currentDocument.current = target.url;
    setNavigation(previous => ({ ...previous, url: target.url, title: '', loading: true }));
    setLoading(true);
    setProgress(0);
    // A source prop can be unchanged after A → B → popup A. The native
    // command deliberately navigates even then, without rebuilding the view.
    web.current?.loadUrl(target.url);
  }, [allowNavigation]);

  const onNavigation = useCallback((state: BrowserNavigation) => {
    if (!isCurrent()) return;
    const target = classifyBrowserLink(state.url);
    if (target.kind !== 'web' || !target.secure) return;
    currentDocument.current = target.url;
    setNavigation({ ...state, url: target.url });
    // Do not copy this URL back into sourceUrl: doing that re-issues website
    // redirects as new loads and can discard POST bodies and browser history.
  }, [isCurrent]);

  const retry = useCallback(() => {
    if (!isCurrent()) return;
    if (loading) { web.current?.stopLoading(); setLoading(false); return; }
    if (failure === 'insecure' || failure === 'document') { void external(); return; }
    setNotice(null);
    setHandoff(null);
    setFailure(null);
    setLoading(true);
    setProgress(0);
    if (failure === 'process') {
      setSourceUrl(currentDocument.current);
      setPageGeneration(value => value + 1);
    } else if (failure) {
      // After a failed imperative navigation WKWebView.URL can be null and
      // reload() falls back to the original source. Retry the requested page
      // explicitly as a GET, without replaying a possibly submitted form.
      web.current?.loadUrl(currentDocument.current);
    } else web.current?.reload();
  }, [isCurrent, loading, failure, external]);

  const copy = useCallback(async () => {
    if (!isCurrent()) return;
    try {
      await Clipboard.setStringAsync(navigation.url);
      if (isCurrent()) setNotice('Link copied');
    } catch { if (isCurrent()) setNotice('Could not copy the link. Try again.'); }
  }, [isCurrent, navigation.url]);

  const share = useCallback(async () => {
    if (!isCurrent() || sharing.current) return;
    sharing.current = true;
    const content = withLink(navigation.title, navigation.url);
    const anchor = Platform.OS === 'ios' && shareAnchor.current ? findNodeHandle(shareAnchor.current) : null;
    setMenuOpen(false);
    Keyboard.dismiss();
    // An iOS FullWindowOverlay would cover the native share controller. Hide
    // only its frame until sharing ends; keep the WebView and form state alive.
    setSuspended(true);
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!isCurrent()) return;
      await Share.share(content, { dialogTitle: 'Share page', ...(anchor ? { anchor } : {}) });
      // A resolved Android Share promise is not a delivery receipt.
    } catch { if (isCurrent()) setNotice('Could not share this page. You can copy its link instead.'); }
    finally {
      sharing.current = false;
      if (isCurrent()) setSuspended(false);
    }
  }, [isCurrent, navigation.title, navigation.url]);

  const back = useCallback(() => {
    if (menuOpen) { setMenuOpen(false); return; }
    if (handoff) { setHandoff(null); return; }
    if (navigation.canGoBack && web.current) { setFailure(null); web.current.goBack(); }
    else close();
  }, [menuOpen, handoff, navigation.canGoBack, close]);

  const content = (
    <View
      testID="rumazi-browser-overlay"
      style={[s.fill, suspended && s.suspended]}
      pointerEvents={suspended ? 'none' : 'auto'}
      accessibilityElementsHidden={suspended}
      importantForAccessibility={suspended ? 'no-hide-descendants' : 'auto'}
      accessibilityViewIsModal
      onAccessibilityEscape={back}
    >
      <StatusBar style="light" />
      <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <BrowserFrame
          source={request.source}
          url={navigation.url}
          title={navigation.title}
          loading={loading}
          progress={progress}
          canGoBack={navigation.canGoBack}
          canGoForward={navigation.canGoForward}
          expanded={expanded}
          onExpandedChange={setExpanded}
          menuOpen={menuOpen}
          onMenuChange={setMenuOpen}
          onClose={close}
          onBack={() => { setMenuOpen(false); setFailure(null); web.current?.goBack(); }}
          onForward={() => { setMenuOpen(false); setFailure(null); web.current?.goForward(); }}
          onReload={retry}
          onShare={() => { void share(); }}
          onCopy={() => { void copy(); }}
          onExternal={() => { void external(); }}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          shareAnchorRef={shareAnchor}
          onReturnToCall={call.minimized && ['outgoing_ringing', 'connecting', 'connected', 'reconnecting'].includes(call.phase)
            ? () => { close(); callActions.setMinimized(false); } : undefined}
        >
          <View style={s.page}>
            {initialFailure === null && (
              <View style={s.fill} accessibilityElementsHidden={!!failure || !!handoff} importantForAccessibility={failure || handoff ? 'no-hide-descendants' : 'auto'}>
                <BrowserPage
                  ref={web}
                  key={pageGeneration}
                  url={sourceUrl}
                  onNavigation={onNavigation}
                  onRequest={allowNavigation}
                  onOpenWindow={openWindow}
                  onLoadStart={url => {
                    if (!isCurrent()) return;
                    const target = classifyBrowserLink(url);
                    if (target.kind !== 'web' || !target.secure) return;
                    currentDocument.current = target.url;
                    setFailure(null); setNotice(null); setLoading(true); setProgress(0);
                  }}
                  onLoadEnd={() => { if (isCurrent()) { setLoading(false); setProgress(1); } }}
                  onProgress={value => { if (isCurrent()) setProgress(Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0); }}
                  onFailure={(kind, url) => {
                    if (!isCurrent()) return;
                    // Android also reports failed subresources via onHttpError.
                    if (kind === 'http' && url !== currentDocument.current) return;
                    if (url) {
                      const target = classifyBrowserLink(url);
                      if (target.kind === 'web' && target.secure) {
                        currentDocument.current = target.url;
                        setNavigation(previous => ({ ...previous, url: target.url }));
                      }
                    }
                    setLoading(false); setFailure(kind);
                  }}
                  onDownload={url => {
                    if (classifyBrowserLink(url).kind === 'web') { setLoading(false); askToLeave(url, true); }
                  }}
                />
              </View>
            )}
            {loading && progress < 0.08 && !failure && (
              <View pointerEvents="none" style={s.opening} testID="browser-opening">
                <ActivityIndicator color={c.chrome} />
                <Text style={s.supporting}>Opening {browserDisplayHost(navigation.url)}</Text>
              </View>
            )}
            {failure && (
              <RecoveryCard
                title={failure === 'document' ? 'Open this file in your browser' : failure === 'insecure' ? 'Open this site in your browser' : 'This page couldn’t load'}
                detail={failure === 'document'
                  ? 'Your browser can open or download this file. Your place in Rumazi will stay here.'
                  : failure === 'insecure'
                    ? 'This link uses an unencrypted HTTP connection. You can choose to continue in your browser.'
                    : 'Check your connection and try again. Some websites work best in your main browser.'}
                onRetry={failure === 'document' || failure === 'insecure' ? undefined : retry}
                onExternal={() => { void external(); }}
              />
            )}
            {handoff && (
              <RecoveryCard
                title={handoff.title}
                detail={handoff.detail}
                target={handoff.url}
                onExternal={() => { if (handoff.internalPath) navigateFromBrowser(handoff.internalPath, request.beforeNavigate); else void external(handoff.url); }}
                externalLabel={handoff.internalPath ? 'Open in Rumazi' : classifyBrowserLink(handoff.url).kind === 'external' ? 'Continue' : 'Open in browser'}
                onCancel={() => setHandoff(null)}
              />
            )}
          </View>
        </BrowserFrame>
      </KeyboardAvoidingView>
    </View>
  );

  // No nested Modal and no delayed layer re-promotion on iOS: both can hide
  // native Share or an incoming call. All browser menus are ordinary Views.
  if (Platform.OS === 'ios') return <FullWindowOverlay unstable_accessibilityContainerViewIsModal={!suspended}>{content}</FullWindowOverlay>;
  return <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={back}>{content}</Modal>;
}

function RecoveryCard({ title, detail, target, onRetry, onExternal, externalLabel = 'Open in browser', onCancel }: {
  title: string; detail: string; target?: string; onRetry?: () => void; onExternal: () => void; externalLabel?: string; onCancel?: () => void;
}) {
  return (
    <ScrollView style={s.recovery} contentContainerStyle={s.recoveryContent} testID="browser-recovery" accessibilityViewIsModal keyboardShouldPersistTaps="handled">
      <Globe size={32} color={c.chrome} />
      <Text style={s.heading} accessibilityRole="header">{title}</Text>
      <Text style={s.detail}>{detail}</Text>
      {target && <Text selectable style={s.supporting} numberOfLines={3} accessibilityLabel={`Destination: ${target}`}>{target}</Text>}
      {onRetry && <Pressable style={s.primary} onPress={onRetry} accessibilityRole="button"><Text style={s.primaryText}>Try again</Text></Pressable>}
      <Pressable style={onRetry ? s.secondary : s.primary} onPress={onExternal} accessibilityRole="button">
        <ExternalLink size={18} color={onRetry ? c.chrome : c.text} />
        <Text style={onRetry ? s.secondaryText : s.primaryText}>{externalLabel}</Text>
      </Pressable>
      {onCancel && <Pressable style={s.secondary} onPress={onCancel} accessibilityRole="button"><Text style={s.secondaryText}>Stay on this page</Text></Pressable>}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  suspended: { opacity: 0 },
  page: { flex: 1, backgroundColor: c.paper },
  opening: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md, backgroundColor: c.paper },
  supporting: { ...typography.caption, color: c.mute, textAlign: 'center' },
  recovery: { ...StyleSheet.absoluteFillObject, backgroundColor: c.paper },
  recoveryContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  heading: { ...typography.pageTitle, color: c.ink, textAlign: 'center', maxWidth: 380 },
  detail: { ...typography.body, color: c.mute, textAlign: 'center', maxWidth: 360, marginBottom: space.sm },
  primary: { minHeight: 48, minWidth: 180, borderRadius: radius.md, backgroundColor: c.chrome, padding: space.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  primaryText: { ...typography.button, color: c.text },
  secondary: { minHeight: 48, padding: space.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  secondaryText: { ...typography.button, color: c.chrome },
});
