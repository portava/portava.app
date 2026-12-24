/**
 * MessageMediaBubble — shared component for image and video message bubbles.
 *
 * Renders inline in both TelegraphInboxScreen (DM thread) and GroupChatScreen.
 * - image: full-width Image, tap opens full-screen ImageViewer (system viewer)
 * - video: VideoThumbnail (poster + ▶ + duration badge); tap opens the video
 *   full screen in the root-level CompactPlaybackHost (Telegraph §6.3, census
 *   T62). The bubble owns no player: a list that scrolls the bubble away
 *   unmounts it, and minimized playback must not stop with it.
 * - uploading: circular progress ring with cancel option
 * - failed: red ✕ with Retry button
 */
import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Keyboard,
} from 'react-native';
import { showAlert } from '../lib/showAlert.ts';
import { X, AlertCircle, RefreshCw } from 'lucide-react-native';
import { FullscreenPhoto } from './ui/FullscreenPhoto.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx';
import { VideoThumbnail } from './ui/VideoThumbnail.tsx';
import { openMessageVideo } from '../features/telegraph/media/compactPlaybackStore.ts';
import { color, radius, space, type as t } from '../theme/tokens.ts'; import { messageTreeMediaOrNull } from '../features/telegraph/media/messageTreeMedia.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts'; import { formatPercent, formatTime as timeText, tr } from '../i18n/index.ts';

/** Max display width for inline media inside a bubble (pt). */
const BUBBLE_MEDIA_WIDTH = 260;

export interface MessageMediaBubbleProps {
  /** 'image' or 'video'. */
  mediaType: 'image' | 'video';
  mediaUrl: string | null;
  thumbnailUrl?: string | null;
  durationSeconds?: number | null;
  /** Whether this bubble belongs to the current user. */
  mine: boolean;
  /** Sender name shown for received bubbles. */
  senderName?: string | null;
  /** ISO timestamp. */
  createdAt: string;
  /** Upload state — absent for server messages. */
  uploadState?: 'uploading' | 'failed' | null;
  /** 0–1 upload progress fraction. */
  uploadProgress?: number;
  onCancel?: () => void;
  onRetry?: () => void;
}
function formatTime(iso: string): string {
  return timeText(iso, { hour: '2-digit', minute: '2-digit' });
}
export function MessageMediaBubble({
  mediaType,
  mediaUrl: rawMediaUrl,
  thumbnailUrl: rawThumbnailUrl,
  durationSeconds,
  mine,
  senderName,
  createdAt,
  uploadState,
  uploadProgress = 0,
  onCancel,
  onRetry,
}: MessageMediaBubbleProps) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles);
  const mediaUrl = messageTreeMediaOrNull(rawMediaUrl); const thumbnailUrl = messageTreeMediaOrNull(rawThumbnailUrl); // census T446: storage or nothing
  // ── Uploading state ───────────────────────────────────────────────────────
  if (uploadState === 'uploading') {
    return (
      <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleOther, s.uploadingBubble]}>
        {senderName && !mine && (
          <Text style={s.senderName}>{senderName}</Text>
        )}
        <View style={s.uploadingContent}>
          <View style={s.progressRingWrap}>
            <ActivityIndicator size="large" color={mine ? palette.sentText : palette.operational} />
            <Text style={[s.progressPct, mine && s.progressPctMine]}>
              {formatPercent(Math.round(uploadProgress * 100))}
            </Text>
          </View>
          <Text style={[s.uploadingLabel, mine && s.uploadingLabelMine]}>
            {mediaType === 'video' ? tr('telegraph.uploadingVideo') : tr('telegraph.uploadingImage')}
          </Text>
          {onCancel && (
            <Pressable style={s.cancelBtn} onPress={onCancel} hitSlop={8}>
              <X size={14} color={mine ? palette.sentText : palette.mute} />
              <Text style={[s.cancelText, mine && s.cancelTextMine]}>{tr('common.cancel')}</Text>
            </Pressable>
          )}
        </View>
        <Text style={[s.time, mine && s.timeMine]}>{formatTime(createdAt)}</Text>
      </View>
    );
  }

  // ── Failed state ──────────────────────────────────────────────────────────
  if (uploadState === 'failed') {
    return (
      <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleOther, s.failedBubble]}>
        {senderName && !mine && (
          <Text style={s.senderName}>{senderName}</Text>
        )}
        <View style={s.failedContent}>
          <AlertCircle size={20} color="#EF4444" />
          <Text style={s.failedLabel}>{tr('telegraph.uploadFailed')}</Text>
        </View>
        {onRetry && (
          <Pressable style={s.retryBtn} onPress={onRetry} hitSlop={8}>
            <RefreshCw size={13} color={color.onInk} />
            <Text style={s.retryText}>{tr('common.retry')}</Text>
          </Pressable>
        )}
        <Text style={[s.time, mine && s.timeMine]}>{formatTime(createdAt)}</Text>
      </View>
    );
  }

  // ── Sent / received media bubble ──────────────────────────────────────────
  function handleVideoPress() {
    if (!mediaUrl) return;
    Keyboard.dismiss();
    // Refused when no open conversation holds this video as a live message:
    // nothing plays (compactPlaybackStore — fail closed).
    if (!openMessageVideo({ mediaRef: mediaUrl, posterRef: thumbnailUrl ?? null })) {
      showAlert(tr('telegraph.videoUnavailable'), tr('telegraph.thisVideoNoLongerAvailableConversation'));
    }
  }

  return (
    <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleOther, s.mediaBubble]}>
      {senderName && !mine && (
        <Text style={s.senderName}>{senderName}</Text>
      )}

      {mediaType === 'image' ? (
        <FullscreenPhoto uri={mediaUrl ?? ''} style={[s.imageWrap, { width: BUBBLE_MEDIA_WIDTH, height: 180 }]}><View pointerEvents="none">
          <DisplayMediaImage
            uri={mediaUrl}
            width={BUBBLE_MEDIA_WIDTH}
            height={180}
            resizeMode="cover"
            alt={tr('telegraph.imageMessage')}
          />
        </View></FullscreenPhoto>
      ) : (
        <VideoThumbnail
          posterUri={thumbnailUrl ?? null}
          duration={durationSeconds ?? null}
          style={s.videoThumb}
          onPress={handleVideoPress}
        />
      )}

      <Text style={[s.time, mine && s.timeMine]}>{formatTime(createdAt)}</Text>
    </View>
  );
}

