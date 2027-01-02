/**
 * A stamp by itself: what the page of a stamp, the sheet of the collection and the one in the Passport are made of.
 *
 *   StampFront     the stamp, huge and struck at the angle of the brand, on the ink of the passport; its name and story
 *   StampTicket    where, when, how and how sure, printed as on a boarding pass
 *   StampRevoked   a stamp that no longer counts
 *   stampSheet     how the same page rises over a list
 *   audience       the three who may see it, side by side; each page keeps its own buttons and draws AudienceMark in them
 *
 * These draw only. What may be changed, shared or opened stays with the page.
 */
import React from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { Ban, Globe, Lock, Users, type LucideIcon } from 'lucide-react-native';
import type { StampVerification } from '../../types/models.ts';
import { VERIFICATION_META } from '../../features/passport/stampVerificationPresentation.ts';
import { cityCode } from '../../lib/visuals/cityPhotos.ts';
import { RARITY_LABEL, type StampRarity } from '../../lib/stampRarity.ts';
import { brand, corner, displayText, displayWidth, voice } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import { DANGER, DANGER_GROUND } from '../ui/formKit.tsx';
import { PassportSecurityPattern } from '../passport/PassportSecurityPattern.tsx';
import { TicketTear } from '../ui/Ticket.tsx';

/** As large as the page allows: a stamp fills most of a phone, and stays a stamp on a wide screen. */
export function useStampSize(room = 0, most = 296) {
  const { width } = useWindowDimensions();
  return Math.round(Math.min(most, Math.min(width, 560) * 0.72 - room));
}

interface StampFrontProps {
  /** The stamp itself, turned by TILT. */
  children: React.ReactNode;
  name: string;
  rarity?: StampRarity | null;
  /** What it is for, in the words of the catalog. */
  story?: string | null;
  /** Room for the clock and the buttons above. */
  top?: number;
  /** Below the story, still on ink. */
  foot?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export function StampFront({ children, name, rarity, story, top = 0, foot, style }: StampFrontProps) {
  const { width: screen, fontScale } = useWindowDimensions();
  const [width, setWidth] = React.useState(Math.min(screen, 560));
  // The longest word decides: a name breaks between its words, never inside one.
  const longest = Math.max(...name.split(/\s+/).map(displayWidth));
  const size = Math.round(Math.max(26, Math.min(50, (width - 48) / longest)) / Math.max(1, Math.min(fontScale, 1.3)));
  return (
    <View style={[s.front, { paddingTop: top }, style]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <PassportSecurityPattern color="#4A4A52" size={Math.min(620, width * 1.4)} style={s.rosette} />
      <View style={s.art}>{children}</View>
      <Text accessibilityRole="header" style={[displayText(size), s.name]} numberOfLines={3}>{name}</Text>
      {rarity ? <Text style={s.rarity}>{RARITY_LABEL[rarity]} stamp</Text> : null}
      {story ? <Text style={s.story}>{story}</Text> : null}
      {foot}
    </View>
  );
}

interface StampTicketProps {
  city?: string | null;
  country?: string | null;
  earnedAt: string;
  how: string;
  verification: StampVerification;
  /** The page behind the ticket, which shows through the bites of its tear line. */
  ground?: string;
  style?: StyleProp<ViewStyle>;
}

export function StampTicket({ city, country, earnedAt, how, verification, ground = brand.ink, style }: StampTicketProps) {
  const place = [city, country].filter(Boolean).join(', ');
  const { Icon, color, label } = VERIFICATION_META[verification];
  // The code, the flight and the year stand on one line; a narrow phone gets smaller print, not a cut year.
  const narrow = useWindowDimensions().width < 350;
  return (
    <View style={[s.ticket, style]}>
      <View style={s.ticketBody}>
        <View style={s.codeRow}>
          {/* Large print of what stands in words right below, so a screen reader hears it once. */}
          {place ? (
            <>
              <Text style={[s.code, narrow && s.codeSmall]} maxFontSizeMultiplier={1.3} aria-hidden>{cityCode(city ?? country)}</Text>
              <View style={s.flight}><View style={s.dot} /><View style={s.dash} /></View>
            </>
          ) : null}
          <Text style={[s.code, narrow && s.codeSmall, s.year]} maxFontSizeMultiplier={1.3} aria-hidden>{new Date(earnedAt).getFullYear()}</Text>
        </View>
        <View style={s.cells}>
          {place ? <Cell label="Location" value={place} /> : null}
          <Cell label="Earned" value={new Date(earnedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })} />
        </View>
      </View>
      <TicketTear ground={ground} line="#C9CAD1" />
      <View style={[s.cells, s.stub]}>
        <Cell label="How earned" value={how} />
        {/* Glyph and word, never colour alone (§27): it reads correctly in greyscale and to a screen reader. */}
        <View style={s.cell} testID={`stamp-verification-${verification}`}>
          <Text style={s.cellLabel}>Verification</Text>
          <View style={s.mark}>
            <Icon size={17} color={color} strokeWidth={2.6} />
            <Text style={[s.cellValue, s.markText, { color }]}>{label}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.cell}>
      <Text style={s.cellLabel}>{label}</Text>
      <Text style={s.cellValue}>{value}</Text>
    </View>
  );
}

