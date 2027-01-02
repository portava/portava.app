import React from 'react';
import { FlatList, type ScrollViewProps } from 'react-native';

type Props = React.PropsWithChildren<Pick<ScrollViewProps,
  'style' | 'contentContainerStyle' | 'onScroll' | 'scrollEventThrottle'
  | 'showsVerticalScrollIndicator' | 'refreshControl' | 'testID'
> & { scrollRef?: React.Ref<FlatList<{ key: string }>> }>;

// The page is a single stable cell. React Native forwards the real viewport
// and scroll offset to its nested vertical lists and remeasures them when
// the cell changes size. Keep horizontal rails and the page's own scroll
// handler independent. Only the card rows need to be recycled.
const PAGE = [{ key: 'passport' }];

export function PassportScrollView({ children, scrollRef, ...props }: Props) {
  return (
    <FlatList ref={scrollRef} keyboardShouldPersistTaps="handled"
      {...props}
      data={PAGE}
      renderItem={() => <>{children}</>}
      removeClippedSubviews={false}
    />
  );
}
