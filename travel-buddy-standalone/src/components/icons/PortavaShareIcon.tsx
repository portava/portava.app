/**
 * PortavaShareIcon — the single custom Portava symbol for content sharing:
 * both the share actions themselves (posts, media, trips, events, places,
 * stamps, etc.) and the settings that govern them (e.g. the post owner's
 * Allow/Disable Sharing toggle).
 *
 * It does NOT cover Safe Return live-location sharing, which is a safety
 * broadcast rather than content sharing and deliberately keeps a generic
 * Lucide glyph — see the note in components/safeReturn/ActiveSafeReturnCard.
 *
 * "Modern Open Connected" (v5): an almost-complete circular loop with a
 * lower-right opening, whose inner curve flows directly into a tapered arrow
 * pointing upper-right — sharing, forward movement, and passing content to
 * someone else. This is an original Portava vector, not a stock icon-library
 * glyph; it must not be composed from a generic circle + arrow + external-link
 * icon.
 *
 * The v5 geometry is a single closed outline traced from the brand art, so it
 * is one `M...Z` subpath filled with `evenodd` (earlier revisions were a
 * two-subpath ring + arrow compound). It is a polyline rather than beziers —
 * intentional, and visually indistinguishable at the 13–26px sizes used
 * in-product.
 *
 * The delivered trace carried 504 nodes; it is stored here Ramer-Douglas-Peucker
 * simplified to 170 at a 0.02-unit tolerance (0.08% of the 24-unit viewBox).
 * That was verified to be silhouette-preserving by rasterising both variants at
 * 16/20/24/32px: worst-case single-pixel coverage change 2.7%, mean 0.1%, with
 * all deltas confined to antialiased edge pixels. Do not re-simplify past this
 * tolerance without repeating that check.
 *
 * Keep the `d` path in sync with assets/icons/portava-share.svg. The unmodified
 * delivered trace is archived at assets/share-icon.svg for reference only — it
 * is not imported by any code. Do not duplicate or fork the path elsewhere, and
 * do not add a second React component for this mark: PortavaShareIcon is the
 * only production content-share icon.
 *
 * Use PortavaShareIcon directly only when you need bespoke layout control;
 * for a standard tappable share affordance, prefer
 * `components/share/PortavaShareButton.tsx`, which wraps this icon with the
 * shared touch target, pressed feedback, and accessibility props.
 */
import React from 'react';
import { Platform } from 'react-native';
import Svg, { Path } from 'react-native-svg';

