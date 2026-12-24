/**
 * Web stand-in for react-native-web's Text (metro.config.js), so that a right-to-left page reads as it does on a phone.
 *
 * A browser lines each text up on the side of its own first letter: in an Arabic list every English name would stand at
 * the far end of its row. A phone uses the side where reading starts, and takes "right" for the other one.
 * In a left-to-right language this is react-native-web's own component.
 */
import * as React from 'react';
import Text from 'react-native-web/dist/exports/Text/index.js';
import InsideText from 'react-native-web/dist/exports/Text/TextAncestorContext';
import StyleSheet from 'react-native-web/dist/exports/StyleSheet';
import { isRTL } from '../i18n/core.ts';
import { textDirection } from '../i18n/direction.ts';

// Chromium knows it under its first name only.
const WHERE_THE_BOX_STARTS = globalThis.CSS?.supports?.('text-align', 'match-parent') ? 'match-parent' : '-webkit-match-parent';
/** "left" and "right" as a phone reads them; without either, the side where the box around the text starts. */
export function phoneAlignment(textAlign) {
  if (textAlign === 'right') return 'left';
  return textAlign === 'center' || textAlign === 'justify' ? textAlign : WHERE_THE_BOX_STARTS;
}

const RightToLeftText = React.forwardRef((props, ref) => {
  if (React.useContext(InsideText)) return <Text {...props} ref={ref} />;
  const { textAlign } = StyleSheet.flatten(props.style);
  // In the style and not as `dir`, with which the text's own margins would be counted from the wrong side.
  const direction = { writingDirection: textDirection(props.children) };
  return <Text {...props} ref={ref} style={[direction, props.style, { textAlign: phoneAlignment(textAlign) }]} />;
});
RightToLeftText.displayName = 'Text';

if (isRTL() && typeof document !== 'undefined') {
  // A browser centres what is inside a <button>, which is what a Pressable with that role becomes.
  const rule = document.createElement('style');
  rule.textContent = 'button { text-align: start }';
  document.head.appendChild(rule);
}

export default isRTL() ? RightToLeftText : Text;
