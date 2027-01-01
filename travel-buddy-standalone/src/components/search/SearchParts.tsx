/**
 * The parts of the search page: its top, which is a photograph until somebody types and one line after that, the
 * searches of before in large type, the photographs to begin from, and the shape of the results while they are on the way.
 */
import React, { useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, X } from 'lucide-react-native';
import { brand, corner, displayText, fitDisplay, voice } from '../../theme/brand.ts';
import { useWordGrowth } from '../../theme/textRoom.ts';
import { avatar } from '../../theme/tokens.ts';
import { cityPhotoUri, type SceneName } from '../../lib/visuals/cityPhotos.ts';
import type { SearchHistoryEntry } from '../../services/discovery.ts';
import { PeopleSkeleton } from '../profile/PersonRow.tsx';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { FrontStatusBar } from '../ui/FrontStatusBar.tsx';
import { returnToPreviousScreen } from '../ui/RouteBackButton.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** Whether the keyboard covers the lower part of the page. A phone opens this page with it, for the field has the focus. */
function useKeyboardUp(): boolean {
  const [up, setUp] = useState(Platform.OS !== 'web');
  useEffect(() => {
    const listeners = [Keyboard.addListener('keyboardDidShow', () => setUp(true)), Keyboard.addListener('keyboardDidHide', () => setUp(false))];
    return () => listeners.forEach(listener => listener.remove());
  }, []);
  return up;
}

/** The widest the search page gets. */
export const COLUMN = 720;

interface SearchTopProps {
  /** Nothing is typed yet: the photograph and the headline. */
  start: boolean;
  city?: string | null;
  /** The field. It keeps its place in the tree whatever stands around it, or it would lose the focus at the second letter. */
  children: React.ReactNode;
}

export function SearchTop({ start, city, children }: SearchTopProps) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, COLUMN));
  const keyboardUp = useKeyboardUp();
  /** With the keyboard up, or on a small phone, the headline takes one line, so that what follows is not pushed under it. */
  const tall = !keyboardUp && height >= 640;
  const large = Math.max(1, Math.min(fontScale, 1.35));
  const size = Math.round((tall ? fitDisplay(['Search the', 'world'], width - 48, 82) : Math.min(34, (width - 110) / 8.4)) / large);
  const picture = cityPhotoUri(city) ? { city } : { scene: 'coast' as SceneName };
  return (
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={[s.top, start ? s.topStart : s.topTyping, { paddingTop: insets.top + 8 }]}>
      {/* On a wider screen the clock stands beside the column, on paper. */}
      <FrontStatusBar style={start && windowWidth <= COLUMN ? 'light' : 'dark'} />
      {start ? <View style={s.photo}><CityPhoto {...picture} shade="hero" width={1000} height={900} style={StyleSheet.absoluteFill} /></View> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(tabs)/discovery')}
        style={({ pressed }) => [s.back, !start && s.backTyping, pressed && s.pressed]}>
        <ChevronLeft size={26} color={brand.ink} strokeWidth={2.3} />
      </Pressable>
      {start ? (
        <View style={tall ? [s.headline, { paddingTop: Math.max(36, height * 0.1) }] : s.headlineShort}>
          <TiltHeading lead="Search the" accent="world" inline={!tall} size={size} color={brand.paper} />
        </View>
      ) : null}
      <View style={start ? s.fieldStart : s.fieldTyping}>{children}</View>
    </View>
  );
}

const SHOWN = 5;

