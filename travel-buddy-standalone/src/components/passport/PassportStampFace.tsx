/**
 * PassportStampFace: one stamp as it lies in a passport, wherever the passport shows it (the sheet, the showcase and
 * the most recent one). A stamp with artwork, or with a print of its city, is drawn by UniversalStampArtwork as in
 * the rest of the app. One with neither gets the same struck plate as in the travel story, so it never has two faces.
 */
import React from 'react';
import type { PassportStamp } from '../../types/models.ts';
import { cityDesign } from '../../lib/cityStamps/catalog.ts';
import { UniversalStampArtwork } from '../stamps/UniversalStampArtwork.tsx';
import { StampPlate } from './StampPlate.tsx';

interface Props {
  stamp: PassportStamp;
  size: number;
  isOwner?: boolean;
  activeArtworkUrl?: string | null;
  thumbnailUrl?: string | null;
}

export function PassportStampFace({ stamp, size, isOwner, activeArtworkUrl, thumbnailUrl }: Props) {
  // A revoked stamp stays with the shared artwork, which draws it as locked.
  const bare = !activeArtworkUrl && !thumbnailUrl && !stamp.universalArtworkUrl && !stamp.locked && !cityDesign(stamp);
  if (bare) return <StampPlate label={stamp.label} sublabel={stamp.sublabel} size={size} place={stamp.kind === 'city'} />;
  return <UniversalStampArtwork isOwner={isOwner} activeArtworkUrl={activeArtworkUrl} thumbnailUrl={thumbnailUrl} stamp={stamp} size={size} showPendingLabel={false} />;
}
