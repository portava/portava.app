import React, { useEffect, useRef, useState } from 'react';
import { Pressable, type ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { FormScrollView } from '../ui/FormScrollView.tsx';
import { browserColor as c } from './browserTheme.ts';
import { convertPrice, visiblePrices, defaults, possibleBooking, publicLink, securePage, validDay, type Preferences } from '../../lib/browserTools.ts';
import { updatePreferences, useBrowserPreferences } from '../../lib/browserPreferences.ts';
import type { Choice } from '../../lib/browserActions.ts';

type Mode = 'home' | 'trip' | 'chat' | 'ask' | 'translate' | 'money' | 'history' | 'privacy';
const titles: Record<Mode, string> = {
  home: 'Travel tools', trip: 'Save to Trip', chat: 'Send to Telegraph', ask: 'Ask Compass',
  translate: 'Translate text', money: 'Convert prices', history: 'Link history', privacy: 'Browser privacy',
};
function Button({ label, press, hint, disabled }: { label: string; press: () => void; hint?: string; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={press}
    style={({ pressed }) => [s.button, { opacity: disabled ? 0.45 : pressed ? 0.75 : 1 }]}>
    <Text style={s.label}>{label}</Text>{hint ? <Text style={s.hint}>{hint}</Text> : null}
  </Pressable>;
}
function Field({ label, value, set, max = 140, multi = false }: {
  label: string; value: string; set: (text: string) => void; max?: number; multi?: boolean;
}) {
  return <View><Text style={s.hint}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={set} style={[s.input, multi && { minHeight: 92 }]}
      maxLength={max} autoCorrect={false} multiline={multi} editable autoCapitalize="none" />
  </View>;
}
function useBrowserTask(ownerId: string, current: () => boolean) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const lock = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const active = () => mounted.current && current();
  const ctx = { ownerId, current: active };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function run(job: () => Promise<string>, error: string) {
    if (lock.current || !active()) return;
    lock.current = true;
    setBusy(true); setAnswer('');
    try {
      const result = await job();
      if (active()) setAnswer(result);
    } catch { if (active()) setAnswer(error); }
    finally {
      lock.current = false;
      if (active()) setBusy(false);
    }
  }
  return { active, ctx, lock, scroll, busy, answer, setAnswer, run };
}

function Panel({ mode, back, close, scroll, busy, answer, children }: {
  mode: Mode; back: () => void; close: () => void; scroll: React.RefObject<ScrollView | null>;
  busy: boolean; answer: string; children: React.ReactNode;
}) {
  return <View style={s.layer} accessibilityViewIsModal onAccessibilityEscape={close} testID="browser-tools">
    <View style={s.header}>
      {mode !== 'home' && <Button label="Back" disabled={busy} press={back} />}
      <Text style={s.title} accessibilityRole="header">{titles[mode]}</Text>
      <Button label="Done" press={close} />
    </View>
    <FormScrollView ref={scroll} contentContainerStyle={s.content}>
      {children}
      {busy && <Text style={s.hint} accessibilityLiveRegion="polite">Working…</Text>}
      {answer ? <Text style={s.note} selectable accessibilityLiveRegion="polite">{answer}</Text> : null}
    </FormScrollView>
  </View>;
}

// Recipient labels and delivery confirmations live only in this picker.
// Back unmounts it before Compass or device preferences can be opened.
function DestinationPicker({ mode, url, ownerId, current, close, back }: {
  mode: 'trip' | 'chat'; url: string; ownerId: string; current: () => boolean; close: () => void; back: () => void;
}) {
  const { active, ctx, scroll, busy, answer, run } = useBrowserTask(ownerId, current);
  const client = useRef('');
  const [choices, setChoices] = useState<Choice[]>([]);
  const [choice, setChoice] = useState<Choice>();
  const [date, setDate] = useState('');
  const [done, setDone] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [full, setFull] = useState(false);
  const page = securePage(url);
  const short = publicLink(url) || page?.origin || '';
  const link = full ? url : short;
  const [name, setName] = useState(page?.hostname ?? '');
  useEffect(() => {
    void run(async () => {
      const actions = require('../../lib/browserActions.ts') as typeof import('../../lib/browserActions.ts');
      const rows = await actions.destinations(ctx, mode === 'chat');
      if (active()) setChoices(rows);
      return rows.length ? '' : mode === 'chat' ? 'No available conversations.' : 'Create a trip first.';
    }, 'Could not load your list. Check your connection and sign-in.');
  }, [mode, ownerId]);
  function deliver() {
    if (!choice || done || !page) return;
    void run(async () => {
      const actions = require('../../lib/browserActions.ts') as typeof import('../../lib/browserActions.ts');
      if (mode === 'chat') await actions.shareToThread(ctx, choice, link, client.current);
      else await actions.saveStop(ctx, choice, name, link, date, confirmed);
      if (active()) setDone(true);
      return mode === 'chat' ? 'Sent to ' + choice.name : 'Saved privately to ' + choice.name;
    }, mode === 'chat' ? 'Delivery unconfirmed. Check Telegraph before trying again.' : 'Save unconfirmed. Check your trip and editing permissions.');
  }
  return <Panel mode={mode} back={back} close={close} scroll={scroll} busy={busy} answer={answer}>
      {!done && <>
        {!choice ? choices.map(row => <Button key={row.id} label={row.name} hint={row.detail} press={() => {
          client.current = 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2);
          setChoice(row); scroll.current?.scrollTo({ y: 0, animated: false });
        }} />) : <>
          <Text style={s.note}>{choice.name} · {choice.detail}</Text>
          {mode === 'trip' && <>
            <Field label="Itinerary title" value={name} set={setName} max={100} />
            <Field label="Date if known (YYYY-MM-DD)" value={date} set={setDate} max={10} />
            {date && !validDay(date) ? <Text style={s.note}>Enter a valid calendar date.</Text> : null}
            <Button label={confirmed ? 'Confirmed by me' : 'Tentative'} hint="Change only if you verified the booking." disabled={busy} press={() => setConfirmed(!confirmed)} />
          </>}
          <Text selectable style={s.hint}>{link}</Text>
          {short !== url && <Button label={full ? 'Use shorter address' : 'Include full address'} disabled={busy}
            hint="A full address may include personal details or access codes. Check before sharing." press={() => setFull(!full)} />}
          <Button label={mode === 'chat' ? 'Send this link' : 'Save private itinerary item'} press={deliver}
            disabled={busy || !link || link.length > 1800 || (mode === 'trip' && (!name.trim() || (!!date && !validDay(date))))} />
        </>}
      </>}
  </Panel>;
}

