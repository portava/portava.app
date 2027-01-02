/**
 * PassportStampCollection — the stamps on the owner's passport, struck one over the edge of the next in two rows,
 * with category filter pills and a way to all of them.
 * Accepts legacy PassportStamp[] from usePassport().stamps.
 */
import React, { useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Image, useWindowDimensions,
} from 'react-native';
import { useStampStyle } from '../../hooks/useStampStyle.ts';
import { cityDesign } from '../../lib/cityStamps/catalog.ts';
import { CityStampArtwork } from '../stamps/CityStampArtwork.tsx';
import { ArrowRight, Plus, Stamp as StampIcon } from 'lucide-react-native';
import type { PassportStamp, StampVerification } from '../../types/models.ts';
import { fmtMonthYear } from '../../theme/passportTokens.ts';
import { brand, corner, TILT_DEG, voice } from '../../theme/brand.ts';
import { icon } from '../../theme/tokens.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';
import { StampPlate } from './StampPlate.tsx';
import { trackStampViewed } from '../../features/passport/passportTelemetry.ts';
// §12 provenance treatment — the label, colour and glyph live in ONE place so
// this strip and the stamp DETAIL view cannot drift apart (census-passport P68).
import {
  VERIFICATION_META,
  stampVerification,
} from '../../features/passport/stampVerificationPresentation.ts'; import { spokenValue } from '../../lib/spokenValue.ts';

type StampFilter = 'all' | 'cities' | 'special';

interface Props {
  stamps: PassportStamp[];
  isOwner?: boolean;
  onViewAll?: () => void;
  onStampPress?: (stamp: PassportStamp) => void;
  /** The first read is still on its way: an empty list says nothing yet. */
  loading?: boolean;
  /** The read failed: an empty list is "we could not find out", not "you have none". */
  unreadable?: boolean;
  onRetry?: () => void;
}

const FILTERS: { key: StampFilter; label: string }[] = [
  { key: 'all',     label: 'All' },
  { key: 'cities',  label: 'Cities' },
  { key: 'special', label: 'Special' },
];

function filterStamps(stamps: PassportStamp[], filter: StampFilter): PassportStamp[] {
  const unlocked = stamps.filter((s) => !s.locked);
  if (filter === 'cities')  return unlocked.filter((s) => s.kind === 'city');
  if (filter === 'special') return unlocked.filter((s) => s.kind !== 'city');
  return unlocked;
}

/**
 * A small corner badge announcing the stamp's provenance treatment (§12). Colour
 * is paired with a distinct glyph and an accessibility label so it is never the
 * only signal (§27), and only 'verified' wears the green shield: a self-reported
 * or decorative stamp can never impersonate a verified one.
 */
function VerificationMark({ verification }: { verification: StampVerification }) {
  const meta = VERIFICATION_META[verification];
  const Icon = meta.Icon;
  return (
    <View
      style={[st.badge, { backgroundColor: meta.color }]}
      accessibilityLabel={`${meta.label} stamp`}
    >
      <Icon size={13} color={brand.paper} strokeWidth={2.5} />
    </View>
  );
}

export function useStampArt(base: PassportStamp, isOwner?: boolean) {
  const { stamp } = useStampStyle(base, isOwner);
  // Load state belongs to ONE artwork source. Each source change starts a new
  // attempt (`attempt`), so a failure of old artwork (including one delivered
  // late) can never hide newer artwork, and a changed source is tried afresh
  // while an unchanged failed one is not retried on every render.
  const full = stamp.universalArtworkUrl || undefined;
  const thumb = stamp.chipArtwork && stamp.chipArtwork.full === full
    ? stamp.chipArtwork.thumb : undefined;
  const [art, setArt] = useState({ full, thumb, attempt: 0, failures: 0 });
  if (art.full !== full || art.thumb !== thumb) {
    setArt({ full, thumb, attempt: art.attempt + 1, failures: 0 });
  }
  const uri = thumb && art.failures === 0 ? thumb : full;
  const attempt = art.attempt;
  const onError = () =>
    setArt((cur) => (cur.attempt === attempt
      ? { ...cur, attempt: attempt + 1, failures: cur.failures + 1 } : cur));
  /** A picture of its own, which may have no name on it. The prints of the app all do. */
  const picture = !cityDesign(stamp)?.scene && !stamp.personalStyle && !!uri && art.failures < (thumb ? 2 : 1);
  return { stamp, uri, attempt, onError, picture, verification: stampVerification(stamp) };
}

