/**
 * ShareFaces: who gets it. The chats as large round portraits, people found by name in rows, and the two fields around
 * them. ShareSheet and DiscoveryShareSheet draw the same people the same way; what a tap does stays with them.
 */
import React, { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Check, Plus, Search, X } from 'lucide-react-native';
import type { ThreadSummary } from '../../services/messaging.ts';
import type { TravelerSearchResult } from '../../services/follows.ts';
import { handleUnderName, primaryIdentityText } from '../../lib/displayIdentity.ts';
import { brand } from '../../theme/brand.ts';
import { avatar, radius, space } from '../../theme/tokens.ts';
import { fieldBox } from '../settings/SettingsUI.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { DraftDismiss, DraftInput } from '../ui/Modal.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { boxShowsFocus, SHEET_PAD, SHEET_WIDTH } from '../ui/SheetParts.tsx';
import { TicketShape } from '../ui/Ticket.tsx'; import { spokenValue } from '../../lib/spokenValue.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

const FACE = 68;
/** The rows of portraits stand a little nearer to the edge than words do: a circle needs less room. */
const EDGE = 12;

/** What the line under the name says of a chat; any other is a direct message. */
const THREAD_KIND: Record<string, string> = {
  trip: 'Trip chat', circle: 'Circle', group: 'Group chat', rent_buddy_booking: 'Travel partner chat',
};

function useFaceColumns(): { columns: number; cell: number } {
  const { width, fontScale } = useWindowDimensions();
  const room = Math.min(width, SHEET_WIDTH) - EDGE * 2;
  const columns = Math.max(2, Math.floor(room / (84 * Math.min(1.5, Math.max(1, fontScale)))));
  return { columns, cell: Math.floor(room / columns) };
}

function ChatFace({ thread, selected, onPress, width, named }: {
  thread: ThreadSummary; selected: boolean; onPress: () => void; width: number;
  /** Says "Select" and the name in one, with the kind of chat as its value. */
  named?: boolean;
}) {
  const isDirect = thread.threadType === 'direct' || thread.threadType === 'rent_buddy_booking';
  const other = thread.otherMembers[0];
  const displayName = thread.title ?? (isDirect && other ? other.name : 'Chat');
  const kind = THREAD_KIND[thread.threadType] ?? 'Direct message';
  const isPerson = !(thread.threadType in THREAD_KIND);
  return (
    <Pressable
      style={({ pressed }) => [s.face, { width }, pressed && s.pressed]} onPress={onPress} accessibilityRole="button"
      accessibilityLabel={named ? `Select ${displayName}` : undefined}
      // A chat with one person says so only here: under a face the words were cut, and the face says it.
      accessibilityValue={spokenValue((named || isPerson) && kind)}
      accessibilityState={{ selected }} {...webState({ selected })}
    >
      <View>
        <Avatar
          uri={isDirect && other ? other.avatarUrl : null}
          name={displayName}
          kind={thread.threadType === 'trip' ? 'trip' : thread.threadType === 'circle' ? 'circle' : 'person'}
          size={FACE}
        />
        {selected ? <View pointerEvents="none" style={s.ring} /> : null}
        {selected ? (
          <View pointerEvents="none" style={s.chosen}>
            <View style={StyleSheet.absoluteFill}><TicketShape width={36} height={26} tilted /></View>
            <View><Check size={17} color={brand.ink} strokeWidth={3} /></View>
          </View>
        ) : null}
      </View>
      <Text style={s.faceName} numberOfLines={2}>{displayName}</Text>
      {isPerson ? null : <Text style={s.faceKind} numberOfLines={2}>{kind}</Text>}
    </Pressable>
  );
}

type Choose = { selectedId: string | null; onSelect: (thread: ThreadSummary) => void; named?: boolean };

/** All chats, behind the way to a new one. */
export function ChatFaces({ threads, selectedId, onSelect, named, onNew }: Choose & { threads: ThreadSummary[]; onNew: () => void }) {
  const { columns, cell } = useFaceColumns();
  return (
    <FlatList<ThreadSummary | null>
      key={columns}
      numColumns={columns}
      keyboardShouldPersistTaps="handled"
      data={[null, ...threads]}
      keyExtractor={thread => thread?.id ?? 'new'}
      style={s.list}
      contentContainerStyle={s.faces}
      showsVerticalScrollIndicator={false}
      renderItem={({ item: thread }) => thread
        ? <ChatFace thread={thread} width={cell} selected={selectedId === thread.id} onPress={() => onSelect(thread)} named={named} />
        : (
          <DraftDismiss accessibilityRole="button" style={({ pressed }) => [s.face, { width: cell }, pressed && s.pressed]} onPress={onNew}>
            <View style={s.newFace}><Plus size={28} color={brand.paper} strokeWidth={2.4} /></View>
            <Text style={s.faceName} numberOfLines={2}>New Telegraph</Text>
          </DraftDismiss>
        )}
    />
  );
}

/** The chats a search found, for inside what scrolls. */
export function FoundChats({ threads, selectedId, onSelect, named }: Choose & { threads: ThreadSummary[] }) {
  const { cell } = useFaceColumns();
  return (
    <View style={[s.faces, s.found]}>
      {threads.map(thread => <ChatFace key={thread.id} thread={thread} width={cell} selected={selectedId === thread.id} onPress={() => onSelect(thread)} named={named} />)}
    </View>
  );
}

