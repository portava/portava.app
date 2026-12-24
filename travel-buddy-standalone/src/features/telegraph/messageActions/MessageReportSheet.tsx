/**
 * Telegraph WP-08 / TEL-F09 — report ONE message.
 *
 * Files through `POST /api/messages/:messageId/report` (`reportMessage`), the
 * Telegraph route, and not through `/api/moderation/report` or `/api/reports`,
 * which the two chat screens used before. Only this route:
 *   - writes the unified `reports` table the admin surface reads
 *     (census-telegraph §32.2 — one queue, not two);
 *   - snapshots the message into restricted moderation storage BEFORE it
 *     answers (§22), so a sender who notices and unsends or deletes cannot
 *     take the evidence with it;
 *   - tells the reporter, and only the reporter (`safety.reported`).
 * Decision TM-TEL-D4 in census-telegraph §38.
 *
 * The reason is the server's vocabulary (`MESSAGE_REPORT_REASONS`), so the
 * server computes severity from it. The reported person is never told.
 *
 * States: choosing → sending → sent (with an optional Block offer where the
 * caller supplies one) or an inline error that keeps the choice, so a failed
 * report can be sent again without starting over.
 */
import React, { useEffect, useState } from 'react';
import { Modal, Pressable, Text, TextInput, View, ActivityIndicator, ScrollView } from 'react-native';
// census T123: colours come from the scheme's palette (useMessageActionSheet), not the static tokens.
import {
  reportMessage,
  MESSAGE_REPORT_REASONS,
  type MessageReportReasonCode,
} from '../../../services/messaging.ts';
import { useMessageActionSheet, ON_DANGER } from './sheetStyles.ts'; import { KeyboardSafeScrollView } from '../../../components/ui/KeyboardSafeView.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts';

export interface MessageReportSheetProps {
  visible: boolean;
  messageId: string;
  onClose: () => void;
  /** Offered after a successful report, e.g. "Block Ana" in a direct thread. */
  blockLabel?: string;
  onBlock?: () => void;
}

/** What the server stores as `reason_detail`, in English whoever reports, because the moderators read it: the reason, plus what they wrote. */
export function reportReasonText(code: MessageReportReasonCode, detail: string): string {
  const label = FILED_AS[code];
  const extra = detail.trim();
  return (extra ? `${label}: ${extra}` : label).slice(0, 200);
}

export function MessageReportSheet({ visible, messageId, onClose, blockLabel, onBlock }: MessageReportSheetProps) { const { palette, sheet } = useMessageActionSheet();
  const [reason, setReason] = useState<MessageReportReasonCode | null>(null);
  const [detail, setDetail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) { setReason(null); setDetail(''); setSending(false); setSent(false); setError(null); }
  }, [visible, messageId]);

  if (!visible) return null;

  async function submit() {
    if (!reason || sending) return;
    setSending(true);
    setError(null);
    const r = await reportMessage(messageId, reportReasonText(reason, detail), reason);
    setSending(false);
    if (r.ok) setSent(true);
    else setError(errorCopy(r.message, tr('telegraph.yourReportNotSentPleaseTryAgain'), UNCONFIRMED_CHANGE));
  }

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}><KeyboardSafeScrollView>
      <Pressable accessible={false} style={sheet.overlay} onPress={sending ? undefined : onClose} />
      <View style={sheet.sheet} testID="telegraph-message-report">
        <View style={sheet.handle} />
        {sent ? (
          <View testID="telegraph-message-report-sent">
            <Text style={sheet.title}>{tr('telegraph.reportSent')}</Text>
            <Text style={sheet.sub}>
              {tr('telegraph.thankOurTeamWillReviewMessagePerson')}
            </Text>
            {onBlock && blockLabel ? (
              <Pressable accessibilityLabel={blockLabel} style={sheet.dangerBtn} onPress={() => { onClose(); onBlock(); }} accessibilityRole="button" testID="telegraph-message-report-block">
                <Text style={sheet.dangerLabel}>{blockLabel}</Text>
              </Pressable>
            ) : null}
            <Pressable style={sheet.secondaryBtn} onPress={onClose} accessibilityRole="button">
              <Text style={sheet.secondaryLabel}>{tr('common.done')}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={{ flexShrink: 1 }}>
            <Text style={sheet.title}>{tr('telegraph.reportThisMessage')}</Text>
            <Text style={sheet.sub}>{tr('telegraph.whatsWrongSenderNotToldWhoReported')}</Text>
            {/* The reasons give way to the keyboard, so that the text field and the button stay in sight. */}
            <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>{MESSAGE_REPORT_REASONS.map((r) => {
              const selected = reason === r.code;
              return (
                <Pressable
                  key={r.code}
                  style={[sheet.option, selected && sheet.optionSelected]}
                  onPress={() => setReason(r.code)}
                  disabled={sending}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  testID={`telegraph-message-report-reason-${r.code}`}
                >
                  <Text style={[sheet.optionText, selected && sheet.optionTextSelected]}>{r.label}</Text>
                </Pressable>
              );
            })}</ScrollView>
            {reason ? (
              <TextInput
                value={detail}
                onChangeText={setDetail}
                placeholder={tr('telegraph.anythingElseWeShouldKnowOptional')}
                placeholderTextColor={palette.faint}
                multiline
                maxLength={160}
                editable={!sending}
                style={sheet.input}
                testID="telegraph-message-report-detail"
              />
            ) : null}
            {error ? <Text style={sheet.error} testID="telegraph-message-report-error">{error}</Text> : null}
            <Pressable
              accessibilityLabel={tr('telegraph.sendReport')}
              accessibilityState={{ busy: Boolean(sending) }}
              style={[sheet.dangerBtn, (!reason || sending) && sheet.btnDisabled]}
              disabled={!reason || sending}
              onPress={() => { void submit(); }}
              accessibilityRole="button"
              testID="telegraph-message-report-submit"
            >
              {sending ? <ActivityIndicator color={ON_DANGER} /> : <Text style={sheet.dangerLabel}>{tr('telegraph.sendReport')}</Text>}
            </Pressable>
            <Pressable style={sheet.secondaryBtn} onPress={onClose} disabled={sending} accessibilityRole="button">
              <Text style={sheet.secondaryLabel}>{tr('common.cancel')}</Text>
            </Pressable>
          </View>
        )}
      </View>
    </KeyboardSafeScrollView></Modal>
  );
}

export default MessageReportSheet;

/** The reasons as the moderators read them. The person chooses among MESSAGE_REPORT_REASONS, in their own language. */
const FILED_AS: Record<MessageReportReasonCode, string> = {
  harassment: 'Harassment or bullying', // i18n-ignore: for the moderators
  spam: 'Spam or scam', // i18n-ignore: for the moderators
  hate_speech: 'Hate speech', // i18n-ignore: for the moderators
  violence: 'Violence or threats', // i18n-ignore: for the moderators
  impersonation: 'Impersonation', // i18n-ignore: for the moderators
  nudity: 'Nudity or sexual content', // i18n-ignore: for the moderators
  misinformation: 'Misinformation', // i18n-ignore: for the moderators
  other: 'Something else', // i18n-ignore: for the moderators
};