export function StampRevoked() {
  return (
    <View style={s.revoked}>
      <Ban size={20} color={DANGER} strokeWidth={2.3} />
      <Text style={s.revokedText}>This stamp has been revoked.</Text>
    </View>
  );
}

/** The page of a stamp as a sheet: nearly as tall as the screen, so that the stamp keeps its size. */
export const stampSheet = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(20,20,22,0.62)', justifyContent: 'flex-end' },
  sheet: {
    width: '100%', maxWidth: 560, maxHeight: '94%', alignSelf: 'center', overflow: 'hidden', backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card,
  },
  close: {
    position: 'absolute', right: 16, top: 16, zIndex: 10, width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: brand.inkLine,
  },
  /** What stands on paper under the ink. */
  page: { paddingHorizontal: 20, paddingTop: 24, gap: 14 },
  heading: { ...voice.section, color: brand.ink, marginTop: 14 },
});

/** The switch of a stamp's page. A browser asks for the knob of one that is on by a name of its own. */
export const switchLook = {
  trackColor: { false: '#D8D9DF', true: brand.orange }, thumbColor: '#FFFFFF', ios_backgroundColor: '#D8D9DF',
  ...(Platform.OS === 'web' ? { activeThumbColor: '#FFFFFF' } : null),
};

const AUDIENCE_ICON: Record<string, LucideIcon> = { public: Globe, friends_only: Users, private: Lock };

/** The inside of one of the three buttons. While its choice is on the way to the server it turns. */
export function AudienceMark({ value, label, on, pending = false }: { value: string; label: string; on: boolean; pending?: boolean }) {
  const Icon = AUDIENCE_ICON[value] ?? Lock;
  return (
    <>
      <View style={s.audienceIcon}>
        {pending ? <ActivityIndicator size="small" color={on ? brand.accent : brand.ink} /> : <Icon size={22} strokeWidth={2.2} color={on ? brand.accent : brand.ink} />}
      </View>
      <Text style={[s.audienceText, on && s.audienceTextOn]}>{label}</Text>
    </>
  );
}

export const audience = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, width: '100%' },
  button: {
    flexGrow: 1, flexBasis: 92, minHeight: 92, borderRadius: corner.tile, backgroundColor: brand.soft,
    alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, padding: 14,
  },
  on: { backgroundColor: brand.ink },
  off: { opacity: 0.5 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
});

const s = StyleSheet.create({
  front: { backgroundColor: brand.ink, overflow: 'hidden', paddingHorizontal: 24, paddingBottom: 26 },
  rosette: { right: '-30%', bottom: undefined, top: -90 },
  art: { alignItems: 'center', paddingTop: 26, paddingBottom: 34 },
  name: { color: brand.paper },
  rarity: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.accent, marginTop: 8 },
  story: { fontSize: 18, lineHeight: 26, fontWeight: '500', letterSpacing: -0.3, color: '#E4E4E8', marginTop: 10, maxWidth: 520 },
  ticket: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.paper },
  ticketBody: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8, gap: 12 },
  codeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14 },
  code: { ...voice.code, fontSize: 44, lineHeight: 46, letterSpacing: -2, color: brand.ink },
  codeSmall: { fontSize: 37, lineHeight: 40, letterSpacing: -1.7 },
  year: { color: brand.strong, fontVariant: ['tabular-nums'] },
  flight: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 20 },
  dot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.orange },
  dash: { flex: 1, borderTopWidth: 2, borderStyle: 'dashed', borderColor: '#C9CAD1' },
  cells: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 14 },
  stub: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 },
  cell: { flexGrow: 1, flexBasis: 128, gap: 1 },
  cellLabel: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.1, color: brand.secondary },
  cellValue: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  markText: { flexShrink: 1 },
  revoked: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: corner.tile, backgroundColor: DANGER_GROUND, padding: 16 },
  revokedText: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: DANGER },
  audienceIcon: { height: 24, justifyContent: 'center' },
  audienceText: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  audienceTextOn: { color: brand.paper },
});
