/**
 * How a suggestion looks, wherever one is offered: a clear picture or mark in a fixed
 * column, the name in strong print and one quiet line under it. The same row as in the
 * search of Discovery and in the place picker, so that a list under a field needs no
 * learning. No line between the rows, no ring around the mark.
 */
import { StyleSheet } from 'react-native';
import { avatar, color, radius, space } from '../../../theme/tokens.ts';
import { brand } from '../../../theme/brand.ts';

export const rowLook = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingVertical: 9, paddingHorizontal: space.md, borderRadius: 18 },
  rowActive: { backgroundColor: brand.soft },
  leading: { width: avatar.s46, minHeight: avatar.s46, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, minWidth: 0 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  subtitle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: color.mute, marginTop: 1 },
  section: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.45, color: brand.ink, paddingHorizontal: space.md, paddingTop: space.lg, paddingBottom: space.xs },
  tag: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: brand.soft },
  tagText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.15, color: brand.ink },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.2, color: color.mute },
});
