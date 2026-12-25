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
import { MessageCircle, Users } from 'lucide-react-native';
import { getProfileTabPage, type ProfileCircleItem } from '../../services/profileTabs.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { primaryIdentityText } from '../../lib/displayIdentity.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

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
      <View style={s.head}>
        <Users size={14} color={color.deep} />
        <Text style={s.title}>{tr('circle.circlesYouBelongTo')}</Text>
      </View>
      {shown.map((c) => {
        const owner = primaryIdentityText({ name: c.ownerDisplayName, handle: c.ownerHandle });
        const title = tr('circle.sCircle', { owner });
        const busy = opening === c.circleOwnerId;
        return (
          <View key={c.circleOwnerId} style={s.row}>
            <Avatar uri={c.ownerAvatarUrl} name={owner.replace(/^@/, '')} size={36} />
            <Text style={s.name} numberOfLines={1}>{title}</Text>
            <Pressable
              style={[s.open, opening !== null && !busy && s.dim]}
              onPress={() => onOpenChat(c.circleOwnerId, title)}
              disabled={opening !== null}
              accessibilityRole="button"
              accessibilityLabel={tr('circle.openTheChatOf', { title })}
              accessibilityState={{ disabled: opening !== null, busy }}
              hitSlop={8}
              testID={`joined-circle-open-${c.circleOwnerId}`}
            >
              {busy ? <ActivityIndicator size="small" color={color.onInk} /> : (
                <>
                  <MessageCircle size={13} color={color.onInk} />
                  <Text style={s.openText}>{tr('circle.openChat')}</Text>
                </>
              )}
            </Pressable>
          </View>
        );
      })}
      {state === 'loading' ? (
        <ActivityIndicator color={color.signal} />
      ) : state === 'error' ? (
        <View style={s.failed}>
          <Text style={s.note}>{tr('circle.couldntLoadCirclesBelong')}</Text>
          <Pressable onPress={() => { void load(items.length > 0 ? next : null); }} accessibilityRole="button" accessibilityLabel={tr('circle.tryLoadingCirclesBelongAgain')} hitSlop={8} testID="joined-circles-retry">
            <Text style={s.link}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : next ? (
        <Pressable onPress={() => { void load(next); }} accessibilityRole="button" accessibilityLabel={tr('circle.showMoreCirclesBelong')} hitSlop={8} testID="joined-circles-more">
          <Text style={s.link}>{tr('common.showMore')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    marginHorizontal: space.lg, marginTop: space.md, padding: space.md, gap: space.sm,
    backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { ...t.bodyStrong, color: color.ink, fontSize: 14, flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 4 },
  name: { ...t.body, color: color.ink, fontWeight: '600', flex: 1 },
  open: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: color.ink,
  },
  dim: { opacity: 0.5 },
  openText: { ...t.small, color: color.onInk, fontWeight: '700', flexShrink: 1 },
  failed: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  note: { ...t.small, color: color.mute },
  link: { ...t.small, color: color.signal, fontWeight: '700' },
});