// census T123: the scheme's colours. The failed state keeps its fixed error red.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  bubble: {
    borderRadius: 14,
    overflow: 'hidden',
    maxWidth: BUBBLE_MEDIA_WIDTH,
  },
  bubbleOther: {
    backgroundColor: p.recvBubble,
    borderWidth: 1,
    borderColor: p.recvBorder,
    borderBottomStartRadius: 4,
    alignSelf: 'flex-start',
  },
  bubbleMine: {
    backgroundColor: p.sentBubble,
    borderBottomEndRadius: 4,
    alignSelf: 'flex-end',
  },
  mediaBubble: {
    padding: 0,
    overflow: 'hidden',
  },
  senderName: {
    ...t.stamp,
    fontFamily: 'Courier',
    color: p.mute,
    fontSize: 10,
    marginBottom: 2,
    paddingHorizontal: 10,
    paddingTop: 8,
    letterSpacing: 0.2,
  },
  imageWrap: {
    borderRadius: 12,
    overflow: 'hidden',
  },
  image: {
    width: BUBBLE_MEDIA_WIDTH,
    height: 180,
  },
  videoThumb: {
    width: BUBBLE_MEDIA_WIDTH,
    height: 180,
  },
  time: {
    ...t.stamp,
    fontFamily: 'Courier',
    color: p.faint,
    fontSize: 10,
    textAlign: 'right',
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  timeMine: { color: p.sentTextMute },

  // Uploading
  uploadingBubble: { padding: space.md },
  uploadingContent: { alignItems: 'center', gap: 8, paddingVertical: space.sm },
  progressRingWrap: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  progressPct: { ...t.stamp, fontSize: 11, color: p.mute, marginTop: 4 },
  progressPctMine: { color: p.sentTextMute },
  uploadingLabel: { ...t.small, color: p.mute, fontSize: 12, textAlign: 'center' },
  uploadingLabelMine: { color: p.sentTextMute },
  cancelBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4, paddingHorizontal: 8, borderRadius: radius.pill, borderWidth: 1, borderColor: p.haze },
  cancelText: { ...t.stamp, color: p.mute, fontSize: 11 },
  cancelTextMine: { color: p.sentTextMute },

  // Failed
  failedBubble: { padding: space.md },
  failedContent: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  failedLabel: { ...t.body, color: '#EF4444', fontWeight: '600' },
  retryBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#EF4444', borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6, alignSelf: 'flex-start' },
  retryText: { ...t.stamp, color: color.onInk, fontWeight: '700', fontSize: 12 },
});
