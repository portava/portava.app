/**
 * What the pages of the album are made of. Memories are the pages of the passport that a traveler fills in, so they
 * keep its cover (features/passport/book.tsx) and add what a list of memories needs.
 *
 *   AlbumList     a long list under the ink cover, with a place for what stands above it and for its other states
 *   AlbumEmpty    nothing here, or not readable: one panel, a sentence and what can be done
 *   AlbumRow      a memory in a list: its day or its photo, its name large, the place and the rest quiet
 *   AlbumCard     a memory as a photo with its name on it
 *   AlbumPicture  the picture of a memory: a photo, the still of a video, a kept post, or ink when there is none
 *   AlbumPart     a part of a memory's own page under its heading
 */
import React from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { BookImage, ChevronRight, type LucideIcon } from 'lucide-react-native';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { CachedImage } from '../../components/CachedImage.tsx';
import { PostReferenceCover } from '../../components/PostReferenceCard.tsx';
import { CityPhoto } from '../../components/ui/CityPhoto.tsx';
import { FrontStatusBar } from '../../components/ui/FrontStatusBar.tsx';
import { ImagePressable } from '../../components/ui/ImagePressable.tsx';
import { MemoryCover } from '../../components/ui/MemoryCover.tsx';
import { TiltHeading } from '../../components/ui/TiltHeading.tsx';
import { PassportCover } from '../../components/passport/PassportCover.tsx';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { BOTTOM_BREATHING_ROOM } from '../../hooks/useBottomInset.ts';
import { POST_REFERENCE_MEDIA_TYPE } from '../../services/postDestinations.ts';
import { BOOK_COLUMN, BOOK_PAD, BookBar, bookBarHeight, useInsets, useRaisedBar } from '../passport/book.tsx';

/** A sentence in two parts for a cover: its last word hangs. A very short one ("Hoi An") takes the word before it along. */
export function lastWordHangs(sentence: string): { lead: string; accent: string } {
  const words = sentence.trim().split(/\s+/);
  const take = words.length > 2 && words[words.length - 1]!.length < 4 ? 2 : 1;
  return { lead: words.slice(0, -take).join(' '), accent: words.slice(-take).join(' ') };
}

/** The size of a memory's own name in `width` points. Its last word stays in one piece, a long beginning takes several lines. */
export function nameSize(name: { lead: string; accent: string }, width: number): number {
  const last = fitDisplay([name.accent], width, 62, 24);
  return name.lead ? Math.min(last, Math.max(36, fitDisplay([name.lead], width, 62, 30))) : last;
}

interface AlbumListProps<Row> {
  /** The name of the page, in its bar. */
  name: string;
  nameTestID?: string;
  lead: string;
  accent: string;
  note?: string | null;
  onBack: () => void;
  backLabel?: string;
  backTestID?: string;
  testID?: string;
  listTestID?: string;
  /** A page about a city begins with its photograph in place of the ink. */
  city?: string | null;
  /** Stands above the rows in every state of the page. */
  above?: React.ReactNode;
  /** In place of the rows while there are none to show: the page is read, could not be, or is empty. */
  instead?: React.ReactNode;
  /** One quiet sentence over the rows. */
  intro?: string | null;
  rows: readonly Row[];
  keyOf: (row: Row) => string;
  renderRow: (row: Row, index: number) => React.ReactElement;
  /** Under the rows. */
  below?: React.ReactNode;
  loadingMore?: boolean;
  onEndReached?: () => void;
  onScroll?: ScrollViewProps['onScroll'];
  /** What closes the page instead of plain room, such as NavBarFiller. */
  end?: React.ReactNode;
}

