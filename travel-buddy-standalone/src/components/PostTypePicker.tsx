import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Camera, Gem, HelpCircle, Mail, PenLine, UtensilsCrossed, Video as VideoIcon } from 'lucide-react-native';
import { brand, TILT_DEG } from '../theme/brand.ts';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { wall, WayTile } from './WayTile.tsx';

export const POST_TYPES = [
  { id: 'post_update',     label: 'Post Update',    sub: 'Share what\'s happening.',         icon: PenLine },
  { id: 'ask_question',    label: 'Ask Question',   sub: 'Ask travelers nearby.',            icon: HelpCircle },
  { id: 'share_moment',    label: 'Share a Moment', sub: 'Capture a travel moment.',         icon: Camera },
  { id: 'share_postcard',  label: 'Share Postcard', sub: 'A photo from your trip.',          icon: Mail },
  { id: 'share_hidden_gem',label: 'Hidden Gem',     sub: 'Recommend a place.',               icon: Gem },
  { id: 'share_food_spot', label: 'Food Spot',      sub: 'Local food recommendation.',       icon: UtensilsCrossed },
  { id: 'share_highlight', label: 'Highlight',      sub: 'Photo or video up to 10s.',        icon: VideoIcon },
] as const;
export type PostTypeId = typeof POST_TYPES[number]['id'];

/** The first thing on the page: one large way in, and the others beside it at the size of what they are for. */
export function PostTypePicker({ onSelect, highlight }: {
  onSelect: (id: PostTypeId) => void;
  /** A Highlight has its own composer, which cannot post to a trip. */
  highlight: boolean;
}) {
  const way = (id: PostTypeId) => { const { label, sub, icon } = POST_TYPES.find(type => type.id === id)!; return { label, sub, icon, onPress: () => onSelect(id) }; };
  return (
    <View style={wall.wall}>
      <WayTile {...way('share_moment')} main scene="friends" />
      <View style={wall.row}>
        <WayTile {...way('post_update')} ground="ink" style={wall.wide} />
        <WayTile {...way('ask_question')} style={wall.narrow} />
      </View>
      <View style={wall.row}>
        <WayTile {...way('share_postcard')} style={[highlight ? wall.narrow : wall.wide, s.tall]}>
          <View style={s.card} pointerEvents="none"><CityPhoto scene="coast" shade="none" width={300} height={240} style={s.cardPhoto} /></View>
        </WayTile>
        {highlight ? <WayTile {...way('share_highlight')} ground="orange" style={wall.wide} /> : null}
      </View>
      <View style={wall.row}>
        <WayTile {...way('share_hidden_gem')} scene="boat" style={wall.wide} />
        <WayTile {...way('share_food_spot')} scene="dinner" style={wall.narrow} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  /** Room for the postcard above its name. */
  tall: { minHeight: 196 },
  /** A postcard in the corner, at the angle of the logo. */
  card: { position: 'absolute', top: 12, right: -12, width: 88, backgroundColor: brand.paper, padding: 5, borderRadius: 7, transform: [{ rotate: TILT_DEG }], shadowColor: brand.ink, shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 4 },
  cardPhoto: { height: 60, borderRadius: 3 },
});
