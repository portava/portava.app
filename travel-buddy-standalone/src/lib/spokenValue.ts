/**
 * What a control says after its name: `accessibilityValue={spokenValue(subtitle)}`.
 *
 * On Android, React Native builds the spoken words anew only when the value holds a text. One whose text is undefined
 * leaves the old words standing, and no value at all wipes the name as well (BaseViewManager.setAccessibilityValue). So
 * a fact that has gone from the screen would still be read out. An empty text takes it back; iOS reads that as none.
 */
export const spokenValue = (text: string | null | undefined | false) => ({ text: text || '' });
