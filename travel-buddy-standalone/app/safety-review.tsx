/** Request review: somebody whose account was restricted objects, with the case number and the code from the notice. It works
 * without signing in, because a restricted account may not be able to. Without a case number it takes a number or an email that
 * used to be somebody else's, and danger. It never says whether an account exists.
 *
 * Somebody who is signed in sees their own restrictions and questions first, also while the whole account is held, and needs no
 * code: a held account cannot open its notifications, and the number and the code stand in one. */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdminButton } from '../src/components/admin/AdminConsoleParts.tsx';
import { AppHeader } from '../src/components/ui/AppHeader.tsx';
import { FormScrollView } from '../src/components/ui/FormScrollView.tsx';
import { useSession } from '../src/context/SessionContext.tsx';
import { errorCopy } from '../src/lib/errorCopy.ts';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { answerQuestion, askWithoutCase, callLines, MARKET_NAMES, mySafety, objectToMine, objectToRestriction, reviewStatus, type Asked, type Call, type MarketCode, type OwnSafety, type ReviewStatus } from '../src/services/fiveMarkets.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../src/services/messagingOwnerRequest.ts';
import { color, radius, space, type as t } from '../src/theme/tokens.ts';

type Kind = 'case' | 'contact' | 'danger';
const KINDS: { value: Kind; label: string }[] = [{ value: 'case', label: 'I have a case number' }, { value: 'contact', label: 'My number or email used to be somebody else’s' }, { value: 'danger', label: 'Somebody is in danger' }];
const OUTCOME: Record<string, string> = { lifted: 'The restriction was lifted.', kept: 'The restriction stays.', answered: 'Answered.' };
const when = (at: string) => new Date(at).toLocaleString();

