import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo, Animated, Easing, PanResponder, Pressable, ScrollView,
  StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, ExternalLink,
  Maximize2, Minimize2, MoreVertical, Phone, RefreshCw, X,
} from 'lucide-react-native';
import type { BrowserSource } from '../../lib/browserSessionStore.ts';
import { browserDisplayHost } from '../../lib/browserLinkPolicy.ts';
import { typography } from '../../theme/tokens.ts';
import { PortavaShareIcon } from '../icons/PortavaShareIcon.tsx';
import { browserColor as c } from './browserTheme.ts';

export interface BrowserFrameProps {
  source: BrowserSource;
  url: string;
  title: string;
  loading: boolean;
  progress: number;
  canGoBack: boolean;
  canGoForward: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  menuOpen: boolean;
  onMenuChange: (open: boolean) => void;
  onTools?: () => void;
  onMinimize?: () => void;
  onClose: () => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onShare: () => void;
  onCopy: () => void;
  onExternal: () => void;
  notice?: string | null;
  onDismissNotice: () => void;
  onReturnToCall?: () => void;
  children: React.ReactNode;
  shareAnchorRef?: React.RefObject<View | null>;
}

function useReduceMotion() {
  // Begin without animation until the device preference is known.
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let mounted = true;
    let changed = false;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (mounted && !changed) setReduced(value);
    }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      changed = true;
      if (mounted) setReduced(value);
    });
    return () => { mounted = false; subscription.remove(); };
  }, []);
  return reduced;
}

