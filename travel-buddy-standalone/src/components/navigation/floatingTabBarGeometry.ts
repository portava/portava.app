/** One geometry source for the floating bar and the content/layover clearance. */
export const FLOATING_TAB_BAR_HEIGHT = 64;
/** The gap between the bar and the bottom of the safe area. */
export const FLOATING_TAB_BAR_OFFSET = 12;
export const FLOATING_TAB_BAR_LABEL_HEIGHT = 13;
/** The most that a name under a tab grows with the text of the phone. */ export const FLOATING_TAB_BAR_MAX_FONT_SCALE = 1.35;

export function floatingTabBarMetrics(fontScale = 1) {
  const scale = Number.isFinite(fontScale) ? Math.max(1, Math.min(FLOATING_TAB_BAR_MAX_FONT_SCALE, fontScale)) : 1;
  const labelHeight = Math.ceil(FLOATING_TAB_BAR_LABEL_HEIGHT * scale);
  const extraHeight = labelHeight - FLOATING_TAB_BAR_LABEL_HEIGHT;
  return { labelHeight, extraHeight, height: FLOATING_TAB_BAR_HEIGHT + extraHeight };
}

/** Below this the names are set at 9 instead of 11, without room beside them. */
export const COMPACT_TAB_NAMES_BELOW = 360;
/** "Discovery", the widest of the five names, at 11 and weight 700. */
const WIDEST_NAME = 54.6;

/** How far the names may grow on a screen of this width, so that none of them ends in dots. */
export function tabNameScale(screenWidth: number): number {
  const compact = screenWidth < COMPACT_TAB_NAMES_BELOW;
  const place = (Math.min(screenWidth - 2 * 14, 460) - 2 * 8) / 5 - (compact ? 0 : 2 * 2);
  const fits = place / (compact ? WIDEST_NAME * 9 / 11 : WIDEST_NAME);
  return Math.max(1, Math.min(FLOATING_TAB_BAR_MAX_FONT_SCALE, Math.floor(fits * 100) / 100));
}
