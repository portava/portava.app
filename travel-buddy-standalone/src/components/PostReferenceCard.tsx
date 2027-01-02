import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ImageGroup, ImagePressable } from './ui/ImagePressable.tsx';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image as ImageIcon, Play } from 'lucide-react-native';
import { useSession } from '../context/SessionContext.tsx';
import { useMediaSurfaceActivity } from '../hooks/useMediaSurfaceActivity.ts';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { legacySharedPostId, POST_UUID, POST_REFERENCE_MEDIA_TYPE } from '../constants/postReference.ts'; import { errorCopy } from '../lib/errorCopy.ts';
import { capturePostDestinationOwner, postReferenceId, readPostReference, readPostSharePreview,
  type PostReferenceView, type ReferenceMedia } from '../services/postDestinations.ts';
import { FeedAutoplayVideo } from './media/FeedAutoplayVideo.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx';
import { PostTakeover } from './PostTakeover.tsx';
import { brand, corner } from '../theme/brand.ts';
import { ShimmerBox } from './ui/ShimmerBox.tsx';
import { SheetButton } from './ui/SheetParts.tsx';
import { TicketTear } from './ui/Ticket.tsx';

type ShareTarget = { referenceId: string; legacyPostId?: never } | { referenceId?: never; legacyPostId: string };
export function postShareTarget(referenceId?: string | null, content?: string | null): ShareTarget | null {
  if (referenceId && POST_UUID.test(referenceId)) return { referenceId };
  const legacyPostId = legacySharedPostId(content);
  return legacyPostId ? { legacyPostId } : null;
}

type LiveState = { data?: PostReferenceView; error?: string };
type PreviewProps = { target: ShareTarget | null; active?: boolean; cover?: boolean;
  /** A small postcard and nothing to press: what is about to be shared. Says nothing where the post cannot be read. */
  postcard?: boolean;
  autoplay?: boolean; onOpen?: (id: string) => void };

export function PostSharePreview(props: PreviewProps) {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return <CheckedPreview key={JSON.stringify([scope, userId, props.target, props.active])} {...props} userId={userId} />;
}

function CheckedPreview({ target, userId, active = true, cover = false, postcard = false, autoplay = false, onOpen }: PreviewProps & { userId: string | null | undefined }) {
  const [state, setState] = useState<LiveState>({});
  const [attempt, retry] = useState(0);
  const [selectedMedia, setSelectedMedia] = useState<string | null>(null);
  const [mediaIndex, setMediaIndex] = useState(0);
  const videoPosition = useRef(0);
  const notePosition = useCallback((position: number) => { videoPosition.current = position; }, []);
  const [opened, setOpened] = useState(false);
  const activity = useMediaSurfaceActivity(() => { setState({}); setOpened(false); });
  const request = useRef<AbortController | null>(null);
  const id = target?.referenceId ?? target?.legacyPostId ?? null;
  const isReference = !!target?.referenceId;
  const read = useCallback(async () => {
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    const owner = capturePostDestinationOwner();
    if (!id || !owner || owner.ownerId !== userId || !owner.isCurrent()) {
      setState({ data: { available: false } });
      owner?.invalidate();
      return null;
    }
    try {
      const result = await (isReference ? readPostReference : readPostSharePreview)(id, owner, abort.signal);
      if (abort.signal.aborted || !owner.isCurrent() || !activity.isCurrent()) return null;
      setState(result.ok ? { data: result.data } : { error: errorCopy(result.message, 'This post could not be loaded.') });
      return result.ok && result.data.available ? result.data : null;
    } finally {
      owner.invalidate();
    }
  }, [id, isReference, userId, activity.isCurrent]);
  useEffect(() => {
    if (active && activity.active) { setState({}); void read(); }
    return () => request.current?.abort();
  }, [active, activity.active, read, attempt]);

  if (!active || !activity.active) return null;
  const source = state.data?.available ? state.data : null;
  const media = source?.media ?? [];
  async function open(uri?: string) {
    // Recheck the destination as well as the source before exposing a full post.
    const checked = await read();
    if (!checked) return;
    if (onOpen) { onOpen(checked.postId); return; }
    setSelectedMedia(uri && checked.media?.some(item => item.uri === uri) ? uri : null);
    setOpened(true);
  }

  const selected = media[mediaIndex] ?? media[0];
  if (cover) {
    const first = media[0];
    return <View style={s.cover} accessibilityLabel={source ? `Shared post by ${source.author}` : 'Shared post'}>
      {first ? <MediaPoster item={first} /> : source
        ? <Text style={s.coverText} numberOfLines={3}>{source.text || source.author}</Text>
        : <ImageIcon color={brand.secondary} size={18} />}
    </View>;
  }
  if (postcard) {
    if (state.error || (state.data && !source)) return null;
    const first = media[0];
    return <ImageGroup style={s.postcard} accessibilityLabel={source ? `Post by ${source.author}${source.text ? `: ${source.text}` : ''}` : 'Loading the post'} accessibilityState={{ busy: !source }}>
      {first || !source ? <>
        <View style={s.stamp}>{first ? <MediaPoster item={first} /> : <ShimmerBox width={92} height={107} borderRadius={14} />}</View>
        <TicketTear vertical ground={brand.paper} line="rgba(20,20,22,0.32)" size={18} />
      </> : null}
      <View style={[s.message, !first && !!source && s.messageAlone]}>
        {source ? <>
          <Text style={s.from} numberOfLines={1}>{source.author}</Text>
          {source.text ? <Text style={s.written} numberOfLines={3}>{source.text}</Text> : null}
        </> : <>
          <ShimmerBox width="62%" height={17} borderRadius={8} />
          <ShimmerBox width="92%" height={13} borderRadius={6} />
        </>}
      </View>
    </ImageGroup>;
  }
  return <View style={s.card} testID="post-reference-card">
    <Text style={s.eyebrow}>Shared post</Text>
    {state.error ? <>
      <Text style={s.body} accessibilityRole="alert">{state.error}</Text>
      <SheetButton small tone="ink" label="Retry" accessibilityState={{}} onPress={() => retry(value => value + 1)} />
    </> : !state.data ? <View accessible accessibilityLabel="Checking shared post" accessibilityState={{ busy: true }} style={s.checking}>
      <ShimmerBox width="48%" height={20} borderRadius={8} /><ShimmerBox width="100%" height={120} borderRadius={18} />
    </View>
      : source ? <>
        <Text style={s.label}>{source.author}</Text>
        {source.text ? <Text style={s.body} numberOfLines={8}>{source.text}</Text> : null}
        {selected && <ImagePressable style={s.poster} accessibilityRole="button"
          accessibilityLabel={`${selected.type === 'video' ? 'Play shared video' : 'View shared photo'}${media.length > 1 ? ` ${mediaIndex + 1} of ${media.length}` : ''}`}
          onPress={event => { event?.stopPropagation?.(); void open(selected.uri); }}>
          <MediaPoster item={selected} />
          {selected.type === 'video' && autoplay && !opened && <FeedAutoplayVideo key={selected.uri} uri={selected.uri}
            initialPositionMillis={videoPosition.current} onPositionChange={notePosition} />}
        </ImagePressable>}
        {media.length > 1 && <View style={s.gallery}>
          <Pressable accessibilityRole="button" accessibilityLabel="Previous attachment" disabled={mediaIndex === 0}
            onPress={() => { videoPosition.current = 0; setMediaIndex(i => Math.max(0, i - 1)); }}><Text style={s.link}>Previous</Text></Pressable>
          <Text style={s.body}>{mediaIndex + 1} / {media.length}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Next attachment" disabled={mediaIndex >= media.length - 1}
            onPress={() => { videoPosition.current = 0; setMediaIndex(i => Math.min(media.length - 1, i + 1)); }}><Text style={s.link}>Next</Text></Pressable>
        </View>}
        <Pressable accessibilityRole="button" accessibilityLabel="Open original post" style={({ pressed }) => [s.openPost, pressed && s.pressed]} onPress={event => { event?.stopPropagation?.(); void open(); }}>
          <Text style={s.openText}>Open original post</Text>
        </Pressable>
        {opened && <PostTakeover postId={source.postId} initialMediaUri={selectedMedia ?? undefined} authorizedMedia={source.media} initialPositionMillis={videoPosition.current} onPositionChange={notePosition} onClose={() => setOpened(false)} />}
      </> : <Text style={s.body}>This post is no longer available to you.</Text>}
  </View>;
}

