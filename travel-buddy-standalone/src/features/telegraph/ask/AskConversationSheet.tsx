/**
 * Telegraph §21 "Ask this conversation" — WP-08 / TEL-F16.
 *
 * "When did we agree to meet?" answered from THIS conversation only, through
 * `askConversation` → `GET /api/threads/:id/ask`. The server resolves the
 * caller's own membership and §14.3 window before it retrieves anything, so
 * the answer can never cite a message the person could not scroll to.
 *
 * §21 prefers structured plans, places and decisions over inferred prose, and
 * the server returns them as two fields for that reason. The sheet keeps the
 * order: "From plans and places" first, then "From messages".
 *
 * FOUR OUTCOMES, KEPT APART
 *   - an answer (either list non-empty);
 *   - nothing matched, and the search was complete: said plainly;
 *   - nothing matched, but the search was DEGRADED: said as a floor — "we could
 *     not search all of this conversation" — never as "nothing matched",
 *     which would tell the person their own message does not exist;
 *   - the request failed: the reason and Try again.
 */
import React, { useState } from 'react';
import { Modal, Pressable, Text, TextInput, View, ActivityIndicator, ScrollView } from 'react-native';
// census T123: colours come from the scheme's palette (useMessageActionSheet), not the static tokens.
import { askConversation, type TelegraphSearchError } from '../services/telegraphSearch.ts'; import { SIGN_IN_UNCHECKED, signInUncheckedCopy } from '../../../services/signInMissing.ts';
import type { SearchHit } from '../types/index.ts';
import { useMessageActionSheet } from '../messageActions/sheetStyles.ts'; import { KeyboardSafeScrollView } from '../../../components/ui/KeyboardSafeView.tsx';
import { dayTime } from '../../../lib/dateTime/dayTime.ts'; import { isolate, tr } from '../../../i18n/index.ts';

export interface AskConversationSheetProps {
  visible: boolean;
  threadId: string;
  onClose: () => void;
  /** Optional: jump to the cited message. */
  onOpenMessage?: (hit: SearchHit) => void;
}

type Answer = { structured: SearchHit[]; prose: SearchHit[]; degraded: boolean };

export function askErrorCopy(e: TelegraphSearchError | undefined): string {
  switch (e) {
    case 'query_too_short': return tr('telegraph.askLeastTwoCharacters');
    case 'network_unreachable': return tr('telegraph.youAppearOfflineNothingSearched');
    case 'unauthenticated': return tr('telegraph.pleaseSignAgainAsk'); case SIGN_IN_UNCHECKED: return signInUncheckedCopy('searched');
    case 'not_configured': return tr('telegraph.askingNotAvailableBuild');
    default: return tr('telegraph.weCouldNotAnswerRightNow');
  }
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dayTime(d);
}

export function AskConversationSheet({ visible, threadId, onClose, onOpenMessage }: AskConversationSheetProps) { const { palette, sheet } = useMessageActionSheet();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!visible) return null;
  const canAsk = question.trim().length >= 2 && !busy;

  async function ask() {
    if (question.trim().length < 2 || busy) return;
    setBusy(true);
    setError(null);
    setAnswer(null);
    const r = await askConversation(threadId, question);
    setBusy(false);
    if (!r.ok) { setError(askErrorCopy(r.error)); return; }
    setAnswer({ structured: r.structured, prose: r.prose, degraded: r.degraded });
  }

  const renderHit = (h: SearchHit, kind: 's' | 'p') => (
    <Pressable
      key={`${kind}-${h.messageId}`}
      style={sheet.card}
      onPress={onOpenMessage ? () => onOpenMessage(h) : undefined}
      disabled={!onOpenMessage}
      testID={`telegraph-ask-hit-${h.messageId}`}
    >
      <Text style={sheet.meta}>{h.objectTitle ? `${isolate(h.objectTitle)} · ` : ''}{when(h.createdAt)}</Text>
      <Text style={sheet.body} numberOfLines={3}>{h.snippet}</Text>
    </Pressable>
  );

  const empty = answer && answer.structured.length === 0 && answer.prose.length === 0;

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}><KeyboardSafeScrollView>
      <Pressable accessible={false} style={sheet.overlay} onPress={onClose} />
      <View style={sheet.sheet} testID="telegraph-ask-sheet">
        <View style={sheet.handle} />
        <Text style={sheet.title}>{tr('telegraph.askThisConversation')}</Text>
        <Text style={sheet.sub}>{tr('telegraph.answersComeOnlyFromMessagesCanSee')}</Text>
        <TextInput
          value={question}
          onChangeText={setQuestion}
          onSubmitEditing={() => { void ask(); }}
          placeholder={tr('telegraph.whenDidWeAgreeMeet')}
          placeholderTextColor={palette.faint}
          returnKeyType="search"
          editable={!busy}
          style={sheet.input}
          accessibilityLabel={tr('telegraph.yourQuestion')}
          testID="telegraph-ask-input"
        />
        <Pressable
          accessibilityLabel={tr('telegraph.ask')}
          accessibilityState={{ busy: Boolean(busy) }}
          style={[sheet.primaryBtn, !canAsk && sheet.btnDisabled]}
          disabled={!canAsk}
          onPress={() => { void ask(); }}
          accessibilityRole="button"
          testID="telegraph-ask-submit"
        >
          {busy ? <ActivityIndicator color={palette.operationalOn} /> : <Text style={sheet.btnLabel}>{tr('telegraph.ask')}</Text>}
        </Pressable>

        {error ? (
          <View testID="telegraph-ask-error">
            <Text style={sheet.error}>{error}</Text>
            <Pressable style={sheet.secondaryBtn} onPress={() => { void ask(); }} accessibilityRole="button" testID="telegraph-ask-retry">
              <Text style={sheet.secondaryLabel}>{tr('common.tryAgain')}</Text>
            </Pressable>
          </View>
        ) : null}

        {answer ? (
          <ScrollView keyboardShouldPersistTaps="handled" style={{ marginTop: 8 }}>
            {answer.degraded ? (
              <Text style={sheet.error} testID="telegraph-ask-degraded">
                {tr('telegraph.weCouldNotSearchAllConversationSo')}
              </Text>
            ) : null}
            {empty ? (
              <Text style={[sheet.note, { marginTop: 8 }]} testID={answer.degraded ? 'telegraph-ask-empty-degraded' : 'telegraph-ask-empty'}>
                {answer.degraded
                  ? tr('telegraph.nothingFoundPartWeCouldSearchTry')
                  : tr('telegraph.nothingConversationAnswers')}
              </Text>
            ) : null}
            {answer.structured.length > 0 ? (
              <View testID="telegraph-ask-structured">
                <Text style={[sheet.meta, { marginTop: 8 }]}>{tr('telegraph.fromPlansAndPlaces')}</Text>
                {answer.structured.map((h) => renderHit(h, 's'))}
              </View>
            ) : null}
            {answer.prose.length > 0 ? (
              <View testID="telegraph-ask-prose">
                <Text style={[sheet.meta, { marginTop: 8 }]}>{tr('telegraph.fromMessages')}</Text>
                {answer.prose.map((h) => renderHit(h, 'p'))}
              </View>
            ) : null}
          </ScrollView>
        ) : null}

        <Pressable style={sheet.secondaryBtn} onPress={onClose} accessibilityRole="button">
          <Text style={sheet.secondaryLabel}>{tr('common.close')}</Text>
        </Pressable>
      </View>
    </KeyboardSafeScrollView></Modal>
  );
}

export default AskConversationSheet;
