/**
 * PassportStampsFullView — every stamp, in a sheet of its own. The ink cover of the passport is its top;
 * the existing StampsTab is the page under it.
 */
import React from 'react';
import {
  View, Text, Pressable, StyleSheet, useWindowDimensions,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { SafeAreaView } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { StampsTab } from '../StampsTab.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import type { PassportStamp } from '../../types/models.ts';
import { PassportScrollView } from './PassportScrollView.tsx';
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
  const { width, fontScale } = useWindowDimensions();
  // The first line stays clear of the button beside it.
  const titleSize = Math.round(fitDisplay(['My passport'], Math.min(width, 720) - 100, 56) / Math.max(1, Math.min(fontScale, 1.35)));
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
        <View style={s.header}>
          <PassportSecurityPattern color="#4A4A52" size={330} style={s.rosette} />
          <View style={s.titleBlock}>
            <TiltHeading lead={viewingUsername ? 'Passport' : 'My passport'} accent="stamps" size={titleSize} color={brand.paper} />
            {totalCount != null && totalCount > 0 ? (
              <Text style={s.count}>{totalCount} collected</Text>
            ) : null}
          </View>
          <Pressable style={({ pressed }) => [s.close, pressed && s.pressed]} onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close stamps">
            <X size={22} strokeWidth={2.4} color={brand.ink} />
          </Pressable>
        </View>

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
      </SafeAreaView>
    </Modal>
  );
}

const s = StyleSheet.create({
  // Ink above the header too, where the sheet covers the clock.
  root: { flex: 1, backgroundColor: brand.ink },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingLeft: 24, paddingRight: 16, paddingTop: 20, paddingBottom: 22, overflow: 'hidden' },
  rosette: { right: '-22%', bottom: undefined, top: -90 },
  titleBlock: { flex: 1, gap: 6 },
  count: { ...voice.button, color: brand.onInk },
  close: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  content: { flex: 1, backgroundColor: brand.paper, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card },
});