function MediaPoster({ item }: { item: ReferenceMedia }) {
  const image = item.thumbnailUri || (item.type === 'image' ? item.uri : null);
  return <View style={s.posterFill}>
    {image ? <DisplayMediaImage uri={image} width={400} height={260} style={s.image} resizeMode="cover" /> : null}
    {item.type === 'video' && <View style={s.play}><Play size={22} color={brand.paper} fill={brand.paper} /></View>}
  </View>;
}

export function PostReferenceCover({ uri }: { uri?: string | null }) {
  const id = postReferenceId(POST_REFERENCE_MEDIA_TYPE, uri);
  return <PostSharePreview cover target={id ? { referenceId: id } : null} />;
}

export function PostReferenceCard({ mediaType, uri, active = true, autoplay = false, onOpen }: { mediaType: string; uri: string; active?: boolean; autoplay?: boolean; onOpen?: (postId: string) => void }) {
  const id = postReferenceId(mediaType, uri);
  return <PostSharePreview target={id ? { referenceId: id } : null} active={active} autoplay={autoplay} onOpen={onOpen} />;
}

const s = StyleSheet.create({
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  card: { backgroundColor: brand.soft, padding: 18, gap: 10, borderRadius: corner.tile },
  cover: { flex: 1, width: '100%', overflow: 'hidden', backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  coverText: { fontSize: 13, lineHeight: 17, fontWeight: '600', color: brand.ink, padding: 8 },
  eyebrow: { fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.1, color: brand.secondary },
  label: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  checking: { gap: 12 },
  link: { paddingVertical: 11, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  openPost: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: brand.paper, paddingHorizontal: 18, marginTop: 2 },
  openText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  gallery: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  poster: { width: '100%', aspectRatio: 1.6, overflow: 'hidden', borderRadius: 18 },
  posterFill: { ...StyleSheet.absoluteFillObject, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  image: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  play: { position: 'absolute', borderRadius: 24, padding: 10, backgroundColor: 'rgba(0,0,0,0.68)' },

  postcard: { flexDirection: 'row', overflow: 'hidden', borderRadius: corner.ticket, backgroundColor: brand.tint },
  stamp: { width: 92, aspectRatio: 0.86, margin: 10, marginRight: 0, borderRadius: 14, overflow: 'hidden' },
  message: { flex: 1, justifyContent: 'center', gap: 4, paddingVertical: 14, paddingRight: 18 },
  messageAlone: { paddingLeft: 18 },
  from: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink },
  written: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.ink },
});
