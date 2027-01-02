/**
 * WallObjectRenderer — dispatches a WallProjection to its DISTINCT renderer
 * (Wall spec §6/§7/§29).
 *
 * The whole point of the discriminated `objectType` is that the feed is not a
 * uniform stack of identical cards: a Postcard, a video, a Shared Moment and a
 * plain Post each get their own presentation here. An unknown object type
 * renders nothing rather than crashing the feed (spec §40).
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { CalendarClock, Handshake, Plane, type LucideIcon } from 'lucide-react-native';
import { color, space, icon } from '../../../theme/tokens.ts'; import { brand } from '../../../theme/brand.ts';
import { TicketTear } from '../../../components/ui/Ticket.tsx';
import { SocialPostWallItem } from './objects/SocialPostWallItem.tsx';
import { VideoWallItem } from './objects/VideoWallItem.tsx';
import { PostcardWallItem } from './objects/PostcardWallItem.tsx';
import { SharedMomentWallItem } from './objects/SharedMomentWallItem.tsx';
import { DiscoveryWallItem } from './objects/DiscoveryWallItem.tsx';
import {
  ActorByline,
  ContextualActionChips,
  PlaceLine,
  WallPostText,
} from './objects/wallItemShared.tsx';
import { ContextThreadView } from './ContextThreadView.tsx';
import type {
  ContextualOpportunityProjection,
  SocialUpdateProjection,
  WallProjection,
} from '../types/wallProjection.ts';

const OPPORTUNITY_LABEL: Record<ContextualOpportunityProjection['opportunityKind'], string> = {
  buddy_dispatch: 'Buddy on the move',
  buddy_around: 'Buddy around',
  event: 'Happening',
  trip_signal: 'Trip signal',
};

const OPPORTUNITY_ICON: Record<ContextualOpportunityProjection['opportunityKind'], LucideIcon> = {
  buddy_dispatch: Handshake,
  buddy_around: Handshake,
  event: CalendarClock,
  trip_signal: Plane,
};

/** Light social text/update — kept deliberately airy for feed rhythm (§7). */
function SocialUpdateWallItem({ projection }: { projection: SocialUpdateProjection }) {
  return (
    <View style={s.update} testID={`wall-item-${projection.objectType}`}>
      <ActorByline
        actor={projection.actor}
        publishedAt={projection.publishedAt}
        experienceAt={projection.experienceAt}
      />
      <WallPostText projection={projection} lines={5} style={s.updateText} />
      <PlaceLine projection={projection} />
      <ContextualActionChips projection={projection} />
      {projection.contextThread ? (
        <ContextThreadView thread={projection.contextThread} projection={projection} />
      ) : null}
    </View>
  );
}

/** A sparingly-surfaced opportunity — Buddy/event/trip signal (§19). */
function ContextualOpportunityWallItem({
  projection,
}: {
  projection: ContextualOpportunityProjection;
}) {
  const Icon = OPPORTUNITY_ICON[projection.opportunityKind] ?? CalendarClock;
  return (
    <View style={s.opportunity} testID={`wall-item-${projection.objectType}`}>
      <View style={s.opportunityHead}>
        <Icon size={icon.s22} strokeWidth={2.2} color={color.deep} />
        <Text style={s.opportunityTag}>{OPPORTUNITY_LABEL[projection.opportunityKind]}</Text>
      </View>
      <TicketTear ground={color.paper} line="#B9BBC2" />
      <View style={s.opportunityBody}>
      <ActorByline
        actor={projection.actor}
        publishedAt={projection.publishedAt}
        experienceAt={projection.experienceAt}
        accent
      />
      {projection.text ? (
        <Text style={s.opportunityText} numberOfLines={4}>
          {projection.text}
        </Text>
      ) : null}
      <PlaceLine projection={projection} />
      <ContextualActionChips projection={projection} />
      {projection.contextThread ? (
        <ContextThreadView thread={projection.contextThread} projection={projection} onSoft />
      ) : null}
      </View>
    </View>
  );
}

export function WallObjectRenderer({ projection }: { projection: WallProjection }) {
  switch (projection.objectType) {
    case 'social_post':
      return <SocialPostWallItem projection={projection} />;
    case 'video':
      return <VideoWallItem projection={projection} />;
    case 'postcard':
      return <PostcardWallItem projection={projection} />;
    case 'shared_moment':
      return <SharedMomentWallItem projection={projection} />;
    case 'discovery':
      return <DiscoveryWallItem projection={projection} />;
    case 'social_update':
      return <SocialUpdateWallItem projection={projection} />;
    case 'contextual_opportunity':
      return <ContextualOpportunityWallItem projection={projection} />;
    default:
      // Unknown / future object type — never crash the feed.
      return null;
  }
}

const s = StyleSheet.create({
  update: { backgroundColor: color.paperRaised },
  updateText: { fontSize: 22, lineHeight: 29, fontWeight: '700', letterSpacing: -0.55, color: color.ink, marginTop: space.md },
  // A ticket: something to go to, told by a person.
  opportunity: { backgroundColor: brand.soft, borderRadius: space.xl, overflow: 'hidden' },
  opportunityHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56, paddingLeft: space.lg, paddingRight: 64, paddingTop: space.md },
  opportunityTag: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: color.deep, flexShrink: 1 },
  opportunityBody: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.lg },
  opportunityText: { fontSize: 20, lineHeight: 27, fontWeight: '600', letterSpacing: -0.4, color: color.ink, marginTop: space.md },
});
