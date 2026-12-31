/**
 * A switch in a browser is 40 by 20, and only that could be pressed. This gives the invisible box over it the size of
 * a finger, 44 by 44, without moving anything on the page, and draws the ink ring of the app around the switch that has
 * the keyboard, on a white band, so that it is seen on a dark page too. Put `webSwitch` on the Switch and the style
 * beside it; on a phone both are nothing. One that cannot be pressed is paler, as an iPhone draws it, but only after a
 * moment, so that a switch does not flicker while its choice is saved.
 */
import React from 'react';
import { Platform } from 'react-native';
import { brand } from '../../theme/brand.ts';

const WEB = Platform.OS === 'web';
const AT = '[data-roomy-switch]';
const CSS = `${AT}>input{inset:-12px -2px;width:44px;height:44px}`
  + `@supports selector(:has(*)){${AT}>input:focus-visible{outline:none}${AT}:has(>input:focus-visible){outline:2px solid ${brand.ink};outline-offset:3px;border-radius:10px;box-shadow:0 0 0 7px ${brand.paper}}`
  + `${AT}:has(>input:disabled){opacity:.5;transition:opacity .15s linear .4s}}`;

export const webSwitch = WEB ? { dataSet: { roomySwitch: 'yes' } } : null;
export const WebSwitchStyle = () => (WEB ? <style href="rumazi-switch" precedence="default">{CSS}</style> : null);
