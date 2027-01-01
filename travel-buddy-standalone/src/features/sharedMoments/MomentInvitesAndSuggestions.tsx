/**
 * Your invitations to Moments, and Moment suggestions (HM-F17, HM-F18).
 *
 * Invitations: `GET /me/shared-moment-invites`. The server does not name the
 * place of a Moment before one has joined it; one that does name another place
 * is left out. Each opens the Moment, where it is accepted or declined.
 *
 * Closed: `GET /me/closed-shared-moments`, the Moments that a block closed while
 * the person is still in them. Each opens the page where they can leave it.
 *
 * Suggestions: `GET /shared-moments/suggestions/mine`. The server labels every
 * one "Suggestion — no one is joined or added automatically." and the label is
 * shown as given. Open goes to the Moment (the preview admits the holder of an
 * offered suggestion, and asking to join is still a separate press); Dismiss
 * is `POST /shared-moments/suggestions/:id/dismiss`. With both suggestion
 * capabilities off the server answers an empty list and nothing is shown.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { brand, corner, voice } from '../../theme/brand.ts'; import { choice } from '../../components/ui/formKit.tsx'; import { ArrowRight } from 'lucide-react-native'; import { errorCopy } from '../../lib/errorCopy.ts';
import {
  dismissSharedMomentSuggestion, listClosedSharedMoments, listMySharedMomentInvites, listSharedMomentSuggestions,
  type SharedMomentInvite, type SharedMomentSuggestion,
} from '../../services/sharedMoments.ts';

type Loaded<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; items: T[] };

export function MomentInvitesAndSuggestions({ placeId }: { placeId: string | undefined }) {
  const [invites, setInvites] = useState<Loaded<SharedMomentInvite>>({ kind: 'loading' });
  const [suggestions, setSuggestions] = useState<Loaded<SharedMomentSuggestion>>({ kind: 'loading' });

  const [closed, setClosed] = useState<Loaded<{ id: string }>>({ kind: 'loading' });

  const load = useCallback(async () => {
    setInvites({ kind: 'loading' }); setClosed({ kind: 'loading' });
    setSuggestions({ kind: 'loading' });
    const [inv, sug, shut] = await Promise.all([listMySharedMomentInvites(), listSharedMomentSuggestions(), listClosedSharedMoments()]);
    setClosed(shut.ok ? { kind: 'ready', items: shut.data } : shut.code === 'not_found' ? { kind: 'ready', items: [] } : { kind: 'error', message: errorCopy(shut.message, 'Your Moments could not be checked.') }); // not found: a server that does not have this list yet
    setInvites(inv.ok ? { kind: 'ready', items: inv.data.filter((i) => !placeId || !i.moment.placeId || i.moment.placeId === placeId) } : { kind: 'error', message: errorCopy(inv.message, 'Your invitations could not be loaded.') });
    setSuggestions(sug.ok ? { kind: 'ready', items: sug.data } : { kind: 'error', message: errorCopy(sug.message, 'The suggestions could not be loaded.') });
  }, [placeId]);

  useEffect(() => { void load(); }, [load]);

  const dismiss = async (s: SharedMomentSuggestion) => {
    const res = await dismissSharedMomentSuggestion(s.id);
    if (!res.ok) { Alert.alert('Couldn’t dismiss the suggestion', errorCopy(res.message, 'Please try again.')); return; }
    setSuggestions((prev) => (prev.kind === 'ready' ? { kind: 'ready', items: prev.items.filter((x) => x.id !== s.id) } : prev));
  };

  return (
    <View style={st.wrap}>
      {invites.kind === 'error' ? (
        <View style={st.card} testID="moment-invites-error">
          <Text style={st.body}>{invites.message}</Text>
          <Pressable onPress={load} accessibilityRole="button" style={({ pressed }) => [st.again, pressed && choice.pressed]}><Text style={st.link}>Try again</Text></Pressable>
        </View>
      ) : invites.kind === 'ready' && invites.items.length > 0 ? (
        <View style={st.group}>
          <Text accessibilityRole="header" style={st.head}>Your invitations</Text>
          {invites.items.map((i) => (
            <Pressable key={i.moment.id} style={({ pressed }) => [st.invite, pressed && choice.pressed]} onPress={() => router.push(`/shared-moments/${i.moment.id}` as never)} accessibilityRole="button" testID={`moment-invite-${i.moment.id}`}>
              <View style={st.words}><Text style={st.inviteTitle}>{i.moment.title}</Text>
              <Text style={st.inviteMeta}>Open to accept or decline</Text></View><ArrowRight size={24} strokeWidth={2.3} color={brand.ink} />
            </Pressable>
          ))}
        </View>
      ) : null}

      {closed.kind === 'error' ? (
        <View style={st.card} testID="moment-closed-error">
          <Text style={st.body}>{closed.message}</Text>
          <Pressable onPress={load} accessibilityRole="button" style={({ pressed }) => [st.again, pressed && choice.pressed]}><Text style={st.link}>Try again</Text></Pressable>
        </View>
      ) : closed.kind === 'ready' ? closed.items.map((m) => (
        <Pressable key={m.id} style={({ pressed }) => [st.card, pressed && choice.pressed]} onPress={() => router.push(`/shared-moments/${m.id}` as never)} accessibilityRole="button" testID={`moment-closed-${m.id}`}>
          <Text style={st.title}>A Moment that is closed to you</Text>
          <Text style={st.meta}>You are still in it. Open it to leave.</Text>
        </Pressable>
      )) : null}

      {suggestions.kind === 'error' ? (
        <View style={st.card} testID="moment-suggestions-error">
          <Text style={st.body}>Suggestions could not be loaded. {suggestions.message}</Text>
          <Pressable onPress={load} accessibilityRole="button" style={({ pressed }) => [st.again, pressed && choice.pressed]}><Text style={st.link}>Try again</Text></Pressable>
        </View>
      ) : suggestions.kind === 'ready' ? suggestions.items.map((s) => (
        <View key={s.id} style={st.card} testID={`moment-suggestion-${s.id}`}>
          <Text style={st.meta}>{s.label}</Text>
          {s.reason ? <Text style={st.body}>{s.reason}</Text> : null}
          <View style={st.row}>
            <Pressable testID={`moment-suggestion-open-${s.id}`} onPress={() => router.push(`/shared-moments/${s.momentId}` as never)} style={({ pressed }) => [choice.chip, choice.on, pressed && choice.pressed]} accessibilityRole="button">
              <Text style={[choice.text, choice.textOn]}>Open</Text>
            </Pressable>
            <Pressable testID={`moment-suggestion-dismiss-${s.id}`} onPress={() => dismiss(s)} style={({ pressed }) => [choice.chip, st.dismiss, pressed && choice.pressed]} accessibilityRole="button">
              <Text style={choice.text}>Dismiss</Text>
            </Pressable>
          </View>
        </View>
      )) : null}
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { gap: 14 },
  group: { gap: 10 },
  head: { ...voice.section, color: brand.ink },
  title: { ...voice.card, color: brand.ink },
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  meta: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  again: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  link: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline' },
  card: { borderRadius: corner.tile, backgroundColor: brand.soft, padding: 18, gap: 6 },
  // An invitation waits for an answer: it is the orange one.
  invite: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: corner.tile, backgroundColor: brand.orange, padding: 18 },
  words: { flex: 1, gap: 2 },
  inviteTitle: { ...voice.card, color: brand.ink },
  inviteMeta: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.15, color: brand.ink },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  dismiss: { backgroundColor: brand.paper },
});
