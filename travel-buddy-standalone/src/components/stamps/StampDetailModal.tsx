/**
 * StampDetailModal — full stamp detail sheet.
 * Owner sees visibility controls (Public / Friends only / Private)
 * and a display_on_passport toggle. Non-owner view is read-only.
 */
import { FormScrollView } from '../ui/FormScrollView.tsx';
import React, { useState, useCallback } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native'; import { Modal } from '../ui/Modal.tsx'; import { SavingSwitch } from '../ui/SavingSwitch.tsx';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { X, Check, Link, RotateCcw, Route, Globe } from 'lucide-react-native';
import { journeysHref, myWorldHref } from '../../features/passport/passportNav.ts';
import { PortavaShareIcon } from '../icons/PortavaShareIcon.tsx';
import { StampPersonalizer } from './StampPersonalizer.tsx';
import { AudienceMark, audience, StampFront, StampRevoked, stampSheet, StampTicket, switchLook, useStampSize } from './StampPage.tsx';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { SheetEnd } from '../ui/SheetParts.tsx';
import { StampShareCard } from '../StampShareCard.tsx';
import { useStampShare } from '../../hooks/useStampShare.ts';
import { useStampSettings } from '../../hooks/useStampSettings.ts';
import { stampToLegacy, makeStampShareLinks } from '../../services/stampShareUtils.ts';
import type { NewStampVisibility } from '../../services/stamps.ts';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { brand, TILT, voice } from '../../theme/brand.ts';
import { StampAdmireBlock } from './StampAdmireBlock.tsx';

import { normalizeRarity } from '../../lib/stampRarity.ts';
// §12: the detail view must show the issue date AND the verification treatment.
// Both the DECISION (deriveStampVerification, from sourceType + verificationLevel,
// fail-closed) and the PRESENTATION (VERIFICATION_META, in StampTicket) are imported — this view derives neither, so
// it cannot disagree with the stamp strip about what a stamp's provenance is.
import { deriveStampVerification, stampEarnedLabel } from '../../services/passportStampMappers.ts';

const VISIBILITY_OPTIONS: { value: NewStampVisibility; label: string }[] = [
  { value: 'public',       label: 'Public' },
  { value: 'friends_only', label: 'Friends only' },
  { value: 'private',      label: 'Private' },
];

interface Props {
  stamp: PassportStampNew | null;
  isOwner: boolean;
  visible: boolean;
  onClose: () => void;
  onStampUpdated?: (updated: PassportStampNew) => void;
  /** Username of the stamp owner — shown on the share card footer. Optional. */
  username?: string | null;
}

