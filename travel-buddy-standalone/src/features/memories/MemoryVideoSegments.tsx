import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Modal, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { Video, ResizeMode, type AVPlaybackStatus } from 'expo-av';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { useSession } from '../../context/SessionContext.tsx';
import { supabase } from '../../lib/supabase.ts'; import { typedNumber } from '../../lib/typedNumber.ts';
import { color, radius, space, type as typography } from '../../theme/tokens.ts';
import {
  createMemoryVideoSegment, deleteMemoryVideoSegment, listMemoryVideoSegments, newVideoSegmentOperationId,
  resolveMemoryVideoOriginal, sameVideoSegmentSource,
  type MemoryVideoSegment, type VideoSegmentFailureKind, type VideoSegmentList, type VideoSegmentScope, type VideoSegmentSource,
} from '../../services/memoryVideoSegments.ts';

export interface MemoryVideoSegmentsProps extends VideoSegmentScope {
  uri: string;
  style?: StyleProp<ViewStyle>;
}

const messages: Record<VideoSegmentFailureKind, string> = {
  feature_disabled: tr('memories.videoSegmentsNotAvailableYetCanStill'),
  degraded_unavailable: tr('memories.segmentsTemporarilyUnavailableCanStill'),
  not_found: tr('memories.thisVideoNoLongerAvailable'),
  unauthenticated: tr('memories.signAgainViewVideo'),
  forbidden: tr('memories.thisVideoNoLongerAvailable'),
  conflict: tr('memories.theVideoSegmentChangedRefreshBefore'),
  invalid_payload: tr('memories.chooseStartEndWithinVideoEndAfter'),
  network_unreachable: tr('memories.couldNotConnectRefreshTryAgain'),
  cancelled: tr('memories.requestCancelledRefreshTryAgain'),
};

function milliseconds(value: string): number | null {
  const typed = typedNumber(value, 3);
  if (typed === null) return null;
  const amount = Math.round(typed * 1000);
  return Number.isSafeInteger(amount) && amount <= 2147483647 ? amount : null;
}

function seconds(value: number): string { return String(value / 1000); }

function isDenied(kind: VideoSegmentFailureKind): boolean {
  return kind === 'not_found' || kind === 'forbidden' || kind === 'unauthenticated';
}

function allowsOriginal(kind: VideoSegmentFailureKind): boolean {
  return kind === 'feature_disabled' || kind === 'degraded_unavailable';
}

function sameOriginal(left: VideoSegmentSource, right: VideoSegmentSource): boolean {
  return sameVideoSegmentSource(left, right) && left.mediaRef === right.mediaRef;
}

interface PlaybackResume {
  source: VideoSegmentSource | null;
  mediaRef: string;
  segment: MemoryVideoSegment | null;
  position: number;
  shouldPlay: boolean;
}

interface PlaybackLease {
  generation: number;
  credentialRevision: number;
  source: VideoSegmentSource | null;
  mediaRef: string;
  segment: MemoryVideoSegment | null;
  video: Video;
  expiresAt: number;
}

export function MemoryVideoSegments(props: MemoryVideoSegmentsProps) {
  const { userId } = useSession();
  if (!userId || userId !== props.ownerId) return null;
  return <OwnerVideoSegments key={`${userId}:${props.memoryId}:${props.itemId}:${props.uri}`} {...props} />;
}