/** One stamp as it lies in a passport, with its provenance mark. The travel story draws the same one, so a stamp never has two faces. */
export function StruckStamp({ art, size }: { art: ReturnType<typeof useStampArt>; size: number }) {
  const { stamp, uri, attempt, onError, picture, verification } = art;
  const city = picture ? null : cityDesign(stamp);
  const inner = size - 12;
  return (
    <View style={[st.struck, { width: size, height: size }]}>
      {/* Use the same destination print as the grid after either image fails. */}
      {picture ? (
        <View style={[st.art, { width: inner, height: inner }]}>
          <Image
            key={attempt}
            source={{ uri }}
            style={st.artImage}
            resizeMode="contain"
            onError={onError}
            accessibilityIgnoresInvertColors
          />
        </View>
      ) : city ? (
        <CityStampArtwork personal={stamp.personalStyle ?? undefined} design={city} size={size} />
      ) : (
        <StampPlate label={stamp.label} sublabel={stamp.sublabel} size={inner} place={stamp.kind === 'city'} />
      )}
      {/* §12 provenance treatment — verified never looks the same as reported/decorative. */}
      <VerificationMark verification={verification} />
    </View>
  );
}

const st = StyleSheet.create({
  // The one angle of the brand. A stamp is struck by hand, never straight.
  struck: { alignItems: 'center', justifyContent: 'center', transform: [{ rotate: TILT_DEG }] },
  art: { borderRadius: 14, overflow: 'hidden' },
  artImage: { width: '100%', height: '100%' },
  badge: {
    position: 'absolute',
    // The next stamp lies over the right edge of this one.
    top: 1,
    left: 1,
    width: icon.s24,
    height: icon.s24,
    borderRadius: icon.s24 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: brand.paper,
  },
});

function StampChit({ stamp: base, isOwner, onPress }: { stamp: PassportStamp; isOwner?: boolean; onPress?: () => void }) {
  const { fontScale } = useWindowDimensions();
  const art = useStampArt(base, isOwner);
  const { stamp, picture: showArt, verification } = art;
  const handlePress = () => {
    // §32 stamp_viewed — ids/enums only, never the stamp label text.
    trackStampViewed({ stampId: stamp.id, kind: stamp.kind, verification });
    onPress?.();
  };
  return (
    <Pressable accessibilityRole="button"
      style={({ pressed }) => [ch.stamp, pressed && s.pressed]}
      onPress={handlePress}
      accessibilityLabel={`${stamp.label} stamp, ${VERIFICATION_META[verification].label}`} accessibilityValue={spokenValue([!showArt && stamp.sublabel, stamp.earnedAt && fmtMonthYear(stamp.earnedAt)].filter(Boolean).join(', '))}
    >
      <StruckStamp art={art} size={STAMP} />
      {/* The stamp has its name on it. A picture may not, and small print does not grow with the text size of the phone. */}
      {showArt || fontScale > 1.3 ? <Text style={ch.label} numberOfLines={2}>{stamp.label}</Text> : null}
      {stamp.earnedAt ? (
        <Text style={ch.date} numberOfLines={1}>{fmtMonthYear(stamp.earnedAt)}</Text>
      ) : null}
    </Pressable>
  );
}

/** The first page before the first stamp: three places kept free, and the way to fill them. */
function EmptyPage({ filtered, onViewAll }: { filtered: boolean; onViewAll?: () => void }) {
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [em.page, pressed && s.pressed]} onPress={onViewAll}>
      <PassportSecurityPattern color="#4A4A52" size={320} />
      <View style={em.places} aria-hidden>
        <View style={em.place} />
        <View style={[em.place, em.placeNext]} />
        <View style={em.first}>
          <TicketShape width={96} height={76} />
          <View style={em.firstIcon}><StampIcon size={34} strokeWidth={2.1} color={brand.ink} /></View>
        </View>
      </View>
      <Text style={em.title}>{filtered ? 'None of these yet' : 'Collect stamps'}</Text>
      <Text style={em.sub}>{filtered ? 'Go somewhere new and it lands here' : 'Visit places to earn your first stamp'}</Text>
    </Pressable>
  );
}

