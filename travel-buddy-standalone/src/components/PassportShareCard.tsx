import React from 'react';
import { StampArtwork } from './StampArtwork.tsx';
import type { PassportStamp } from '../types/models.ts';
import { View, Text, StyleSheet } from 'react-native';
import { initialsFor } from './ui/Avatar.tsx'; import { CachedImage } from './CachedImage.tsx'; import { avatarImageUri } from '../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { avatar } from '../theme/tokens.ts';
import { TILT_DEG, brand, corner, displayText, fitDisplay, voice } from '../theme/brand.ts';
import { primaryIdentityText, secondaryIdentityText } from '../lib/displayIdentity.ts';
import { PassportSecurityPattern } from './passport/PassportSecurityPattern.tsx';
import { TicketShape, TicketTear } from './ui/Ticket.tsx';
import { VerifiedStamp } from './ui/VerifiedStamp.tsx';

/** The picture has one size, whatever the phone it is made on: its words never grow with the text size of the owner. */
const WIDTH = 320;

export interface PassportShareCardProps {
  prints?: PassportStamp[];
  displayName: string | null;
  username: string | null;
  avatarUrl: string | null;
  tripCount: number;
  /** null while the stamps are unread: the picture then leaves them out instead of saying 0. */
  stampCount: number | null;
  tagline?: string | null;
  /** When true, renders a verified stamp badge next to the display name. */
  verified?: boolean;
}

/** The picture that goes out when a Passport is shared: a ticket on the ink of the cover, and the first stamps under it. */
export const PassportShareCard = React.forwardRef<View, PassportShareCardProps>(
  ({ prints = [], displayName, username, avatarUrl, tripCount, stampCount, tagline, verified }, ref) => {
    const name = primaryIdentityText({ displayName, username });
    const handle = secondaryIdentityText({ displayName, username });
    const portrait = avatarImageUri(avatarUrl);
    return (
      <View ref={ref} style={styles.card} collapsable={false}>
        <PassportSecurityPattern color="#4A4A52" size={420} />
        <View style={styles.ticket}>
          <View style={styles.holder}>
            <View style={styles.head}>
              <Text style={styles.brand} allowFontScaling={false}>Rumazi</Text>
              <Text style={styles.kind} allowFontScaling={false}>Passport</Text>
            </View>

            {portrait ? (
              <CachedImage source={{ uri: portrait }} style={styles.portrait} fallbackLabel="" />
            ) : (
              <View style={styles.noPortrait}>
                <TicketShape width={104} height={76} fill={brand.ink} tilted />
                <Text style={styles.initials} allowFontScaling={false}>{initialsFor(name)}</Text>
              </View>
            )}

            {/* Name + handle */}
            <View>
              <View style={styles.nameRow}>
                <Text style={[displayText(fitDisplay([name], WIDTH - 72 - (verified ? 28 : 0), 54, 27)), styles.name]} numberOfLines={2} allowFontScaling={false}>{name}</Text>
                {verified ? <VerifiedStamp size="md" /> : null}
              </View>
              {handle ? <Text style={styles.handle} allowFontScaling={false}>{handle}</Text> : null}
              {tagline ? <Text style={styles.tagline} numberOfLines={2} allowFontScaling={false}>{tagline}</Text> : null}
            </View>
          </View>
          <TicketTear ground={brand.ink} line={brand.ink} />
          <View style={styles.stats}>
            <Stat value={tripCount} label="Trips" />
            {stampCount === null ? null : <Stat value={stampCount} label="Stamps" />}
          </View>
        </View>

        {prints.length > 0 ? (
          <View style={styles.prints}>
            {prints.slice(0, 3).map((stamp, i) => (
              <StampArtwork key={stamp.id} stamp={stamp} size={88} rotate={[-5, 7, -3][i]} />
            ))}
          </View>
        ) : null}
        <Text style={styles.site} allowFontScaling={false}>rumazi.com</Text>
      </View>
    );
  },
);

PassportShareCard.displayName = 'PassportShareCard';

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statNum} allowFontScaling={false}>{value}</Text>
      <Text style={styles.statLabel} allowFontScaling={false}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: WIDTH, backgroundColor: brand.ink, borderRadius: corner.card, overflow: 'hidden', padding: 14, paddingBottom: 20 },
  ticket: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.orange },
  holder: { padding: 20, paddingBottom: 12, gap: 18 },
  head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  brand: { fontSize: 25, lineHeight: 30, fontWeight: '900', letterSpacing: -1.3, color: brand.ink },
  kind: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  portrait: { width: avatar.s96 + 16, height: 136, borderRadius: 24 },
  noPortrait: { width: 104, height: 92, alignItems: 'center', justifyContent: 'center' },
  initials: { ...displayText(38), position: 'absolute', color: brand.accent, transform: [{ rotate: TILT_DEG }] },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // A cut line would also cut the tails of its letters: room for them, given back below.
  name: { color: brand.ink, flexShrink: 1, paddingBottom: 8, marginBottom: -8 },
  handle: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.ink, marginTop: 4 },
  tagline: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.ink, marginTop: 8 },
  stats: { flexDirection: 'row', gap: 30, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 18 },
  stat: { flexDirection: 'row', alignItems: 'baseline', gap: 7 },
  statNum: { ...voice.code, fontSize: 42, lineHeight: 47, color: brand.ink, fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  prints: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, paddingTop: 22, paddingBottom: 4 },
  site: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.paper, textAlign: 'center', marginTop: 18 },
});
