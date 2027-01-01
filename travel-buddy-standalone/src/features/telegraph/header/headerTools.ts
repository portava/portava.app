import type { LucideIcon } from 'lucide-react-native';

/** One button of the bar above a conversation. What the bar has no room for stands at the top of the chat's settings. */
export interface HeaderTool {
  key: string;
  label: string;
  Icon: LucideIcon;
  onPress: () => void;
  onLongPress?: () => void;
  hint?: string;
  testID?: string;
  /** It is on now, such as a muted chat. */
  on?: boolean;
}

const BUTTON = 44, GAP = 4;
/** The sides of the bar, the way back, the face, the air around the name, and "more", which is always there. */
const ALWAYS = 12 * 2 + BUTTON + GAP + 40 + 10 * 2 + BUTTON;

/**
 * How many of the buttons fit beside a name that can still be read. The way to call keeps its place even on a small
 * phone, so the name leaves it 96 points; for every other button the name keeps the room that it needs.
 */
export function toolsThatFit(width: number, tools: readonly Pick<HeaderTool, 'key'>[], name: string): number {
  const nameNeeds = Math.min(260, Math.max(132, name.length * 9.6));
  let fit = 0;
  while (fit < tools.length && width - ALWAYS - (fit + 1) * (BUTTON + GAP) >= (fit === 0 && tools[0].key === 'voice' ? 96 : nameNeeds)) fit++;
  return fit;
}
