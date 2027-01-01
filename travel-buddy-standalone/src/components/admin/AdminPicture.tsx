/** Pictures that staff decide about. They stand in the pages because they are what is judged, never as decoration. */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Image as ImageIcon, type LucideIcon } from 'lucide-react-native';
import { CachedImage } from '../CachedImage.tsx';
import { brand } from '../../theme/brand.ts';

/** Before the words of a row, and an icon where there is no picture. */
export function AdminThumb({ uri, icon: Icon = ImageIcon }: { uri?: string | null; icon?: LucideIcon }) {
  return uri
    ? <CachedImage source={{ uri }} style={s.thumb} resizeMode="cover" fallbackLabel="" />
    : <View style={[s.thumb, s.none]}><Icon size={24} color={brand.ink} strokeWidth={2.1} /></View>;
}

/** The whole of it, with nothing cut off, in the sheet where it is judged. */
export function AdminPicture({ uri, label }: { uri: string; label: string }) {
  return <CachedImage source={{ uri }} style={s.picture} resizeMode="contain" accessibilityLabel={label} />;
}

const s = StyleSheet.create({
  thumb: { width: 60, height: 60, borderRadius: 16, overflow: 'hidden' },
  none: { alignItems: 'center', justifyContent: 'center' },
  picture: { width: '100%', height: 260, borderRadius: 20, overflow: 'hidden', backgroundColor: brand.soft },
});
