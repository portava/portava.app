import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { ImageOff } from 'lucide-react-native';
import { FullscreenPhoto } from '../../components/ui/FullscreenPhoto.tsx';
import { CachedImage } from '../../components/CachedImage.tsx';
import { PostReferenceCard } from '../../components/PostReferenceCard.tsx';
import { SharedVideoPlayer } from '../../components/ui/SharedVideoPlayer.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../../services/postDestinations.ts';
import type { MemoryItem } from '../../services/memories.ts';
import { MemoryVideoSegments } from './MemoryVideoSegments.tsx';
import { brand } from '../../theme/brand.ts';

const isVideoItem = (item: MemoryItem) => item.mediaType === 'video' || !!item.mediaType?.startsWith('video/');
/** A photo: it can fill a page or stand beside another. A video and a kept post bring controls and words of their own. */
export const isPhotoItem = (item: MemoryItem) => !!item.mediaUrl && item.mediaType !== POST_REFERENCE_MEDIA_TYPE && !isVideoItem(item);

/** One explicit renderer per stored media kind. A shared video remains a video. */
export function MemoryItemMedia({ item, ownerId, memoryId, isOwner, style, mark }: { item: MemoryItem; ownerId: string; memoryId: string; isOwner: boolean; style?: StyleProp<ViewStyle>; /** See FullscreenPhoto. */ mark?: boolean }) {
  if (item.mediaType === POST_REFERENCE_MEDIA_TYPE) return <PostReferenceCard mediaType={item.mediaType} uri={item.mediaUrl} />;
  if (!item.mediaUrl) return <View style={[style, s.gone]}><ImageOff size={30} color={brand.secondary} strokeWidth={2} /><Text style={s.goneText}>Media unavailable</Text></View>;
  if (isVideoItem(item)) {
    return isOwner ? <MemoryVideoSegments ownerId={ownerId} memoryId={memoryId} itemId={item.id} uri={item.mediaUrl} style={style} />
      : <SharedVideoPlayer uri={item.mediaUrl} autoplay={false} style={style} />;
  }
  return <FullscreenPhoto uri={item.mediaUrl} style={style} mark={mark}><CachedImage source={{ uri: item.mediaUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /></FullscreenPhoto>;
}

const s = StyleSheet.create({
  gone: { alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: brand.soft },
  goneText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
});
