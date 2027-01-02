import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import type { ImageContentFit } from 'expo-image';
import type { ImageStyle, StyleProp, ViewStyle } from 'react-native';
import { isPrivateMediaRefOf } from '../services/playbackUri.ts';
import { useSizedMedia } from '../hooks/useSizedMedia.ts';
import { hydratedMediaSource } from '../services/mediaRequestSource.ts';
import type { MediaRequestSource } from '../services/mediaRequestSource.ts';
import { MediaFallback } from './ui/DisplayMediaImage.tsx';
import { resolveFilterStyle } from '../lib/media/filters.ts';
import { aspect as aspectTokens } from '../theme/tokens.ts';

type ResizeMode = 'cover' | 'contain' | 'stretch' | 'center' | 'repeat';

const CONTENT_FIT_MAP: Record<ResizeMode, ImageContentFit> = {
  cover:   'cover',
  contain: 'contain',
  stretch: 'fill',
  center:  'none',       // RN 'center' keeps original size centred; expo-image 'none' is equivalent
  repeat:  'cover',      // expo-image has no tiling mode; fall back to cover
};

interface CachedImageProps {
  /** Remote URI source — do NOT use for static local require() assets. */
  source: { uri: string | undefined } | { uri: string };
  style?: StyleProp<ImageStyle>;
  /** Maps to expo-image contentFit. Defaults to 'cover'. */
  resizeMode?: ResizeMode;
  onLoad?: () => void;
  onError?: () => void;
  testID?: string;
  /** Optional blur-hash string shown while the image loads. */
  placeholder?: string;
  /**
   * Media filter id (see lib/media/filters.ts). Unknown, malformed and absent
   * values all render the image unfiltered — never blank.
   */
  filterId?: string | null;
  /** Filter strength 0–100. Defaults to full strength when absent. */
  filterIntensity?: number | null;
  /**
   * Caption for the fallback. Pass '' on surfaces too small to fit one —
   * map pins, badges, tiles under roughly 64pt — where the icon alone is the
   * affordance and "Image unavailable" would just be clipped. See MediaFallback.
   */
  fallbackLabel?: string; /** Optional ground for the fallback box (census-media §31.13), e.g. one on which its paper caption clears 4.5:1; MediaFallback's `bg`. Absent: renders exactly as before. */ fallbackBg?: string;
  /**
   * Forwarded to the image. Set it whenever the image carries meaning the
   * surrounding text does not already state — callers that swapped in from a
   * bare <Image> must not silently drop the label they had.
   */
  accessibilityLabel?: string;
  /**
   * Optional sizing contract. Accepts a named ratio from `theme/tokens.ts`
   * `aspect` (wide/card/square/portrait/story) or a raw width/height number.
   * Applied as `aspectRatio` on top of `style`, so callers keep controlling
   * width via `style` and stop hand-writing `aspectRatio: 4 / 5` inline.
   * Purely additive — omitting it leaves every existing caller unchanged.
   */
  aspect?: keyof typeof aspectTokens | number;
  /**
   * Pixel width to request. A private picture is signed once, at this width; a
   * public Supabase picture gets it through `withStorageParams`. Pass the stored
   * reference as `source`: do not sign a size beside this component.
   */
  thumbnailWidth?: number;
}

/**
 * Drop-in replacement for RN <Image> in list/feed contexts.
 *
 * Renders expo-image with disk + memory caching and a 200 ms fade-in
 * transition. Use this for all remote URI images in feed lists (Pulse
 * cards, event covers, postcard grids, avatars). For static local assets
 * (require(...)) continue using RN Image directly.
 *
 * Props are a subset of RN ImageProps so it is a drop-in replacement:
 *   source, style, resizeMode, onLoad, onError, testID, placeholder.
 *
 * ## Hydration is not optional
 *
 * post-media and profile-media are PRIVATE buckets. A stored value is either a
 * bare `<bucket>/<path>` reference or a legacy public URL into one of them, and
 * neither loads in an <Image>. useSizedMedia turns both into a signed URL.
 * A component that skips this renders dead whitespace, which is what this one
 * used to do.
 *
 * On a null resolve or a load error it renders MediaFallback rather than
 * nothing, so a broken image is visibly broken instead of invisible.
 */
