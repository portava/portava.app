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
import { messageTreeMediaOrNull } from '../features/telegraph/media/messageTreeMedia.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../features/telegraph/theme/telegraphTheme.ts'; import { useSharedCardWidth } from '../features/telegraph/sharing/useSharedCardWidth.ts';
import { bubble, pressedLook, say } from '../features/telegraph/ui/look.ts';

/** Tall enough for a photo of a street, low enough that two messages still show under it. */
const MEDIA_HEIGHT = 212;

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
  /** Upload state — absent for server messages. */
  uploadState?: 'uploading' | 'failed' | null;
  /** 0–1 upload progress fraction. */
  uploadProgress?: number;
  onCancel?: () => void;
  onRetry?: () => void;
}
export function MessageMediaBubble({
  mediaType,
  mediaUrl: rawMediaUrl,
  thumbnailUrl: rawThumbnailUrl,
  durationSeconds,
  mine,
  senderName,
  uploadState,
  uploadProgress = 0,
  onCancel,
  onRetry,
}: MessageMediaBubbleProps) {
  const { palette, styles: s } = useTelegraphTheme(makeStyles); const width = useSharedCardWidth();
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
            <ActivityIndicator size="large" color={mine ? palette.sentText : palette.recvText} />
            <Text style={[s.progressPct, mine && s.progressPctMine]}>
              {Math.round(uploadProgress * 100)}%
            </Text>
          </View>
          <Text style={[s.uploadingLabel, mine && s.uploadingLabelMine]}>
            {mediaType === 'video' ? 'Uploading video…' : 'Uploading image…'}
          </Text>
          {onCancel && (
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.cancelBtn, mine && s.cancelBtnMine, pressed && pressedLook]} onPress={onCancel} hitSlop={8}>
              <X size={16} strokeWidth={2.3} color={mine ? palette.sentText : palette.recvText} />
              <Text style={[s.cancelText, mine && s.wordsMine]}>Cancel</Text>
            </Pressable>
          )}
        </View>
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
          <AlertCircle size={20} strokeWidth={2.2} color={mine ? palette.sentText : palette.danger} />
          <Text style={[s.failedLabel, mine && s.wordsMine]}>Upload failed</Text>
        </View>
        {onRetry && (
          <Pressable accessibilityRole="button" style={({ pressed }) => [s.retryBtn, mine && s.retryBtnMine, pressed && pressedLook]} onPress={onRetry} hitSlop={8}>
            <RefreshCw size={16} strokeWidth={2.3} color={mine ? palette.sentBubble : palette.mainOn} />
            <Text style={[s.retryText, mine && s.retryTextMine]}>Retry</Text>
          </Pressable>
        )}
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
      showAlert('Video unavailable', 'This video is no longer available in this conversation.');
    }
  }

  return (
    <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleOther, s.mediaBubble]}>
      {senderName && !mine && (
        <Text style={s.senderName}>{senderName}</Text>
      )}

      {mediaType === 'image' ? (
        <FullscreenPhoto uri={mediaUrl ?? ''} style={[s.imageWrap, { width, height: MEDIA_HEIGHT }]}><View pointerEvents="none">
          <DisplayMediaImage
            uri={mediaUrl}
            width={width}
            height={MEDIA_HEIGHT}
            resizeMode="cover"
            alt="Image message"
          />
        </View></FullscreenPhoto>
      ) : (
        <VideoThumbnail
          posterUri={thumbnailUrl ?? null}
          duration={durationSeconds ?? null}
          style={{ width, height: MEDIA_HEIGHT }}
          onPress={handleVideoPress}
        />
      )}
    </View>
  );
}

// census T123: the scheme's colours.
const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  bubble: { borderRadius: bubble.radius, overflow: 'hidden', maxWidth: '100%' },
  bubbleOther: { backgroundColor: p.recvBubble, alignSelf: 'flex-start' },
  bubbleMine: { backgroundColor: p.sentBubble, alignSelf: 'flex-end' },
  mediaBubble: { padding: 0 },
  senderName: { ...say.small, fontWeight: '700', color: p.mute, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 6 },
  imageWrap: { overflow: 'hidden' },
  wordsMine: { color: p.sentText },

  // Uploading
  uploadingBubble: { minWidth: 200, paddingHorizontal: 8, paddingTop: 16, paddingBottom: 14 },
  uploadingContent: { alignItems: 'center', gap: 10 },
  progressRingWrap: { alignItems: 'center', justifyContent: 'center', gap: 6 },
  progressPct: { ...say.name, fontVariant: ['tabular-nums'], color: p.recvText },
  progressPctMine: { color: p.sentText },
  uploadingLabel: { ...say.body, color: p.mute, textAlign: 'center' },
  uploadingLabelMine: { color: p.sentTextMute },
  cancelBtn: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, borderRadius: 20, backgroundColor: p.scheme === 'dark' ? p.chipFill : p.surfaceRaised },
  cancelBtnMine: { backgroundColor: 'rgba(255,255,255,0.16)' },
  cancelText: { ...say.button, fontSize: 14, color: p.recvText },

  // Failed
  failedBubble: { minWidth: 200, paddingHorizontal: 8, paddingTop: 14, paddingBottom: 14 },
  failedContent: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingBottom: 10 },
  failedLabel: { ...say.label, color: p.danger },
  retryBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: p.main, borderRadius: 22, paddingHorizontal: 18, marginHorizontal: 8, alignSelf: 'flex-start' },
  retryBtnMine: { backgroundColor: p.sentText },
  retryText: { ...say.button, color: p.mainOn },
  retryTextMine: { color: p.sentBubble },
});
