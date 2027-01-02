/**
 * StampShareCard — export-safe stamp card for sharing.
 *
 * Privacy rules:
 *   - When visibility !== 'public', city/country labels are omitted and
 *     replaced with the category label only (e.g. "City stamp" not "Cebu").
 *   - Sublabel (typically year + country) is always shown when public.
 *   - Locked stamps cannot be shared — callers should not render this.
 *
 * Design: the ink of the passport cover with its woven rosette, the stamp struck
 * at the angle of the brand, and its name large underneath.
 * Sized for social sharing (320 × 410px by default).
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import {
  MapPin, Users, Gem, ShieldCheck, Crown, Ticket, Sparkles,
} from 'lucide-react-native';
import type { ComponentType } from 'react';
import type { PassportStamp } from '../types/models.ts';
import { resolveArtwork } from '../lib/stampArtworkResolver.ts';
import { STAMP_RARITY_LABELS, STAMP_RARITY_COLORS } from '../types/stampArtwork.ts';
import { useStampStyle } from '../hooks/useStampStyle.ts';
import { cityDesign } from '../lib/cityStamps/catalog.ts';
import { CityStampArtwork } from './stamps/CityStampArtwork.tsx';
import { StampSvgFrame } from './StampSvgFrame.tsx';
import { PassportSecurityPattern } from './passport/PassportSecurityPattern.tsx';
import { TILT_DEG, brand, corner, displayText, fitDisplay } from '../theme/brand.ts';
import { dot } from '../theme/tokens.ts';

type IconCmp = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

const ICON_MAP: Record<string, IconCmp> = {
  MapPin, Users, Gem, ShieldCheck, Crown, Ticket, Sparkles,
};

function resolveIcon(key: string): IconCmp {
  return ICON_MAP[key] ?? MapPin;
}

export type StampShareVisibility = 'public' | 'circle_only' | 'trip_crew' | 'private';

interface StampShareCardProps {
  isOwner?: boolean;
  stamp: PassportStamp;
  /** Controls whether city/country details are shown. */
  visibility?: StampShareVisibility;
  /** Card width. Default 320. */
  width?: number;
  username?: string | null;
  /**
   * Called once the artwork area is settled: the remote AI artwork loaded,
   * it failed (procedural fallback is rendered), or there is no remote
   * artwork at all. Lets capture flows wait before snapshotting the card.
   */
  onArtworkSettled?: () => void;
  onArtworkPending?: () => void;
}

export function StampShareCard(props: StampShareCardProps) {
  const { key, status, sharedStamp } = useStampStyle(props.stamp, props.isOwner && (props.visibility ?? 'public') === 'public');
  const loading = !!key && status === 'loading';
  // An account save can replace the remote image with a local illustration,
  // and a reset can put it back. Each change starts a fresh capture gate.
  const source = loading ? 'loading' : sharedStamp.universalArtworkUrl ?? 'illustration';
  return <StampShareFace {...props} key={sharedStamp.id + ':' + source} stamp={sharedStamp} loading={loading} />;
}