export function PassportStampCollection({ stamps, isOwner, onViewAll, onStampPress, loading = false, unreadable = false, onRetry }: Props) {
  const [filter, setFilter] = useState<StampFilter>('all');
  const shown = filterStamps(stamps, filter).slice(0, 8);
  const totalUnlocked = stamps.filter((s) => !s.locked).length;

  // Two rows, filled in the order they were earned: the first row holds the first half.
  const half = shown.length > 3 ? Math.ceil(shown.length / 2) : shown.length;
  const rows = [shown.slice(0, half), shown.slice(half)].filter(row => row.length > 0);

  return (
    <View style={s.section}>
      {/* Category filter pills. A new passport has nothing to sort. */}
      {totalUnlocked > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.filters}
        >
          {FILTERS.map((f) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: Boolean(filter === f.key) }} aria-pressed={Boolean(filter === f.key)}
              key={f.key}
              style={({ pressed }) => [s.pill, filter === f.key && s.pillActive, pressed && s.pressed]}
              onPress={() => setFilter(f.key)}
            >
              <Text style={[s.pillText, filter === f.key && s.pillTextActive]}>
                {f.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {totalUnlocked === 0 && loading ? (
        <View style={s.waiting} accessible accessibilityLabel="Loading stamps" accessibilityState={{ busy: true }}>
          <View style={s.waitingStamp} /><View style={s.waitingStamp} /><View style={s.waitingStamp} />
        </View>
      ) : totalUnlocked === 0 && unreadable ? (
        <View style={s.unreadable} testID="passport-stamps-unreadable">
          <Text style={s.unreadableText}>Your stamps didn’t load.</Text>
          {onRetry ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Load stamps again" onPress={onRetry} style={({ pressed }) => [s.viewAll, s.retry, pressed && s.pressed]}>
              <Text style={s.viewAllText}>Try again</Text>
            </Pressable>
          ) : null}
        </View>
      ) : shown.length === 0 ? (
        <EmptyPage filtered={totalUnlocked > 0} onViewAll={onViewAll} />
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.rows}
        >
          {rows.map((row, at) => (
            <View key={at} style={[s.row, at % 2 === 1 && s.rowNext]}>
              {row.map((stamp) => (
                <StampChit
                  isOwner={isOwner}
                  key={stamp.id}
                  stamp={stamp}
                  onPress={() => onStampPress?.(stamp)}
                />
              ))}
              {/* Remaining teaser */}
              {at === rows.length - 1 && totalUnlocked > 8 ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`${totalUnlocked - 8} more stamps`} style={({ pressed }) => [more.card, pressed && s.pressed]} onPress={onViewAll}>
                  <View style={more.count}>
                    <Plus size={20} strokeWidth={3} color={brand.ink} />
                    <Text style={more.number} maxFontSizeMultiplier={1.3}>{totalUnlocked - 8}</Text>
                  </View>
                  <Text style={more.label} maxFontSizeMultiplier={1.3}>more</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </ScrollView>
      )}

      {onViewAll && totalUnlocked > 0 ? (
        <Pressable accessibilityRole="button" onPress={onViewAll} style={({ pressed }) => [s.viewAll, pressed && s.pressed]}>
          <Text style={s.viewAllText}>{totalUnlocked === 1 ? 'See your stamp' : `See all ${totalUnlocked}`}</Text>
          <ArrowRight size={18} strokeWidth={2.4} color={brand.paper} />
        </Pressable>
      ) : null}
    </View>
  );
}

const STAMP = 132;
/** How much of a stamp lies under the next one. */
const LAP = 14;

const ch = StyleSheet.create({
  stamp: { width: STAMP, marginRight: -LAP },
  label: { ...voice.button, fontSize: 15, lineHeight: 18, color: brand.ink, marginTop: 4, marginLeft: 8, marginRight: LAP + 6 },
  date: { ...voice.print, fontSize: 13, color: brand.secondary, marginLeft: 8, marginTop: 4 },
});

const em = StyleSheet.create({
  page: { marginHorizontal: 16, borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink, padding: 22, paddingTop: 30 },
  places: { flexDirection: 'row', alignItems: 'center', height: 104, marginBottom: 22 },
  place: { width: 92, height: 92, borderRadius: 16, borderWidth: 2, borderStyle: 'dashed', borderColor: '#5A5A62', transform: [{ rotate: TILT_DEG }] },
  placeNext: { marginLeft: -10 },
  first: { width: 96, height: 76, marginLeft: -14, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: TILT_DEG }] },
  firstIcon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  title: { ...voice.section, color: brand.paper },
  sub: { fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.onInk, marginTop: 4 },
});

const more = StyleSheet.create({
  card: { width: STAMP - 12, height: STAMP - 12, marginLeft: LAP + 8, borderRadius: corner.tile, backgroundColor: brand.tint, justifyContent: 'center', paddingHorizontal: 18 },
  count: { flexDirection: 'row', alignItems: 'center', gap: 1 },
  number: { ...voice.code, color: brand.ink, fontVariant: ['tabular-nums'] },
  label: { ...voice.button, color: brand.ink },
});

const s = StyleSheet.create({
  section: { gap: 16 },
  filters: { paddingHorizontal: 20, gap: 8 },
  pill: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.soft },
  pillActive: { backgroundColor: brand.ink },
  pillText: { ...voice.button, fontSize: 15, color: brand.ink },
  pillTextActive: { color: brand.paper },
  rows: { flexDirection: 'column', paddingLeft: 12, paddingRight: 20 + LAP, paddingTop: 8, gap: 14 },
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  // The second row starts between two stamps of the first, as a hand would place it.
  rowNext: { marginLeft: 40 },
  viewAll: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, alignSelf: 'flex-start',
    minHeight: 52, marginHorizontal: 20, marginTop: 4, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 26, backgroundColor: brand.ink,
  },
  waiting: { flexDirection: 'row', paddingLeft: 20, paddingVertical: 10, overflow: 'hidden' },
  waitingStamp: { width: STAMP - 12, height: STAMP - 12, marginRight: -2, borderRadius: 14, backgroundColor: brand.soft, borderWidth: 3, borderColor: brand.paper, transform: [{ rotate: TILT_DEG }] },
  unreadable: { marginHorizontal: 16, padding: 22, gap: 14, borderRadius: corner.tile, backgroundColor: brand.soft },
  unreadableText: { ...voice.card, color: brand.ink },
  retry: { marginHorizontal: 0 },
  viewAllText: { ...voice.button, color: brand.paper },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
});
