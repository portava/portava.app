/**
 * A hidden gem in a list: its photograph with the name on it, and under it what a traveler said and how sure that is.
 * A gem without a photograph lies on ink, with the mark of a gem on the ticket: the picture of its city would pass for it.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gem, Lock } from 'lucide-react-native';
import { brand, corner, displayText } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { verificationBadge, type HiddenGem } from '../../services/hiddenGems.ts';
import { codeWords } from '../../lib/codeWords.ts';
import { gemPriceWords } from '../../lib/gemWords.ts';
import { gemConfidenceIndicator, gemStateLabel } from '../../lib/gems/gemStateDisplay.ts';
import { CachedImage } from '../CachedImage.tsx';
import { HideCardMenu } from '../compass/HideCardMenu.tsx';
import type { HideableCard } from '../../services/hiddenChoices.ts';
import { VisibleRecommendation } from '../discovery/VisibleRecommendation.tsx';
import { PhotoShade } from '../events/PhotoShade.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { GemStateBadge } from './GemStateBadge.tsx';

/** `suggested`: not one of their saved gems. `label`: spoken in place of everything that is known about it. */
export function GemTile({ gem, onPress, suggested, label }: { gem: HiddenGem; onPress: () => void; suggested?: HideableCard; label?: string }) {
  const isProtected   = gem.sensitivityLevel === 'protected';
  const isApproximate = gem.coordsPrecision === 'approximate';
  const where = `${gem.neighborhood ? `${gem.neighborhood}, ` : ''}${gem.city}${isApproximate ? ' (approx)' : ''}`;
  const proof = [verificationBadge(gem.verificationLevel), gem.priceRange && gemPriceWords(gem.priceRange), `${gem.saveCount} saved`].filter(Boolean).join(' · ');

  return (
    <VisibleRecommendation item={gem.id} token={gem.recommendationId}>
      <Pressable
        accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.tile, pressed && s.pressed]}
        accessibilityLabel={label ?? [gem.name, codeWords(gem.category), isProtected && 'Protected', gemStateLabel(gem.gemState), gemConfidenceIndicator(gem.gemConfidence)?.label, where, gem.description, verificationBadge(gem.verificationLevel), gem.priceRange && gemPriceWords(gem.priceRange), `${gem.saveCount} saved`, ...gem.vibeTags.slice(0, 5).map((tag) => `#${tag}`)].filter(Boolean).join('. ')}
      >
        <View style={[s.picture, !gem.imageUrl && s.bare]}>
          {gem.imageUrl ? (
            <>
              <CachedImage source={{ uri: gem.imageUrl }} thumbnailWidth={900} style={StyleSheet.absoluteFill} resizeMode="cover" />
              <PhotoShade shade="foot" />
            </>
          ) : (
            <View style={s.mark}>
              <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} tilted /></View>
              <View><Gem size={30} strokeWidth={2.1} color={brand.ink} /></View>
            </View>
          )}
          <View style={s.kindRow}>
            <Text style={[s.where, !gem.imageUrl && s.onInk]}>{codeWords(gem.category)}</Text>
            {isProtected ? <View style={s.kindRow}><Lock size={15} strokeWidth={2.4} color={brand.paper} /><Text style={s.where}>Protected</Text></View> : null}
          </View>
          <Text style={s.name} numberOfLines={3}>{gem.name}</Text>
          <Text style={s.where}>{where}</Text>
        </View>

        {gem.description ? <Text style={s.words} numberOfLines={3}>{gem.description}</Text> : null}
        {/* §16 Hidden Gem Intelligence — calm state and confidence. Nothing when the payload has no gemState (degrade). */}
        <View style={s.fine}>
          <GemStateBadge state={gem.gemState} confidence={gem.gemConfidence} showConfidence ground="paper" />
          <Text style={s.proof}>{proof}</Text>
          {gem.vibeTags.length > 0 ? <Text style={s.tags} numberOfLines={1}>{gem.vibeTags.slice(0, 5).map((t) => `#${t}`).join('  ')}</Text> : null}
        </View>
      </Pressable>
      {suggested ? <HideCardMenu card={suggested} label={`Hide or mute from ${gem.name}`} style={s.menu} face={s.menuFace} tint={brand.ink} /> : null}
    </VisibleRecommendation>
  );
}

const s = StyleSheet.create({
  tile: { gap: 12 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.985 }] },
  picture: { minHeight: 330, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', padding: 22, gap: 5, backgroundColor: brand.ink },
  bare: { minHeight: 0, paddingTop: 26 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 26 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 7, columnGap: 12 },
  name: { ...displayText(33), color: brand.paper, marginRight: 12 },
  where: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper },
  onInk: { color: brand.accent },
  words: { fontSize: 18, lineHeight: 26, letterSpacing: -0.3, color: brand.ink, paddingHorizontal: 4 },
  fine: { gap: 4, paddingHorizontal: 4 },
  proof: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary, fontVariant: ['tabular-nums'] },
  tags: { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary },
  menu: { position: 'absolute', top: 12, right: 12 },
  menuFace: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
});