export function AlbumList<Row>({
  name, nameTestID, lead, accent, note, city, onBack, backLabel, backTestID, testID, listTestID, above, instead, intro, rows, keyOf, renderRow, below, loadingMore, onEndReached,
  onScroll: moved, end,
}: AlbumListProps<Row>) {
  const insets = useInsets();
  const { raised, onScroll } = useRaisedBar(moved, city ? 150 : 12);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const width = Math.min(windowWidth, BOOK_COLUMN);
  return (
    <View style={s.page} testID={testID}>
      <FlatList
        testID={listTestID}
        data={instead ? [] : (rows as Row[])}
        keyExtractor={keyOf}
        renderItem={({ item, index }) => <View style={s.column}>{renderRow(item, index)}</View>}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.4}
        ListHeaderComponent={
          <View style={s.column}>
            {city ? (
              <CityPhoto city={city} shade="hero" width={1000} height={1000} style={[s.city, { paddingTop: bookBarHeight(insets.top) + 96 }]}>
                <FrontStatusBar style="light" />
                <TiltHeading lead={lead} accent={accent} size={Math.round(nameSize({ lead, accent }, width - 52) / Math.max(1, Math.min(fontScale, 1.35)))} color={brand.paper} style={s.cityName} />
                {note ? <Text style={s.note}>{note}</Text> : null}
              </CityPhoto>
            ) : (
              <PassportCover lead={lead} accent={accent} style={s.cover} header={<View style={{ height: bookBarHeight(insets.top) }} />}>
                {note ? <Text style={s.note}>{note}</Text> : null}
              </PassportCover>
            )}
            {above}
            {instead ?? (intro && rows.length ? <Text style={s.intro}>{intro}</Text> : <View style={s.gap} />)}
          </View>
        }
        ListFooterComponent={
          <View style={s.column}>
            {loadingMore ? <ActivityIndicator size="small" color={brand.strong} style={s.more} /> : null}
            {below}
            {end ?? <View style={{ height: BOTTOM_BREATHING_ROOM + insets.bottom }} />}
          </View>
        }
      />
      <BookBar name={name} nameTestID={nameTestID} onBack={onBack} backLabel={backLabel} backTestID={backTestID} raised={raised} />
    </View>
  );
}

/** Said once, in large print. `failed`: it is read out as soon as it stands there. */
export function AlbumEmpty({ icon, title, body, scene = 'trail', failed, action, testID }: {
  icon: LucideIcon; title: string; body?: string; /** The photo behind it, one for each page. A failure has none. */ scene?: SceneName; failed?: boolean; testID?: string;
  action?: { label: string; onPress: () => void; icon?: LucideIcon; testID?: string };
}) {
  return (
    <View style={s.empty} testID={testID} accessibilityRole={failed ? 'alert' : undefined}>
      <PassportEmpty icon={icon} title={title} body={body} scene={failed ? undefined : scene} action={action} />
    </View>
  );
}

/** A page of the album that has nothing to show: it is being read, could not be, or is not open to who looks at it. */
export function AlbumClosed({ name, onBack, children }: { name?: string; /** Not given when the page has its own way out. */ onBack?: () => void; children: React.ReactNode }) {
  const insets = useInsets();
  return (
    <View style={s.closed}>
      <FrontStatusBar style="light" />
      <View style={[s.closedTop, { height: bookBarHeight(insets.top) }]} />
      <View style={s.closedPage}>{children}</View>
      {onBack ? <BookBar name={name ?? ''} onBack={onBack} raised /> : null}
    </View>
  );
}

/** The picture of a memory in a list. Nothing is drawn in its place that the traveler did not put there. */
export function AlbumPicture({ uri, mediaType, style, small, pixels }: {
  uri: string | null | undefined; mediaType?: string | null; style: StyleProp<ViewStyle>; small?: boolean;
  /** How wide a picture to ask for, so that a list does not load every photo at the size of the camera. */
  pixels?: number;
}) {
  if (mediaType === POST_REFERENCE_MEDIA_TYPE) return <View style={[s.picture, style]}><PostReferenceCover uri={uri} /></View>;
  if (!uri) return <View style={[s.picture, s.none, style]}><BookImage size={small ? 24 : 38} color={brand.accent} strokeWidth={1.9} /></View>;
  return (
    <MemoryCover uri={uri} mediaType={mediaType} style={[s.picture, style]} small={small}>
      <View style={[s.picture, style]}><CachedImage source={{ uri }} thumbnailWidth={pixels} style={StyleSheet.absoluteFill} fallbackLabel="" /></View>
    </MemoryCover>
  );
}

/** A memory in a list. `date`: the day stands in front of it in the print of a calendar. `cover`: its photo does. */
export function AlbumRow({ title, sub, meta, date, cover, onPress, testID }: {
  title: string; sub?: string | null; meta?: string | null; date?: Date | null;
  cover?: { mediaUrl: string; mediaType: string } | null; onPress: () => void; testID?: string;
}) {
  return (
    <Pressable style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={onPress} accessibilityRole="button" testID={testID}>
      {date ? (
        // The line below says the whole date, so this is for the eye alone.
        <View style={s.day} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={s.dayNumber} maxFontSizeMultiplier={1.3}>{date.getDate()}</Text>
          <Text style={s.dayMonth} maxFontSizeMultiplier={1.3}>{date.toLocaleDateString(undefined, { month: 'short' })}</Text>
        </View>
      ) : <AlbumPicture uri={cover?.mediaUrl} mediaType={cover?.mediaType} style={s.rowPicture} small pixels={300} />}
      <View style={s.rowWords}>
        <Text style={s.rowTitle} numberOfLines={2}>{title}</Text>
        {sub ? <Text style={s.rowSub} numberOfLines={1}>{sub}</Text> : null}
        {meta ? <Text style={s.rowMeta}>{meta}</Text> : null}
      </View>
      <ChevronRight size={22} color={brand.secondary} strokeWidth={2.2} />
    </Pressable>
  );
}

