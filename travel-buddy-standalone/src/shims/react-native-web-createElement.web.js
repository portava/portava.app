/**
 * Web stand-in for react-native-web's createElement (metro.config.js). Icons are drawn with it, and they do not say in
 * which direction their screen runs: "start" on an icon would be the left in a right-to-left page too.
 * In a left-to-right language this is react-native-web's own function.
 */
import createElement from 'react-native-web/dist/exports/createElement/index.js';
import { isRTL } from '../i18n/core.ts';

const RIGHT_TO_LEFT = { writingDirection: 'rtl' };
const createMirrored = (component, props, options) => createElement(component, props, options ?? RIGHT_TO_LEFT);

export default isRTL() ? createMirrored : createElement;
