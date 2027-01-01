/**
 * Photos & Appearance — avatar + cover with immediate save flow.
 *
 * Picking is delegated to useMediaComposer (profileAvatar / profileCover
 * policies) so that the denied→Settings path, iOS limited-library prompt, and
 * allowsEditing / aspect-ratio crop are handled by the shared kit.
 *
 * Sheet visibility is managed locally here because the trigger is the whole
 * avatar / cover tap area, not a MediaPickerButton. Two useEffects sync the
 * picked item's URI into local state so the existing handleSave flow
 * (renderAvatarImage → upload → updateMyProfile) is unchanged.
 *
 * NOTE: UpdateProfileInput.avatarUrl / coverUrl are typed `string` (not nullable),
 * so a "Remove" action is not supported by the service and is omitted.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Image, ActivityIndicator, Pressable, Alert, StyleSheet } from 'react-native'; import { avatarImageUri } from '../../../src/lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { useLocalSearchParams } from 'expo-router';
import { markProfileStale } from '../../../src/hooks/usePassport';
import { Camera, ImagePlus, UserRound } from 'lucide-react-native';
import { renderAvatarImage, renderCoverImage, MAX_ORIGINAL_BYTES, ImageStripFailedError } from '../../../src/lib/imageRender';
import {
  getMyProfile, updateMyProfile, uploadAvatar, uploadCover,
  deleteOrphanedAvatar, deleteOrphanedCover,
} from '../../../src/services/profile';
import { resolveProfileSaveOutcome } from '../../../src/services/profileSaveFlow';
import type { OwnProfile } from '../../../src/types/models';
import { brand } from '../../../src/theme/brand.ts';
import { space, avatar } from '../../../src/theme/tokens';
import {
  SettingsScreen, SettingsSection, SaveButton, useUnsavedGuard, useSavedThenBack,
  FieldHint, type SaveState,
} from '../../../src/components/settings/SettingsUI';
import { SettingsLoadFailed } from '../../../src/components/settings/SettingsLoadFailed';
import { useMediaComposer } from '../../../src/hooks/useMediaComposer.ts';
import { MediaSourceSheet } from '../../../src/components/ui/MediaSourceSheet.tsx'; import { errorCopy } from '../../../src/lib/errorCopy.ts';

type PhotoPhase = 'idle' | 'optimizing' | 'uploading';

export default function PhotosScreen() {
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const { pick } = useLocalSearchParams<{ pick?: string }>();
  const [avatarSheetVisible, setAvatarSheetVisible] = useState(pick === 'avatar');
  const [coverSheetVisible, setCoverSheetVisible] = useState(pick === 'cover');

  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  const [coverUri, setCoverUri] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [photoPhase, setPhotoPhase] = useState<PhotoPhase>('idle');

  const coverOriginalWidthRef = useRef<number>(1920);
  const saveLockRef = useRef(false);
  const savedThenBack = useSavedThenBack(setSaveState);

  // ── Shared-kit composer instances ──────────────────────────────────────────
  // profileAvatar policy: allowsEditing=true, aspect=[1,1], images only
  // profileCover  policy: allowsEditing=true, aspect=[16,9], images only
  const avatarComposer = useMediaComposer('profileAvatar');
  const coverComposer  = useMediaComposer('profileCover');

  // Sync picked avatar URI into local state for the save flow
  useEffect(() => {
    const item = avatarComposer.primaryItem;
    if (!item) return;
    if (item.fileSize != null && item.fileSize > MAX_ORIGINAL_BYTES) {
      Alert.alert('Image too large', 'This image is very large. Choose a file under 25 MB or use a smaller photo.');
      avatarComposer.clearAll();
      return;
    }
    setAvatarUri(item.uri);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avatarComposer.primaryItem?.id]);

  // Sync picked cover URI into local state for the save flow
  useEffect(() => {
    const item = coverComposer.primaryItem;
    if (!item) return;
    if (item.fileSize != null && item.fileSize > MAX_ORIGINAL_BYTES) {
      Alert.alert('Image too large', 'This image is very large. Choose a file under 25 MB or use a smaller photo.');
      coverComposer.clearAll();
      return;
    }
    coverOriginalWidthRef.current = item.width ?? 1920;
    setCoverUri(item.uri);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coverComposer.primaryItem?.id]);

  const isDirty = avatarUri !== null || coverUri !== null;
  useUnsavedGuard(isDirty);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getMyProfile().then((res) => {
      if (!alive) return;
      if (res.ok && res.data) {
        const p: OwnProfile = res.data;
        setAvatarUrl(p.avatarUrl);
        setCoverUrl(p.coverPhotoUrl);
      }
      setLoadFailed(!res.ok || !res.data);
      setLoading(false);
    }).catch(() => { if (alive) { setLoadFailed(true); setLoading(false); } });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const handleSave = useCallback(async () => {
    if (saveLockRef.current || !isDirty) return;
    saveLockRef.current = true;
    setSaveState('saving');
    setSaveError(null);
    try {
      const patch: Parameters<typeof updateMyProfile>[0] = {};
      let uploadedAvatarPath: string | null = null;
      let uploadedCoverPath: string | null = null;

      if (avatarUri) {
        setPhotoPhase('optimizing');
        let rendered;
        try {
          rendered = await renderAvatarImage(avatarUri);
        } catch (err) {
          setSaveError(err instanceof ImageStripFailedError ? errorCopy(err, 'Photo upload failed. Try again.') : 'Photo upload failed. Try again.');
          setSaveState('error');
          saveLockRef.current = false;
          return;
        }
        setPhotoPhase('uploading');
        const upRes = await uploadAvatar(rendered.uri, rendered.mimeType);
        setPhotoPhase('idle');
        if (!upRes.ok) {
          setSaveError(errorCopy(upRes.message, 'Photo upload failed. Try again.'));
          setSaveState('error');
          saveLockRef.current = false;
          return;
        }
        patch.avatarUrl = upRes.data!.url;
        patch.avatarImageWidth  = upRes.data!.width  ?? undefined;
        patch.avatarImageHeight = upRes.data!.height ?? undefined;
        uploadedAvatarPath = upRes.data!.path;
      }

      if (coverUri) {
        setPhotoPhase('optimizing');
        let rendered;
        try {
          rendered = await renderCoverImage(coverUri, coverOriginalWidthRef.current);
        } catch (err) {
          setSaveError(err instanceof ImageStripFailedError ? errorCopy(err, 'Photo upload failed. Try again.') : 'Photo upload failed. Try again.');
          setSaveState('error');
          saveLockRef.current = false;
          return;
        }
        setPhotoPhase('uploading');
        const upRes = await uploadCover(rendered.uri, rendered.mimeType);
        setPhotoPhase('idle');
        if (!upRes.ok) {
          setSaveError(errorCopy(upRes.message, 'Photo upload failed. Try again.'));
          setSaveState('error');
          saveLockRef.current = false;
          return;
        }
        patch.coverUrl = upRes.data!.url;
        patch.coverImageWidth  = upRes.data!.width  ?? undefined;
        patch.coverImageHeight = upRes.data!.height ?? undefined;
        uploadedCoverPath = upRes.data!.path;
      }

      if (Object.keys(patch).length === 0) {
        setSaveState('idle');
        saveLockRef.current = false;
        return;
      }

      const res = await updateMyProfile(patch);
      const outcome = resolveProfileSaveOutcome(res);
      if (outcome.kind === 'error') {
        const kind = res.errorKind as string;
        setSaveError(outcome.message);
        setSaveState('error');
        const canCleanup = kind !== 'network_unreachable';
        if (canCleanup) {
          if (uploadedAvatarPath) deleteOrphanedAvatar(uploadedAvatarPath).catch(() => {});
          if (uploadedCoverPath) deleteOrphanedCover(uploadedCoverPath).catch(() => {});
        }
        saveLockRef.current = false;
        return;
      }

      if (patch.avatarUrl) setAvatarUrl(patch.avatarUrl);
      if (patch.coverUrl) setCoverUrl(patch.coverUrl);
      setAvatarUri(null);
      setCoverUri(null);
      // Reset composer state after successful save
      avatarComposer.clearAll();
      coverComposer.clearAll();
      markProfileStale();
      savedThenBack();
    } finally {
      setPhotoPhase('idle');
      saveLockRef.current = false;
    }
  }, [avatarUri, coverUri, isDirty]);

  const avatarSource = avatarUri ?? avatarImageUri(avatarUrl) ?? null; // PRIV-FIX-3: the picked local file, or the stored avatar if it is Portava storage
  const coverSource  = coverUri  ?? coverUrl  ?? null;
  const busy = saveState === 'saving';

  if (loading) {
    return (
      <SettingsScreen title="Photos & Appearance">
        <View style={st.loadingWrap}>
          <ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" />
        </View>
      </SettingsScreen>
    );
  }

  if (loadFailed) return <SettingsLoadFailed title="Photos & Appearance" onRetry={() => setAttempt((n) => n + 1)} />;

  return (
    <SettingsScreen
      title="Photos & Appearance"
      right={<SaveButton state={saveState} onPress={handleSave} disabled={!isDirty} />}
    >
      {saveError ? <FieldHint tone="error">{saveError}</FieldHint> : null}

      <SettingsSection title="Cover Photo">
        <Pressable accessibilityRole="button" accessibilityLabel="Change cover photo" accessibilityState={{ busy, disabled: busy }} style={st.coverWrap} onPress={() => setCoverSheetVisible(true)} disabled={busy}>
          {coverSource ? (
            <Image source={{ uri: coverSource }} style={st.coverImage} />
          ) : (
            <View style={st.coverPlaceholder}>
              <ImagePlus size={30} color={brand.ink} strokeWidth={2.1} />
              <Text style={st.placeholderText}>Add cover photo</Text>
            </View>
          )}
          <View style={st.editBadge}><Camera size={19} color={brand.ink} strokeWidth={2.3} /></View>
        </Pressable>
      </SettingsSection>

      <SettingsSection title="Profile Photo">
        <View style={st.avatarSection}>
          <Pressable accessibilityRole="button" accessibilityLabel="Change profile photo" accessibilityState={{ busy, disabled: busy }} style={st.avatarWrap} onPress={() => setAvatarSheetVisible(true)} disabled={busy}>
            {avatarSource ? (
              <Image source={{ uri: avatarSource }} style={st.avatar} />
            ) : (
              <View style={st.avatarEmpty}>
                <UserRound size={48} color={brand.secondary} strokeWidth={1.8} />
              </View>
            )}
            <View style={st.avatarEditBadge}><Camera size={18} color={brand.ink} strokeWidth={2.3} /></View>
          </Pressable>
          <Text style={st.avatarHint}>Tap to change photo</Text>
        </View>
      </SettingsSection>

      {busy ? (
        <View style={st.overlay}>
          <ActivityIndicator accessible color={brand.ink} size="large" accessibilityLabel="Loading" />
          <Text style={st.overlayText}>
            {photoPhase === 'optimizing' ? 'Optimizing…' : photoPhase === 'uploading' ? 'Uploading…' : 'Saving…'}
          </Text>
        </View>
      ) : null}

      {/* Pickers — rendered unconditionally as Modals so the sheet always
          finds a mounted component. Sheet visibility is managed by local
          state because the trigger is the whole avatar / cover tap area,
          not a MediaPickerButton. */}
      <MediaSourceSheet
        visible={avatarSheetVisible}
        onClose={() => setAvatarSheetVisible(false)}
        onResult={(asset) => { setAvatarSheetVisible(false); avatarComposer.onPickResult(asset); }}
        allowsVideo={false}
        allowsEditing={avatarComposer.policy.allowsEditing}
        aspect={avatarComposer.policy.editAspect}
        title="Profile photo"
      />
      <MediaSourceSheet
        visible={coverSheetVisible}
        onClose={() => setCoverSheetVisible(false)}
        onResult={(asset) => { setCoverSheetVisible(false); coverComposer.onPickResult(asset); }}
        allowsVideo={false}
        allowsEditing={coverComposer.policy.allowsEditing}
        aspect={coverComposer.policy.editAspect}
        title="Cover photo"
      />
    </SettingsScreen>
  );
}

