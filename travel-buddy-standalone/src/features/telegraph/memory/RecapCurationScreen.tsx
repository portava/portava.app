import { MessageSourcePreview } from './MessageSourcePreview.tsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../../components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useMediaSurfaceActivity } from '../../../hooks/useMediaSurfaceActivity.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { useTelegraphTheme } from '../theme/telegraphTheme.ts'; import { ChoiceRow, PageButton, PageHead, makePageLook } from '../ui/PageParts.tsx';
import { draftSavedMessage, fetchRecapChoices, saveMessageAsMemoryDraft, type MemoryDraft, type RecapChoices, type RecapMode } from './memoryApi.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

interface Props { threadId: string; planId?: string | null; mode: RecapMode }
export function RecapCurationScreen(props: Props) {
  const scope = usePrivateSurfaceKey();
  return <OwnedSelection key={`${scope}:${props.threadId}:${props.planId}:${props.mode}`} {...props} />;
}

function OwnedSelection({ threadId, planId, mode }: Props) {
  const { palette: p, styles: s } = useTelegraphTheme(makePageLook);
  const insets = useSafeAreaInsets();
  const controller = useRef<AbortController | null>(null);
  const activity = useMediaSurfaceActivity(() => controller.current?.abort());
  const owner = useMemo(() => captureMessagingOwnerRequest(), []);
  const [choices, setChoices] = useState<RecapChoices | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, retry] = useState(0);
  const [selected, select] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [saved, setSaved] = useState<Record<string, MemoryDraft>>({});
  const current = () => Boolean(owner?.isCurrent() && activity.isCurrent() && !controller.current?.signal.aborted);

  useEffect(() => {
    const abort = new AbortController(); controller.current = abort;
    setChoices(null); select(null); setError(null); setLoading(true); setBusy(false);
    if (!owner || !activity.active) { setLoading(false); return () => abort.abort(); }
    void fetchRecapChoices(threadId, mode, planId, { owner, signal: abort.signal, isCurrent: activity.isCurrent }).then(result => {
      if (abort.signal.aborted || !owner.isCurrent() || !activity.isCurrent()) return;
      if (result.ok) setChoices(result.data.choices ?? { mode, items: [], people: [], truncated: false });
      else setError(errorCopy(result.message, 'Could not load this recap. Try again.'));
      setLoading(false);
    });
    return () => abort.abort();
  }, [threadId, planId, mode, revision, owner, activity.active, activity.epoch, activity.isCurrent]);

  const title = mode === 'memory' ? 'Choose a Memory' : mode === 'photos' ? 'Choose photos to share' : 'People from this plan';
  const chosen = choices?.items.find(item => item.messageId === selected);
  const draft = selected ? saved[selected] : undefined;
  const save = async () => {
    if (!current() || !owner || !selected || !chosen || locked.current || draft) return;
    locked.current = true; setBusy(true); setError(null);
    try {
      const result = await saveMessageAsMemoryDraft(selected, undefined, { owner, signal: controller.current?.signal, isCurrent: activity.isCurrent });
      if (!current()) return;
      if (result.ok) setSaved(prev => ({ ...prev, [selected]: result.data.draft }));
      else setError(errorCopy(result.message, 'Could not create the draft. Try again.'));
    } finally { locked.current = false; if (current()) setBusy(false); }
  };

  return <View style={[s.page, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
    <PageHead title={title} onBack={() => returnToPreviousScreen('/(tabs)/messages')} />
    {!activity.active ? null : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content, { paddingBottom: 24 }]}>
      <Text style={s.quietWords}>{mode === 'people'
        ? 'These people responded to the plan. Choose a profile to follow someone you met; an RSVP does not confirm attendance.'
        : mode === 'photos' ? 'Choose one photo, video, or album, then choose a conversation. Nothing is shared automatically.'
          : 'Choose one item to start a private Memory draft. You can review and edit it before publishing.'}</Text>
      {loading && <ActivityIndicator accessible accessibilityLabel="Loading recap choices" color={p.recvText} />}
      {error && <View accessibilityLiveRegion="polite" style={s.panel}><Text style={s.words}>{error}</Text><Button tone="raised" label="Retry" onPress={() => retry(n => n + 1)} disabled={busy} /></View>}
      {choices && !loading && (mode === 'people' ? choices.people.length === 0 : choices.items.length === 0) && <Text style={s.quietWords}>No available items for this plan.</Text>}
      {mode === 'people' ? choices?.people.map(person => <View key={person.userId} style={s.panel}>
        <Text style={s.title}>{person.label}</Text>
        <Button tone="raised" label={`View ${person.label}'s profile`} onPress={() => { if (current()) router.push({ pathname: '/u/[id]', params: { id: person.userId } } as never); }} />
      </View>) : choices?.items.map((item, index) => <ChoiceRow key={item.messageId} label={`${item.label} ${index + 1}${saved[item.messageId] ? ' · Draft created' : ''}`} sub={dayTime(item.createdAt)}
        accessibilityLabel={`${item.label} ${index + 1}`} accessibilityValue={{ text: [saved[item.messageId] && 'Draft created', dayTime(item.createdAt)].filter(Boolean).join(', ') }} checked={selected === item.messageId} disabled={busy}
        onPress={() => { if (current()) { select(item.messageId); setError(null); } }} />)}
      {choices?.truncated && <Text style={s.quietWords}>Showing the most recent available items.</Text>}
      {chosen && <MessageSourcePreview threadId={threadId} planId={planId} mode={mode} messageId={chosen.messageId} />}
      {chosen && mode === 'memory' && (draft ? <View style={s.panel}><Text accessibilityLiveRegion="polite" style={s.words}>{draftSavedMessage(draft)}</Text>
        <Button tone="main" label="Open draft" onPress={() => { if (current()) router.push({ pathname: '/memory/[id]', params: { id: draft.id } } as never); }} /></View>
        : <Button tone="main" label={busy ? 'Creating draft…' : 'Create private draft'} disabled={busy || !choices?.memoryEnabled} onPress={() => void save()} />)}
      {mode === 'memory' && choices && !choices.memoryEnabled && <Text style={s.quietWords}>Saving to Memory is currently unavailable.</Text>}
      {mode === 'photos' && choices && (!choices.sharingEnabled ? <Text style={s.quietWords}>Photo forwarding is currently unavailable.</Text>
        : <Button tone="main" label="Choose a conversation" disabled={!chosen || busy} onPress={() => { if (current() && chosen) router.push({ pathname: '/messages/conversation-tools', params: { threadId, messageId: chosen.messageId, mode: 'forward' } } as never); }} />)}
    </ScrollView>}
  </View>;
}
function Button({ label, onPress, disabled = false, tone }: { label: string; onPress: () => void; disabled?: boolean; tone: 'main' | 'raised' }) {
  return <PageButton label={label} accessibilityLabel={label} tone={tone} disabled={disabled} onPress={onPress} />;
}
