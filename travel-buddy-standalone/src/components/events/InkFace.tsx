/** A face on ink. The shared Avatar prints the initials of somebody without a picture on a black circle, which is lost there. */
import React from 'react';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';
import { withStorageParams } from '../CachedImage.tsx';
import { AvatarImage } from '../ui/DisplayMediaImage.tsx';

export function InkFace({ uri, user, size = avatar.s48 }: { uri?: string | null; user?: React.ComponentProps<typeof AvatarImage>['user']; size?: number }) {
  return <AvatarImage uri={uri ? withStorageParams(uri, 'width=100&quality=80') ?? undefined : undefined} user={user} size={size} bg={brand.inkLine} />;
}
