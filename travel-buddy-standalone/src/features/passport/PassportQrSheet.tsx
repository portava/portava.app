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
import { View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native'; import { Modal } from '../../components/ui/Modal.tsx';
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
  type LucideIcon,
} from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { SheetEnd } from '../../components/ui/SheetParts.tsx';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { PassportSecurityPattern } from '../../components/passport/PassportSecurityPattern.tsx';
import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { primaryIdentityText } from '../../lib/displayIdentity.ts';
import { PassportShareCard } from '../../components/PassportShareCard.tsx';
import { usePassportShare } from '../../hooks/usePassportShare.ts';
import { Pass } from './pass.tsx';
import { PassportQrCode } from './PassportQrCode.tsx';
import {
  buildQrPayload,
  buildShareUrls,
  type MinimalQrProjection,
} from './passportQrProjection.ts';
import { trackPassportShared } from './passportTelemetry.ts';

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

  const { cardRef, prints, share } = usePassportShare(username);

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

  // The pass is as wide as the sheet allows, and its code as large as a camera likes it.
  const { width: windowWidth } = useWindowDimensions();
  const pass = Math.min(windowWidth, 480) - 32;
  const code = Math.min(272, pass - 48);
  const name = primaryIdentityText({ name: projection.firstName, handle: projection.handle });
  const portrait = avatarImageUri(projection.avatarUrl);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={s.backdrop}>
        <Pressable style={s.backdropFill} onPress={close} onAccessibilityTap={close} accessibilityRole="button" accessibilityLabel="Dismiss" />
        <View style={s.sheet}>
          <PassportSecurityPattern color="#3C3C43" size={460} />
          {/* Header */}
          <View style={s.header}>
            <Text accessibilityRole="header" style={s.title}>Share Passport</Text>
            <Pressable onPress={close} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close" style={({ pressed }) => [s.close, pressed && s.pressed]}>
              <X size={22} color={brand.paper} strokeWidth={2.3} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
            {/* Minimal projection preview (§25 — nothing beyond these fields) */}
            <Pass
              width={pass} ground={brand.ink} name={name} verified={projection.verified} home={projection.homeCountry} portrait={portrait}
              handle={projection.firstName && projection.handle ? `@${projection.handle}` : null}
              words={projection.interests.slice(0, 5)}
              // Follow / Connect — what a scanner is offered (§25). Not on one's own passport: there they led nowhere.
              head={onFollow || onConnect ? (
                <View style={s.previewActions}>
                  {onFollow ? <SettingsButton tone="ink" icon={UserPlus} label="Follow" onPress={onFollow} style={s.previewButton} /> : null}
                  {onConnect ? <SettingsButton tone="paper" icon={Sparkles} label="Connect" onPress={onConnect} style={s.previewButton} /> : null}
                </View>
              ) : null}
            >
              {/* Panel. The code keeps a white ground on every side: without it a camera finds no edge. */}
              {panel === 'qr' ? (
                <View style={s.code}>
                  {payload ? <PassportQrCode value={payload} size={code} /> : null}
                  <Text style={s.caption}>
                    Scan to open this passport. Scanning always respects the owner&apos;s privacy settings.
                  </Text>
                </View>
              ) : (
                <BumpPanel state={bump} payload={payload} code={code} onStart={startBump} onConfirm={confirmBump} onCancel={cancelBump} />
              )}
            </Pass>

            {/* Four share options */}
            <View style={s.options}>
              <OptionButton label="QR" icon={QrIcon} active={panel === 'qr'} onPress={() => setPanel('qr')} />
              <OptionButton label="Share Link" icon={Share2} onPress={handleShare} />
              <OptionButton label={copied ? 'Copied' : 'Copy Link'} icon={copied ? Check : Copy} onPress={handleCopy} />
              <OptionButton label="Bump" icon={Radar} active={panel === 'bump'} onPress={startBump} />
            </View>
            <SheetEnd min={18} />
          </ScrollView>

          {/* Offscreen capture target for Share Link (reuses PassportShareCard). */}
          <View style={s.offscreen} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
            <PassportShareCard
              ref={cardRef}
              prints={prints}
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

