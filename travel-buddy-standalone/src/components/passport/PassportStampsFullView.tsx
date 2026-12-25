/**
 * PassportStampsFullView — full-screen passport visa-page stamp collection modal.
 * Wraps the existing StampsTab inside a passport-paper styled modal.
 */
import React from 'react';
import {
  View, Text, Pressable, StyleSheet, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft } from '../icons/directional.tsx';
import { StampsTab } from '../StampsTab.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';
import { PP, PP_LABEL } from '../../theme/passportTokens.ts';
import type { PassportStamp } from '../../types/models.ts';
import { PassportScrollView } from './PassportScrollView.tsx'; import { tr } from '../../i18n/index.ts';
interface Props {
  visible: boolean;
  onClose: () => void;
  stamps: PassportStamp[];
  isOwner?: boolean;
  totalCount?: number;
  viewingUsername?: string;
  viewingUserId?: string;
  page?: Pick<React.ComponentProps<typeof StampsTab>,
    'data' | 'dataTotal' | 'dataLoading' | 'dataLoadingMore' | 'dataError' | 'onLoadMore' | 'onStampUpdated' | 'onRetry'>;
}

export function PassportStampsFullView({
  visible, onClose, stamps, isOwner, totalCount, viewingUsername, viewingUserId, page,
}: Props) {
  const loadMoreRef = React.useRef<(() => void) | null>(null);
  const shared = isOwner && !viewingUsername ? page : undefined;
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <SafeAreaView style={s.root}>
        {/* Subtle texture background */}
        <PassportSecurityPattern opacity={0.4} />

        {/* Header */}
        <View style={s.header}>
          <Pressable style={s.backBtn} onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel={tr('stamps.closeStamps')}>
            <ArrowLeft size={20} color={PP.ink} />
            <Text style={s.backText}>{tr('common.back')}</Text>
          </Pressable>
          <View style={s.titleBlock}>
            <Text style={s.title}>{tr('stamps.myPassportStamps')}</Text>
            {totalCount != null && totalCount > 0 ? (
              <Text style={s.count}>{tr('stamps.collected', { count: totalCount })}</Text>
            ) : null}
          </View>
          <View style={{ width: 60 }} />
        </View>

        {/* Top rule */}
        <View style={s.topRule} />

        {/* The sheet owns its scroll position. The tab and sheet share one stamp list. */}
        {visible && (
          <PassportScrollView
            testID="passport-full-stamps-scroll"
            style={s.content}
            contentContainerStyle={{ flexGrow: 1 }}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={({ nativeEvent: { contentOffset, layoutMeasurement, contentSize } }) => {
              if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 400) {
                loadMoreRef.current?.();
              }
            }}
          >
            <StampsTab
              stamps={stamps}
              isOwner={isOwner}
              viewingUsername={viewingUsername}
              viewingUserId={viewingUserId}
              loadMoreRef={loadMoreRef}
              {...shared}
            />
          </PassportScrollView>
        )}

        {/* Bottom collectible tagline */}
        <View style={s.footer}>
          <View style={s.footerRule} />
          <Text style={s.footerText}>{tr('stamps.collectMoreStampsTravels')}</Text>
          <View style={s.footerRule} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: PP.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    width: 60,
  },
  backText: { ...PP_LABEL, fontSize: 10, color: PP.ink, letterSpacing: 1 },
  titleBlock: { alignItems: 'center', gap: 2, flexShrink: 1 },
  title: { ...PP_LABEL, fontSize: 10, color: PP.ink, letterSpacing: 2.5 },
  count: {
    fontFamily: 'Courier', fontSize: 9,
    color: PP.inkMuted, letterSpacing: 0.8,
  },
  topRule: { height: 2, backgroundColor: PP.ink, marginHorizontal: 16 },
  content: { flex: 1 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  footerRule: { flex: 1, height: 1, backgroundColor: PP.borderLight },
  footerText: {
    ...PP_LABEL, fontSize: 7.5, color: PP.inkMuted,
    letterSpacing: 1.5, textAlign: 'center', flexShrink: 1,
  },
});