export function StampDetailModal({ stamp, isOwner, visible, onClose, onStampUpdated, username }: Props) {
  const { pending, notice, locked, change, retry } = useStampSettings(visible ? stamp : null, isOwner, onStampUpdated);
  const { cardRef, share, sharing, onArtworkPending, onArtworkSettled } = useStampShare(stamp, username ?? null);
  const [copied, setCopied] = useState(false);
  const size = useStampSize(0, 264);

  // The hero and share card already use the same expo-image cache.
  // A separate native prefetch warms an unrelated cache.

  const copyLink = useCallback(async () => {
    if (!stamp) return;
    const { webUrl } = makeStampShareLinks(stamp, username);
    await Clipboard.setStringAsync(webUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [stamp, username]);

  // §13: the stamp detail can link to Journey and My World, respecting
  // historical-location privacy (the destinations enforce their own). Close
  // the sheet first, then navigate. For a VIEWER (not owner) the Journey link
  // carries the stamp owner's @handle so the journeys endpoint resolves the
  // right traveler; the owner opens their own (no id). My World is the OWNER's
  // personal geographic history (§26) — no viewer variant — so it is offered
  // only to the owner.
  const openJourney = useCallback(() => {
    if (!stamp) return;
    onClose();
    const target = isOwner ? undefined : (username ?? undefined);
    // Defer past the sheet's close animation so navigation does not fire on the
    // unmounting modal (BUG CC/CD close-then-navigate race).
    setTimeout(() => router.push(journeysHref(target, stamp.tripId ?? undefined) as never), 80);
  }, [stamp, isOwner, username, onClose]);

  const openMyWorld = useCallback(() => {
    onClose();
    // Defer past the sheet's close animation (BUG CC/CD close-then-navigate race).
    setTimeout(() => router.push(myWorldHref() as never), 80);
  }, [onClose]);

  if (!stamp) return null;

  const legacy = stampToLegacy(stamp);
  const rarity = stamp.definition?.rarity ? normalizeRarity(stamp.definition.rarity) : null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessible={false} style={stampSheet.backdrop} onPress={onClose}>
        <Pressable accessible={false} accessibilityViewIsModal style={stampSheet.sheet} onPress={(e) => e.stopPropagation()}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close stamp details" style={({ pressed }) => [stampSheet.close, pressed && styles.pressed]} onPress={onClose} hitSlop={8}>
            <X size={21} color={brand.paper} strokeWidth={2.3} />
          </Pressable>

          <FormScrollView automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            {/* §12 the ticket shows the issue date and the verification treatment together, as the spec pairs them. */}
            <StampFront
              top={18}
              name={stamp.titleOverride ?? stamp.definition?.name ?? legacy.label}
              rarity={rarity}
              story={stamp.definition?.description}
              foot={
                <StampTicket style={styles.ticket} city={stamp.city} country={stamp.country} earnedAt={stamp.earnedAt} how={stampEarnedLabel(stamp)}
                  verification={deriveStampVerification(stamp.sourceType, stamp.verificationLevel)} />
              }
            >
              <StampPersonalizer isOwner={isOwner} neighborhood={stamp.neighborhood} stamp={legacy} size={size} rotate={TILT} />
            </StampFront>

            <View style={stampSheet.page}>
            {/* §13: explore links — Journey (this stamp in its trip history) and,
                for the owner, My World (personal geographic history). */}
            <View style={styles.linkRow}>
              <Pressable
                style={({ pressed }) => [styles.linkBtn, pressed && styles.pressed]}
                onPress={openJourney}
                accessibilityRole="button"
                accessibilityLabel={stamp.tripId ? 'View in Journeys' : 'Browse journeys'}
                testID="stamp-open-journey"
              >
                <Route size={19} color={brand.paper} strokeWidth={2.3} />
                <Text style={styles.linkText}>{stamp.tripId ? 'View Journey' : 'Browse journeys'}</Text>
              </Pressable>
              {isOwner ? (
                <Pressable
                  style={({ pressed }) => [styles.linkBtn, pressed && styles.pressed]}
                  onPress={openMyWorld}
                  accessibilityRole="button"
                  accessibilityLabel="Open My World"
                  testID="stamp-open-my-world"
                >
                  <Globe size={19} color={brand.paper} strokeWidth={2.3} />
                  <Text style={styles.linkText}>My World</Text>
                </Pressable>
              ) : null}
            </View>

            {/* Admire block */}
            <StampAdmireBlock userStampId={stamp.id} isOwner={isOwner} />

            {/* Revoked notice */}
            {stamp.isRevoked && (
              <StampRevoked />
            )}

            {/* Owner controls */}
            {isOwner && !stamp.isRevoked && (
              <>
                <Text accessibilityRole="header" style={stampSheet.heading}>Visibility</Text>
                <View style={audience.row}>
                  {VISIBILITY_OPTIONS.map((opt) => (
                    <Pressable
                      key={opt.value}
                      style={({ pressed }) => [
                        audience.button,
                        stamp.visibility === opt.value && audience.on,
                        locked && audience.off,
                        pressed && audience.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={opt.label}
                      accessibilityState={{ selected: stamp.visibility === opt.value, busy: !!pending }} aria-pressed={stamp.visibility === opt.value}
                      onPress={() => change({ key: 'visibility', value: opt.value })}
                      disabled={locked}
                    >
                      <AudienceMark value={opt.value} label={opt.label} on={stamp.visibility === opt.value} pending={pending?.key === 'visibility' && pending.value === opt.value} />
                    </Pressable>
                  ))}
                </View>

                <View style={styles.toggleRow}>
                  <View style={styles.toggleWords}>
                    <Text style={styles.toggleLabel}>Show on Passport</Text>
                    <Text style={styles.toggleSub}>Display this stamp on your public profile</Text>
                  </View>
                  {pending?.key === 'displayOnPassport' && (
                    <ActivityIndicator size="small" color={brand.ink} />
                  )}
                  <SavingSwitch
                    accessibilityLabel="Show on Passport"
                    busy={pending?.key === 'displayOnPassport'}
                    value={stamp.displayOnPassport}
                    disabled={locked}
                    onValueChange={value => change({ key: 'displayOnPassport', value })}
                    {...switchLook}
                  />
                </View>
              </>
            )}

            {/* Share / copy-link row (public stamps only) */}
            {notice && <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>}
            {retry && <SettingsButton icon={RotateCcw} label="Check settings again" onPress={retry} />}
            {!locked && stamp.visibility === 'public' && !stamp.isRevoked && (
              <View style={styles.shareRow}>
                <Pressable accessibilityRole="button" accessibilityLabel={sharing ? 'Sharing…' : 'Share'} accessibilityState={{ busy: sharing }}
                  style={({ pressed }) => [styles.shareBtn, styles.shareMain, sharing && styles.shareBtnDisabled, pressed && styles.pressed]}
                  onPress={share}
                  disabled={sharing}
                >
                  {sharing ? (
                    <ActivityIndicator size="small" color={brand.ink} />
                  ) : (
                    <PortavaShareIcon size={19} color={brand.ink} />
                  )}
                  <Text style={styles.shareBtnText}>
                    {sharing ? 'Sharing…' : 'Share'}
                  </Text>
                </Pressable>

                <Pressable accessibilityRole="button"
                  style={({ pressed }) => [styles.shareBtn, pressed && styles.pressed]}
                  onPress={copyLink}
                >
                  {copied ? <Check size={19} color={brand.ink} strokeWidth={2.6} /> : <Link size={19} color={brand.ink} strokeWidth={2.3} />}
                  <Text style={styles.shareBtnText}>
                    {copied ? 'Copied!' : 'Copy link'}
                  </Text>
                </Pressable>
              </View>
            )}
            </View>
            <SheetEnd min={24} />
          </FormScrollView>
        </Pressable>
      </Pressable>

      {/* Off-screen StampShareCard — captured by useStampShare for the native share sheet */}
      <View ref={cardRef} style={styles.offscreen} collapsable={false}>
        <StampShareCard key={stamp.id} isOwner={isOwner} stamp={legacy} visibility={stamp.visibility === 'public' && !stamp.isRevoked ? 'public' : 'private'} username={username ?? undefined} onArtworkPending={onArtworkPending} onArtworkSettled={onArtworkSettled} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  ticket: { marginTop: 26 },
  linkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  linkBtn: {
    flexGrow: 1, flexBasis: 138, minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    borderRadius: 27, backgroundColor: brand.ink, paddingHorizontal: 18, paddingVertical: 13,
  },
  linkText: { ...voice.button, color: brand.paper },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, marginTop: 4 },
  toggleWords: { flex: 1 },
  toggleLabel: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  toggleSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, marginTop: 2 },
  notice: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  shareRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 6 },
  shareBtn: {
    flexGrow: 1, flexBasis: 138, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    borderRadius: 28, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 14,
  },
  shareMain: { backgroundColor: brand.orange },
  shareBtnDisabled: { opacity: 0.6 },
  shareBtnText: { ...voice.button, color: brand.ink },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  offscreen: { position: 'absolute', left: -2000, top: 0 },
});