/** Where there are no portraits to stand beside. */
export function NewTelegraphRow({ onPress }: { onPress: () => void }) {
  return (
    <DraftDismiss accessibilityRole="button" style={({ pressed }) => [s.row, pressed && s.rowPressed]} onPress={onPress}>
      <View style={[s.newFace, s.newSmall]}><Plus size={24} color={brand.paper} strokeWidth={2.4} /></View>
      <View style={s.words}>
        <Text style={s.name}>New Telegraph</Text>
        <Text style={s.sub}>Start a new conversation</Text>
      </View>
    </DraftDismiss>
  );
}

export function FoundPerson({ user, onPress }: { user: TravelerSearchResult; onPress: () => void }) {
  const handle = handleUnderName(user); // beside a shown name only
  const displayName = primaryIdentityText(user, 'Unknown');
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [s.row, pressed && s.rowPressed]} onPress={onPress}>
      <Avatar uri={user.avatarUrl} name={displayName} kind="person" size={avatar.s56} />
      <View style={s.words}>
        <Text style={s.name} numberOfLines={1}>{displayName}</Text>
        {handle ? <Text style={s.sub} numberOfLines={1}>{handle}</Text> : null}
      </View>
      <View style={s.send}><Text style={s.sendText}>Send</Text></View>
    </Pressable>
  );
}

export function FacesLoading() {
  const { columns, cell } = useFaceColumns();
  return (
    <View accessible accessibilityLabel="Loading your chats" accessibilityState={{ busy: true }} style={[s.faces, s.found]}>
      {Array.from({ length: columns * 2 }, (_, i) => (
        <View key={i} style={[s.face, { width: cell }]}>
          <ShimmerBox width={FACE} height={FACE} borderRadius={FACE / 2} />
          <ShimmerBox width={cell * 0.6} height={13} borderRadius={6} />
        </View>
      ))}
    </View>
  );
}

export function SearchPeople({ value, onChangeText, editable }: { value: string; onChangeText: (text: string) => void; editable: boolean }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={[s.search, focused && s.searchOn]}>
      <Search size={20} color={brand.ink} strokeWidth={2.3} />
      <TextInput
        style={s.searchInput}
        accessibilityLabel="Search chats or find someone" placeholder="Search chats or find someone…"
        placeholderTextColor={brand.secondary}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      {value.length > 0 && (
        <Pressable onPress={() => onChangeText('')} style={s.clear} hitSlop={6} accessibilityRole="button" accessibilityLabel="Clear search">
          <X size={18} color={brand.ink} strokeWidth={2.4} />
        </Pressable>
      )}
    </View>
  );
}

export function ShareNote({ value, onChangeText, saved }: { value: string; onChangeText: (text: string) => void; saved?: string }) {
  return (
    <DraftInput
      {...(saved !== undefined ? { saved } : {})}
      style={s.note}
      accessibilityLabel="Note (optional)" placeholder="Add a note (optional)…"
      placeholderTextColor={brand.secondary}
      value={value}
      onChangeText={onChangeText}
      maxLength={200}
      multiline
    />
  );
}

const s = StyleSheet.create({
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  list: { flexGrow: 0, flexShrink: 1, minHeight: 116 },
  faces: { paddingHorizontal: EDGE, paddingTop: space.xs, paddingBottom: space.sm, rowGap: space.md },
  found: { flexDirection: 'row', flexWrap: 'wrap' },
  face: { alignItems: 'center', gap: 3, paddingHorizontal: 4, paddingTop: 5 },
  // Outside the portrait, so that the face does not shrink when it is chosen.
  ring: { position: 'absolute', top: -5, right: -5, bottom: -5, left: -5, borderRadius: radius.pill, borderWidth: 3, borderColor: brand.orange },
  chosen: { position: 'absolute', right: -10, bottom: -4, width: 36, height: 26, alignItems: 'center', justifyContent: 'center' },
  newFace: { width: FACE, height: FACE, borderRadius: FACE / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  newSmall: { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2 },
  faceName: { fontSize: 14, lineHeight: 17, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, textAlign: 'center', marginTop: 5 },
  faceKind: { fontSize: 12, lineHeight: 16, letterSpacing: -0.05, color: brand.secondary, textAlign: 'center' },

  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: SHEET_PAD, paddingVertical: 9 },
  rowPressed: { backgroundColor: brand.soft },
  words: { flex: 1 },
  name: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  sub: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  send: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 18, borderRadius: radius.pill, backgroundColor: brand.ink },
  sendText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },

  search: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: SHEET_PAD, marginBottom: space.md, minHeight: 52, paddingLeft: space.lg, paddingRight: space.xs, borderRadius: 28, borderWidth: 2, borderColor: 'transparent', backgroundColor: brand.soft },
  searchOn: { borderColor: brand.ink, backgroundColor: brand.paper },
  searchInput: { flex: 1, minWidth: 0, minHeight: 52, fontSize: 16, letterSpacing: -0.2, color: brand.ink, padding: 0, ...boxShowsFocus },
  clear: { width: avatar.s40, height: avatar.s40, alignItems: 'center', justifyContent: 'center' },
  note: { ...fieldBox, marginHorizontal: SHEET_PAD, marginTop: space.sm, maxHeight: 108, paddingTop: 15, paddingBottom: 15 },
});