export default function SafetyReviewScreen() {
  const insets = useSafeAreaInsets(), params = useLocalSearchParams<{ case?: string }>(), busy = useRef(false);
  const [kind, setKind] = useState<Kind>('case'), [caseNumber, setCaseNumber] = useState(typeof params.case === 'string' ? params.case : ''), [code, setCode] = useState(''), [contact, setContact] = useState(''), [words, setWords] = useState(''), [country, setCountry] = useState<MarketCode | null>(null);
  const [working, setWorking] = useState(false), [error, setError] = useState<string | null>(null), [sent, setSent] = useState<Asked | null>(null), [status, setStatus] = useState<ReviewStatus | null>(null), [numbers, setNumbers] = useState<Call>(null); const { isAuthed } = useSession(), scope = usePrivateSurfaceKey();
  const known = caseNumber.trim().length >= 5 && code.trim().length >= 5, ready = words.trim().length >= 10 && (kind === 'case' ? known : contact.trim().length >= 5);
  async function run<T>(ask: () => Promise<{ ok: true; data: T } | { ok: false; message: string; call?: Call }>, done: (data: T) => void) {
    if (busy.current) return; busy.current = true; setWorking(true); setError(null);
    const result = await ask(); busy.current = false; setWorking(false);
    if (result.ok) done(result.data); else { setError(errorCopy(result.message, 'It could not be sent. Check your connection and try again.')); setNumbers(result.call ?? null); }
  }
  const send = () => run(() => (kind === 'case' ? objectToRestriction(caseNumber.trim(), code.trim(), words.trim()) : askWithoutCase(kind, contact.trim(), words.trim(), country ?? undefined)), data => { setSent(data); setNumbers(data.call ?? null); setWords(''); });
  const pick = (value: Kind) => { if (busy.current) return; setKind(value); setError(null); setSent(null); setStatus(null); setNumbers(null); };
  const choice = (label: string, on: boolean, press: () => void) => <Pressable key={label} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: on, disabled: working }} disabled={working} onPress={press} style={[s.choice, on && s.chosen]}><Text style={s.text}>{label}</Text></Pressable>;
  return <View style={s.screen}>
    <AppHeader variant="detail" title="Request review" onBack={() => { if (router.canGoBack()) router.back(); else router.replace('/(auth)/sign-in'); }} />
    <FormScrollView contentContainerStyle={[s.body, { paddingBottom: insets.bottom + space.xxl }]} automaticallyAdjustKeyboardInsets>
      {isAuthed ? <Mine key={scope} /> : null}
      <Text style={s.text}>You do not have to be signed in. Do not send a password, a document or a photo here.</Text>
      <View accessibilityRole="radiogroup" style={s.group}>{KINDS.map(({ value, label }) => choice(label, kind === value, () => pick(value)))}</View>
      {kind === 'danger' ? <Text style={s.strong} accessibilityRole="alert">If somebody is in danger now, call the emergency services first. This message is read by people, and not at once.</Text> : null}
      {kind === 'case' ? <>
        <TextInput accessibilityLabel="Case number" placeholder="Case number, RS-…" value={caseNumber} onChangeText={setCaseNumber} autoCapitalize="characters" autoCorrect={false} editable={!working} maxLength={40} style={s.input} />
        <TextInput accessibilityLabel="Code" placeholder="Code from the notice" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} editable={!working} maxLength={40} style={s.input} />
      </> : <>
        <TextInput accessibilityLabel="How we can reach you" placeholder="Email or phone, so that we can answer" value={contact} onChangeText={setContact} autoCapitalize="none" autoCorrect={false} editable={!working} maxLength={200} style={s.input} />
        <Text style={s.label}>Where are you?</Text>
        <View accessibilityRole="radiogroup" style={s.row}>{(Object.keys(MARKET_NAMES) as MarketCode[]).map(value => choice(MARKET_NAMES[value], country === value, () => setCountry(country === value ? null : value)))}</View>
      </>}
      <TextInput accessibilityLabel="What happened" placeholder="What happened, and why the decision is wrong" value={words} onChangeText={setWords} multiline editable={!working} maxLength={3000} style={[s.input, s.words]} />
      {error ? <Text style={s.strong} accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text> : null}
      {sent ? <View style={s.card} testID="review-sent" accessibilityLiveRegion="polite"><Text style={s.strong}>We received it. Reference {sent.reference}</Text><Text style={s.text}>A person looks at it by {when(sent.lookBy)} and we aim to decide by {when(sent.decideBy)}.</Text></View> : null}
      {callLines(numbers).map(line => <Text key={line} style={s.strong}>{line}</Text>)}
      <View style={s.row}>
        <AdminButton label={working ? 'Sending…' : 'Send'} tone="primary" disabled={working || !ready} onPress={() => { void send(); }} />
        {kind === 'case' ? <AdminButton label="Where it stands" disabled={working || !known} onPress={() => { void run(() => reviewStatus(caseNumber.trim(), code.trim()), setStatus); }} /> : null}
      </View>
      {kind === 'case' && status ? <View style={s.card} testID="review-status">
        <Text style={s.strong}>{status.caseNumber}: {status.inForce ? `in force until ${when(status.endsAt)}` : 'not in force any more'}</Text>
        {status.reviews.length === 0 ? <Text style={s.text}>Nobody has asked for a review yet.</Text> : null}
        {status.reviews.map(each => <Text key={each.reference} style={s.text}>{each.reference}: {each.outcome ? `${OUTCOME[each.outcome] ?? each.outcome} ${each.outcome_reasons ?? ''}` : `we aim to decide by ${when(each.decide_due_at)}.${each.delay_reason ? ` Why it takes longer: ${each.delay_reason}` : ''}`}</Text>)}
      </View> : null}
    </FormScrollView>
  </View>;
}
/** One's own, with the words of the notice. When it cannot be read it says so, and the form below still works with the code. */
function Mine() { const [owner] = useState(captureMessagingOwnerRequest); return owner ? <OwnList owner={owner} /> : null; }
function OwnList({ owner }: { owner: MessagingOwnerRequest }) {
  const alive = useRef(true), busy = useRef(false), context = { owner, isCurrent: () => alive.current };
  const [mine, setMine] = useState<OwnSafety | null>(null), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [open, setOpen] = useState<string | null>(null), [words, setWords] = useState(''), [working, setWorking] = useState(false);
  async function load() { const result = await mySafety(context); if (!alive.current) return; if (result.ok) { setMine(result.data); setError(null); } else setError(errorCopy(result.message, 'What is restricted could not be loaded. The form below still works.')); }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, []);
  async function send(id: string, question: boolean) {
    if (busy.current || words.trim().length < 10) return; busy.current = true; setWorking(true); setError(null); setNotice(null);
    const result = question ? await answerQuestion(id, words.trim(), context) : await objectToMine(id, words.trim(), context); if (!alive.current) return; busy.current = false; setWorking(false);
    if (!result.ok) { setError(errorCopy(result.message, 'It could not be sent. Try again.')); return; } setNotice(question ? 'Thank you. A person reads it.' : 'We received your objection. A person looks at it within 24 hours.'); setOpen(null); setWords(''); void load();
  }
  const field = (id: string, label: string, question: boolean) => (open === id ? <>
    <TextInput accessibilityLabel={label} placeholder={label} value={words} onChangeText={setWords} multiline editable={!working} maxLength={3000} style={[s.input, s.words]} />
    <View style={s.row}><AdminButton label={working ? 'Sending…' : 'Send this'} tone="primary" disabled={working || words.trim().length < 10} onPress={() => { void send(id, question); }} /><AdminButton label="Cancel" disabled={working} onPress={() => setOpen(null)} /></View>
  </> : <AdminButton label={question ? 'Answer' : 'Object'} disabled={working} testID={`${question ? 'answer' : 'object'}-${id}`} onPress={() => { setOpen(id); setWords(''); setNotice(null); }} />);
  return <View style={s.group} testID="own-restrictions">
    {error ? <Text style={s.strong} accessibilityRole="alert" accessibilityLiveRegion="assertive">{error}</Text> : null}{notice ? <Text style={s.strong} accessibilityLiveRegion="polite">{notice}</Text> : null}
    {mine?.questions.map(each => <View key={each.id} style={s.card}><Text style={s.strong}>{each.words[0]?.title ?? 'We have a question'}</Text><Text style={s.text}>{each.words[0]?.body ?? 'Did your number or email belong to somebody else before? Nothing has changed for you.'}</Text>{each.answered ? <Text style={s.text}>You have answered.</Text> : field(each.id, 'Your answer', true)}</View>)}
    {mine?.restrictions.map(each => <View key={each.id} style={s.card}>
      <Text style={s.strong}>{each.caseNumber}: {each.inForce ? `in force until ${when(each.endsAt)}` : 'not in force any more'}</Text>{each.words.map(({ title, body, at }) => <Text key={at} style={s.text} selectable>{title}{'\n'}{body}</Text>)}
      {each.reviews.map(review => <Text key={review.reference} style={s.text}>{review.reference}: {review.outcome ? `${OUTCOME[review.outcome] ?? review.outcome} ${review.outcome_reasons ?? ''}` : `we aim to decide by ${when(review.decide_due_at)}.${review.delay_reason ? ` Why it takes longer: ${review.delay_reason}` : ''}`}</Text>)}
      {each.inForce && !each.reviews.some(review => review.outcome === null) ? field(each.id, 'Why this is wrong', false) : null}
    </View>)}
  </View>;
}
const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.paper }, body: { padding: space.lg, gap: space.md }, group: { gap: space.xs }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  text: { ...t.body, color: color.ink }, strong: { ...t.bodyStrong, color: color.ink }, label: { ...t.small, color: color.mute, fontWeight: '700' }, card: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, padding: space.md, gap: space.xs },
  choice: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm, backgroundColor: color.paperRaised }, chosen: { borderColor: color.deep, borderWidth: 2 },
  input: { ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm }, words: { minHeight: 110, textAlignVertical: 'top' },
});