/** The profile photo, as large as the page is about it. */
const PHOTO = 136;

const st = StyleSheet.create({
  loadingWrap: { paddingVertical: 80, alignItems: 'center' },
  coverWrap: { height: 200, justifyContent: 'center', alignItems: 'center' },
  coverImage: { width: '100%', height: '100%' },
  coverPlaceholder: { alignItems: 'center', gap: space.sm },
  placeholderText: { fontSize: 16, lineHeight: 21, color: brand.ink, fontWeight: '700', letterSpacing: -0.3 },
  editBadge: {
    position: 'absolute', bottom: space.md, right: space.md,
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.orange,
    justifyContent: 'center', alignItems: 'center',
  },
  avatarSection: { alignItems: 'center', padding: space.xl, gap: space.md },
  avatarWrap: { width: PHOTO, height: PHOTO },
  avatar: { width: PHOTO, height: PHOTO, borderRadius: PHOTO / 2, backgroundColor: brand.paper },
  avatarEmpty: {
    width: PHOTO, height: PHOTO, borderRadius: PHOTO / 2, backgroundColor: brand.paper,
    justifyContent: 'center', alignItems: 'center',
  },
  avatarEditBadge: {
    position: 'absolute', bottom: 0, right: 0,
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.orange,
    justifyContent: 'center', alignItems: 'center', borderWidth: 3, borderColor: brand.soft,
  },
  avatarHint: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  overlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: brand.paper + 'E6', justifyContent: 'center', alignItems: 'center', gap: space.md,
  },
  overlayText: { fontSize: 16, lineHeight: 21, color: brand.ink, fontWeight: '700' },
});