/** Presentation only. The host owns navigation, browser lifetime and all writes. */
export function BrowserFrame({
  source, url, title, loading, progress, canGoBack, canGoForward,
  expanded, onExpandedChange, menuOpen, onMenuChange, onClose, onBack,
  onForward, onReload, onShare, onCopy, onExternal, notice, onDismissNotice,
  onReturnToCall, children, shareAnchorRef, onTools, onMinimize,
}: BrowserFrameProps) {
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const compactChrome = width > height || height < 500;
  const compactSource = compactChrome || fontScale > 1.5;
  const [contextHeight, setContextHeight] = useState(compactSource ? 52 : 64);
  const contextVisibility = useRef(new Animated.Value(expanded ? 0 : 1)).current;
  const reducedMotion = useReduceMotion();
  const displayHost = browserDisplayHost(url) || 'Website';
  const sourceTitle = source.title.trim() || 'Rumazi';
  const sourceSubtitle = source.subtitle?.trim();
  const sourceLabel = `Opened from ${sourceTitle}${sourceSubtitle ? `, ${sourceSubtitle}` : ''}`;
  const progressValue = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;

  const animateExpansion = useCallback((nextExpanded: boolean) => {
    contextVisibility.stopAnimation();
    if (reducedMotion) {
      contextVisibility.setValue(nextExpanded ? 0 : 1);
      return;
    }
    Animated.timing(contextVisibility, {
      toValue: nextExpanded ? 0 : 1,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // The source row's height gives the website its room.
    }).start();
  }, [contextVisibility, reducedMotion]);

  useEffect(() => {
    animateExpansion(expanded);
    return () => contextVisibility.stopAnimation();
  }, [expanded, animateExpansion, contextVisibility]);

  const current = useRef({ expanded, contextHeight, onExpandedChange, animateExpansion });
  current.current = { expanded, contextHeight, onExpandedChange, animateExpansion };
  const dragStart = useRef(expanded ? 0 : 1);
  const drag = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) => gesture.numberActiveTouches === 1
      && Math.abs(gesture.dy) > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.25,
    onPanResponderGrant: () => {
      dragStart.current = current.current.expanded ? 0 : 1;
      contextVisibility.stopAnimation(value => { dragStart.current = value; });
    },
    onPanResponderMove: (_event, gesture) => {
      const next = dragStart.current + gesture.dy / Math.max(52, current.current.contextHeight);
      contextVisibility.setValue(Math.max(0, Math.min(1, next)));
    },
    onPanResponderRelease: (_event, gesture) => {
      const next = gesture.dy < -26 || gesture.vy < -0.45 ? true
        : gesture.dy > 26 || gesture.vy > 0.45 ? false : current.current.expanded;
      current.current.animateExpansion(next);
      if (next !== current.current.expanded) current.current.onExpandedChange(next);
    },
    onPanResponderTerminate: () => current.current.animateExpansion(current.current.expanded),
    onPanResponderTerminationRequest: () => false,
  }), [contextVisibility]);

  const measureSource = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.height;
    if (Number.isFinite(next) && next > 0) setContextHeight(previous => Math.abs(previous - next) > 0.5 ? next : previous);
  }, []);

  function menuAction(action: () => void) {
    onMenuChange(false);
    action();
  }

  const expansionHandle = (
    <Pressable
      testID="browser-expansion-handle"
      accessibilityRole="button"
      accessibilityLabel={expanded ? 'Show Rumazi context' : 'Expand browser'}
      accessibilityHint="Drag up to expand, or down to show the source in Rumazi."
      accessibilityState={{ expanded }}
      onPress={() => onExpandedChange(!expanded)}
      style={({ pressed }) => [s.handleTarget, compactChrome && s.compactHandle, pressed && s.pressed]}
    >
      {compactChrome ? (expanded
        ? <Minimize2 size={20} color={c.accent} accessible={false} />
        : <Maximize2 size={20} color={c.accent} accessible={false} />) : (
        <>
          <View style={s.handle} />
          <View style={s.handleDirection}>
            {expanded ? <ChevronDown size={16} color={c.secondary} accessible={false} />
              : <ChevronUp size={16} color={c.secondary} accessible={false} />}
          </View>
        </>
      )}
    </Pressable>
  );

  return (
    <View
      testID="browser-frame"
      style={[s.frame, {
        paddingTop: insets.top, paddingBottom: insets.bottom,
        paddingLeft: insets.left, paddingRight: insets.right,
      }]}
      onAccessibilityEscape={() => menuOpen ? onMenuChange(false) : onClose()}
    >
      <Animated.View
        testID="browser-source-context"
        accessibilityElementsHidden={expanded}
        importantForAccessibility={expanded ? 'no-hide-descendants' : 'auto'}
        pointerEvents={expanded ? 'none' : 'auto'}
        style={[s.sourceClip, {
          height: contextVisibility.interpolate({ inputRange: [0, 1], outputRange: [0, contextHeight] }),
          opacity: contextVisibility,
        }]}
      >
        <View
          onLayout={measureSource}
          style={[s.sourceContent, compactSource && s.sourceCompact]}
          accessible
          accessibilityLabel={sourceLabel}
        >
          {!compactSource && sourceTitle.toLowerCase() !== 'rumazi' ? (
            <View style={s.wordmarkWrap} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Text style={s.wordmark}>rumazi</Text>
              <View style={s.sourceDivider} />
            </View>
          ) : null}
          <View style={s.sourceCopy}>
            <Text style={s.sourceTitle} numberOfLines={1}>{sourceTitle}</Text>
            {sourceSubtitle && !compactSource ? <Text style={s.sourceSubtitle} numberOfLines={1}>{sourceSubtitle}</Text> : null}
          </View>
        </View>
      </Animated.View>

      {onReturnToCall ? (
        <Pressable
          testID="browser-return-to-call"
          accessibilityRole="button"
          accessibilityLabel="Return to call"
          onPress={onReturnToCall}
          style={({ pressed }) => [s.callRibbon, pressed && s.pressed]}
        >
          <Phone size={18} color={c.accent} accessible={false} />
          <Text style={s.callLabel}>Return to call</Text>
          <ChevronRight size={18} color={c.accent} accessible={false} />
        </Pressable>
      ) : null}

      <Animated.View style={[s.sheet, {
        borderTopLeftRadius: contextVisibility.interpolate({ inputRange: [0, 1], outputRange: [0, 24] }),
        borderTopRightRadius: contextVisibility.interpolate({ inputRange: [0, 1], outputRange: [0, 24] }),
      }]}>
        <View {...drag.panHandlers} testID="browser-drag-header" style={s.chrome}>
          {!compactChrome ? expansionHandle : null}
          <View style={s.toolbar}>
            <IconAction label="Close browser" onPress={onClose} testID="browser-close">
              <X size={24} color={c.text} accessible={false} />
            </IconAction>
            <Pressable
              testID="browser-domain"
              accessibilityRole="button"
              accessibilityLabel={`${displayHost}. Show full website address`}
              accessibilityState={{ expanded: menuOpen }}
              onPress={() => onMenuChange(!menuOpen)}
              style={({ pressed }) => [s.domain, pressed && s.pressed]}
            >
              <Text style={s.domainText} numberOfLines={1} ellipsizeMode="middle">{displayHost}</Text>
            </Pressable>
            <View ref={shareAnchorRef} collapsable={false} style={s.shareAnchor}>
              <IconAction label="Share this page" onPress={onShare} testID="browser-share">
                <PortavaShareIcon size={26} color={c.text} />
              </IconAction>
            </View>
            <IconAction
              label={menuOpen ? 'Close browser options' : 'Browser options'}
              onPress={() => onMenuChange(!menuOpen)}
              testID="browser-overflow"
              expanded={menuOpen}
            >
              <MoreVertical size={24} color={menuOpen ? c.accent : c.text} accessible={false} />
            </IconAction>
            {compactChrome ? expansionHandle : null}
          </View>
          <View
            testID="browser-loading-track"
            accessible={loading}
            accessibilityRole={loading ? 'progressbar' : undefined}
            accessibilityLabel={loading ? 'Loading webpage' : undefined}
            accessibilityValue={loading ? { min: 0, max: 100, now: Math.round(progressValue * 100) } : undefined}
            style={s.progressTrack}
          >
            {loading ? <View style={[s.progress, { width: `${progressValue * 100}%` }]} /> : null}
          </View>
        </View>

        {notice ? (
          <View style={s.notice} testID="browser-notice">
            <Text style={s.noticeText} accessibilityLiveRegion="polite">{notice}</Text>
            <IconAction label="Dismiss browser notice" onPress={onDismissNotice}>
              <X size={18} color={c.ink} accessible={false} />
            </IconAction>
          </View>
        ) : null}

        <View style={s.pageStack}>
          {/* This parent and the child position never change when controls open.
              A real WebView keeps its history, scroll position and unsubmitted form. */}
          <View
            key="web-content"
            testID="browser-page-content"
            style={s.page}
            pointerEvents={menuOpen ? 'none' : 'auto'}
            accessibilityElementsHidden={menuOpen}
            importantForAccessibility={menuOpen ? 'no-hide-descendants' : 'auto'}
            aria-hidden={menuOpen}
          >
            {children}
          </View>

          {menuOpen ? (
            <View
              testID="browser-menu"
              style={s.menuLayer}
              accessibilityViewIsModal
              onAccessibilityEscape={() => onMenuChange(false)}
            >
              <Pressable
                style={s.menuBackdrop}
                accessible={false}
                importantForAccessibility="no-hide-descendants"
                onPress={() => onMenuChange(false)}
              />
              <View style={s.menuPanel}>
                <ScrollView
                  testID="browser-menu-scroll"
                  style={s.menuScroll}
                  contentContainerStyle={s.menuContent}
                  keyboardShouldPersistTaps="handled"
                  showsVerticalScrollIndicator
                >
                  <View style={s.menuHeading}>
                    <Text style={s.menuTitle} accessibilityRole="header">Browser options</Text>
                    <IconAction label="Close options" onPress={() => onMenuChange(false)}>
                      <X size={20} color={c.text} accessible={false} />
                    </IconAction>
                  </View>
                  <View style={s.addressBlock}>
                    {title.trim() ? <Text style={s.pageTitle} numberOfLines={2}>{title.trim()}</Text> : null}
                    <Text style={s.addressLabel}>Website address</Text>
                    <Text testID="browser-full-url" style={s.fullUrl} selectable>{url}</Text>
                  </View>
                  {onTools && <MenuAction label="Travel tools & privacy" onPress={() => menuAction(onTools)}>
                    <MoreVertical size={20} color={c.accent} accessible={false} />
                  </MenuAction>}
                  {onMinimize && <MenuAction label="Minimize browser" onPress={() => menuAction(onMinimize)}>
                    <Minimize2 size={20} color={c.text} accessible={false} />
                  </MenuAction>}
                  <View style={s.historyRow}>
                    <MenuAction label="Back" onPress={() => menuAction(onBack)} disabled={!canGoBack} compact>
                      <ChevronLeft size={20} color={c.text} accessible={false} />
                    </MenuAction>
                    <View style={s.historyDivider} />
                    <MenuAction label="Forward" onPress={() => menuAction(onForward)} disabled={!canGoForward} compact>
                      <ChevronRight size={20} color={c.text} accessible={false} />
                    </MenuAction>
                  </View>
                  <MenuAction label={loading ? 'Stop loading' : 'Reload page'} onPress={() => menuAction(onReload)}>
                    {loading ? <X size={20} color={c.text} accessible={false} />
                      : <RefreshCw size={20} color={c.text} accessible={false} />}
                  </MenuAction>
                  <MenuAction label="Copy link" onPress={() => menuAction(onCopy)}>
                    <Copy size={20} color={c.text} accessible={false} />
                  </MenuAction>
                  <MenuAction label="Open in browser" onPress={() => menuAction(onExternal)}>
                    <ExternalLink size={20} color={c.text} accessible={false} />
                  </MenuAction>
                  <View style={s.menuDivider} />
                  <MenuAction
                    label={expanded ? 'Show Rumazi context' : 'Expand browser'}
                    onPress={() => menuAction(() => onExpandedChange(!expanded))}
                  >
                    {expanded ? <Minimize2 size={20} color={c.accent} accessible={false} />
                      : <Maximize2 size={20} color={c.accent} accessible={false} />}
                  </MenuAction>
                </ScrollView>
              </View>
            </View>
          ) : null}
        </View>
      </Animated.View>
    </View>
  );
}

