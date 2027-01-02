/**
 * Stub for @maplibre/maplibre-react-native.
 *
 * The real package requires native camera/GL modules that are unavailable in
 * the jest-expo runner.  This stub exports null-render components so any
 * screen that imports from @maplibre/maplibre-react-native can be tested
 * without crashing the suite.
 */
import React from 'react';
import { Platform, View } from 'react-native';

export const Map = (_props: any) => <View testID="maplibre-map" />;
export const MapView = (_props: any) => <View testID="maplibre-map" />;
export const Camera = React.forwardRef((_props: any, _ref: any) => <View />);
/**
 * As the library draws it: a native view with the child in it, which gets every prop of the marker. On iOS that view is
 * one element for VoiceOver, a button whose name is `title` and whose value is `snippet`, and what lies in it is not
 * read. On Android it is a plain view whose child is read.
 */
export const Marker = ({ children, ...props }: any) => (Platform.OS === 'ios'
  ? <View {...props} testID="MLRNPointAnnotation" accessible accessibilityRole="button" accessibilityLabel={props.title || undefined} accessibilityValue={{ text: props.snippet || undefined }}>{children}</View>
  : <View {...props} testID="MLRNMarkerView">{children}</View>);
export const ShapeSource = (_props: any) => <View />;
export const SymbolLayer = (_props: any) => <View />;
export const CircleLayer = (_props: any) => <View />;

/**
 * The installed SDK (v11) exports `GeoJSONSource` plus a UNIFIED `Layer` with a
 * `type="fill"|"line"|"symbol"` prop — not the v10/rnmapbox
 * ShapeSource/FillLayer/LineLayer names. RouteMinimapView, RouteFullMapModal,
 * ActivityZone and CrowdFlowLine all use the v11 API, so without these two the
 * mock resolves them to `undefined` and every zone/flow renders nothing under
 * jest while passing silently. The ShapeSource/SymbolLayer/CircleLayer stubs
 * above are kept for older call sites.
 */
export const GeoJSONSource = (_props: any) => <View />;
export const Layer = (_props: any) => <View />;
export const FillLayer = (_props: any) => <View />;
export const LineLayer = (_props: any) => <View />;
export const UserLocation = (_props: any) => <View />;
export const PointAnnotation = (_props: any) => <View />;
export const MarkerView = (_props: any) => <View />;

Camera.displayName = 'Camera';

export default {
  Map,
  MapView,
  Camera,
  Marker,
  ShapeSource,
  SymbolLayer,
  CircleLayer,
  GeoJSONSource,
  Layer,
  FillLayer,
  LineLayer,
  UserLocation,
  PointAnnotation,
  MarkerView,
};
