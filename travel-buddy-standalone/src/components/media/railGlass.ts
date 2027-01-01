/**
 * The buttons in the rail of a full-screen picture. Each stands on a round piece of dark glass of its own, so the picture
 * shows between them and no box runs down its edge. A count stands in the same glass, beside its icon: the button then
 * grows into the picture and its right edge stays in line with the others.
 */
import { StyleSheet } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';

export const railGlass = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 44,
    minHeight: 44,
    gap: 4,
    borderRadius: avatar.s44 / 2,
    backgroundColor: 'rgba(20,20,22,0.62)', // census-media §31.12: white icons and counts clear their limits on it over a white frame
  },
  /** Stamped or saved: `signal` needs a darker ground than white does. */
  buttonOn: { backgroundColor: 'rgba(20,20,22,0.82)' },
  counted: { paddingLeft: 11, paddingRight: 12 },
  count: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2, color: brand.paper },
});