export function CachedImage({
  source,
  style,
  resizeMode = 'cover',
  onLoad,
  onError,
  testID,
  placeholder,
  filterId,
  filterIntensity,
  fallbackLabel, fallbackBg,
  accessibilityLabel,
  aspect,
  thumbnailWidth,
}: CachedImageProps) {
  const contentFit: ImageContentFit = CONTENT_FIT_MAP[resizeMode] ?? 'cover';
  const address = thumbnailWidth && source?.uri && !isPrivateMediaRefOf(source.uri)
    ? withStorageParams(source.uri, `width=${thumbnailWidth}&quality=80`)
    : source?.uri;

  // undefined when `aspect` is omitted, so sizedStyle === style and every
  // pre-existing caller renders byte-for-byte the same as before this prop
  // existed.
  const aspectRatio = aspect === undefined ? undefined : (typeof aspect === 'number' ? aspect : aspectTokens[aspect]);
  const sizedStyle = aspectRatio === undefined ? style : [style, { aspectRatio }];

  // undefined for every no-filter case (absent / 'original' / unknown id /
  // malformed intensity). Not a hook — safe to compute before the early return.
  const filterStyle = resolveFilterStyle(
    filterId,
    filterIntensity,
    Platform.OS === 'web' ? 'web' : 'native',
  );

  // `uri` is the address, or the poster of a video file: an image never gets the video.
  const { uri, resolved: hydrated, sources, waiting, recover, keep, requestKey: identity } = useSizedMedia(address, thumbnailWidth);
  const [failed, setFailed] = useState(false);

  // Latest onError, held in a ref so the hydration effect below can call it
  // without listing it as a dependency. Parents pass inline arrows, so adding
  // it to the dep array would re-run the effect on every render, and omitting
  // it while calling it directly would invoke a stale closure.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Initialised with the plain URI so the common case paints without waiting
  // on the async resolve; useSizedMedia swaps in the signed URL.
  // A private reference never paints before this viewer's signed source.
  const [resolvedSource, setResolvedSource] = useState<MediaRequestSource | null>(
    uri && !isPrivateMediaRefOf(uri) ? hydratedMediaSource(uri) : null,
  );

  // When `uri` changes to a different value (a recycled row, or a caller that
  // hands us a raw storage path first and a signed URL later) or the size does
  // (see useSizedMedia's recover), resync BOTH `failed` and
  // `resolvedSource` together in the same render. Resetting only `failed`
  // here left `resolvedSource` pinned to the stale prior URI for one extra
  // render; if that stale URI failed to load (e.g. an unsigned private-bucket
  // path), it re-latched `failed = true` and the flag was never cleared again
  // once `uri` stabilized — even after this component's own hydration below
  // resolved the correct signed URL, permanently blanking the tile.
  // The key also moves on an account switch or block, so a previous viewer's
  // source is retired in the same render. On a credential refresh it stays for
  // a picture that is drawn or whose address needs no credential.
  const prevUri = useRef(identity);
  if (prevUri.current !== identity) {
    prevUri.current = identity;
    setFailed(false);
    setResolvedSource(uri && !isPrivateMediaRefOf(uri) ? hydratedMediaSource(uri) : null);
  }

  // ## Null policy (deliberate, and deliberately different from DisplayMediaImage)
  //
  // A null RESOLVE and an absent `uri` are different events and are treated
  // differently on purpose:
  //
  //   • null resolve — the sign endpoint was asked about a real URL and
  //     rejected it. Something the caller believed existed does not. That is
  //     final and unrecoverable, so the parent IS notified (below). A signer
  //     that gave no answer rejected nothing (`waiting`): the parent hears
  //     nothing, because many unmount this component for good, and the
  //     fallback stays until the next move of the scope asks again.
  //   • absent uri — the caller simply has no image to show. Nothing failed,
  //     so nobody is notified; the fallback renders and that is the whole
  //     story. (An address that names a video without a poster is the first
  //     kind: there was one, and no picture will come of it.)
  //
  // DisplayMediaImage's null-uri case is the SECOND kind, which is why it
  // deliberately does not call its consumer's onError — see its `phase`
  // initialiser and the test
  // `__tests__/DisplayMediaImage.errorfallback.component.test.tsx`
  // ("does NOT call onError when uri is null"). The two components agree on
  // the rule; they differ because they are handling different events.
  useEffect(() => {
    if (!uri) { setResolvedSource(null); if (address) onErrorRef.current?.(); return; }
    const next = hydrated[uri];
    if (typeof next === 'string') {
      // Hydration resolved to a valid URL — apply it AND clear any prior error
      // flag so ExpoImage retries with the signed URL. Without the setFailed(false)
      // here, a fast 404/onError on the initial bare-path source (before the
      // signed URL arrives) latches failed=true permanently; the signed URL update
      // to resolvedSource is silently discarded and the tile stays blank.
      setResolvedSource(hydratedMediaSource(next, sources));
      setFailed(false);
    } else if (next === null && !recover()) {
      // Server explicitly rejected the URL, and no original is left to ask for
      // (see recover) — this IS final, so the parent is told here rather than from the transient onError path above.
      setResolvedSource(null);
      setFailed(true);
      if (!waiting) onErrorRef.current?.();
    }
    // undefined = still resolving; keep the plain URI.
  }, [address, uri, hydrated, sources, waiting, recover]);

  const privateSource = !!uri && isPrivateMediaRefOf(uri);
  if (!uri || failed || !resolvedSource || (privateSource && !hydrated[uri])) {
    const wide = StyleSheet.flatten(sizedStyle as StyleProp<ViewStyle>)?.width; // a caption does not fit a small picture
    return (
      <View style={sizedStyle as any} testID={testID}>
        <MediaFallback style={{ flex: 1 }} label={fallbackLabel ?? (typeof wide === 'number' && wide < 64 ? '' : undefined)} {...(fallbackBg !== undefined ? { bg: fallbackBg } : {})} />
      </View>
    );
  }

  const image = (
    <ExpoImage
      source={resolvedSource}
      style={filterStyle ? StyleSheet.absoluteFill : (sizedStyle as any)}
      contentFit={contentFit}
      // Private bytes and authenticated relay sources never reach the disk cache.
      cachePolicy={privateSource || resolvedSource.headers ? 'none' : 'disk'}
      transition={200}
      onLoad={() => { keep(); onLoad?.(); }}
      onError={() => {
        if (recover()) return; // the original, under a new signature, is still to come
        setFailed(true);
        // Only notify the PARENT once recovery is impossible.
        //
        // The first paint is deliberately on the bare, unsigned path so the
        // common case renders without waiting on the async sign call — and for
        // a private bucket that paint ALWAYS fails with HTTP 400. This
        // component recovers from that itself (the hydration effect above
        // clears `failed` when the signed URL lands), but it used to forward
        // the transient failure upward first, and ~17 parents latch on it:
        // MediaCard, PostcardTile, PostCard, TripCard, EventCard, PlaceCard,
        // BuddyCard, DiscoveryWall, PulseFeedCard and more each keep their own
        // never-reset `imgFailed` and then UNMOUNT this component, so the
        // recovery it was about to perform never ran. One transient error
        // permanently blanked the tile on every one of those surfaces.
        //
        // `hydrated[uri] === undefined` means "still resolving" — a signed URL
        // may yet arrive, so this failure is not final and the parent is not
        // told. Once hydration has settled (a string that also failed, or the
        // null branch below), the parent is notified exactly as before.
        if (!uri || hydrated[uri] !== undefined) onError?.();
      }}
      testID={testID}
      placeholder={placeholder ? { blurhash: placeholder } : undefined}
      accessible={!!accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
    />
  );

  // No filter → return the image exactly as this component always has. The
  // wrapper is introduced ONLY when a filter is active, so the default feed
  // render path is unchanged and an unknown filter id cannot alter layout.
  if (!filterStyle) return image;

  // `filter` is typed on ViewStyle but not ImageStyle (ImageStyle does not
  // extend ViewStyle), so it has to ride on a wrapper. The wrapper takes the
  // caller's style — including any borderRadius — and clips, while the image
  // fills it absolutely.
  return (
    <View style={[sizedStyle as StyleProp<ViewStyle>, { overflow: 'hidden' }, filterStyle as StyleProp<ViewStyle>]}>
      {image}
    </View>
  );
}

/**
 * Append Supabase image-transform query params to a storage URL if not
 * already present. Only modifies PUBLIC Supabase storage URLs so CDN,
 * Unsplash, other third-party URLs, and SIGNED URLs are left unchanged.
 *
 * ## Why signed URLs are excluded
 *
 * Supabase image transforms require the render endpoint:
 *   - Public:  /storage/v1/render/image/public/<bucket>/<path>?width=400
 *   - Private: /storage/v1/render/image/sign/<bucket>/<path>?token=...&width=400
 *
 * Signed URLs returned by POST /api/media/sign use /storage/v1/object/sign/,
 * NOT /render/image/sign/. Appending ?width=400 to an /object/sign/ URL causes
 * Supabase to return an error (the object endpoint rejects unknown transform
 * params), which makes expo-image fire onError and permanently blank the tile
 * even though the image is healthy. The params must be included at sign time
 * via createSignedUrl(path, ttl, { transform: { width } }) — not appended after.
 *
 * @example
 *   withStorageParams(avatarUrl, 'width=100&quality=80')
 *   // → "https://<project>.supabase.co/storage/v1/...?width=100&quality=80"
 */
export function withStorageParams(
  uri: string | undefined | null,
  params: string,
): string | undefined {
  if (!uri) return undefined;
  // Leave non-Supabase URLs and already-transformed URLs untouched.
  if (!uri.includes('supabase') || uri.includes('width=')) return uri;
  // Leave signed URLs untouched — transform params only work on the render
  // endpoint (/render/image/sign/), not the object endpoint (/object/sign/).
  // Signed URLs that arrive here were generated without transform options;
  // appending params to them causes Supabase to return an error.
  if (uri.includes('/sign/')) return uri;
  return uri.includes('?') ? `${uri}&${params}` : `${uri}?${params}`;
}
