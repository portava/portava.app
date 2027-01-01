import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx'; import { clearPostAuthRedirect, getPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HighlightViewer } from '../../src/components/HighlightViewer';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey';
import { useUnderShareSheet } from '../../src/hooks/useUnderShareSheet';
import { fetchHighlightDetail } from '../../src/services/highlightDetail';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import type { Highlight, HighlightErrorKind } from '../../src/services/highlights';
import { layout } from '../../src/theme/tokens';
import { brand, displayText } from '../../src/theme/brand.ts';
import { useWordGrowth } from '../../src/theme/textRoom.ts';
import { FloatingBar, FLOATING_BAR, floatingTop } from '../../src/components/photoPage.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { choice, sheet } from '../../src/components/ui/formKit.tsx';

type State = { loading: true } | { loading: false; highlight: Highlight } | { loading: false; error: HighlightErrorKind };

export default function HighlightDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = typeof params.id === 'string' ? params.id : '';
  const scope = usePrivateSurfaceKey();
  return <HighlightDetail key={`${scope}:${id}`} id={id} />;
}

function HighlightDetail({ id }: { id: string }) {
  const insets = useSafeAreaInsets(), growth = useWordGrowth();
  const [owner] = useState(captureMessagingOwnerRequest);
  const [state, setState] = useState<State>({ loading: true });
  const pending = useRef<AbortController | null>(null);
  const focused = useRef(false);
  const load = useCallback(() => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setState({ loading: true });
    if (!owner?.isCurrent()) { setState({ loading: false, error: 'unauthenticated' }); return; }
    void fetchHighlightDetail(id, { owner, signal: request.signal }).then(result => {
      if (request.signal.aborted || pending.current !== request || !owner.isCurrent() || !focused.current) return;
      if (result.ok && getPostAuthRedirect() === `/highlights/${encodeURIComponent(id)}`) clearPostAuthRedirect(); // signed in and back on the highlight
      setState(result.ok && result.data ? { loading: false, highlight: result.data }
        : { loading: false, error: result.errorKind ?? 'degraded_unavailable' });
    });
  }, [id, owner]);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    load();
    return () => { focused.current = false; pending.current?.abort(); setState({ loading: true }); };
  }, [load]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') { if (focused.current) load(); }
      else { pending.current?.abort(); setState({ loading: true }); }
    });
    return () => { pending.current?.abort(); subscription.remove(); };
  }, [load]);
  const highlight = useUnderShareSheet(!state.loading && 'highlight' in state ? state.highlight : null);
  const shown = useMemo(() => (highlight ? [highlight] : []), [highlight]);
  useEffect(() => {
    if (!highlight?.expiresAt) return;
    const expiresIn = Date.parse(highlight.expiresAt) - Date.now();
    const timer = setTimeout(() => {
      if (Date.parse(highlight.expiresAt!) <= Date.now()) setState({ loading: false, error: 'not_found' });
      else load();
    }, Math.min(Math.max(0, expiresIn), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [highlight, load]);
  const close = useCallback(() => { pending.current?.abort(); returnToPreviousScreen('/'); }, []);
  const error = !state.loading && 'error' in state ? state.error : null;
  const missing = error === 'not_found';
  const signIn = error === 'unauthenticated' || error === 'forbidden';
  // The viewer opens black over the whole window, so the page behind it is as dark: nothing white flashes before it.
  return <View style={[s.screen, { paddingTop: floatingTop(insets.top) + FLOATING_BAR, paddingBottom: insets.bottom + 24 }]}>
    <FrontStatusBar style="light" />
    <FloatingBar onLeave={close} label="Go back" />
    {highlight ? <HighlightViewer visible highlights={shown} currentUserId={owner?.ownerId} onClose={close} onDeleted={close} />
      : state.loading ? <View style={s.waiting}><ActivityIndicator accessible accessibilityLabel="Loading highlight" testID="highlight-detail-loading" size="large" color={brand.paper} /></View>
      : <View style={s.notice} testID={missing ? 'highlight-detail-unavailable' : 'highlight-detail-error'}>
        <Text accessibilityRole="header" style={s.title} maxFontSizeMultiplier={growth('unavailable', 40, 48)}>{missing ? 'Highlight unavailable' : signIn ? 'Sign in to view this highlight' : 'Couldn’t load this highlight'}</Text>
        <Text style={s.body}>{missing ? 'It may have expired, been archived, or no longer be shared with you.'
          : signIn ? 'Your account needs to be signed in and able to view this highlight.' : 'Please try again. Your saved item has not been removed.'}</Text>
        {!missing && !signIn && <Pressable onPress={load} accessibilityRole="button" accessibilityLabel="Try again" style={({ pressed }) => [sheet.main, s.retry, pressed && choice.pressed]}><Text style={sheet.mainText}>Try again</Text></Pressable>}
        {error === 'unauthenticated' && <Pressable onPress={() => { setPostAuthRedirect(`/highlights/${encodeURIComponent(id)}`); router.replace('/(auth)/sign-in'); }} accessibilityRole="button" accessibilityLabel="Sign in" style={({ pressed }) => [sheet.main, s.retry, pressed && choice.pressed]}><Text style={sheet.mainText}>Sign in</Text></Pressable>}
      </View>}
  </View>;
}
const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.dark },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  notice: { flex: 1, width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', alignItems: 'flex-start', justifyContent: 'flex-end', gap: 12, paddingHorizontal: 24 },
  title: { ...displayText(40), color: brand.paper },
  body: { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.onInk },
  retry: { marginTop: 10 },
});
