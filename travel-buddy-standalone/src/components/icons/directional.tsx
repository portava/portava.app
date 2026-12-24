/**
 * Icons that follow the direction of reading: back, forward, open, send, reply, undo, leave, lists, a question mark.
 * In a right-to-left language each one is its mirror image; in every other language it is the lucide icon itself.
 *
 * Import these names from here and never from lucide-react-native: scripts/check-rtl-layout.mjs watches that.
 * An icon that shows a direction in the world stays with lucide: a turn on a route, a compass, a video's play and skip.
 * The language is set before the app's modules load, so the choice is made once, when this one does.
 */
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  AlignLeft as LeftLines, AlignRight as RightLines, ArrowLeft as LeftArrow, ArrowRight as RightArrow,
  ChevronLeft as LeftChevron, ChevronRight as RightChevron, CornerDownLeft as DownLeft, CornerDownRight as DownRight,
  Forward as RightReply, Reply as LeftReply, Redo2 as RightTurn, Undo2 as LeftTurn, SkipBack as LeftSkip, SkipForward as RightSkip,
  ToggleLeft as LeftToggle, ToggleRight as RightToggle, CircleHelp as Question, CircleQuestionMark as QuestionMark, HelpCircle as Help,
  ExternalLink as Outward, List as Lines, ListChecks as CheckedLines, ListPlus as LinesPlus, LogOut as Leave, Send as Plane, SendHorizonal as LevelPlane,
  type LucideIcon,
} from 'lucide-react-native';
import { isRTL } from '../../i18n/index.ts';

const RTL = isRTL();

/** For an icon without a drawn mirror image. The flip is on a box around it: lucide hands `style` on to every stroke. */
function mirrored(Icon: LucideIcon): LucideIcon {
  function Mirrored({ style, ...props }: React.ComponentProps<LucideIcon>) {
    const flipped = <View style={s.flip}><Icon {...props} /></View>;
    return style ? <View style={style as StyleProp<ViewStyle>}>{flipped}</View> : flipped;
  }
  return Mirrored as unknown as LucideIcon;
}
const s = StyleSheet.create({ flip: { transform: [{ scaleX: -1 }] } });

export const ArrowLeft = RTL ? RightArrow : LeftArrow;
export const ArrowRight = RTL ? LeftArrow : RightArrow;
export const ChevronLeft = RTL ? RightChevron : LeftChevron;
export const ChevronRight = RTL ? LeftChevron : RightChevron;
export const CornerDownLeft = RTL ? DownRight : DownLeft;
export const CornerDownRight = RTL ? DownLeft : DownRight;
export const Reply = RTL ? RightReply : LeftReply;
export const Undo2 = RTL ? RightTurn : LeftTurn;
export const SkipForward = RTL ? LeftSkip : RightSkip;
export const AlignLeft = RTL ? RightLines : LeftLines;
export const ToggleLeft = RTL ? RightToggle : LeftToggle;

export const Send = RTL ? mirrored(Plane) : Plane;
export const SendHorizonal = RTL ? mirrored(LevelPlane) : LevelPlane;
export const LogOut = RTL ? mirrored(Leave) : Leave;
export const ExternalLink = RTL ? mirrored(Outward) : Outward;
export const List = RTL ? mirrored(Lines) : Lines;
export const ListChecks = RTL ? mirrored(CheckedLines) : CheckedLines;
export const ListPlus = RTL ? mirrored(LinesPlus) : LinesPlus;
/** Arabic turns the question mark round: ؟ */
export const CircleHelp = RTL ? mirrored(Question) : Question;
export const CircleQuestionMark = RTL ? mirrored(QuestionMark) : QuestionMark;
export const HelpCircle = RTL ? mirrored(Help) : Help;

const IONICONS = { 'arrow-back': 'arrow-forward', 'chevron-forward': 'chevron-back' } as const;
/** For the screens that draw Ionicons: <Ionicons name={ionicon('arrow-back')} />. */
export const ionicon = <Name extends keyof typeof IONICONS>(name: Name) => (RTL ? IONICONS[name] : name);
/** As a style, for a glyph without a mirror image: <Ionicons name="paper-plane-outline" style={FLIP_IN_RTL} />. */
export const FLIP_IN_RTL = RTL ? s.flip : undefined;
