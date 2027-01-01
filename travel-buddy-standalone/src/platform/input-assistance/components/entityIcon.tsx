/**
 * Internal helper — maps a canonical EntityType / AssistanceType to a lucide
 * glyph. Icon-only (never a remote <Image>) so the input-assistance primitives
 * stay within the bare-image guard and render instantly with no network.
 */
import React from 'react';
import {
  Globe, MapPin, Sparkles, Users, PlaneTakeoff, Calendar, Hash, Languages,
  Tag, Compass, Search, Clock, CornerDownLeft, AlertCircle, Wand2, ListChecks,
} from 'lucide-react-native';
import type { EntityType, AssistanceType } from '../types/inputContext.ts';
import { icon as iconToken } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';

export function EntityIcon({
  entityType,
  size = iconToken.s22,
  tint = brand.ink,
}: {
  entityType?: EntityType;
  size?: number;
  tint?: string;
}) {
  switch (entityType) {
    case 'city':
    case 'country':
      return <Globe size={size} strokeWidth={2.2} color={tint} />;
    case 'neighborhood':
    case 'place':
    case 'hidden_gem':
      return <MapPin size={size} strokeWidth={2.2} color={tint} />;
    case 'user':
    case 'buddy':
      return <Users size={size} strokeWidth={2.2} color={tint} />;
    case 'trip':
      return <PlaneTakeoff size={size} strokeWidth={2.2} color={tint} />;
    case 'event':
    case 'plan':
      return <Calendar size={size} strokeWidth={2.2} color={tint} />;
    case 'hashtag':
      return <Hash size={size} strokeWidth={2.2} color={tint} />;
    case 'language':
      return <Languages size={size} strokeWidth={2.2} color={tint} />;
    case 'interest':
      return <Tag size={size} strokeWidth={2.2} color={tint} />;
    default:
      return <Sparkles size={size} strokeWidth={2.2} color={tint} />;
  }
}

/** Icon keyed by the assistance TYPE (used when there is no entity to key on). */
export function AssistanceTypeIcon({
  assistanceType,
  size = iconToken.s22,
  tint = brand.secondary,
}: {
  assistanceType: AssistanceType;
  size?: number;
  tint?: string;
}) {
  switch (assistanceType) {
    case 'completion':
      return <Search size={size} strokeWidth={2.2} color={tint} />;
    case 'recent':
      return <Clock size={size} strokeWidth={2.2} color={tint} />;
    case 'action':
      return <CornerDownLeft size={size} strokeWidth={2.2} color={tint} />;
    case 'correction':
      return <AlertCircle size={size} strokeWidth={2.2} color={tint} />;
    case 'validation':
      return <ListChecks size={size} strokeWidth={2.2} color={tint} />;
    case 'ai_suggestion':
      return <Wand2 size={size} strokeWidth={2.2} color={tint} />;
    case 'disambiguation':
      return <Compass size={size} strokeWidth={2.2} color={tint} />;
    default:
      return <Sparkles size={size} strokeWidth={2.2} color={tint} />;
  }
}
