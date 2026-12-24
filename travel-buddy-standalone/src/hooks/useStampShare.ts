/**
 * useStampShare — captures the off-screen StampShareCard and opens the native
 * share sheet with a stamp image + message.
 *
 * Share payload:
 *   - title:   "Passport Stamp: <stamp name>"
 *   - message: stamp-specific share text (from makeStampShareMessage)
 *   - image:   captured JPEG (iOS: via RN Share url field; Android: expo-sharing)
 *
 * Fallback: if image capture or image-share fails, opens a text-only share so
 * the message always reaches the recipient.
 *
 * Only public, non-revoked stamps can be shared — the hook is a no-op otherwise.
 *
 * Uses the built-in RN Share API + expo-sharing (no extra native linking needed).
 */
import { useRef, useState, useCallback, useEffect } from 'react';
import { View, Share, Platform } from 'react-native';
import * as ExpoSharing from 'expo-sharing';
import { captureRef } from 'react-native-view-shot';
import type { PassportStampNew } from '../services/passportStamps.ts';
import { makeStampShareMessage, toFileUri } from '../services/stampShareUtils.ts'; import { countryName, tr, withoutMarks } from '../i18n/index.ts';

export interface StampShareState {
  sharing: boolean;
  error: string | null;
}

/** Max time to wait for the artwork image to load before capturing anyway. */
const ARTWORK_WAIT_TIMEOUT_MS = 4000;

export function useStampShare(stamp: PassportStampNew | null, username: string | null) {
  const cardRef = useRef<View>(null);
  const [state, setState] = useState<StampShareState>({ sharing: false, error: null });

  /**
   * Artwork readiness gate: the StampShareCard reports (via onArtworkSettled)
   * when its remote artwork has loaded, failed (procedural fallback rendered),
   * or when there is no remote artwork at all. Capture waits on this so shared
   * images never go out with an empty artwork area.
   */
  const artworkSettledRef = useRef(false);
  const settleWaitersRef = useRef<Array<() => void>>([]);

  /* Reset the readiness gate whenever the stamp changes: a previously settled
     card must not let a new stamp's capture skip the wait. Pending waiters are
     released (their timeout still bounds the wait for the new artwork). */
  const stampId = stamp?.id ?? null;
  useEffect(() => {
    if (stampId !== null) artworkSettledRef.current = false;
  }, [stampId]);

  const onArtworkSettled = useCallback(() => {
    artworkSettledRef.current = true;
    const waiters = settleWaitersRef.current;
    settleWaitersRef.current = [];
    waiters.forEach((resolve) => resolve());
  }, []);

  const waitForArtwork = useCallback((): Promise<void> => {
    if (artworkSettledRef.current) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ARTWORK_WAIT_TIMEOUT_MS);
      settleWaitersRef.current.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }, []);

  const share = useCallback(async () => {
    if (!stamp || stamp.visibility !== 'public' || stamp.isRevoked) return;

    setState({ sharing: true, error: null });

    const name =
      stamp.titleOverride ?? stamp.definition?.name ?? stamp.city ?? (stamp.country && countryName(stamp.country));
    const title = withoutMarks(name ? tr('system.shareStampTitle', { stamp: name }) : tr('system.shareStampTitleNoName'));
    const message = makeStampShareMessage(stamp, username);

    try {
      let imageUri: string | null = null;

      if (cardRef.current) {
        try {
          /* Wait for artwork to load/fail (bounded) so the capture never
             shows an empty artwork area. */
          await waitForArtwork();
          const raw = await captureRef(cardRef, {
            format: 'jpg',
            quality: 0.9,
            result: 'tmpfile',
          });
          imageUri = toFileUri(raw);
        } catch {
          imageUri = null;
        }
      }

      if (imageUri) {
        try {
          if (Platform.OS === 'ios') {
            // iOS: built-in Share supports file:// url + message text together
            await Share.share({ message, url: imageUri });
          } else {
            // Android: expo-sharing handles file URIs
            const available = await ExpoSharing.isAvailableAsync();
            if (available) {
              await ExpoSharing.shareAsync(imageUri, {
                mimeType: 'image/jpeg',
                dialogTitle: title,
              });
            } else {
              await Share.share({ message, title });
            }
          }
          return;
        } catch (imgErr: any) {
          const msg = imgErr?.message ?? '';
          if (msg.includes('cancelled') || msg.includes('User did not share')) return;
          /* Image share failed — fall through to text-only */
        }
      }

      /* Text-only fallback: message already contains deep-link + web URL */
      await Share.share({ message, title });
    } catch (e: any) {
      const msg = e?.message ?? '';
      if (!msg.includes('cancelled') && !msg.includes('User did not share')) {
        setState((s) => ({ ...s, error: tr('stamps.couldNotOpenShareSheet') }));
      }
    } finally {
      setState((s) => ({ ...s, sharing: false }));
    }
  }, [stamp, username, waitForArtwork]);

  return { cardRef, share, sharing: state.sharing, error: state.error, onArtworkSettled };
}
