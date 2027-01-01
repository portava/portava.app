/**
 * MediaPickerButton — trigger button that opens MediaSourceSheet so users
 * can choose "Take Photo" or "Choose from Library".
 *
 * Sheet state is managed internally; callers only need to pass `onPickResult`,
 * `policy`, and `canAddMore` from their composer.
 *
 * All policy behaviour (story-video crop, effectiveAllowsEditing, video max
 * duration, aspect ratio) is forwarded to MediaSourceSheet unchanged.
 *
 * For full-size "pick area" layouts (memory/create), use `variant="area"`. The other one is a tile
 * as large as the photos beside it in MediaAttachmentTray.
 */
import React, { useState } from 'react';
import {
  Text, Pressable, StyleSheet,
} from 'react-native';
import { ImagePlus } from 'lucide-react-native';
import { space } from '../../theme/tokens.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { choice } from './formKit.tsx';
import { MediaSourceSheet } from './MediaSourceSheet.tsx';
import type { UseMediaComposerReturn } from '../../hooks/useMediaComposer.ts';
import { policyAllowsVideo } from '../../lib/contentMediaPolicy.ts';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface MediaPickerButtonProps {
  recordingStamp?: boolean;
  /**
   * State + methods from useMediaComposer. Only `policy`, `onPickResult`, and
   * `canAddMore` are consumed; sheet state is managed internally by this
   * component.
   */
  composer: Pick<
    UseMediaComposerReturn,
    'policy' | 'onPickResult' | 'canAddMore'
  >;
  /** Visual variant. 'icon' = one tile. 'area' = the whole width of the page. */
  variant?: 'icon' | 'area';
  /** Its words. Without them the tile shows its picture only. */
  label?: string;
  /** Optional sheet title override. */
  sheetTitle?: string;
  disabled?: boolean;
  testID?: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function MediaPickerButton({
  composer,
  variant = 'icon',
  label,
  sheetTitle,
  disabled = false,
  testID, recordingStamp,
}: MediaPickerButtonProps) {
  const { policy, onPickResult, canAddMore } = composer;
  const allowsVideo = policyAllowsVideo(policy);

  // Sheet state is managed here so callers don't need to thread it through
  // their composer.
  const [sheetVisible, setSheetVisible] = useState(false);

  const isDisabled = disabled || !canAddMore;

  return (
    <>
      {variant === 'area' ? (
        <Pressable
          style={({ pressed }) => [s.area, isDisabled && s.disabled, pressed && choice.pressed]}
          onPress={() => setSheetVisible(true)}
          disabled={isDisabled}
          testID={testID ?? 'media-picker-button'}
          accessibilityRole="button"
          accessibilityLabel={label ?? (allowsVideo ? 'Add photos or videos' : 'Add photos')}
        >
          <ImagePlus size={46} strokeWidth={2} color={brand.orange} />
          <Text style={s.areaLabel}>
            {label ?? (allowsVideo ? 'Add photos or videos' : 'Add photos')}
          </Text>
        </Pressable>
      ) : (
        <Pressable hitSlop={2}
          style={({ pressed }) => [s.tile, isDisabled && s.disabled, pressed && choice.pressed]}
          onPress={() => setSheetVisible(true)}
          disabled={isDisabled}
          testID={testID ?? 'media-picker-button'}
          accessibilityRole="button"
          accessibilityLabel={label ?? 'Add media'}
        >
          <ImagePlus size={32} strokeWidth={2.1} color={brand.orange} />
          {label ? <Text style={s.tileLabel}>{label}</Text> : null}
        </Pressable>
      )}

      <MediaSourceSheet
        visible={sheetVisible}
        recordingStamp={recordingStamp}
        onClose={() => setSheetVisible(false)}
        onResult={(asset) => {
          setSheetVisible(false);
          onPickResult(asset);
        }}
        allowsVideo={allowsVideo}
        videoMaxDuration={policy.videoMaxDuration ?? 60}
        title={sheetTitle ?? (allowsVideo ? 'Add photo or video' : 'Add photo')}
        allowsEditing={policy.allowsEditing}
        aspect={policy.editAspect}
        storyVideoTrim={policy.requireStoryVideoCrop}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const s = StyleSheet.create({
  tile: {
    minWidth: 128, minHeight: 128, alignSelf: 'flex-start', borderRadius: 20, backgroundColor: brand.soft,
    alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.md,
  },
  tileLabel: { ...choice.text, textAlign: 'center' },
  area: {
    minHeight: 236, borderRadius: corner.card, backgroundColor: brand.soft,
    alignItems: 'center', justifyContent: 'center', gap: space.lg, paddingHorizontal: space.xl, paddingVertical: space.xxl,
  },
  areaLabel: { ...voice.section, color: brand.ink, textAlign: 'center' },
  disabled: { opacity: 0.4 },
});
