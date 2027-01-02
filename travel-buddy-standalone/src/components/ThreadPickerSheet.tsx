/**
 * ThreadPickerSheet — pick one of your Telegraph chats.
 *
 * Sharing a hidden gem asked the traveller to type a raw "Thread ID", which
 * nobody knows. This lists their chats (GET /api/me/threads, the list the
 * post ShareSheet uses) and answers the chosen thread's id.
 */
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet } from 'react-native';
import { MessageCircle } from 'lucide-react-native';
import { Modal } from './ui/Modal.tsx';
import { Avatar } from './ui/Avatar.tsx';
import { SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetRow, SheetSkeleton, sheetLook } from './ui/SheetParts.tsx';
import { getMyThreads, type ThreadSummary } from '../services/messaging.ts';
import { avatar } from '../theme/tokens.ts';
import { ChatsNotLoaded } from './ChatsNotLoaded.tsx';

interface Props {
  visible: boolean;
  title: string;
  onCancel: () => void;
  onPick: (threadId: string) => void;
}

export function threadPickerLabel(thread: ThreadSummary): { name: string; kind: string } {
  const other = thread.otherMembers?.[0];
  const isDirect = thread.threadType === 'direct' || thread.threadType === 'rent_buddy_booking';
  const name = thread.title ?? (isDirect && other ? other.name : 'Chat');
  const kind = thread.threadType === 'trip' ? 'Trip chat'
    : thread.threadType === 'circle' ? 'Circle chat'
      : isDirect && other?.handle ? `@${other.handle}` : 'Chat';
  return { name, kind };
}

export function ThreadPickerSheet({ visible, title, onCancel, onPick }: Props) {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [failed, setFailed] = useState(false); const [someMissing, setSomeMissing] = useState(false); const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    getMyThreads().then((res) => {
      if (!alive) return;
      if (res.ok && res.data) {
        setThreads((res.data.threads ?? []).filter((th) => !th.archivedAt && th.threadType !== 'rent_buddy_booking'));
        setSomeMissing(!!res.data.degraded?.length); setFailed(false);
      } else {
        setFailed(true);
        setThreads((shown) => shown ?? []); // another try that fails takes nothing away
      }
    });
    return () => { alive = false; };
  }, [visible, attempt]);
  // Opened anew, it starts from nothing. Before the read above, whose answer comes later.
  useLayoutEffect(() => { if (visible) { setThreads(null); setFailed(false); setSomeMissing(false); } }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable accessible={false} style={sheetLook.scrimAround} onPress={onCancel}>
        <Pressable accessible={false} style={sheetLook.page} onPress={() => {}}>
          <SheetHandle />
          <SheetHeader title={title} onClose={onCancel} closeLabel="Cancel" />
          {(failed || someMissing) && (
            <ChatsNotLoaded text={failed && !threads?.length ? 'Your chats could not be loaded. Check your connection and try again.' : undefined} onRetry={() => { if (!threads?.length) setThreads(null); setAttempt((n) => n + 1); }} />
          )}
          {threads === null ? <SheetSkeleton rows={4} face={avatar.s56} label="Loading your chats" />
            : threads.length === 0 ? failed || someMissing ? null : (
              <SheetMessage icon={MessageCircle} title="You have no chats yet." text="Start one from Messages, then share here." />
            ) : (
              <FlatList
                data={threads}
                keyExtractor={(th) => th.id}
                style={s.list}
                showsVerticalScrollIndicator={false}
                renderItem={({ item }) => {
                  const { name, kind } = threadPickerLabel(item);
                  const isDirect = item.threadType === 'direct';
                  return (
                    <SheetRow
                      mark={<Avatar uri={isDirect ? item.otherMembers?.[0]?.avatarUrl : null} name={name} kind={item.threadType === 'trip' ? 'trip' : item.threadType === 'circle' ? 'circle' : 'person'} size={avatar.s56} />}
                      label={name} sub={kind} labelLines={1}
                      onPress={() => onPick(item.id)}
                      accessibilityLabel={`Share to ${name}`} accessibilityValue={{ text: kind }}
                    />
                  );
                }}
              />
            )}
          <SheetEnd />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const s = StyleSheet.create({
  list: { flexGrow: 0, maxHeight: 460 },
});
