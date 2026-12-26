/** Requests about one's own personal data: see it, correct it, delete it, object. The server gives both deadlines, which depend on
 * the country, and says what was kept, why and until when. */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdminButton, AdminEmpty, AdminError, AdminLoading } from '../src/components/admin/AdminConsoleParts.tsx';
import { AppHeader } from '../src/components/ui/AppHeader.tsx';
import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import { useSession } from '../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { errorCopy } from '../src/lib/errorCopy.ts';
import { myPrivacyRequests, REQUEST_KINDS, sendPrivacyRequest, type MyRequests, type RequestKind } from '../src/services/fiveMarkets.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../src/services/messagingOwnerRequest.ts';
import { color, radius, space, type as t } from '../src/theme/tokens.ts';

const day = (at: string) => new Date(at).toLocaleDateString(), OUTCOME: Record<string, string> = { done: 'Done.', partly: 'Done in part.', refused: 'Refused.' };
export default function PrivacyRequestsScreen() {
  const insets = useSafeAreaInsets(), { isAuthed } = useSession(), scope = usePrivateSurfaceKey();
  return <View style={s.screen}>
    <AppHeader variant="detail" title="Your data requests" onBack={() => { if (router.canGoBack()) router.back(); else router.replace('/settings'); }} />
    {isAuthed ? <Mine key={scope} bottom={insets.bottom} /> : <AdminEmpty message="Sign in to see your requests." />}
  </View>;
}
function Mine({ bottom }: { bottom: number }) { const [owner] = useState(captureMessagingOwnerRequest); return owner ? <Requests owner={owner} bottom={bottom} /> : <AdminEmpty message="Sign in again to see your requests." />; }
function Requests({ owner, bottom }: { owner: MessagingOwnerRequest; bottom: number }) {
  const alive = useRef(true), busy = useRef(false), context = { owner, isCurrent: () => alive.current };
  const [list, setList] = useState<MyRequests | null>(null), [failed, setFailed] = useState<string | null>(null), [kind, setKind] = useState<RequestKind | null>(null), [words, setWords] = useState(''), [working, setWorking] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  async function load() { setFailed(null); const result = await myPrivacyRequests(context); if (!alive.current) return; if (result.ok) setList(result.data); else setFailed(errorCopy(result.message, 'Your requests could not be loaded. Try again.')); }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);
  async function send() {
    if (!kind || busy.current) return; busy.current = true; setWorking(true); setError(null); setNotice(null);
    const result = await sendPrivacyRequest(kind, words.trim(), context); if (!alive.current) return; busy.current = false; setWorking(false);
    if (!result.ok) { setError(errorCopy(result.message, 'It could not be sent. Look at the list before you try again.')); return; }
    setNotice(`We received it. Reference ${result.data.reference}. You hear from us by ${day(result.data.answerBy)}, and it is done by ${day(result.data.doneBy)}.`); setKind(null); setWords(''); void load();
  }
  if (failed) return <AdminError message={failed} onRetry={() => { void load(); }} />; if (!list) return <AdminLoading />;
  return <FormScrollView contentContainerStyle={[s.body, { paddingBottom: bottom + space.xxl }]} automaticallyAdjustKeyboardInsets>
    {list.available ? <>
      <Text style={s.text}>What do you want to ask for?</Text>
      <View accessibilityRole="radiogroup" style={s.group}>{REQUEST_KINDS.map(({ value, label }) => <Pressable key={value} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: kind === value, disabled: working }} disabled={working} onPress={() => setKind(value)} style={[s.choice, kind === value && s.chosen]}><Text style={s.text}>{label}</Text></Pressable>)}</View>
      <TextInput accessibilityLabel="What we should know" placeholder="What we should know (optional). Send no documents." value={words} onChangeText={setWords} multiline editable={!working} maxLength={3000} style={s.input} />
      <AdminButton label={working ? 'Sending…' : 'Send'} tone="primary" disabled={working || !kind} onPress={() => { void send(); }} />
    </> : <Text style={s.text} testID="requests-off">This form is not available yet. Privacy information in Settings says how to reach us.</Text>}
    {error ? <Text style={s.strong} accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text> : null}
    {notice ? <Text style={s.strong} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {list.requests.map(each => <View key={each.reference} style={s.card} testID={`request-${each.reference}`}>
      <Text style={s.strong}>{REQUEST_KINDS.find(({ value }) => value === each.kind)?.label ?? each.kind} · {each.reference}</Text>
      <Text style={s.text}>{each.outcome ? `${OUTCOME[each.outcome] ?? each.outcome} ${each.outcome_reasons ?? ''}` : `Received on ${day(each.received_at)}. Done by ${day(each.done_due_at)}.${each.extension_reason ? ` Why it takes longer: ${each.extension_reason}` : ''}`}</Text>
      {each.kept.map(({ what, why, until }) => <Text key={what} style={s.text}>Kept until {until}: {what}. Why: {why}</Text>)}
    </View>)}
  </FormScrollView>;
}
const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.paper }, body: { padding: space.lg, gap: space.md }, group: { gap: space.xs }, text: { ...t.body, color: color.ink }, strong: { ...t.bodyStrong, color: color.ink },
  card: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.xs },
  choice: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm, backgroundColor: color.paperRaised }, chosen: { borderColor: color.deep, borderWidth: 2 },
  input: { ...t.body, lineHeight: undefined, minHeight: 90, textAlignVertical: 'top', color: color.ink, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm },
});
