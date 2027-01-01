/**
 * app/postcard/[id] — the canonical Postcard viewer (Wall spec §10/§24).
 *
 * A Postcard is a first-class travel-story object, NOT a normal Post with a
 * badge (§10). Opening one from the Wall (or the Passport) lands HERE, in a
 * distinct story presentation — paper frame, prominent place + experience date,
 * collectible typography — rather than the standard post detail. The Wall
 * projection is never the object (§24): this route is keyed by the canonical
 * `posts` row id (a postcard IS a posts row) and reads the postcard's data
 * through the shared post-detail fetch (GET /api/posts/:id → structured
 * post_media with stamp overlays), so it does not invent a second data system.
 *
 * Fail-soft (§34/§40): a not-found / blocked / offline postcard renders a calm
 * message with a way back, never a crash or a blank.
 */

import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import React, { useCallback, useRef, useState } from 'react';
import { Pressable, View, Text, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams, useFocusEffect } from 'expo-router'; import { useSession } from '../../src/context/SessionContext.tsx'; import { clearPostAuthRedirect, getPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts';
import { MailX, MapPin } from 'lucide-react-native';
import { AppHeader } from '../../src/components/ui/AppHeader'; import { TryAgain } from '../../src/components/ui/TryAgain.tsx'; import { choice, sheet } from '../../src/components/ui/formKit.tsx';
import { CachedImage } from '../../src/components/CachedImage';
import { AvatarImage } from '../../src/components/ui/DisplayMediaImage.tsx';
import { MediaStampOverlay } from '../../src/components/StampOverlayBadge';
import { FullscreenPhoto } from '../../src/components/ui/FullscreenPhoto.tsx';
import { SharedVideoPlayer } from '../../src/components/ui/SharedVideoPlayer';
import { getPostById, type PostRow } from '../../src/services/posts';
import type { PostcardMediaItem } from '../../src/types/models.ts';
import { aspect, avatar, layout } from '../../src/theme/tokens'; import { brand, displayText, displayWidth, TILT_DEG, voice } from '../../src/theme/brand.ts'; import { cityCode } from '../../src/lib/visuals/cityPhotos.ts'; import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx'; import { IconTicket } from '../../src/components/WayTile.tsx'; import { primaryIdentityText } from '../../src/lib/displayIdentity.ts';

/** "August 30, 2026", under the place. */
function formatStoryDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

function placeLabelOf(post: PostRow): string | null {
  return post.locationName ?? post.locationCity ?? post.locationCountry ?? null;
}

/** One framed media item in the story (image with stamp overlay, or video). */
function PostcardMedia({ item, filterId, filterIntensity }: {
  item: PostcardMediaItem;
  filterId?: string;
  filterIntensity?: number;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <View style={s.mediaFrame}>
      {item.media_type === 'video' ? (
        <SharedVideoPlayer
          uri={item.url}
          poster={item.thumbnail_url ?? undefined}
          autoplay={false}
          muted
          style={s.mediaFill}
        />
      ) : (
        <FullscreenPhoto uri={item.url} style={s.mediaFill} filterId={filterId} filterIntensity={filterIntensity}>
          <CachedImage
            // feed_url ?? url — never construct the derivative path (it 404s for
            // pre-0208 uploads / failed derives); CachedImage signs the
            // private-bucket reference through the shared hydration path.
            source={{ uri: item.feed_url ?? item.url }}
            style={s.mediaFill}
            aspect={aspect.card}
            resizeMode="cover"
            filterId={filterId}
            filterIntensity={filterIntensity}
            onError={() => setFailed(true)}
            fallbackLabel=""
          />
          {!failed ? <MediaStampOverlay raw={item.stamp_overlay} /> : null}
        </FullscreenPhoto>
      )}
    </View>
  );
}

/** The mark a post office leaves: the letters of the city in a ring, at the angle of the logo. The place stands beside it in words. */
function Postmark({ city }: { city: string | null | undefined }) {
  const letters = city ? cityCode(city) : '';
  return (
    <View style={s.postmark} aria-hidden pointerEvents="none">
      <View style={s.postmarkRing}>
        {letters ? <Text style={s.postmarkCode} allowFontScaling={false}>{letters}</Text> : <MapPin size={24} strokeWidth={2.3} color={brand.ink} />}
      </View>
    </View>
  );
}

export default function PostcardViewer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [post, setPost] = useState<PostRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reads = useRef(0); // only the newest answer counts, and none after leaving
  const session = useSession(), signedOut = session.configured && !session.loading && !session.isAuthed, here = `/postcard/${encodeURIComponent(id ?? '')}`;

  const load = useCallback(() => {
    const read = ++reads.current;
    if (!id) {
      setLoading(false);
      setError('Postcard not found.');
      return;
    }
    setLoading(true);
    setError(null);
    getPostById(id)
      .then((result) => {
        if (read !== reads.current) return;
        if (result.ok && result.data) {
          setPost(result.data);
          if (getPostAuthRedirect() === here) clearPostAuthRedirect(); // signed in and back on the postcard
        } else {
          setError(
            result.errorKind === 'not_found'
              ? 'Postcard not found.'
              : 'Could not load this postcard.',
          );
        }
      })
      .catch(() => {
        if (read === reads.current) setError('Could not load this postcard.');
      })
      .finally(() => {
        if (read === reads.current) setLoading(false);
      });
    return () => {
      reads.current += 1;
    };
  }, [id, here]);
  useFocusEffect(load);

  const asksSignIn = signedOut && error !== 'Postcard not found.'; // not found is said to everybody alike
  const readyMedia = (post?.media ?? []).filter((m) => m.processing_status !== 'failed');
  const place = post ? placeLabelOf(post) : null;
  const experienceDate = formatStoryDate(post?.publishedAt ?? post?.createdAt);
  const authorName = primaryIdentityText(post?.author, 'A traveler');
  const { width: windowWidth, fontScale } = useWindowDimensions();
  // The place beside the postmark, as large as its longest word allows.
  const room = Math.min(windowWidth, layout.maxWidth) - 2 * 16 - 2 * EDGE - 2 * 10 - 96 - 14;
  const placeSize = place ? Math.max(24, Math.min(38, Math.floor(room / Math.max(...place.split(/\s+/).map(displayWidth)) / Math.max(1, fontScale)))) : 0;

  return (
    <View style={s.root} testID="postcard-viewer">
      <AppHeader variant="detail" title="Postcard" onBack={() => returnToPreviousScreen('/')} />
      {loading ? (
        <View style={s.scroll} testID="postcard-loading" accessible accessibilityLabel="Loading postcard" accessibilityState={{ busy: true }}>
          <View style={s.card}>
            <ShimmerBox height={330} borderRadius={4} />
            <View style={s.back}><ShimmerBox height={34} width="60%" borderRadius={10} /><ShimmerBox height={20} width="85%" borderRadius={8} /></View>
          </View>
        </View>
      ) : error || !post ? (
        <View style={s.problem}>
          <IconTicket icon={MailX} fill={brand.ink} tint={brand.accent} />
          <Text style={s.errorText} testID="postcard-error">
            {asksSignIn ? 'Sign in to see this postcard' : error ?? 'Could not load this postcard.'}
          </Text>
          {asksSignIn ? <Pressable onPress={() => { setPostAuthRedirect(here); router.replace('/(auth)/sign-in'); }} accessibilityRole="button" accessibilityLabel="Sign in" style={({ pressed }) => [sheet.main, s.again, pressed && choice.pressed]}><Text style={sheet.mainText}>Sign in</Text></Pressable> : error === 'Postcard not found.' ? null : <View style={s.again}><TryAgain onPress={() => { load(); }} /></View>}
        </View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled"
          contentContainerStyle={s.scroll}
          showsVerticalScrollIndicator={false}
          testID="postcard-story"
        >
          {/* The card breaks the normal post language: a picture with a white edge, and below it what is written on the back. */}
          <View style={s.card}>
            <View style={s.pictures}>
            {readyMedia.length > 0 ? (
              readyMedia.map((m) => (
                <PostcardMedia
                  key={m.id}
                  item={m}
                  filterId={post.filterId}
                  filterIntensity={post.filterIntensity}
                />
              ))
            ) : (
              <View style={[s.mediaFrame, s.mediaPlaceholder]}>
                <IconTicket icon={MapPin} width={96} />
                <Text style={s.placeholderText} numberOfLines={2}>
                  {place ?? 'Travel'}
                </Text>
              </View>
            )}
            </View>

            <View style={s.back}>
              <View style={s.sent}>
                <View style={s.where}>
                  {place ? <Text style={[s.place, displayText(placeSize)]} testID="postcard-place">{place}</Text> : null}
                  {experienceDate ? <Text style={s.date} testID="postcard-date">{experienceDate}</Text> : null}
                </View>
                <Postmark city={post.locationCity} />
              </View>

              {post.content ? (
                <Text style={[s.caption, post.content.length > 180 && s.captionLong]} testID="postcard-caption">
                  {post.content}
                </Text>
              ) : null}

              <View style={s.byline}>
                <AvatarImage uri={post.author?.avatarUrl ?? null} user={post.author ?? undefined} size={avatar.s40} />
                <Text style={s.bylineText} numberOfLines={1}>
                  Postcard · {authorName}
                </Text>
              </View>
            </View>
          </View>
        </ScrollView>
      )}
    </View>
  );
}

