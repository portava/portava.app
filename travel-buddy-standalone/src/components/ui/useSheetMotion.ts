import { useReducedMotionSetting } from '../../features/wall/hooks/useReducedMotionSetting.ts';

/**
 * How a sheet comes: it slides up, or it fades in where the person asked for less motion. Never 'none': in the browser
 * a sheet that is already on its way would then not say that it is shown, and the focus would stay behind it.
 */
export function useSheetMotion(): 'slide' | 'fade' {
  return useReducedMotionSetting() ? 'fade' : 'slide';
}
