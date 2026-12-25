import { Platform } from 'react-native';
import { appLocale, isRTL } from '../../i18n/index.ts';

/**
 * A centred line of lettering in a drawn stamp. On Android react-native-svg sets the letters one by one, which leaves
 * Arabic unjoined; a line with a width of its own is laid out like any other text. Space between letters would tear
 * Arabic apart everywhere, and the squares of Korean, Chinese and Japanese and the stacked marks of Thai need none. `width` is how wide the line may get at its height in the drawing.
 */
export function centredLine(centre: number, width: number, letterSpacing?: number) {
  if (!isRTL()) return { x: centre, textAnchor: 'middle', letterSpacing: /^(ko|zh|ja|th)$/.test(appLocale()) ? undefined : letterSpacing } as const;
  return Platform.OS === 'android'
    ? { x: centre - width / 2, inlineSize: width, textAnchor: 'middle' } as const
    : { x: centre, textAnchor: 'middle' } as const;
}
