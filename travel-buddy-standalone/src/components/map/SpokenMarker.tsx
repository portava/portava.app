/**
 * The marker of the map library, with what a screen reader says for it. Every marker of the app is one of these; the
 * guard src/components/ui/__tests__/spokenMarkers.test.ts finds one that is not.
 *
 * On iOS the library draws a marker as a view of MapLibre Native (MLRNPointAnnotation, an MLNAnnotationView). That view
 * is itself the element VoiceOver stops at: a button whose name is the title of the annotation and whose value is its
 * subtitle. What lies in it is out of reach, so an accessibilityLabel in there is not spoken. The library fills the two
 * from `title` and `snippet`. They open no bubble: `annotationCanShowCallout` says yes only when the marker has a
 * Callout in it, and the app has none.
 * On Android the marker is a plain native view that does not know the two props. TalkBack reads what lies in it, so the
 * child keeps its own label, state and value. Give both the same words, from one constant.
 *
 * HIDING ONE. There is no way to do it on iOS from here. The library has no prop for it, and React Native puts
 * `accessible` and `accessibilityElementsHidden` on the view around the annotation, which the map takes out of it. So a
 * marker that is only an ornament has a true name too.
 *
 * ACTIVATING ONE, as read in the code and not tried on a phone with VoiceOver. Nothing in the library or in React
 * Native answers `accessibilityActivate` for the annotation. Then iOS sends a touch to the centre of the element. The
 * child is a subview of the annotation, so that touch lands on it, and React Native's touch handler cannot be stopped by
 * the tap recogniser of the annotation (RCTSurfaceTouchHandler, canBePreventedByGestureRecognizer). It is the way of a
 * finger. So the Pressable has to cover the centre of the marker. Its accessibilityActions stay out of reach on iOS.
 * The source of MapLibre Native is not part of the package, so what it does with the touch itself is not read here.
 */
import React from 'react';
import { Platform } from 'react-native';
import type { MarkerProps } from '@maplibre/maplibre-react-native';
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
const _ml: any = (() => { try { return require('@maplibre/maplibre-react-native'); } catch { return {}; } })();
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const { Marker } = _ml as typeof import('@maplibre/maplibre-react-native');

export interface SpokenMarkerProps extends Pick<MarkerProps, 'lngLat' | 'offset' | 'children'> {
  /** What the pin is called: the accessibilityLabel of what is drawn in it. Never more than the map shows. */
  name: string;
  /** What it says after its name: the text of the accessibilityValue in it. */
  value?: string | null;
  /** The accessibilityState in it. Not handed to the library, whose `selected` prop selects the annotation. */
  selected?: boolean;
  /** Drawn on top of every other marker, where two stand at one spot. */
  front?: boolean;
}

/**
 * Above every other marker on both platforms. iOS stacks markers by 90 minus their latitude, so up to 180, unless a
 * zIndex is given (MLRNPointAnnotation.m). Android takes it as the height of the view and has 0 for the others
 * (MLRNMarkerView.kt). A touch follows it on neither of them, but the order in which the markers came to the map
 * (UIKit's hit test; TouchTargetHelper of React Native). So what stands right behind has to go as well.
 */
const FRONT = { zIndex: 1000 };

export function SpokenMarker({ name, value, selected, front, lngLat, offset, children }: SpokenMarkerProps) {
  if (!Marker) return null;
  const spoken = Platform.OS === 'ios' ? { title: name, snippet: [value, selected && 'selected'].filter(Boolean).join(', ') || undefined } : null;
  return <Marker lngLat={lngLat} offset={offset} style={front ? FRONT : undefined} {...spoken}>{children}</Marker>;
}
