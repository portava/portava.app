import React from 'react';
import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { failedSendCopy, type SendFailure } from '../lifecycle/readState.ts'; import { tr } from '../../../i18n/index.ts';

const target = { minWidth: 44, minHeight: 44, justifyContent: 'center' } as const;

/** What a sender can do with a card that was not sent. The row wraps, so both stay on a narrow phone. */
export function FailedCardControls({ sendFailure, onRetry, onCancelPending, textStyle }: {
  sendFailure?: SendFailure | null; onRetry?: () => void; onCancelPending?: () => void; textStyle: StyleProp<TextStyle>;
}) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: 12 }}>
      {onRetry && (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.notSent3', { failedSendCopy: sendFailure ? failedSendCopy(sendFailure) : tr('common.tryAgain') })} onPress={onRetry} style={target}>
          <Text style={textStyle}>{failedSendCopy(sendFailure)}</Text>
        </Pressable>
      )}
      {onCancelPending && (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('telegraph.stopRetryingThisMessage')} onPress={onCancelPending} style={target}>
          <Text style={textStyle}>{tr('telegraph.stopRetrying')}</Text>
        </Pressable>
      )}
    </View>
  );
}
