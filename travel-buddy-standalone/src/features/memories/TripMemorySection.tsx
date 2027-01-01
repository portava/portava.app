import { MemoryCollection } from './social/MemoryCollection.tsx'; import { showAlert } from '../../lib/showAlert.ts';
import { ImagePressable } from '../../components/ui/ImagePressable.tsx';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import { PostReferenceCover } from '../../components/PostReferenceCard.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../../services/postDestinations.ts';
/**
 * TripMemorySection — the "Trip Memory" block on the trip screen.
 *
 * Moved out of app/trip/[id].tsx verbatim (lane highlights, 2026-10-03) so its
 * states can be tested without mounting the whole trip screen.
 */
import React, { useState, useEffect } from 'react';
import { View, Text, Pressable, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { ArrowRight, BookImage } from 'lucide-react-native';
import { CachedImage } from '../../components/CachedImage.tsx'; import { MemoryCover } from '../../components/ui/MemoryCover.tsx';
import { getTripMemory, createTripMemory, type Memory } from '../../services/memories.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts'; import { SIDE, tripCard } from '../trips/shared/tripLook.tsx'; import { errorCopy } from '../../lib/errorCopy.ts';

type TripMemoryProps = { tripId: string; isOwner: boolean; tripStatus?: string; ownerId?: string };

export function TripMemorySection(props: TripMemoryProps) {
  return <MemoryCollection key={JSON.stringify([props.tripId, props.ownerId, props.tripStatus, props.isOwner])}>
    {access => <TripMemoryCard {...props} access={access} />}
  </MemoryCollection>;
}

function TripMemoryCard({ tripId, isOwner, ownerId, tripStatus, access }: TripMemoryProps & { access: MemoryDetailAccess }) {
  const pending = React.useRef(false);
  const [memory, setMemory] = useState<Memory | null>(null);
  const [memLoading, setMemLoading] = useState(true);
  // §28.11. Non-null when the read could not be performed. Only a `not_found`
  // means "this trip has no Memory"; a 503 or a dropped connection means
  // nobody knows, and must not become the create offer (which would write a
  // second Memory) or the sentence "No memory for this trip yet".
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [memoryCoverFailed, setMemoryCoverFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setMemLoading(true);
    setLoadError(null);
    if (!access.isCurrent()) return;
    getTripMemory(tripId, access, ownerId).then((res) => {
      if (cancelled || !access.isCurrent()) return;
      if (res.ok) setMemory(res.memory);
      else if (res.kind === 'not_found') setMemory(null);
      else setLoadError(errorCopy(res.message, 'Could not load this trip’s memory.'));
      setMemLoading(false);
    }).catch(() => {
      if (cancelled || !access.isCurrent()) return;
      setLoadError('Could not load this trip’s memory.');
      setMemLoading(false);
    });
    return () => { cancelled = true; };
  }, [tripId, reloadKey, access, ownerId]);

  async function handleCreate() {
    if (pending.current || !access.isCurrent() || !isOwner || tripStatus !== 'completed'
        || (ownerId && access.viewerId !== ownerId)) return;
    pending.current = true;
    setCreating(true);
    try {
      const res = await createTripMemory(tripId, undefined, access);
      if (!access.isCurrent()) return;
      if (res.ok) {
        setMemory(res.memory);
        router.push(`/memory/${res.memory.id}` as any);
      } else {
        showAlert('There was a problem', errorCopy(res.message, 'Could not create memory'));
      }
    } catch {
      if (access.isCurrent()) showAlert('There was a problem', 'Could not confirm this Memory. Please try again.');
    } finally {
      pending.current = false;
      if (access.isCurrent()) setCreating(false);
    }
  }

  if (memLoading) return null;

  if (loadError) {
    return (
      <View style={tm.wrap}>
        <Text accessibilityRole="header" style={tm.title}>Trip Memory</Text>
        <View style={tm.empty} testID="trip-memory-error">
          <Text style={tm.emptyText}>{loadError}</Text>
          <Pressable
            testID="trip-memory-retry"
            onPress={() => setReloadKey((k) => k + 1)}
            accessibilityRole="button"
            style={tm.again}
          >
            <Text style={tm.againText}>Try again</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={tm.wrap}>
      <Text accessibilityRole="header" style={tm.title}>Trip Memory</Text>
      {memory ? (
        <ImagePressable accessibilityRole="button" style={tm.card} onPress={() => { if (access.isCurrent()) router.push(`/memory/${memory.id}` as any); }}>
          {memory.cover?.mediaType === POST_REFERENCE_MEDIA_TYPE ? <View style={tm.cover}><PostReferenceCover uri={memory.cover?.mediaUrl} /></View> : memory.cover?.mediaUrl && !memoryCoverFailed ? (
            <MemoryCover uri={memory.cover.mediaUrl} mediaType={memory.cover.mediaType} style={tm.cover}><CachedImage source={{ uri: memory.cover.mediaUrl }} style={tm.cover} onError={() => setMemoryCoverFailed(true)} /></MemoryCover>
          ) : (
            <View style={[tm.cover, tm.coverEmpty]}>
              <BookImage size={48} strokeWidth={1.8} color={brand.paper} />
            </View>
          )}
          <View style={tm.cardBody}>
            <Text style={tm.cardTitle} numberOfLines={3}>
              {memory.title ?? 'Untitled Memory'}
            </Text>
            {memory.caption ? (
              <Text style={tm.cardCaption} numberOfLines={3}>{memory.caption}</Text>
            ) : null}
            <Text style={tm.cardState}>{memory.state === 'published' ? 'Published' : 'Draft'}</Text>
          </View>
        </ImagePressable>
      ) : isOwner && tripStatus === 'completed' ? (
        <Pressable
          style={({ pressed }) => [tm.createBtn, creating && { opacity: 0.6 }, pressed && { opacity: 0.85, transform: [{ scale: 0.975 }] }]}
          onPress={handleCreate}
          disabled={creating}
          accessibilityRole="button" accessibilityLabel={creating ? 'Creating…' : 'Create a memory from this trip'} accessibilityState={{ disabled: creating, busy: creating }}
        >
          {creating ? (
            <ActivityIndicator size="small" color={brand.ink} />
          ) : (
            <BookImage size={22} strokeWidth={2.3} color={brand.ink} />
          )}
          <Text style={tm.createBtnText}>
            {creating ? 'Creating…' : 'Create a memory from this trip'}
          </Text>
        </Pressable>
      ) : (
        <View style={tm.empty}>
          <Text style={tm.emptyText}>No memory for this trip yet</Text>
        </View>
      )}
      {memory ? <Pressable testID="trip-open-recap" onPress={() => { if (access.isCurrent()) router.push(`/trip/${tripId}/recap` as any); }} accessibilityRole="button" style={({ pressed }) => [tm.recap, pressed && { opacity: 0.85, transform: [{ scale: 0.975 }] }]}><Text style={tm.recapText}>View trip recap</Text><ArrowRight size={22} strokeWidth={2.4} color={brand.paper} /></Pressable> : null}
    </View>
  );
}

const tm = StyleSheet.create({
  wrap: { paddingHorizontal: SIDE, marginTop: 24, gap: 14 },
  title: { ...voice.section, color: brand.ink, flexShrink: 1 },
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  cover: { width: '100%', height: 260 },
  coverEmpty: { height: 170, backgroundColor: brand.dark, alignItems: 'center', justifyContent: 'center' },
  cardBody: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 22, gap: 6 },
  cardTitle: { ...displayText(30), color: brand.paper },
  cardCaption: { ...tripCard.body, color: brand.onInk },
  cardState: { fontSize: 15, lineHeight: 20, color: brand.accent, fontWeight: '700', letterSpacing: -0.2 },
  createBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, minHeight: 60,
    borderRadius: 30, paddingHorizontal: 24, paddingVertical: 14, backgroundColor: brand.orange,
  },
  createBtnText: { ...tripCard.title, flexShrink: 1, textAlign: 'center' },
  recap: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 56, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: brand.ink },
  recapText: { ...tripCard.title, color: brand.paper, flexShrink: 1 },
  empty: { alignItems: 'flex-start', gap: 12 },
  emptyText: { ...tripCard.body, color: brand.secondary },
  again: { ...tripCard.button, backgroundColor: brand.ink },
  againText: { ...tripCard.buttonText, color: brand.paper },
});
