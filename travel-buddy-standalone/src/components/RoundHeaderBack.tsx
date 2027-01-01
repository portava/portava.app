import { backWhenAlone } from './ui/RouteBackButton.tsx';

/**
 * The way back in the system's title bar. A phone keeps its own button and its swipe. A browser has no button of its own
 * there, so RouteBackButton draws the round one of every other page.
 */
export const headerBack = backWhenAlone;
