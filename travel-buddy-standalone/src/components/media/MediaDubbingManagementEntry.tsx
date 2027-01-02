import React, { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { useSession } from '../../context/SessionContext.tsx';
import { resolveCaptionSource, type CaptionSource } from '../../services/media/captions.ts';
import { subscribeDubbingAuth } from '../../services/media/dubbing.ts'; import { isDeviceFile } from '../../lib/deviceFile.ts';
import { MediaDubbingManagement } from './MediaDubbingManagement.tsx';
import { look } from './consentSheetLook.tsx';
import { brand, corner } from '../../theme/brand.ts'; import { useOnWatch, WatchSlot, watchLook } from './WatchVideoControls.tsx';

/** `watch`: the video of this id on Watch. The words over it show the button to whoever made the video. */
export function MediaDubbingManagementEntry({ source, active, onWithdrawn, watch }: { source: string; active: boolean; onWithdrawn: () => void; watch?: string }) {
  const { userId, isAuthed } = useSession();
  if (!active || !isAuthed || !userId || isDeviceFile(source)) return null; // a file that is still only on this phone has no AI audio to manage
  return <OwnerEntry key={JSON.stringify([source, userId])} source={source} userId={userId} onWithdrawn={onWithdrawn} watch={watch} />;
}

function OwnerEntry({ source, userId, onWithdrawn, watch }: { source: string; userId: string; onWithdrawn: () => void; watch?: string }) {
  const [opened, setOpened] = useState(false); const onWatch = useOnWatch(watch);
  const [descriptor, setDescriptor] = useState<CaptionSource | null>(null);
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const foreground = useRef(AppState.currentState === 'active');
  const cancel = () => {
    pending.current?.abort(); pending.current = null;
    if (deadline.current !== null) clearTimeout(deadline.current);
    deadline.current = null;
  };
  const close = () => { cancel(); setOpened(false); setDescriptor(null); setMessage(''); };
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeDubbingAuth(close);
    const listener = AppState.addEventListener('change', state => {
      foreground.current = state === 'active';
      if (!foreground.current) close();
    });
    return () => { mounted.current = false; cancel(); unsubscribe(); listener.remove(); };
  }, []);
  async function open() {
    if (!foreground.current || pending.current) return;
    cancel(); setOpened(true); setDescriptor(null); setMessage('Checking owner permission…');
    const controller = new AbortController(); pending.current = controller;
    deadline.current = setTimeout(() => {
      if (pending.current !== controller) return;
      cancel(); if (mounted.current) setMessage('Owner permission could not be confirmed. Close and try again.');
    }, 10_000);
    try {
      const value = await resolveCaptionSource(source, controller.signal, { forDubbingManagement: true });
      if (controller.signal.aborted || pending.current !== controller || !mounted.current) return;
      if (!value.canEdit) throw new Error('not_owner');
      setDescriptor(value); setMessage('');
    } catch {
      if (!controller.signal.aborted && pending.current === controller && mounted.current) setMessage('Only the current video owner can manage AI audio. Permission could not be confirmed.');
    } finally { if (pending.current === controller) cancel(); }
  }
  return <>
    <WatchSlot id={watch} part="privacy"><Pressable style={onWatch ? watchLook.button : styles.open} accessibilityRole="button" accessibilityLabel="Manage AI audio permission" onPress={() => { void open(); }}><Text style={onWatch ? watchLook.text : styles.light}>AI audio privacy</Text></Pressable></WatchSlot>
    <Modal visible={opened} transparent animationType="slide" onRequestClose={close}>
      <View style={styles.shade}><ScrollView style={styles.sheet} contentContainerStyle={styles.inside}>
        {descriptor ? <MediaDubbingManagement source={descriptor} userId={userId} open={opened} onClose={close} onWithdrawn={onWithdrawn} /> : <>
          <Text accessibilityLiveRegion="polite" style={look.copy}>{message}</Text>
          <Pressable style={look.quiet} accessibilityRole="button" accessibilityLabel="Close AI audio privacy" onPress={close}><Text style={look.quietText}>Close</Text></Pressable>
        </>}
      </ScrollView></View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  open: { position: 'absolute', top: 62, right: 10, /* below the player's full-screen button (top 10, 44 high) */ backgroundColor: 'rgba(20,20,22,0.82)', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 999 },
  light: { color: '#fff', fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25 },
  shade: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(20,20,22,0.5)', paddingTop: 64 },
  sheet: { flexGrow: 0, backgroundColor: brand.paper, maxHeight: '85%', borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, width: '100%', maxWidth: 560, alignSelf: 'center' },
  inside: { padding: 20, paddingBottom: 34, gap: 16 },
});