function StampShareFace({
  stamp,
  loading,
  visibility = 'public',
  width = 320,
  username,
  onArtworkSettled,
  onArtworkPending,
}: StampShareCardProps & { loading: boolean }) {
  React.useLayoutEffect(() => { onArtworkPending?.(); }, [onArtworkPending]);
  const art = resolveArtwork(stamp);
  const Icon = resolveIcon(art.iconKey);
  const [artFailed, setArtFailed] = useState(false);
  const isPublic = visibility === 'public';
  const city = isPublic ? cityDesign(stamp) : null;
  const hasRemoteArtwork = !loading && isPublic && !city?.scene && !stamp.personalStyle && Boolean(stamp.universalArtworkUrl);
  const showAiArtwork = hasRemoteArtwork && !artFailed;

  const settledRef = React.useRef(false);
  const settle = React.useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    onArtworkSettled?.();
  }, [onArtworkSettled]);

  // Settle once the procedural design is committed: either there was no
  // remote artwork at all, or the remote image failed and the fallback has
  // now rendered (this effect runs after that commit, avoiding a capture
  // race against a pre-rerender frame).
  React.useEffect(() => {
    if (!loading && (!hasRemoteArtwork || artFailed)) settle();
  }, [loading, hasRemoteArtwork, artFailed, settle]);
  const stampSize = Math.round(width * 0.5);
  const iconSize = Math.round(stampSize * 0.28);
  const rarityColor = STAMP_RARITY_COLORS[art.rarity];
  const rarityLabel = STAMP_RARITY_LABELS[art.rarity];
  const cardHeight = Math.round(width * 1.28);

  // Privacy: hide location when not public
  const displayLabel = isPublic ? stamp.label : art.categoryLabel;
  const displaySublabel = isPublic ? stamp.sublabel : undefined;
  const displayCaption = isPublic ? art.captionText : undefined;
  const kind = `${art.categoryLabel.slice(0, 1).toUpperCase()}${art.categoryLabel.slice(1).toLowerCase()} stamp`;
  const title = isPublic ? displayLabel : kind;

  return (
    <View style={[styles.card, { width, height: cardHeight }]}>
      <PassportSecurityPattern color="#4A4A52" size={Math.round(width * 1.35)} style={{ right: -width * 0.55, bottom: undefined, top: -width * 0.3 }} />

      {/* App branding, and how rare the stamp is */}
      <View style={styles.brandRow}>
        <Text style={styles.brandText} allowFontScaling={false}>Rumazi</Text>
        <View style={styles.rarityBadge}>
          <View style={[styles.rarityDot, { backgroundColor: rarityColor }]} />
          <Text style={styles.rarityText} allowFontScaling={false}>{rarityLabel}</Text>
        </View>
      </View>

      {/* Stamp artwork */}
      <View style={[styles.stampWrap, { height: stampSize + 24, transform: [{ rotate: TILT_DEG }] }]}>
        {showAiArtwork ? (
          <View
            style={{
              width: stampSize,
              height: stampSize,
              borderRadius: Math.round(stampSize / 8),
              overflow: 'hidden',
            }}
          >
            <Image
              source={{ uri: stamp.universalArtworkUrl }}
              style={{ width: '100%', height: '100%' }}
              contentFit="contain"
              cachePolicy="memory-disk"
              onLoad={settle}
              onError={() => setArtFailed(true)}
              accessibilityIgnoresInvertColors
              accessibilityLabel={`${art.categoryLabel} stamp artwork`}
            />
          </View>
        ) : city ? (
          <CityStampArtwork design={city} label={`${city.city} stamp`} personal={stamp.personalStyle ?? undefined} size={stampSize} />
        ) : (
        <View style={{ width: stampSize, height: stampSize, overflow: 'hidden' }}>
          <StampSvgFrame
            size={stampSize}
            shape={art.shape}
            borderStyle={art.borderStyle}
            borderWeight={art.borderWeight}
            accent={art.accent}
            background={art.background}
            pattern={art.pattern}
          />
          <View style={styles.stampContent} pointerEvents="none">
            <Icon size={iconSize} color={art.accent} strokeWidth={2} />
            <Text style={[styles.stampLabel, { color: art.accent, fontSize: Math.round(stampSize * 0.13) }]} numberOfLines={1}>
              {displayLabel}
            </Text>
            {displayCaption ? (
              <Text style={[styles.stampCaption, { color: art.accent, fontSize: Math.round(stampSize * 0.095) }]} numberOfLines={1}>
                {displayCaption}
              </Text>
            ) : null}
          </View>
        </View>
        )}
      </View>

      {/* Text block */}
      <View style={styles.textBlock}>
        <Text style={[displayText(fitDisplay([title], width - 48, 40, 22)), styles.displayLabel]} numberOfLines={2} allowFontScaling={false}>
          {title}
        </Text>
        <Text style={styles.displaySublabel} numberOfLines={1} allowFontScaling={false}>
          {isPublic ? [displaySublabel, kind].filter(Boolean).join(' · ') : 'Location details private'}
        </Text>
      </View>

      {/* Footer */}
      <View style={styles.footer}>
        {username ? <Text style={styles.footerName} numberOfLines={1} allowFontScaling={false}>@{username}</Text> : null}
        <Text style={styles.footerText} allowFontScaling={false}>rumazi.com</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: brand.ink, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'space-between', padding: 24, paddingBottom: 20 },
  brandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brandText: { fontSize: 24, lineHeight: 29, fontWeight: '900', letterSpacing: -1.2, color: brand.paper },
  rarityBadge: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  rarityDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2 },
  rarityText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  stampWrap: { alignItems: 'center', justifyContent: 'center' },
  stampContent: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 8 },
  stampLabel: { fontWeight: '800', textAlign: 'center', letterSpacing: -0.3 },
  stampCaption: { fontWeight: '600', textAlign: 'center' },
  textBlock: { gap: 2 },
  // A cut line would also cut the tails of its letters: room for them, given back below.
  displayLabel: { color: brand.paper, paddingBottom: 8, marginBottom: -6 },
  displaySublabel: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16 },
  footerName: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.accent },
  footerText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
});
