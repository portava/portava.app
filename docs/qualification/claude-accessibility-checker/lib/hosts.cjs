'use strict';
/** What package components are to assistive technology. These are assumptions about React Native and Expo, listed in the README. */
const PRESS = /^(Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|TouchableNativeFeedback|RectButton|BorderlessButton|BaseButton)$/;
const RN = /^(react-native|react-native-gesture-handler|react-native-reanimated|react-native-safe-area-context|react-native-web)$/;
const ICONS = /^(lucide-react-native|@expo\/vector-icons.*|react-native-svg|react-native-vector-icons.*)$/;

function host(mod, name) {
  if (RN.test(mod)) {
    if (PRESS.test(name)) return { type: 'press', group: true, container: true };
    if (name === 'Button') return { type: 'button', role: 'button', nameProp: 'title', group: true };
    if (name === 'Switch') return { type: 'switch', role: 'switch', group: true };
    if (name === 'TextInput') return { type: 'input', role: 'text field', group: true };
    if (name === 'Text') return { type: 'text', group: true, container: true };
    if (name === 'Image') return { type: 'image' };
    if (name === 'ActivityIndicator') return { type: 'spinner' };
    if (name === 'Modal') return { type: 'modal', container: true };
    if (name === 'RefreshControl' || name === 'StatusBar') return { type: 'nothing' };
    if (name === 'GestureDetector') return { type: 'gesture', container: true };
    return { type: 'view', container: true };
  }
  if (mod === 'react') return { type: 'view', container: true };
  if (ICONS.test(mod)) return { type: 'icon' };
  if (mod === 'expo-image') return { type: 'image' };
  if (/^(expo-linear-gradient|expo-blur|react-native-draggable-flatlist|react-native-keyboard-controller)$/.test(mod)) return { type: 'view', container: true };
  if (mod === '@react-native-community/slider') return { type: 'slider', role: 'adjustable', group: true };
  if (mod === '@react-native-community/datetimepicker') return { type: 'native-picker', role: 'native picker', group: true };
  if (mod === 'expo-router' && name === 'Link') return { type: 'link', role: 'link', group: true, container: true };
  if (mod === 'expo-router' || mod === 'expo-status-bar' || mod === 'expo-av') return { type: 'nothing', container: mod === 'expo-router' };
  return { type: 'unknown' };
}

module.exports = { host, PRESS };