export function BrowserTools({ url, title, ownerId, close, open, excerpt, autofill, current }: {
  url: string; title: string; ownerId: string; close: () => void; open: (url: string) => void;
  excerpt: () => Promise<string>; autofill: () => void; current: () => boolean;
}) {
  const { active, ctx, lock, scroll, busy, answer, setAnswer, run } = useBrowserTask(ownerId, current);
  const prefs = useBrowserPreferences();
  const [mode, setMode] = useState<Mode>('home');
  const [text, setText] = useState('');
  const [question, setQuestion] = useState('');
  const [language, setLanguage] = useState('English');
  const [from, setFrom] = useState('VND');
  const [to, setTo] = useState(prefs.currency);
  const [prices, setPrices] = useState<ReturnType<typeof visiblePrices>>([]);
  const [amount, setAmount] = useState('');
  const page = securePage(url);
  const origin = page?.origin || '';
  const textLimit = Math.max(250, 800 - (page?.host.length || 0) - (mode === 'ask' ? 200 : 120));
  const booking = possibleBooking(title, url);
  const trusted = prefs.trusted.includes(origin);
  useEffect(() => { setTo(prefs.currency); }, [prefs.currency]);
  function edit(change: (p: Preferences) => Preferences) {
    void run(async () => { await updatePreferences(ownerId, change); return 'Saved on this device.'; },
      'Could not save. Check your login and device storage.');
  }
  function go(next: Mode) {
    if (lock.current) return;
    setMode(next); setAnswer(''); setText(''); setQuestion('');
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  if (mode === 'trip' || mode === 'chat') {
    return <DestinationPicker key={mode} mode={mode} url={url} ownerId={ownerId} current={current} close={close} back={() => go('home')} />;
  }
  function read() {
    void run(async () => {
      const value = await excerpt();
      if (active()) setText(value.slice(0, textLimit));
      return value ? '' : 'No readable text. Paste the relevant part below.';
    }, 'Paste the part of the page you want to use.');
  }
  const privacy = <Button label={'Link history · ' + (prefs.history ? 'On' : 'Off')} disabled={!ownerId || busy}
    hint="Up to 30 recent public links for 30 days on this device. Excludes Telegraph, query strings and sensitive paths. Switching off clears the list."
    press={() => edit(p => ({ ...p, history: !p.history }))} />;
  return <Panel mode={mode} back={() => go('home')} close={close} scroll={scroll} busy={busy} answer={answer}>
      {!ownerId && <Text style={s.hint}>Sign in to save, send, use Compass or change preferences.</Text>}
      {mode === 'home' && <>
        {booking && <Text style={s.note}>Possible booking found. Check the reservation with the provider before marking it confirmed.</Text>}
        {(['trip', 'chat', 'ask', 'translate', 'money', 'history', 'privacy'] as Mode[]).map(key =>
          <Button key={key} label={titles[key]} press={() => go(key)}
            disabled={(!page && !['history', 'privacy', 'money'].includes(key)) || (!ownerId && ['trip','chat','ask','translate'].includes(key))}
            hint={key === 'trip' && booking ? 'Review reservation' : undefined} />)}
        {page && <Button label="Sign in & autofill" hint="Reopen this address in the system browser. Unsaved form entries stay here." press={autofill} />}
      </>}
      {(mode === 'trip' || mode === 'chat') && !done && <>
        {!choice ? choices.map(row => <Button key={row.id} label={row.name} hint={row.detail} press={() => {
          client.current = 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2);
          setChoice(row); scroll.current?.scrollTo({ y: 0, animated: false });
        }} />) : <>
          <Text style={s.note}>{choice.name} · {choice.detail}</Text>
          {mode === 'trip' && <>
            <Field label="Itinerary title" value={name} set={setName} max={100} />
            <Field label="Date if known (YYYY-MM-DD)" value={date} set={setDate} max={10} />
            {date && !validDay(date) ? <Text style={s.note}>Enter a valid calendar date.</Text> : null}
            <Button label={confirmed ? 'Confirmed by me' : 'Tentative'} hint="Change only if you verified the booking." disabled={busy} press={() => setConfirmed(!confirmed)} />
          </>}
          <Text selectable style={s.hint}>{link}</Text>
          {short !== url && <Button label={full ? 'Use shorter address' : 'Include full address'} disabled={busy}
            hint="A full address may include personal details or access codes. Check before sharing." press={() => setFull(!full)} />}
          <Button label={mode === 'chat' ? 'Send this link' : 'Save private itinerary item'} press={deliver}
            disabled={busy || !link || link.length > 1800 || (mode === 'trip' && (!name.trim() || (!!date && !validDay(date))))} />
        </>}
      </>}
      {(mode === 'ask' || mode === 'translate') && <>
        <Text style={s.hint}>Read visible text on this device or paste a passage. Remove personal details before sending. Compass may save the request in your conversations.</Text>
        <Button label="Read visible page text" press={read} disabled={busy} />
        <Field label="Review text" value={text} set={setText} max={textLimit} multi />
        {mode === 'ask' ? <Field label="Your question" value={question} set={setQuestion} max={200} />
          : <Field label="Translate into" value={language} set={setLanguage} max={40} />}
        <Button label="Send reviewed text to Compass" hint={'Includes the domain ' + page?.host}
          disabled={busy || !(mode === 'ask' ? question : language).trim() || !text.trim()}
          press={() => void run(() => (require('../../lib/browserCompass.ts') as typeof import('../../lib/browserCompass.ts'))
            .askAboutText(ctx, page!.host, text, mode === 'ask' ? question : language, mode === 'translate'), 'Compass could not answer. Please try again.')} />
      </>}
      {mode === 'money' && <>
        {page && <Button label="Find prices on this page" disabled={busy} hint="Read visible text on your device. Review the amount before converting."
          press={() => void run(async () => {
            const matches = visiblePrices(await excerpt());
            if (active()) setPrices(matches);
            return matches.length ? '' : 'No clear currency labels found. Enter the price below.';
          }, 'Enter the price below.')} />}
        {prices.map(p => <Button key={p.currency + p.amount} label={p.amount + ' ' + p.currency} disabled={busy}
          press={() => { setAnswer(''); setFrom(p.currency); setAmount(p.amount); }} />)}
        <Field label="Price without thousands separators" value={amount} set={v => { if (busy) return; setAnswer(''); setAmount(v); }} max={19} />
        <Field label="From currency" value={from} set={v => { if (busy) return; setAnswer(''); setFrom(v.toUpperCase()); }} max={3} />
        <Button label="Swap currencies" disabled={busy} press={() => { setAnswer(''); setFrom(to); setTo(from); }} />
        <Field label="Preferred currency" value={to} set={v => { if (busy) return; setAnswer(''); setTo(v.toUpperCase()); }} max={3} />
        <Button label="Convert" disabled={busy || from === to || !/^[A-Z]{3}$/.test(to) || !/^[A-Z]{3}$/.test(from) || !/^\d{1,12}(\.\d{1,6})?$/.test(amount)}
          hint="Frankfurter receives the currency pair only. Your bank may use a different rate or charge fees."
          press={() => void run(async () => {
            const value = await convertPrice(amount, from, to);
            if (active() && ownerId) await updatePreferences(ownerId, p => ({ ...p, currency: to })).catch(() => {});
            return value;
          }, 'No recent rate available. Check the codes and your connection.')} />
      </>}
      {mode === 'history' && <>
        {privacy}
        {prefs.history && <Button label="Clear history" press={() => edit(p => ({ ...p, visits: [] }))} />}
        {prefs.history && !prefs.visits.length && <Text style={s.hint}>No recent links.</Text>}
        {prefs.visits.map(v => <View key={v.url} style={s.row}>
          <View style={s.flex}><Button label={v.url} hint={new Date(v.at).toLocaleDateString()} press={() => open(v.url)} /></View>
          <Button label="Remove" press={() => edit(p => ({ ...p, visits: p.visits.filter(item => item.url !== v.url) }))} />
        </View>)}
      </>}
      {mode === 'privacy' && <>
        {privacy}
        <Button label={'Personalize sponsored cards · ' + (prefs.ads ? 'On' : 'Off')} disabled={!ownerId || busy}
          hint="Use travel topics from eligible pages for 30 days to order sponsored cards on this device. No browsing list goes to advertisers. Switching off clears topics."
          press={() => edit(p => ({ ...p, ads: !p.ads }))} />
        {prefs.ads && <Button label="Clear ad interests" hint={Object.keys(prefs.interests).join(', ') || 'No interests yet'} press={() => edit(p => ({ ...p, interests: {} }))} />}
        <Text style={s.note}>Saved sessions & autofill</Text>
        <Text style={s.hint}>For trusted sites, use the system browser when opening a link. The browser controls site logins, contacts and cards. Removing a site stops automatic routing. Sign out of the site in that browser to end its session.</Text>
        {origin && !trusted && <Button label={'Remember login via system browser for ' + origin} disabled={!ownerId || busy || origin.length > 120 || prefs.trusted.length >= 8}
          press={() => edit(p => ({ ...p, trusted: [...p.trusted, origin] }))} />}
        {prefs.trusted.map(site => <Button key={site} label={'Forget ' + site} press={() => edit(p => ({ ...p, trusted: p.trusted.filter(v => v !== site) }))} />)}
        {page && <Button label="Open with device autofill" press={autofill} />}
        <Button label="Reset browser preferences and history" disabled={!ownerId || busy} press={() => edit(defaults)} />
      </>}
  </Panel>;
}

const s = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFillObject, backgroundColor: c.chrome },
  header: { flexDirection: 'row', padding: 12, gap: 8, alignItems: 'center', borderBottomColor: c.border, borderBottomWidth: 1 },
  title: { color: c.text, fontSize: 19, fontWeight: '700', flex: 1 },
  content: { gap: 12, padding: 16, paddingBottom: 48 },
  button: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 12, backgroundColor: c.chromeRaised, borderRadius: 14, gap: 5 },
  label: { fontSize: 16, color: c.text, fontWeight: '600' },
  hint: { color: c.secondary, lineHeight: 20, fontSize: 14 },
  note: { color: c.accent, lineHeight: 23, fontSize: 16 },
  input: { marginTop: 6, minHeight: 48, color: c.ink, backgroundColor: c.paper, borderRadius: 12, padding: 12, fontSize: 16 },
  row: { flexDirection: 'row', gap: 8 }, flex: { flex: 1 },
});
