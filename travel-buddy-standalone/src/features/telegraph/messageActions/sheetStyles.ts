/**
 * Telegraph WP-08 — one style sheet for the message-action sheets (edit, edit
 * history, report, ask). Its values are those of every sheet of a conversation
 * (../ui/look.ts), so they read as one family rather than four designs.
 */
import { StyleSheet } from 'react-native';
import { makeSheetLook, say } from '../ui/look.ts';
import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';

/** Text on the danger fill is white in the light scheme and dark on the lighter red of the dark one. */
export const onDanger = (p: TelegraphPalette) => (p.scheme === 'dark' ? p.surface : '#FFFFFF');

/**
 * census T123/T124 — the sheets read the scheme's palette. Their primary
 * action (save an edit, ask, retry) is ordinary emphasis: ink.
 * A selected REPORT reason is a safety choice: the attention colour. The
 * destructive action keeps the red of danger.
 */
export function useMessageActionSheet(): { palette: TelegraphPalette; sheet: ReturnType<typeof makeSheet> } {
  const { palette, styles } = useTelegraphTheme(makeSheet);
  return { palette, sheet: styles };
}

export const makeSheet = (p: TelegraphPalette) => {
  const look = makeSheetLook(p);
  return StyleSheet.create({
    overlay: look.overlay,
    sheet: { ...look.sheet, paddingBottom: 34, maxHeight: '85%' },
    handle: look.handle,
    title: { ...say.sheet, color: p.recvText, marginBottom: 6 },
    sub: look.intro,
    body: { ...say.words, color: p.recvText },
    note: { ...say.body, color: p.mute },
    error: { ...say.body, color: p.danger, marginTop: 10 },
    center: { paddingVertical: 40, alignItems: 'center', justifyContent: 'center' },
    input: { ...look.field, textAlignVertical: 'top' },
    option: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 13, paddingHorizontal: 18, borderRadius: 18, backgroundColor: p.soft, marginBottom: 6 },
    optionSelected: { backgroundColor: p.attentionSoft },
    optionText: { ...say.label, color: p.recvText, flexShrink: 1 },
    optionTextSelected: { color: p.attentionText, fontWeight: '800' },
    primaryBtn: { ...look.main, marginTop: 14 },
    dangerBtn: { ...look.main, marginTop: 14, backgroundColor: p.danger },
    btnDisabled: look.mainOff,
    btnLabel: look.mainText,
    dangerLabel: { ...look.mainText, color: onDanger(p) },
    secondaryBtn: { ...look.quiet, marginTop: 4 },
    secondaryLabel: look.quietText,
    card: { backgroundColor: p.soft, borderRadius: 18, paddingVertical: 13, paddingHorizontal: 16, marginBottom: 8 },
    meta: { ...say.small, color: p.mute, marginBottom: 4 },
  });
};
