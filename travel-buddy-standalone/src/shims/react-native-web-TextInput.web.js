/**
 * Web stand-in for react-native-web's TextInput, for the same reason as react-native-web-Text.web.js: in a right-to-left
 * page an empty field would show its hint at the left. A field that says nothing starts at the right, as on a phone.
 */
import * as React from 'react';
import TextInput from 'react-native-web/dist/exports/TextInput/index.js';
import { isRTL } from '../i18n/core.ts';
import { textDirection } from '../i18n/direction.ts';

const RightToLeftTextInput = React.forwardRef((props, ref) => {
  const own = { textAlign: 'right', writingDirection: textDirection(props.value || props.defaultValue || props.placeholder) ?? 'rtl' };
  return <TextInput {...props} ref={ref} style={[own, props.style]} />;
});
RightToLeftTextInput.displayName = 'TextInput';
RightToLeftTextInput.State = TextInput.State;

export default isRTL() ? RightToLeftTextInput : TextInput;