export const PORTAVA_SHARE_PATH =
  'M 10.88 3.99 L 10.11 4.14 L 9.53 4.30 L 8.70 4.62 L 8.08 4.95 L 7.12 5.57 L 6.73 5.88 L 6.02 6.58 L 5.54 7.14 L 5.01 7.94 L 4.68 8.55 L 4.39 9.26 L 4.11 10.14 L 3.88 11.35 L 3.84 11.88 L 3.86 12.51 L 3.94 13.26 L 4.18 14.34 L 4.47 15.18 L 4.92 16.11 L 5.20 16.54 L 5.79 17.17 L 6.45 17.63 L 7.03 17.86 L 7.57 17.96 L 8.19 17.96 L 8.54 17.92 L 8.84 17.84 L 9.57 17.53 L 10.02 17.26 L 10.70 16.68 L 11.45 15.96 L 14.08 13.22 L 14.71 12.61 L 14.75 12.62 L 14.76 12.71 L 14.60 13.93 L 14.59 14.10 L 14.63 14.33 L 14.75 14.53 L 15.02 14.77 L 15.11 14.79 L 15.41 14.77 L 15.62 14.71 L 15.85 14.52 L 15.98 14.27 L 16.05 13.94 L 16.52 10.67 L 16.53 10.22 L 16.45 9.87 L 16.28 9.71 L 16.03 9.59 L 15.87 9.56 L 15.55 9.59 L 14.83 9.73 L 12.60 10.07 L 11.76 10.27 L 11.53 10.48 L 11.42 10.80 L 11.43 10.99 L 11.49 11.17 L 11.53 11.26 L 11.71 11.46 L 11.86 11.53 L 12.00 11.55 L 13.38 11.47 L 13.44 11.48 L 13.38 11.57 L 13.21 11.76 L 12.09 12.75 L 11.11 13.58 L 9.72 14.69 L 9.05 15.12 L 8.69 15.28 L 8.35 15.37 L 8.17 15.40 L 7.61 15.41 L 7.35 15.38 L 7.16 15.32 L 6.78 15.13 L 6.49 14.93 L 6.20 14.66 L 5.94 14.34 L 5.71 13.98 L 5.53 13.62 L 5.36 13.13 L 5.27 12.70 L 5.25 12.36 L 5.24 11.90 L 5.27 11.45 L 5.41 10.63 L 5.69 9.75 L 5.99 9.09 L 6.39 8.43 L 6.66 8.05 L 7.20 7.43 L 7.93 6.77 L 8.72 6.24 L 9.64 5.79 L 10.51 5.52 L 11.53 5.33 L 11.85 5.30 L 12.96 5.33 L 14.06 5.53 L 14.75 5.74 L 15.58 6.13 L 16.37 6.63 L 16.91 7.07 L 17.25 7.40 L 17.94 8.20 L 18.31 8.78 L 18.81 9.84 L 19.06 10.57 L 19.24 11.50 L 19.27 12.31 L 19.18 13.41 L 19.08 13.87 L 18.73 14.93 L 18.56 15.34 L 18.28 15.85 L 18.01 16.27 L 17.63 16.75 L 17.13 17.29 L 16.52 17.87 L 15.97 18.24 L 15.42 18.56 L 14.45 19.00 L 13.74 19.19 L 13.20 19.29 L 11.76 19.37 L 11.66 19.41 L 11.47 19.59 L 11.35 20.01 L 11.37 20.20 L 11.52 20.46 L 11.71 20.60 L 12.06 20.65 L 12.62 20.65 L 13.30 20.60 L 13.67 20.54 L 14.98 20.23 L 15.86 19.86 L 16.60 19.45 L 17.10 19.11 L 17.90 18.45 L 18.62 17.72 L 19.07 17.15 L 19.47 16.52 L 19.89 15.68 L 20.22 14.82 L 20.41 14.16 L 20.55 13.45 L 20.64 12.73 L 20.65 12.02 L 20.60 11.28 L 20.30 9.78 L 20.03 9.02 L 19.72 8.34 L 19.19 7.50 L 18.70 6.84 L 17.95 6.04 L 17.43 5.60 L 16.62 5.04 L 16.14 4.77 L 15.48 4.46 L 14.77 4.22 L 13.72 3.99 L 12.79 3.86 L 12.16 3.84 L 11.23 3.93 Z';

export interface PortavaShareIconProps {
  size?: number;
  color?: string;
  /**
   * Only set this when the icon is rendered standalone (no enclosing
   * Pressable/button already carrying the label) — otherwise the button
   * should own the accessible label and this should stay unset so the icon
   * remains a decorative child.
   */
  accessibilityLabel?: string;
  testID?: string;
}

function PortavaShareIconComponent({
  size = 24,
  color = '#11110F',
  accessibilityLabel,
  testID,
}: PortavaShareIconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      testID={testID}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel}
      {...(Platform.OS !== 'web'
        ? { importantForAccessibility: accessibilityLabel ? 'yes' : 'no-hide-descendants' }
        : null)}
    >
      <Path
        d={PORTAVA_SHARE_PATH}
        fill={color}
        fillRule="evenodd"
        clipRule="evenodd"
      />
    </Svg>
  );
}

export const PortavaShareIcon = React.memo(PortavaShareIconComponent);