function OptionButton({ label, active, onPress, icon: Icon }: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  icon: LucideIcon;
}) {
  return (
    <Pressable
      accessibilityState={{ selected: Boolean(active) }} aria-pressed={active}
      style={({ pressed }) => [s.option, pressed && s.pressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={[s.optionIcon, active && s.optionIconOn]}><Icon size={24} color={active ? brand.ink : brand.paper} strokeWidth={2.2} /></View>
      <Text style={s.optionLabel} maxFontSizeMultiplier={1.4}>{label}</Text>
    </Pressable>
  );
}

function BumpPanel({
  state,
  payload,
  code,
  onStart,
  onConfirm,
  onCancel,
}: {
  state: BumpState;
  payload: string;
  code: number;
  onStart: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <View style={s.bump}>
      <Text accessibilityRole="header" style={s.bumpTitle}>Bump to exchange</Text>
      <Text style={s.bumpNote}>
        Bump shows your code only after you confirm. Being nearby never reveals your profile on its own.
      </Text>

      {state === 'confirmed' ? (
        // No phone hands anything over by itself: the other person opens the passport by scanning the code. So it never says "shared".
        <View style={s.bumpCode}>
          {payload ? <PassportQrCode value={payload} size={code} /> : null}
          <Text style={s.bumpPrompt}>Now let the person you just met scan this code with their camera.</Text>
        </View>
      ) : state === 'awaiting' ? (
        <>
          <Text style={s.bumpPrompt}>Confirm the exchange with the person you just met?</Text>
          <SettingsButton tone="main" icon={Check} label="Confirm exchange" onPress={onConfirm} />
          <SettingsButton tone="quiet" label="Cancel" accessibilityLabel="Cancel bump" onPress={onCancel} />
        </>
      ) : (
        <SettingsButton tone="main" icon={Radar} label="Start Bump" onPress={onStart} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  backdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.6)', justifyContent: 'flex-end' },
  backdropFill: { ...StyleSheet.absoluteFillObject },
  sheet: {
    width: '100%', maxWidth: 480, alignSelf: 'center', maxHeight: '94%', backgroundColor: brand.ink, overflow: 'hidden',
    borderTopLeftRadius: corner.card + 4, borderTopRightRadius: corner.card + 4,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingLeft: 24, paddingRight: 16, paddingTop: 18, paddingBottom: 12 },
  title: { ...voice.section, flexShrink: 1, color: brand.paper },
  close: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  body: { paddingHorizontal: 16, gap: 22 },

  previewActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  previewButton: { flexGrow: 1 },
  code: { alignItems: 'center', gap: 6 },
  caption: { fontSize: 15, lineHeight: 21, fontWeight: '500', letterSpacing: -0.15, color: brand.secondary, textAlign: 'center', maxWidth: 320 },

  // Share options
  options: { flexDirection: 'row', gap: 6 },
  option: { flex: 1, alignItems: 'center', gap: 8, minHeight: 44 },
  optionIcon: { width: avatar.s64, height: avatar.s64, borderRadius: avatar.s64 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine },
  optionIconOn: { backgroundColor: brand.orange },
  optionLabel: { fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: -0.2, color: brand.paper, textAlign: 'center' },

  // Bump
  bump: { alignSelf: 'stretch', gap: 12, paddingTop: 8 },
  bumpTitle: { ...voice.section, color: brand.ink },
  bumpNote: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  bumpPrompt: { ...voice.card, color: brand.ink },
  bumpCode: { alignItems: 'center', gap: 6 },

  // Offscreen share-card capture target
  offscreen: { position: 'absolute', left: -10000, top: -10000, opacity: 0 },
});