interface RecentSearchesProps {
  items: SearchHistoryEntry[];
  labelOf: (item: SearchHistoryEntry) => string;
  onPick: (item: SearchHistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

/** What was searched before, in large type. */
export function RecentSearches({ items, labelOf, onPick, onRemove, onClear }: RecentSearchesProps) {
  const [all, setAll] = useState(false);
  return (
    <View style={s.section}>
      <View style={s.sectionHead}>
        <Text style={s.heading} accessibilityRole="header">Recent</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Clear all recent searches" onPress={onClear} style={({ pressed }) => [s.wordButton, pressed && s.pressed]}>
          <Text style={s.wordButtonText}>Clear all</Text>
        </Pressable>
      </View>
      {(all ? items : items.slice(0, SHOWN)).map(item => {
        /** " · Travelers", where it was not a search of everything. */
        const kind = labelOf(item).slice(item.query.length);
        return (
          <View key={item.id} style={s.recent}>
            <Pressable style={({ pressed }) => [s.repeat, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel={`Search again for ${item.query}${kind}`} onPress={() => onPick(item)}>
              <Text style={s.recentWords} numberOfLines={2} ellipsizeMode="middle">{item.query}<Text style={s.recentKind}>{kind}</Text></Text>
            </Pressable>
            <Pressable style={({ pressed }) => [s.remove, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel={`Remove ${labelOf(item)} from recent searches`} onPress={() => onRemove(item.id)}>
              <X size={20} color={brand.secondary} strokeWidth={2.2} />
            </Pressable>
          </View>
        );
      })}
      {!all && items.length > SHOWN ? (
        <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={({ pressed }) => [s.more, pressed && s.pressed]}>
          <Text style={s.moreText}>{`Show all ${items.length}`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const SCENE_OF: Record<string, SceneName> = {
  'travelers nearby': 'friends', 'beach events': 'beach', 'hiking spots': 'trail', 'food & restaurants': 'dinner', 'weekend activities': 'crowd',
};

/** Searches to begin from, each as the photograph of what it finds. */
export function StartingPoints({ terms, onPick }: { terms: readonly string[]; onPick: (term: string) => void }) {
  const most = useWordGrowth()(terms.join(' '), 21, 116, 0.5); // one size for the small tiles
  return (
    <View style={s.section}>
      <Text style={[s.heading, s.headingAlone]} accessibilityRole="header">Try searching for</Text>
      <View style={s.tiles}>
        {terms.map((term, at) => {
          const wide = at === 0 || (at === terms.length - 1 && terms.length % 2 === 0);
          return (
            <Pressable key={term} accessibilityRole="button" accessibilityLabel={term} onPress={() => onPick(term)}
              style={({ pressed }) => [wide ? s.wide : s.half, pressed && s.pressed]}>
              <CityPhoto scene={SCENE_OF[term] ?? 'road'} shade="foot" width={wide ? 760 : 420} height={wide ? 380 : 340} style={[s.tile, { minHeight: wide ? 170 : 148 }]}>
                <Text maxFontSizeMultiplier={wide ? undefined : most} style={[s.tileWords, wide && s.tileWordsWide]}>{term.charAt(0).toUpperCase() + term.slice(1)}</Text>
              </CityPhoto>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** One large answer and the rows after it, while they are on their way. */
export function SearchSkeleton() {
  return (
    <View style={s.skeleton} testID="search-loading">
      <View style={s.skeletonLarge}><ShimmerBox width="100%" height={300} borderRadius={corner.card} /></View>
      <PeopleSkeleton rows={4} label="Searching" />
    </View>
  );
}

const s = StyleSheet.create({
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },

  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 16 },
  topStart: { paddingBottom: 18, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8, overflow: 'hidden', backgroundColor: brand.ink },
  topTyping: { flexWrap: 'nowrap', gap: 10, paddingBottom: 10, backgroundColor: brand.paper },
  photo: { ...StyleSheet.absoluteFillObject },
  back: { width: avatar.s48, height: avatar.s48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  backTyping: { backgroundColor: brand.soft },
  headline: { flexBasis: '100%', paddingHorizontal: 8, paddingBottom: 14 },
  headlineShort: { flex: 1, paddingLeft: 14, paddingTop: 6 },
  fieldStart: { flexBasis: '100%', paddingTop: 12 },
  fieldTyping: { flex: 1, minWidth: 0 },

  section: { paddingHorizontal: 20, paddingTop: 20 },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  heading: { ...voice.section, color: brand.ink },
  headingAlone: { paddingBottom: 14 },
  wordButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  wordButtonText: { ...voice.button, fontSize: 15, color: brand.secondary },
  recent: { flexDirection: 'row', alignItems: 'center' },
  repeat: { flex: 1, minHeight: 50, justifyContent: 'center', paddingVertical: 7 },
  recentWords: { fontSize: 25, lineHeight: 30, fontWeight: '800', letterSpacing: -1, color: brand.ink },
  recentKind: { fontSize: 17, fontWeight: '500', letterSpacing: -0.3, color: brand.secondary },
  remove: { width: 46, height: 46, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
  more: { alignSelf: 'flex-start', minHeight: 46, justifyContent: 'center', marginTop: 8, paddingHorizontal: 19, borderRadius: 23, backgroundColor: brand.soft },
  moreText: { ...voice.button, fontSize: 15, color: brand.ink },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  wide: { flexBasis: '100%' },
  half: { flexBasis: '40%', flexGrow: 1 },
  tile: { flex: 1, borderRadius: corner.tile, justifyContent: 'flex-end', padding: 16 },
  tileWords: { ...voice.card, color: brand.paper },
  tileWordsWide: { ...displayText(34), color: brand.paper },

  skeleton: { flex: 1, overflow: 'hidden' },
  skeletonLarge: { paddingHorizontal: 20, paddingTop: 7 },
});
