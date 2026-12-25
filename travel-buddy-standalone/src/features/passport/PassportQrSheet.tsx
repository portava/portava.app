/**
 * PassportQrSheet — the Share-Passport sheet (spec §25).
 *
 * Offers the four sharing options QR · Share Link · Copy Link · Bump.
 *
 * Privacy guarantees baked into this component:
 *   • The preview + QR expose ONLY the minimal projection (photo, first name,
 *     @handle, verification, permitted home country/interests, Follow/Connect).
 *     The projection is built by passportQrProjection.buildQrProjection — a
 *     closed allow-list — and the QR image encodes just the deep link
 *     (buildQrPayload), so scanning re-projects under normal privacy policy and
 *     never bypasses it.
 *   • Bump requires an AFFIRMATIVE, two-step confirmation before anything is
 *     exchanged. Opening the Bump panel, or being physically near someone,
 *     never reveals the profile: `onBumpConfirmed` fires only after the explicit
 *     "Confirm exchange" press.
 *
 * Share Link reuses the existing usePassportShare hook + PassportShareCard
 * (native share sheet + captured card); Copy Link uses expo-clipboard.
 */
import React, { useCallback, useState } from 'react';
import { Modal, View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  X,
  QrCode as QrIcon,
  Share2,
  Copy,
  Radar,
  Check,
  UserPlus,
  Sparkles,
  MapPin,
} from 'lucide-react-native';
import { color, space, radius, type as t, avatar, icon } from '../../theme/tokens.ts';
import { CachedImage } from '../../components/CachedImage.tsx'; import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { VerifiedStamp } from '../../components/ui/VerifiedStamp.tsx';
import { PassportShareCard } from '../../components/PassportShareCard.tsx';
import { usePassportShare } from '../../hooks/usePassportShare.ts';
import { PassportQrCode } from './PassportQrCode.tsx';
import {
  buildQrPayload,
  buildShareUrls,
  type MinimalQrProjection,
} from './passportQrProjection.ts';
import { trackPassportShared } from './passportTelemetry.ts'; import { countryName, tr } from '../../i18n/index.ts'; import { interestText } from '../../lib/profile/interestOptions.ts';

type Panel = 'qr' | 'bump';
type BumpState = 'idle' | 'awaiting' | 'confirmed';

export interface PassportQrSheetProps {
  visible: boolean;
  onClose: () => void;
  /** @handle used to build the deep link / share URL. */
  username: string | null;
  /** The minimal, already-whitelisted projection (buildQrProjection output). */
  projection: MinimalQrProjection;
  /** Stats for the shared PassportShareCard (Share Link). Defaults to 0/0. */
  stats?: { tripCount: number; stampCount: number | null; tagline?: string | null };
  /** Fired once, only after the affirmative Bump confirmation. */
  onBumpConfirmed?: () => void;
  /** Preview affordances a scanner would use — optional callbacks. */
  onFollow?: () => void;
  onConnect?: () => void;
  /** Test seam. */
  initialPanel?: Panel;
}