function IconAction({ label, onPress, children, testID, expanded }: {
  label: string;
  onPress: () => void;
  children: React.ReactNode;
  testID?: string;
  expanded?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ pressed }) => [s.iconAction, pressed && s.pressed]}
    >
      {children}
    </Pressable>
  );
}

function MenuAction({ label, onPress, children, disabled = false, compact = false }: {
  label: string;
  onPress: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.menuAction, compact && s.menuActionCompact, disabled && s.disabled, pressed && !disabled && s.pressed]}
    >
      {children}
      <Text style={s.menuActionLabel}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  frame: { flex: 1, backgroundColor: c.canvas },
  sourceClip: { overflow: 'hidden', flexShrink: 0 },
  sourceContent: { minHeight: 64, paddingHorizontal: 20, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 14 },
  sourceCompact: { minHeight: 52, paddingVertical: 8 },
  wordmarkWrap: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  wordmark: { ...typography.cardTitle, fontWeight: '800', letterSpacing: -0.4, color: c.text },
  sourceDivider: { width: 1, height: 26, backgroundColor: c.border },
  sourceCopy: { flex: 1, minWidth: 0, gap: 2 },
  sourceTitle: { ...typography.cardTitle, color: c.text },
  sourceSubtitle: { ...typography.caption, color: c.secondary },
  callRibbon: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: c.chromeRaised },
  callLabel: { ...typography.button, color: c.accent, flex: 1 },
  sheet: { flex: 1, minHeight: 0, overflow: 'hidden', backgroundColor: c.paper },
  chrome: { backgroundColor: c.chrome },
  handleTarget: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  compactHandle: { width: 48, borderRadius: 12 },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: c.secondary, opacity: 0.7 },
  handleDirection: { position: 'absolute', right: 20, top: 16 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 6, paddingBottom: 6 },
  iconAction: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  domain: { flex: 1, minWidth: 0, minHeight: 48, paddingHorizontal: 10, paddingVertical: 12, justifyContent: 'center', borderRadius: 12, backgroundColor: c.chromeRaised },
  domainText: { ...typography.supporting, color: c.text },
  shareAnchor: { minWidth: 48, minHeight: 48 },
  progressTrack: { height: 2, backgroundColor: c.chrome },
  progress: { height: 2, backgroundColor: c.accent },
  notice: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, backgroundColor: '#F2E7C9', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
  noticeText: { ...typography.supporting, flex: 1, color: c.ink, paddingVertical: 10 },
  pageStack: { flex: 1, minHeight: 0 },
  page: { flex: 1, minHeight: 0 },
  menuLayer: { ...StyleSheet.absoluteFillObject, padding: 12, alignItems: 'flex-end', zIndex: 10 },
  menuBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(15,17,13,0.48)' },
  menuPanel: { flex: 1, width: '100%', maxWidth: 480, maxHeight: 560, minHeight: 0, overflow: 'hidden', borderRadius: 20, backgroundColor: c.chromeRaised, borderWidth: 1, borderColor: c.border },
  menuScroll: { flex: 1, minHeight: 0 },
  menuContent: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12 },
  menuHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  menuTitle: { ...typography.sectionTitle, flex: 1, color: c.text, paddingLeft: 4, paddingVertical: 12 },
  addressBlock: { backgroundColor: c.chrome, borderRadius: 12, padding: 14, marginBottom: 10, gap: 6 },
  pageTitle: { ...typography.cardTitle, color: c.text, marginBottom: 2 },
  addressLabel: { ...typography.label, color: c.secondary },
  fullUrl: { ...typography.caption, color: c.text },
  historyRow: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border, marginBottom: 4 },
  historyDivider: { width: StyleSheet.hairlineWidth, marginVertical: 12, backgroundColor: c.border },
  menuAction: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 10 },
  menuActionCompact: { flex: 1, minWidth: 0, gap: 6 },
  menuActionLabel: { ...typography.supporting, color: c.text, flex: 1 },
  menuDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 8, marginVertical: 6, backgroundColor: c.border },
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.38 },
});
