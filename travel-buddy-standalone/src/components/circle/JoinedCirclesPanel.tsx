/**
 * JoinedCirclesPanel — the circles of OTHER people that the viewer belongs to, each with a button that opens its chat
 * (CB112).
 *
 * Somebody who left such a chat comes back only by opening it themselves, and the Circle screen only ever opened the
 * viewer's own. Opening is the wish to return, so nothing here opens a chat without a tap: showing the list asks for the
 * list only.
 *
 * The list is GET /users/:id/circles for the viewer (the server leaves out owners across a block). A failed read says so
 * with a retry. Without any joined circle the panel is not shown.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { MessageCircle } from 'lucide-react-native';
import { getProfileTabPage, type ProfileCircleItem } from '../../services/profileTabs.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { primaryIdentityText } from '../../lib/displayIdentity.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { brand } from '../../theme/brand.ts'; import { circle, EDGE } from './circleLook.ts';

type Props = {
  viewerId: string;
  /** The circle whose chat is being opened, if any; no other one can be opened meanwhile. */
  opening: string | null;
  onOpenChat: (circleOwnerId: string, title: string) => void;
};

export function JoinedCirclesPanel({ viewerId, opening, onOpenChat }: Props) {
  const { blockedIds, blockerIds } = useBlockedIds();
  const [items, setItems] = useState<ProfileCircleItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const request = useRef(0);

  const load = useCallback(async (cursor: string | null) => {
    const id = ++request.current;
    setState('loading');
    const page = await getProfileTabPage('circles', viewerId, cursor);
    if (id !== request.current) return;
    if (page.status !== 'ok') { setState('error'); return; }
    setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
    setNext(page.nextCursor);
    setState('ready');
  }, [viewerId]);

  useEffect(() => {
    void load(null);
    return () => { request.current += 1; };
  }, [load]);

  const shown = items.filter((c) => !blockedIds?.has(c.circleOwnerId) && !blockerIds?.has(c.circleOwnerId));
  if (shown.length === 0 && state !== 'error' && !next) return null;

  return (
    <View style={s.card} testID="joined-circles">
      <Text style={s.title} accessibilityRole="header">Circles you belong to</Text>
      {shown.map((c) => {
        const owner = primaryIdentityText({ name: c.ownerDisplayName, handle: c.ownerHandle });
        const title = `${owner}'s circle`;
        const busy = opening === c.circleOwnerId;
        return (
          <View key={c.circleOwnerId} style={[circle.person, s.row]}>
            <Avatar uri={c.ownerAvatarUrl} name={owner.replace(/^@/, '')} size={48} />
            <Text style={s.name} numberOfLines={2}>{title}</Text>
            <Pressable
              style={({ pressed }) => [circle.quietAct, s.open, opening !== null && !busy && circle.off, pressed && circle.pressed]}
              onPress={() => onOpenChat(c.circleOwnerId, title)}
              disabled={opening !== null}
              accessibilityRole="button"
              accessibilityLabel={`Open the chat of ${title}`}
              accessibilityState={{ disabled: opening !== null, busy }}
              testID={`joined-circle-open-${c.circleOwnerId}`}
            >
              {busy ? <ActivityIndicator size="small" color={brand.ink} /> : (
                <>
                  <MessageCircle size={18} strokeWidth={2.3} color={brand.ink} />
                  <Text style={circle.quietActText}>Open chat</Text>
                </>
              )}
            </Pressable>
          </View>
        );
      })}
      {state === 'loading' ? (
        <ActivityIndicator color={brand.ink} />
      ) : state === 'error' ? (
        <View style={s.failed}>
          <Text style={circle.small}>Couldn't load the circles you belong to.</Text>
          <Pressable onPress={() => { void load(items.length > 0 ? next : null); }} accessibilityRole="button" accessibilityLabel="Try loading the circles you belong to again" style={({ pressed }) => [circle.quietAct, pressed && circle.pressed]} testID="joined-circles-retry">
            <Text style={circle.quietActText}>Try again</Text>
          </Pressable>
        </View>
      ) : next ? (
        <Pressable onPress={() => { void load(next); }} accessibilityRole="button" accessibilityLabel="Show more circles you belong to" style={({ pressed }) => [circle.quietAct, pressed && circle.pressed]} testID="joined-circles-more">
          <Text style={circle.quietActText}>Show more</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { marginHorizontal: EDGE, marginTop: 30, gap: 2 },
  title: { ...circle.title, marginBottom: 4 },
  row: { flexWrap: 'wrap', rowGap: 6 }, // the button goes under a name that would be cut beside it
  name: { ...circle.name, flexGrow: 1, flexShrink: 1, flexBasis: 112, minWidth: 0 },
  open: { marginLeft: 'auto' },
  failed: { alignItems: 'flex-start', gap: 10 },
});
