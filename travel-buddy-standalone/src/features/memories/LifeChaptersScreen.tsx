import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../components/ui/RouteBackButton.tsx';
import { usePrivateFocusEffect } from '../../hooks/usePrivateSurfaceKey.ts';
import { currentSocialVersion, useSocialVersion } from '../../hooks/useSocialVersion.ts';
import { BookOpen, ChevronDown, ChevronUp, CloudOff, Lock, MapPin, Users } from 'lucide-react-native';
import { useSession } from '../../context/SessionContext.tsx';
import { onAuthChange } from '../../services/auth.ts';
import { getLifeChapters, type LifeChaptersResult } from '../../services/memoryChapters.ts';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketShape } from '../../components/ui/Ticket.tsx';
import { BOOK_PAD, BookRow, BookWaiting } from '../passport/book.tsx';
import { AlbumEmpty, AlbumList } from './album.tsx';
import { album } from './albumLook.ts';

type State = { ownerId: string; result: LifeChaptersResult; current: () => boolean } | null;

export function LifeChaptersScreen() {
  'use no memo'; const { userId, sessionRevision } = useSession();
  const social = useSocialVersion();
  const [state, setState] = useState<State>(null);
  const [reload, setReload] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [observedAuth, setObservedAuth] = useState<{ userId: string | null } | null>(null);
  const ownerId = observedAuth && observedAuth.userId !== userId ? null : userId;
  const generation = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => onAuthChange((nextUserId) => {
    generation.current++;
    activeRequest.current?.abort();
    setState(null);
    setExpanded(null);
    setObservedAuth({ userId: nextUserId });
    setReload((previous) => previous + 1);
  }), []);

  usePrivateFocusEffect(useCallback(() => {
    const requestGeneration = ++generation.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    setState(null);
    setExpanded(null);
    if (ownerId) {
      const current = () => generation.current === requestGeneration && !controller.signal.aborted
        && currentSocialVersion() === social;
      void getLifeChapters(controller.signal, { viewerId:ownerId, signal:controller.signal, isCurrent:current }).then(result => {
        if (current()) setState({ ownerId, result, current });
      });
    }
    return () => {
      generation.current++;
      controller.abort();
      setState(null);
      setExpanded(null);
    };
  }, [ownerId, reload, sessionRevision, social]));

  const result = state?.ownerId === ownerId && state.current() ? state.result : null;
  const chapters = result?.ok ? result.chapters : [];
  return (
    <AlbumList
      testID="life-chapters-screen"
      name="Life Chapters"
      lead="Where you" accent="return"
      note="Private to you. Chapters connect existing memories across trips and visits. They do not make copies."
      onBack={() => returnToPreviousScreen('/memory/timeline')}
      instead={
        !ownerId ? <AlbumEmpty icon={Lock} title="Sign in to see your Life Chapters." failed />
          : !result ? <BookWaiting label="Loading Life Chapters" rows={3} tall={0} />
            : !result.ok ? <AlbumEmpty icon={CloudOff} title={result.message} failed action={{ label: 'Try again', onPress: () => setReload((previous) => previous + 1), testID: 'chapters-retry' }} />
              : chapters.length === 0 ? (
                <>
                  <AlbumEmpty icon={BookOpen} title="No chapters yet" body="Recurring places and people will connect your memories here." scene="road" />
                  {result.recordedTimeCount > 0 ? <Text style={[album.quiet, styles.note]}>Some dates reflect when memories were recorded, not when they happened.</Text> : null}
                </>
              ) : null
      }
      intro={result?.ok && result.recordedTimeCount > 0 ? 'Some dates reflect when memories were recorded, not when they happened.' : null}
      rows={chapters}
      keyOf={(chapter) => chapter.id}
      below={result?.ok && result.truncated ? <Text style={[album.quiet, styles.note]}>Built from part of your history, not your complete lifetime.</Text> : null}
      renderRow={(item, index) => {
        const open = expanded === item.id;
        const from = new Date(item.startedAt).getUTCFullYear(), to = new Date(item.endedAt).getUTCFullYear();
        const Icon = item.kind === 'place' ? MapPin : Users;
        const Turn = open ? ChevronUp : ChevronDown;
        return (
          <View style={styles.chapter}>
            <Pressable onPress={() => setExpanded((current) => current === item.id ? null : item.id)} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} testID={`chapter-${index}`}
              style={({ pressed }) => [styles.head, pressed && album.pressed]}>
              <View style={styles.mark}>
                <View style={StyleSheet.absoluteFill}><TicketShape width={62} height={46} tilted /></View>
                <View style={styles.over}><Icon size={24} color={brand.ink} strokeWidth={2.3} /></View>
              </View>
              <Text style={styles.name}>{item.kind === 'place' ? 'A place you return to' : 'A companion across visits'}</Text>
              <Text style={styles.years}>{from === to ? from : `${from} to ${to}`}</Text>
              <View style={styles.foot}>
                <Text style={styles.count}>{item.memoryIds.length} memories</Text>
                <View style={styles.turn}><Text style={styles.turnText}>{open ? 'Hide memories' : 'Explore memories'}</Text><Turn size={19} color={brand.ink} strokeWidth={2.5} /></View>
              </View>
            </Pressable>
            {open ? <View style={styles.memories}>{item.memoryIds.map((memoryId, memoryIndex) => (
              <BookRow key={memoryId} title={`Open memory ${memoryIndex + 1}`} onPress={() => { if (state?.current()) router.push(`/memory/${memoryId}` as never); }} />
            ))}</View> : null}
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: BOOK_PAD, paddingTop: 16 },
  chapter: { marginHorizontal: 16, marginBottom: 14 },
  head: { borderRadius: corner.card, padding: 22, backgroundColor: brand.ink, gap: 6 },
  mark: { width: 62, height: 46, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  over: { zIndex: 1 },
  name: { ...voice.section, color: brand.paper },
  years: { ...voice.code, color: brand.accent, fontVariant: ['tabular-nums'] },
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 8 },
  count: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  turn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, borderRadius: 22, paddingHorizontal: 18, backgroundColor: brand.paper },
  turnText: { fontSize: 15.5, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  memories: { paddingHorizontal: 10, paddingTop: 4 },
});