/** The white edge of the card. */
const EDGE = 12;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  problem: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', alignItems: 'flex-start', paddingHorizontal: 20, paddingTop: 20, gap: 20 },
  errorText: { ...voice.section, color: brand.ink },
  scroll: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 18, paddingBottom: 48 },
  // White on a white page: a postcard is seen by its shadow, as on a table (see PostcardsTab).
  card: {
    backgroundColor: brand.paper, borderRadius: 10, padding: EDGE,
    shadowColor: brand.ink, shadowOpacity: 0.2, shadowRadius: 22, shadowOffset: { width: 0, height: 10 }, elevation: 8,
  },
  pictures: { gap: EDGE },
  mediaFrame: { width: '100%', aspectRatio: aspect.card, borderRadius: 4, overflow: 'hidden', backgroundColor: brand.ink },
  mediaFill: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  mediaPlaceholder: { alignItems: 'center', justifyContent: 'center', gap: 20, padding: 20 },
  placeholderText: { ...displayText(32), color: brand.paper, textAlign: 'center' },
  back: { paddingHorizontal: 10, paddingTop: 22, paddingBottom: 14, gap: 18 },
  sent: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  where: { flex: 1, gap: 6 },
  place: { color: brand.ink },
  date: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, fontVariant: ['tabular-nums'] },
  again: { alignSelf: 'flex-start' },
  postmark: { width: avatar.s96, height: avatar.s96, borderRadius: avatar.s96 / 2, borderWidth: 2.5, borderColor: brand.ink, padding: 5, transform: [{ rotate: TILT_DEG }] },
  postmarkRing: { flex: 1, borderRadius: 42, borderWidth: 1.5, borderStyle: 'dashed', borderColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  postmarkCode: { fontSize: 27, lineHeight: 32, fontWeight: '900', letterSpacing: -0.9, color: brand.ink },
  // Story typography: larger than a post caption (§10 distinct type).
  caption: { fontSize: 23, lineHeight: 30, fontWeight: '700', letterSpacing: -0.6, color: brand.ink },
  captionLong: { fontSize: 18, lineHeight: 27, fontWeight: '500', letterSpacing: -0.3 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 4 },
  bylineText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, flex: 1 },
});