export function PassportQrSheet({
  visible,
  onClose,
  username,
  projection,
  stats,
  onBumpConfirmed,
  onFollow,
  onConnect,
  initialPanel = 'qr',
}: PassportQrSheetProps) {
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const [bump, setBump] = useState<BumpState>('idle');
  const [copied, setCopied] = useState(false);

  const { cardRef, share } = usePassportShare(username);

  const payload = username ? buildQrPayload(username) : '';
  const urls = username ? buildShareUrls(username) : null;

  // §32 passport_shared — the native share sheet was opened for this passport.
  const handleShare = useCallback(() => {
    trackPassportShared('share_sheet');
    share();
  }, [share]);

  const handleCopy = useCallback(async () => {
    if (!urls) return;
    try {
      await Clipboard.setStringAsync(urls.webFallback);
      setCopied(true);
      trackPassportShared('copy');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — no-op */
    }
  }, [urls]);

  const startBump = useCallback(() => {
    setPanel('bump');
    setBump('awaiting');
  }, []);

  const confirmBump = useCallback(() => {
    setBump('confirmed');
    // §32 passport_shared — only after the AFFIRMATIVE Bump confirmation (§25).
    trackPassportShared('bump');
    onBumpConfirmed?.();
  }, [onBumpConfirmed]);

  const cancelBump = useCallback(() => setBump('idle'), []);

  // Reset transient state whenever the sheet is dismissed.
  const close = useCallback(() => {
    setBump('idle');
    setCopied(false);
    setPanel(initialPanel);
    onClose();
  }, [initialPanel, onClose]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={s.backdrop}>
        <Pressable style={s.backdropFill} onPress={close} accessibilityRole="button" accessibilityLabel={tr('common.dismiss')} />
        <View style={s.sheet}>
          {/* Header */}
          <View style={s.header}>
            <Text style={s.title}>{tr('passport.sharePassport2')}</Text>
            <Pressable onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('common.close')}>
              <X size={icon.s20} color={color.mute} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
            {/* Minimal projection preview (§25 — nothing beyond these fields) */}
            <View style={s.preview}>
              <View style={s.avatarWrap}>
                {avatarImageUri(projection.avatarUrl) ? (
                  <CachedImage source={{ uri: avatarImageUri(projection.avatarUrl) ?? undefined }} style={s.avatar} fallbackLabel="" />
                ) : (
                  <View style={[s.avatar, s.avatarPlaceholder]}>
                    <Text style={s.avatarEmoji}>✈️</Text>
                  </View>
                )}
              </View>
              <View style={s.nameRow}>
                <Text style={s.firstName} numberOfLines={1}>
                  {projection.firstName ?? tr('passport.traveler3')}
                </Text>
                {projection.verified ? <VerifiedStamp size="md" /> : null}
              </View>
              {projection.handle ? <Text style={s.handle}>@{projection.handle}</Text> : null}
              {projection.homeCountry ? (
                <View style={s.homeRow}>
                  <MapPin size={icon.s14} color={color.mute} />
                  <Text style={s.homeText}>{countryName(projection.homeCountry)}</Text>
                </View>
              ) : null}
              {projection.interests.length > 0 ? (
                <View style={s.interests}>
                  {projection.interests.slice(0, 5).map((it) => (
                    <View key={it} style={s.interestPill}>
                      <Text style={s.interestText}>{interestText(it)}</Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {/* Follow / Connect — what a scanner is offered (§25). Not on one's own passport: there they led nowhere. */}
              {onFollow || onConnect ? <View style={s.previewActions}>
                {onFollow ? <Pressable style={[s.previewBtn, s.followBtn]} onPress={onFollow} accessibilityRole="button" accessibilityLabel={tr('common.follow')}>
                  <UserPlus size={icon.s16} color={color.paper} />
                  <Text style={s.followText}>{tr('common.follow')}</Text>
                </Pressable> : null}
                {onConnect ? <Pressable style={[s.previewBtn, s.connectBtn]} onPress={onConnect} accessibilityRole="button" accessibilityLabel={tr('passport.connect')}>
                  <Sparkles size={icon.s16} color={color.deep} />
                  <Text style={s.connectText}>{tr('passport.connect')}</Text>
                </Pressable> : null}
              </View> : null}
            </View>

            {/* Four share options */}
            <View style={s.optionRow}>
              <OptionButton label={tr('passport.qr')} active={panel === 'qr'} onPress={() => setPanel('qr')}>
                <QrIcon size={icon.s20} color={panel === 'qr' ? color.paper : color.ink} />
              </OptionButton>
              <OptionButton label={tr('passport.shareLink')} onPress={handleShare}>
                <Share2 size={icon.s20} color={color.ink} />
              </OptionButton>
              <OptionButton label={copied ? tr('common.copied') : tr('passport.copyLink')} onPress={handleCopy}>
                {copied ? <Check size={icon.s20} color={color.success} /> : <Copy size={icon.s20} color={color.ink} />}
              </OptionButton>
              <OptionButton label={tr('passport.bump')} active={panel === 'bump'} onPress={startBump}>
                <Radar size={icon.s20} color={panel === 'bump' ? color.paper : color.ink} />
              </OptionButton>
            </View>

            {/* Panel */}
            {panel === 'qr' ? (
              <View style={s.qrPanel}>
                {payload ? <PassportQrCode value={payload} size={200} /> : null}
                <Text style={s.qrCaption}>
                  {tr('passport.scanOpenPassportScanningAlwaysRespects')}
                </Text>
              </View>
            ) : (
              <BumpPanel state={bump} payload={payload} onStart={startBump} onConfirm={confirmBump} onCancel={cancelBump} />
            )}
          </ScrollView>

          {/* Offscreen capture target for Share Link (reuses PassportShareCard). */}
          <View style={s.offscreen} pointerEvents="none">
            <PassportShareCard
              ref={cardRef}
              displayName={projection.firstName}
              username={projection.handle}
              avatarUrl={projection.avatarUrl}
              tripCount={stats?.tripCount ?? 0}
              stampCount={stats ? stats.stampCount : 0}
              tagline={stats?.tagline ?? null}
              verified={projection.verified}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function OptionButton({
  label,
  active,
  onPress,
  children,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityState={{ selected: Boolean(active) }}
      style={[s.option, active && s.optionActive]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={[s.optionIcon, active && s.optionIconActive]}>{children}</View>
      <Text style={[s.optionLabel, active && s.optionLabelActive]} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

function BumpPanel({
  state,
  payload,
  onStart,
  onConfirm,
  onCancel,
}: {
  state: BumpState;
  payload: string;
  onStart: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={s.bumpPanel}>
      <Radar size={icon.s26} color={color.deep} />
      <Text style={s.bumpTitle}>{tr('passport.bumpToExchange')}</Text>
      <Text style={s.bumpNote}>
        {tr('passport.bumpSharesPassportOnlyAfterConfirmBeing')}
      </Text>

      {state === 'confirmed' ? (
        // No phone hands anything over by itself: the other person opens the passport by scanning the code. So it never says "shared".
        <View style={s.qrPanel}>
          {payload ? <PassportQrCode value={payload} size={200} /> : null}
          <Text style={s.bumpConfirmPrompt}>{tr('passport.bumpLetScan')}</Text>
        </View>
      ) : state === 'awaiting' ? (
        <>
          <Text style={s.bumpConfirmPrompt}>{tr('passport.confirmExchangePersonJustMet')}</Text>
          <Pressable style={s.bumpConfirmBtn} onPress={onConfirm} accessibilityRole="button" accessibilityLabel={tr('passport.confirmExchange')}>
            <Check size={icon.s16} color={color.paper} />
            <Text style={s.bumpConfirmText}>{tr('passport.confirmExchange')}</Text>
          </Pressable>
          <Pressable style={s.bumpCancelBtn} onPress={onCancel} accessibilityRole="button" accessibilityLabel={tr('passport.cancelBump')}>
            <Text style={s.bumpCancelText}>{tr('common.cancel')}</Text>
          </Pressable>
        </>
      ) : (
        <Pressable style={s.bumpStartBtn} onPress={onStart} accessibilityRole="button" accessibilityLabel={tr('passport.startBump')}>
          <Radar size={icon.s16} color={color.paper} />
          <Text style={s.bumpStartText}>{tr('passport.startBump')}</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(17,17,15,0.5)',
    justifyContent: 'flex-end',
  },
  backdropFill: { ...StyleSheet.absoluteFillObject },
  sheet: {
    backgroundColor: color.paper,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '90%',
    paddingBottom: space.xl,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: color.haze,
  },
  title: { ...t.heading, color: color.ink, flexShrink: 1 },
  body: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.lg },

  // Preview
  preview: {
    alignItems: 'center',
    backgroundColor: color.paperRaised,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.haze,
    paddingVertical: space.lg,
    paddingHorizontal: space.lg,
    gap: space.xs,
  },
  avatarWrap: {
    borderRadius: avatar.s72 / 2,
    borderWidth: 2,
    borderColor: color.haze,
    overflow: 'hidden',
    marginBottom: space.xs,
  },
  avatar: { width: avatar.s72, height: avatar.s72, borderRadius: avatar.s72 / 2 },
  avatarPlaceholder: { backgroundColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  avatarEmoji: { fontSize: 28 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  firstName: { ...t.title, fontSize: 20, color: color.ink, flexShrink: 1 },
  handle: { ...t.small, color: color.mute, fontFamily: 'Courier' },
  homeRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  homeText: { ...t.small, color: color.mute },
  interests: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, justifyContent: 'center', marginTop: space.xs },
  interestPill: {
    paddingHorizontal: space.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(10,61,74,0.08)',
  },
  interestText: { ...t.small, color: color.deep, fontSize: 12 },
  previewActions: { flexDirection: 'row', gap: space.sm, marginTop: space.md, alignSelf: 'stretch' },
  previewBtn: {
    flex: 1,
    flexDirection: 'row', paddingHorizontal: space.xs,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
  },
  followBtn: { backgroundColor: color.deep },
  followText: { ...t.bodyStrong, color: color.paper, fontSize: 14 },
  connectBtn: { borderWidth: 1, borderColor: color.deep },
  connectText: { ...t.bodyStrong, color: color.deep, fontSize: 14, flexShrink: 1 },

  // Option row
  optionRow: { flexDirection: 'row', gap: space.sm },
  option: { flex: 1, alignItems: 'center', gap: space.xs },
  optionActive: {},
  optionIcon: {
    width: avatar.s48,
    height: avatar.s48,
    borderRadius: avatar.s48 / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.paperRaised,
    borderWidth: 1,
    borderColor: color.haze,
  },
  optionIconActive: { backgroundColor: color.ink, borderColor: color.ink },
  optionLabel: { ...t.small, color: color.mute, fontSize: 11, textAlign: 'center' },
  optionLabelActive: { color: color.ink, fontWeight: '700' },

  // QR panel
  qrPanel: { alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  qrCaption: { ...t.small, color: color.mute, textAlign: 'center', paddingHorizontal: space.lg },

  // Bump panel
  bumpPanel: {
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  bumpTitle: { ...t.heading, color: color.ink },
  bumpNote: { ...t.small, color: color.mute, textAlign: 'center' },
  bumpStartBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingVertical: space.md,
    paddingHorizontal: space.xl,
    borderRadius: radius.pill,
    backgroundColor: color.deep,
    marginTop: space.sm,
  },
  bumpStartText: { ...t.bodyStrong, color: color.paper, fontSize: 14, flexShrink: 1 },
  bumpConfirmPrompt: { ...t.body, color: color.ink, textAlign: 'center', marginTop: space.xs },
  bumpConfirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingVertical: space.md,
    paddingHorizontal: space.xl,
    borderRadius: radius.pill,
    backgroundColor: color.signal,
    marginTop: space.xs,
  },
  bumpConfirmText: { ...t.bodyStrong, color: color.paper, fontSize: 14, flexShrink: 1 },
  bumpCancelBtn: { paddingVertical: space.sm, paddingHorizontal: space.lg },
  bumpCancelText: { ...t.bodyStrong, color: color.mute, fontSize: 14 },

  // Offscreen share-card capture target
  offscreen: { position: 'absolute', start: -10000, top: -10000, opacity: 0 },
});