/** A memory as a photo with its name on it. Without a photo it is ink, and the name still stands there. */
export function AlbumCard({ title, lines, cover, height, small, onPress, testID, style, children }: {
  title: string; lines?: readonly (string | null | undefined)[]; cover?: { mediaUrl: string | null; mediaType?: string | null } | null;
  height: number; small?: boolean; onPress: () => void; testID?: string; style?: StyleProp<ViewStyle>; children?: React.ReactNode;
}) {
  return (
    <ImagePressable accessibilityRole="button" style={({ pressed }) => [s.card, { height }, pressed && s.pressed, style]} onPress={onPress} testID={testID}>
      <AlbumPicture uri={cover?.mediaUrl} mediaType={cover?.mediaType} style={[StyleSheet.absoluteFill, !cover?.mediaUrl && (small ? s.cardMarkSmall : s.cardMark)]} pixels={small ? 500 : 1000} />
      <LinearGradient colors={['rgba(20,20,22,0)', 'rgba(20,20,22,0.62)', 'rgba(20,20,22,0.9)']} locations={[0, 0.5, 1]} style={s.cardShade} pointerEvents="none" />
      <View style={[s.cardWords, small && s.cardWordsSmall]} pointerEvents="none">
        <Text style={[s.cardTitle, small && s.cardTitleSmall]} numberOfLines={2}>{title}</Text>
        {lines?.map(line => line ? <Text key={line} style={[s.cardLine, small && s.cardLineSmall]} numberOfLines={1}>{line}</Text> : null)}
        {children}
      </View>
    </ImagePressable>
  );
}

export function AlbumPart({ title, children, testID, style }: { title?: string; children: React.ReactNode; testID?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.part, style]} testID={testID}>
      {title ? <Text accessibilityRole="header" style={s.partTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  closed: { flex: 1, backgroundColor: brand.paper },
  closedTop: { backgroundColor: brand.ink },
  closedPage: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center' },
  page: { flex: 1, backgroundColor: brand.paper },
  column: { width: '100%', maxWidth: BOOK_COLUMN, alignSelf: 'center' },
  cover: { paddingBottom: 26 },
  note: { fontSize: 17, lineHeight: 24, fontWeight: '500', letterSpacing: -0.3, color: '#E4E4E8', paddingHorizontal: 24, marginTop: 10, maxWidth: 520 },
  city: { minHeight: 330, justifyContent: 'flex-end', paddingBottom: 26, borderBottomLeftRadius: corner.card + 8, borderBottomRightRadius: corner.card + 8 },
  cityName: { paddingHorizontal: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: BOOK_PAD, paddingVertical: 13, minHeight: 92 },
  rowPicture: { width: 92, height: 92, borderRadius: 22 },
  rowWords: { flex: 1, gap: 2 },
  rowTitle: { ...voice.card, color: brand.ink },
  rowSub: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  rowMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  day: { width: 62, alignItems: 'flex-start' },
  dayNumber: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  dayMonth: { fontSize: 16, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.strong, marginTop: -2 },
  pressed: { opacity: 0.9, transform: [{ scale: 0.975 }] },
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  cardShade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '72%' },
  cardWords: { position: 'absolute', left: 20, right: 20, bottom: 18, gap: 2 },
  cardWordsSmall: { left: 14, right: 14, bottom: 13 },
  cardTitle: { ...voice.section, color: brand.paper },
  cardTitleSmall: { ...voice.card, fontSize: 18, lineHeight: 21 },
  cardLine: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.paper },
  cardLineSmall: { fontSize: 14, lineHeight: 18 },
  intro: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary, paddingHorizontal: BOOK_PAD, paddingTop: 22, paddingBottom: 8 },
  gap: { height: 16 },
  more: { marginVertical: 24 },
  empty: { paddingTop: 22 },
  picture: { overflow: 'hidden', backgroundColor: brand.soft },
  cardMark: { alignItems: 'flex-end', justifyContent: 'flex-start', padding: 20 },
  cardMarkSmall: { alignItems: 'flex-end', justifyContent: 'flex-start', padding: 16 },
  none: { alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  part: { marginTop: 34, gap: 12 },
  partTitle: { ...voice.section, color: brand.ink },
});