function OwnerVideoSegments({ ownerId, memoryId, itemId, uri, style }: MemoryVideoSegmentsProps) {
  const scope = useMemo(() => ({ ownerId, memoryId, itemId }), [ownerId, memoryId, itemId]);
  const player = useRef<Video | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const focused = useRef(false);
  const foreground = useRef(AppState.currentState === null || AppState.currentState === 'active');
  const accountValid = useRef(true);
  const busyRef = useRef(false);
  const snapshotRef = useRef<VideoSegmentList | null>(null);
  const range = useRef<MemoryVideoSegment | null>(null);
  const operationId = useRef<string | null>(null);
  const epoch = useRef(0);
  const actionSequence = useRef(0);
  const playbackGeneration = useRef(0);
  const playback = useRef<PlaybackLease | null>(null);
  const credentialRevision = useRef(0);
  const restartForCredentials = useRef<() => void>(() => {});
  const lastPlayback = useRef<PlaybackResume | null>(null);
  const relocation = useRef<{ epoch: number; resume: PlaybackResume | null } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [snapshot, setSnapshot] = useState<VideoSegmentList | null>(null);
  const [busy, setBusy] = useState(true);
  const [available, setAvailable] = useState(true);
  const [playerEpoch, setPlayerEpoch] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [previewing, setPreviewing] = useState(0);
  const [message, setMessage] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [label, setLabel] = useState('');

  const replacePlayer = useCallback(() => { epoch.current += 1; setPlayerEpoch(epoch.current); }, []);

  const current = useCallback((controller: AbortController) => (
    lifecycle.current === controller && !controller.signal.aborted && accountValid.current && focused.current && foreground.current
  ), []);

  const stop = useCallback(() => {
    playbackGeneration.current += 1;
    playback.current = null;
    range.current = null;
    setPreviewing(0);
    setPlaying(false);
    if (lastPlayback.current) lastPlayback.current.shouldPlay = false;
    const video = player.current;
    if (video) void video.pauseAsync().catch(() => undefined);
  }, []);

  const resetDraft = useCallback(() => {
    operationId.current = null;
    setStart(''); setEnd(''); setLabel('');
  }, []);

  const clear = useCallback(() => {
    actionSequence.current += 1;
    lifecycle.current?.abort();
    lifecycle.current = null;
    relocation.current = null;
    lastPlayback.current = null;
    setFullscreen(false);
    busyRef.current = false;
    stop();
    const video = player.current;
    if (video) void video.unloadAsync().catch(() => undefined);
    snapshotRef.current = null;
    setSnapshot(null);
    setBusy(false);
    setAvailable(false);
    resetDraft();
  }, [resetDraft, stop]);

  const adopt = useCallback((next: VideoSegmentList) => {
    if (snapshotRef.current && !sameOriginal(snapshotRef.current.source, next.source)) {
      stop(); lastPlayback.current = null; resetDraft();
      replacePlayer();
    }
    if (range.current && !next.segments.some(segment => segment.id === range.current?.id)) stop();
    snapshotRef.current = next;
    setSnapshot(next);
  }, [replacePlayer, resetDraft, stop]);

  const refuse = useCallback((kind: VideoSegmentFailureKind) => {
    stop();
    lastPlayback.current = null;
    relocation.current = null;
    snapshotRef.current = null;
    setSnapshot(null);
    setMessage(messages[kind]);
    if (isDenied(kind)) {
      setAvailable(false);
      setFullscreen(false);
      const video = player.current;
      if (video) void video.unloadAsync().catch(() => undefined);
      resetDraft();
    }
  }, [resetDraft, stop]);

  const refresh = useCallback(() => {
    clear();
    if (!accountValid.current || !focused.current || !foreground.current) return;
    const controller = new AbortController();
    lifecycle.current = controller;
    replacePlayer();
    setAvailable(true);
    setBusy(true); busyRef.current = true;
    setMessage('');
    void listMemoryVideoSegments(scope, controller.signal).then(result => {
      if (!current(controller)) return;
      if (result.ok) adopt(result); else refuse(result.kind);
      busyRef.current = false; setBusy(false);
    });
  }, [adopt, clear, current, refuse, replacePlayer, scope]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    refresh();
    return () => { focused.current = false; clear(); };
  }, [clear, refresh]));

  useEffect(() => {
    const state = AppState.addEventListener('change', next => {
      foreground.current = next === 'active';
      if (foreground.current) refresh(); else clear();
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED' && session?.user.id === ownerId) {
        credentialRevision.current += 1;
        // Never acquire a token inside the auth callback's session lock.
        queueMicrotask(() => restartForCredentials.current());
        return;
      }
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN' || session?.user.id !== ownerId) {
        accountValid.current = event !== 'SIGNED_OUT' && session?.user.id === ownerId;
        clear();
        if (accountValid.current) refresh();
      }
    });
    return () => { state.remove(); subscription.unsubscribe(); };
  }, [clear, ownerId, refresh]);

  const run = async (work: (controller: AbortController) => Promise<void>) => {
    const controller = lifecycle.current;
    if (!controller || !current(controller) || busyRef.current) return;
    actionSequence.current += 1;
    const sequence = actionSequence.current;
    busyRef.current = true; setBusy(true); setMessage('');
    stop();
    try { await work(controller); } catch {
      if (current(controller) && sequence === actionSequence.current) { stop(); setMessage(tr('memories.videoCouldNotPlayedRefreshTryAgain')); }
    } finally {
      if (current(controller) && sequence === actionSequence.current) { busyRef.current = false; setBusy(false); }
    }
  };

  const play = (selected?: MemoryVideoSegment, resume?: PlaybackResume) => run(async controller => {
    const generation = playbackGeneration.current;
    const active = () => current(controller) && playbackGeneration.current === generation;
    const latest = await listMemoryVideoSegments(scope, controller.signal);
    if (!active()) return;
    if (!latest.ok) {
      if (selected || !allowsOriginal(latest.kind)) { refuse(latest.kind); return; }
      snapshotRef.current = null;
      setSnapshot(null);
      setMessage(messages[latest.kind]);
    } else {
      adopt(latest);
      if (selected && (!sameVideoSegmentSource(selected, latest.source)
        || !latest.segments.some(segment => segment.id === selected.id))) {
        setMessage(messages.conflict); return;
      }
    }
    if (!active()) { setMessage(messages.conflict); return; }
    const mediaRef = latest.ok ? latest.source.mediaRef : uri;
    if (resume && (resume.mediaRef !== mediaRef || (resume.source
      ? !latest.ok || !sameOriginal(resume.source, latest.source) : latest.ok))) {
      refuse('conflict'); return;
    }
    const signed = await resolveMemoryVideoOriginal(scope, mediaRef, controller.signal);
    if (!active()) return;
    if (!signed.ok) { refuse(signed.kind); return; }
    const signedRevision = credentialRevision.current;
    const rechecked = await listMemoryVideoSegments(scope, controller.signal);
    if (!active()) return;
    if (latest.ok) {
      if (!rechecked.ok) { refuse(rechecked.kind); return; }
      if (!sameOriginal(latest.source, rechecked.source)
        || (selected && !rechecked.segments.some(segment => segment.id === selected.id))) {
        refuse('conflict'); return;
      }
      adopt(rechecked);
    } else if (rechecked.ok || !allowsOriginal(rechecked.kind)) {
      refuse(rechecked.ok ? 'conflict' : rechecked.kind); return;
    }
    const video = player.current;
    if (!video || !active()) return;
    const lease: PlaybackLease = {
      generation, credentialRevision: signedRevision, source: latest.ok ? latest.source : null, mediaRef, segment: selected ?? null, video, expiresAt: Date.now() + 15000,
    };
    playback.current = lease;
    range.current = selected ?? null;
    setPreviewing(generation);
    const authorized = () => {
      if (active() && playback.current === lease && player.current === video && Date.now() < lease.expiresAt) return true;
      if (active()) refuse('network_unreachable');
      void video.pauseAsync().catch(() => undefined);
      void video.unloadAsync().catch(() => undefined);
      return false;
    };
    await video.unloadAsync();
    if (!authorized()) return;
    if (!isLoadablePlaybackUri(signed.uri)) { refuse('degraded_unavailable'); return; } await video.loadAsync({ uri: signed.uri, ...(signed.headers ? { headers: signed.headers } : {}) }, { shouldPlay: false, isLooping: false, progressUpdateIntervalMillis: 50 }); // 2026-10-24: the one playback rule
    if (!authorized()) return;
    const position = Math.max(selected?.startMs ?? 0, Math.min(resume?.position ?? selected?.startMs ?? 0,
      selected?.endMs ?? (latest.ok ? latest.source.durationMs : Number.MAX_SAFE_INTEGER)));
    await video.setPositionAsync(position, { toleranceMillisBefore: 0, toleranceMillisAfter: 0 });
    if (!authorized()) return;
    lastPlayback.current = { source: lease.source, mediaRef, segment: selected ?? null, position, shouldPlay: resume?.shouldPlay !== false };
    if (resume?.shouldPlay !== false) await video.playAsync();
    if (authorized()) setPlaying(resume?.shouldPlay !== false);
  });

  restartForCredentials.current = () => {
    const lease = playback.current;
    const previous = lastPlayback.current;
    if (!lease || !previous || busyRef.current || lease.credentialRevision === credentialRevision.current) return;
    const resume = { ...previous };
    stop();
    // Reuse the original player and its existing source/permission checks;
    // preserve segment, position, paused state, and the unsaved editor draft.
    void play(resume.segment ?? undefined, resume);
  };

  useEffect(() => {
    if (!previewing) return;
    const controller = lifecycle.current;
    const playbackLease = playback.current;
    if (!controller || !playbackLease || playbackLease.generation !== previewing) return;
    const active = () => current(controller) && playback.current === playbackLease && playbackGeneration.current === previewing;
    let pending = false;
    const expire = () => {
      if (active()) refuse('network_unreachable');
    };
    let lease = setTimeout(expire, Math.max(0, playbackLease.expiresAt - Date.now()));
    const recheck = async () => {
      try {
        const result = await listMemoryVideoSegments(scope, controller.signal);
        if (!active()) return;
        if (playbackLease.source) {
          if (!result.ok) { refuse(result.kind); return; }
          if (!sameOriginal(playbackLease.source, result.source)
            || (playbackLease.segment && !result.segments.some(segment => segment.id === playbackLease.segment?.id))) {
            refuse('conflict'); return;
          }
        } else {
          if (result.ok || !allowsOriginal(result.kind)) { refuse(result.ok ? 'conflict' : result.kind); return; }
          const signed = await resolveMemoryVideoOriginal(scope, playbackLease.mediaRef, controller.signal);
          if (!active()) return;
          if (!signed.ok) { refuse(signed.kind); return; }
        }
        if (Date.now() >= playbackLease.expiresAt) { expire(); return; }
        playbackLease.expiresAt = Date.now() + 15000;
        clearTimeout(lease);
        lease = setTimeout(expire, 15000);
      } catch {
        if (active()) refuse('network_unreachable');
      } finally { pending = false; }
    };
    const timer = setInterval(() => {
      if (!active() || pending || busyRef.current) return;
      if (playbackLease.credentialRevision !== credentialRevision.current) { restartForCredentials.current(); return; }
      pending = true;
      void recheck();
    }, 5000);
    return () => { clearInterval(timer); clearTimeout(lease); };
  }, [current, previewing, refuse, scope]);

  const status = (next: AVPlaybackStatus) => {
    const controller = lifecycle.current;
    if (!controller || !current(controller) || epoch.current !== playerEpoch) return;
    const lease = playback.current;
    if (!lease || lease.generation !== previewing || lease.generation !== playbackGeneration.current || lease.video !== player.current) {
      if (!lease && next.isLoaded && next.isPlaying) void player.current?.pauseAsync().catch(() => undefined);
      return;
    }
    if (Date.now() >= lease.expiresAt) { refuse('network_unreachable'); return; }
    if (!next.isLoaded) {
      if (next.error) { stop(); setMessage(tr('memories.videoCouldNotPlayedRefreshTryAgain')); }
      return;
    }
    if (lastPlayback.current) {
      lastPlayback.current.position = next.positionMillis;
      lastPlayback.current.shouldPlay = next.isPlaying;
    }
    const selected = range.current;
    if (selected && (next.positionMillis >= selected.endMs || next.didJustFinish)) {
      stop();
      void player.current?.setStatusAsync({ shouldPlay: false, positionMillis: selected.endMs }).catch(() => undefined);
      return;
    }
    if (next.didJustFinish) { stop(); return; }
    setPlaying(next.isPlaying);
  };

  const switchDisplay = async (next: boolean) => {
    if (next === fullscreen || relocation.current) return;
    if (busyRef.current) {
      // Closing remains available during a pending authorization. Retire it.
      if (!next) refresh();
      return;
    }
    const controller = lifecycle.current;
    if (!controller || !current(controller) || !available) return;
    const resume = lastPlayback.current ? { ...lastPlayback.current } : null;
    const oldPlayer = player.current;
    const transfer = { epoch: epoch.current, resume };
    relocation.current = transfer;
    busyRef.current = true; setBusy(true);
    stop();
    try {
      // Retire the inline player before mounting the modal (and vice versa).
      if (oldPlayer) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let rejectCancelled: () => void = () => {};
        const cancel = () => rejectCancelled();
        try {
          await Promise.race([
            (async () => { await oldPlayer.pauseAsync(); await oldPlayer.unloadAsync(); })(),
            new Promise<never>((_resolve, reject) => {
              rejectCancelled = () => reject(new Error('Display change ended')); // i18n-ignore: caught below, which shows its own message
              controller.signal.addEventListener('abort', cancel, { once: true });
              timer = setTimeout(rejectCancelled, 5000);
            }),
          ]);
        } finally { if (timer) clearTimeout(timer); controller.signal.removeEventListener('abort', cancel); }
      }
      if (!current(controller) || relocation.current !== transfer) return;
      replacePlayer();
      transfer.epoch = epoch.current;
      setFullscreen(next);
    } catch {
      if (current(controller) && relocation.current === transfer) {
        relocation.current = null; lastPlayback.current = null;
        busyRef.current = false; setBusy(false);
        // A native command cannot trap the user in a fullscreen modal.
        if (!next) clear();
        setMessage(tr('memories.videoCouldNotChangeDisplayRefreshTry'));
      }
    }
  };

  useEffect(() => {
    const transfer = relocation.current;
    if (!transfer || transfer.epoch !== playerEpoch || !player.current) return;
    relocation.current = null;
    busyRef.current = false; setBusy(false);
    if (transfer.resume) void play(transfer.resume.segment ?? undefined, transfer.resume);
    // Only a physical player replacement consumes the saved intent. Playback
    // itself changes state and must not retrigger this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullscreen, playerEpoch]);

  const resumeCurrent = () => {
    const previous = lastPlayback.current;
    if (!previous) { void play(); return; }
    const end = previous.segment?.endMs ?? previous.source?.durationMs;
    const position = end != null && previous.position >= end ? previous.segment?.startMs ?? 0 : previous.position;
    void play(previous.segment ?? undefined, { ...previous, position, shouldPlay: true });
  };

  const save = () => {
    const source = snapshotRef.current?.source;
    const startMs = milliseconds(start);
    const endMs = milliseconds(end);
    if (!source || startMs === null || endMs === null || startMs >= endMs || endMs > source.durationMs || label.trim().length > 160) {
      setMessage(messages.invalid_payload); return;
    }
    const id = operationId.current ?? newVideoSegmentOperationId();
    operationId.current = id;
    void run(async controller => {
      const created = await createMemoryVideoSegment(scope, source, {
        operationId: id, assetId: source.assetId, assetVersion: source.assetVersion, startMs, endMs, label: label.trim() || null,
      }, controller.signal);
      if (!current(controller)) return;
      if (!created.ok) {
        if (created.kind === 'conflict' || isDenied(created.kind) || created.kind === 'feature_disabled') refuse(created.kind);
        else setMessage(messages[created.kind]);
        return;
      }
      resetDraft();
      const latest = await listMemoryVideoSegments(scope, controller.signal);
      if (!current(controller)) return;
      if (latest.ok) { adopt(latest); setMessage(tr('memories.segmentSavedOriginalVideoUnchanged')); } else refuse(latest.kind);
    });
  };

  const remove = (selected: MemoryVideoSegment) => run(async controller => {
    const removed = await deleteMemoryVideoSegment(scope, selected.id, controller.signal);
    if (!current(controller)) return;
    if (!removed.ok) { setMessage(messages[removed.kind]); if (isDenied(removed.kind)) refuse(removed.kind); return; }
    if (snapshotRef.current) adopt({ ...snapshotRef.current, segments: snapshotRef.current.segments.filter(segment => segment.id !== selected.id) });
    setMessage(tr('memories.segmentRemovedOriginalVideoUnchanged'));
  });

  const edit = (setter: (value: string) => void) => (value: string) => { operationId.current = null; setter(value); };

  return (
    <View testID="memory-video-segments" style={styles.container}>
      {available && !fullscreen && <Video key={playerEpoch} ref={player} style={[styles.video, style]} resizeMode={ResizeMode.CONTAIN}
        videoStyle={{ width: '100%', height: '100%' }}
        useNativeControls={false} onPlaybackStatusUpdate={status} accessibilityLabel={tr('memories.originalMemoryVideo')} />}
      <Modal visible={fullscreen && available} animationType="fade" presentationStyle="fullScreen"
        supportedOrientations={['portrait', 'landscape']} onRequestClose={() => { void switchDisplay(false); }}>
        <SafeAreaView style={styles.fullscreen} accessibilityViewIsModal>
          <View style={styles.fullscreenBar}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.closeFullscreenVideo')} style={styles.button}
              onPress={() => { void switchDisplay(false); }}><Text style={styles.buttonText}>{tr('memories.closeFullscreen')}</Text></Pressable>
          </View>
          {available && fullscreen && <Video key={playerEpoch} ref={player} style={styles.fullscreenVideo} resizeMode={ResizeMode.CONTAIN}
            videoStyle={{ width: '100%', height: '100%' }}
            useNativeControls={false} onPlaybackStatusUpdate={status} accessibilityLabel={tr('memories.originalMemoryVideoFullscreen')} />}
          <View style={styles.fullscreenBar}>
            <Pressable accessibilityRole="button" accessibilityLabel={playing ? tr('memories.pauseFullscreenVideo') : tr('memories.playFullscreenVideo')}
              disabled={busy} style={[styles.button, busy && styles.disabled]} onPress={playing ? stop : resumeCurrent}>
              <Text style={styles.buttonText}>{playing ? tr('memories.pause') : tr('memories.play')}</Text></Pressable>
            {busy && <ActivityIndicator accessibilityLabel={tr('memories.preparingFullscreenVideo')} color={color.paper} />}
            {!!message && <Text accessibilityLiveRegion="polite" style={styles.fullscreenHint}>{message}</Text>}
          </View>
        </SafeAreaView>
      </Modal>
      <View style={styles.controls}>
        <View style={styles.row}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.playOriginalVideo')} disabled={busy || !available}
            style={[styles.button, (busy || !available) && styles.disabled]} onPress={() => { void play(); }}><Text style={styles.buttonText}>{tr('memories.playOriginal')}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.openVideoFullscreen')} disabled={busy || !available}
            style={[styles.button, (busy || !available) && styles.disabled]} onPress={() => { void switchDisplay(true); }}><Text style={styles.buttonText}>{tr('memories.fullscreen')}</Text></Pressable>
          {playing && <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.pauseVideo')} disabled={busy} style={styles.button} onPress={stop}><Text style={styles.buttonText}>{tr('memories.pause')}</Text></Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.refreshVideoSegments')} style={styles.button} onPress={refresh}><Text style={styles.buttonText}>{tr('common.refresh')}</Text></Pressable>
          {busy && <ActivityIndicator accessibilityLabel={tr('memories.loadingVideoSegments')} color={color.deep} />}
        </View>
        {!!message && <Text accessibilityLiveRegion="polite" style={styles.hint}>{message}</Text>}
        {snapshot && <>
          <Text style={styles.heading}>{tr('memories.videoSegments')}</Text>
          <Text style={styles.hint}>{tr('memories.youChooseTimestampsSegmentsReference')}</Text>
          <Text style={styles.hint}>{tr('memories.originalDuration', { span: formatSpan(seconds(snapshot.source.durationMs), 'second', 'long') })}</Text>
          {snapshot.segments.length === 0 && <Text style={styles.hint}>{tr('memories.noSegmentsYet')}</Text>}
          {snapshot.segments.map(segment => <View key={segment.id} style={styles.segment}>
            <Text style={styles.label}>{segment.label ?? tr('memories.untitledSegment')}</Text>
            <Text style={styles.hint}>{tr('memories.chosenByYou', { spanRange: formatSpanRange(segment.startMs / 1000, segment.endMs / 1000, 'second', 'long') })}</Text>
            <View style={styles.row}>
              <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.playSegment', { label: segment.label ?? tr('memories.untitled'), decimal: formatDecimal(seconds(segment.startMs)), decimal2: formatDecimal(seconds(segment.endMs)) })}
                disabled={busy} style={[styles.button, busy && styles.disabled]} onPress={() => { void play(segment); }}><Text style={styles.buttonText}>{tr('memories.playSegment2')}</Text></Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.removeSegment', { label: segment.label ?? tr('memories.untitled'), decimal: formatDecimal(seconds(segment.startMs)), decimal2: formatDecimal(seconds(segment.endMs)) })}
                disabled={busy} style={[styles.button, busy && styles.disabled]} onPress={() => { void remove(segment); }}><Text style={styles.buttonText}>{tr('common.remove')}</Text></Pressable>
            </View>
          </View>)}
          {snapshot.segments.length < 100 ? <View style={styles.form}>
            <Text style={styles.label}>{tr('memories.addASegment')}</Text>
            <Text style={styles.hint}>{tr('memories.enterSecondsOptionallyUpThreeDecimal')}</Text>
            <TextInput accessibilityLabel={tr('memories.segmentStartInSeconds')} placeholder={tr('memories.startSeconds')} placeholderTextColor={color.mute}
              value={start} onChangeText={edit(setStart)} keyboardType="decimal-pad" maxLength={14} editable={!busy} style={styles.input} />
            <TextInput accessibilityLabel={tr('memories.segmentEndInSeconds')} placeholder={tr('memories.endSeconds')} placeholderTextColor={color.mute}
              value={end} onChangeText={edit(setEnd)} keyboardType="decimal-pad" maxLength={14} editable={!busy} style={styles.input} />
            <TextInput accessibilityLabel={tr('memories.segmentLabel')} placeholder={tr('memories.labelOptional')} placeholderTextColor={color.mute}
              value={label} onChangeText={edit(setLabel)} maxLength={160} editable={!busy} style={styles.input} />
            <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.saveVideoSegment')} disabled={busy} style={[styles.button, busy && styles.disabled]} onPress={save}><Text style={styles.buttonText}>{tr('memories.saveSegment')}</Text></Pressable>
          </View> : <Text style={styles.hint}>{tr('memories.n100SegmentsSavedRemoveOneAddAnother')}</Text>}
        </>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { backgroundColor: color.paperRaised },
  video: { width: '100%', height: 220, backgroundColor: color.ink },
  fullscreen: { flex: 1, backgroundColor: color.ink },
  fullscreenVideo: { flex: 1, width: '100%', backgroundColor: color.ink },
  fullscreenBar: { padding: space.md, gap: space.sm, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  fullscreenHint: { ...typography.small, color: color.paper },
  controls: { padding: space.md, gap: space.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  button: { minHeight: 44, paddingHorizontal: space.md, paddingVertical: space.md, backgroundColor: color.haze, borderRadius: radius.sm, justifyContent: 'center' },
  buttonText: { ...typography.small, fontWeight: '600', color: color.deep },
  disabled: { opacity: 0.5 },
  heading: { ...typography.heading, color: color.ink },
  hint: { ...typography.small, color: color.mute },
  label: { ...typography.bodyStrong, color: color.ink },
  segment: { gap: space.xs, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: color.haze },
  form: { gap: space.sm, marginTop: space.sm },
  input: { minHeight: 44, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, padding: space.md, color: color.ink, ...typography.body, lineHeight: undefined },
});
import { isLoadablePlaybackUri } from '../../services/playbackUri.ts'; import { formatDecimal, formatSpan, formatSpanRange, tr } from '../../i18n/index.ts'; // 2026-10-24 video playback: the one playback rule
