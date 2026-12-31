import { refPlaysAsVideo } from '../../lib/media/videoPosterRef.ts';
/**
 * EventCommunitySection — posts, photos and comments on the event page
 * (PLAT-F30).
 *
 * Shown to participants only (host/co-host, Going or Maybe — the scope the
 * three GET routes apply, lib/eventCommunity.ts `isEventParticipant`). Three
 * tabs, each loaded on first open:
 *   Posts     GET/POST /api/events/:id/posts     text posts from people going
 *   Photos    GET/POST /api/events/:id/media     uploaded through /api/media/upload
 *   Comments  GET/POST /api/events/:id/comments  the event's comment thread
 *
 * Every tab has a true loading, error-with-Retry and empty state: a failed read
 * is never shown as "nothing posted yet". The composer is offered to staff and
 * Going attendees; the host's attendee-posting setting is not in the event
 * payload, so a refusal from the server is shown as its message (decision
 * TM-EV-05, docs/ops/testing-mode-flows.md).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, TextInput } from 'react-native';
import { ImagePlus, Send, Pin } from 'lucide-react-native';
import {
  getEventPosts, createEventPost, getEventMedia, addEventMedia, getEventComments, postEventComment,
  type EventDetail, type EventPost, type EventMediaItem, type EventComment, type EventAuthor,
} from '../../services/events.ts';
import { uploadMedia } from '../../services/media.ts';
import { useMediaPicker } from '../../hooks/useMediaPicker.ts';
import { canOfferEventContribution } from '../../lib/eventCommunity.ts';
import { ContentMedia } from '../ui/ContentMedia.tsx';
import { Avatar } from '../ui.tsx';
import { brand, corner } from '../../theme/brand.ts'; import { avatar } from '../../theme/tokens.ts';
import { ShimmerBox } from '../ui/ShimmerBox.tsx'; import { FAULT, PillButton, Section } from './EventKit.tsx'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

type Tab = 'posts' | 'photos' | 'comments';
type Load<T> = { status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: T[] };

interface Props {
  event: Pick<EventDetail, 'id' | 'isHost' | 'myRole' | 'myRsvp'>;
}

function authorName(a: EventAuthor | null | undefined): string {
  if (!a) return 'Traveler';
  return a.displayName ?? (a.handle ? `@${a.handle}` : 'Traveler');
}

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' · ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function EventCommunitySection({ event }: Props) {
  const [tab, setTab] = useState<Tab>('posts');
  const [posts, setPosts] = useState<Load<EventPost>>({ status: 'idle' });
  const [photos, setPhotos] = useState<Load<EventMediaItem>>({ status: 'idle' });
  const [comments, setComments] = useState<Load<EventComment>>({ status: 'idle' });
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const { pickMedia } = useMediaPicker();
  const canContribute = canOfferEventContribution(event);

  const loadTab = useCallback(async (which: Tab) => {
    if (which === 'posts') {
      setPosts({ status: 'loading' });
      const r = await getEventPosts(event.id);
      setPosts(r.ok && Array.isArray(r.data?.posts) ? { status: 'ready', items: r.data!.posts } : { status: 'error', message: errorCopy(r.message, "We couldn't load posts.") });
    } else if (which === 'photos') {
      setPhotos({ status: 'loading' });
      const r = await getEventMedia(event.id);
      setPhotos(r.ok && Array.isArray(r.data?.media) ? { status: 'ready', items: r.data!.media } : { status: 'error', message: errorCopy(r.message, "We couldn't load photos.") });
    } else {
      setComments({ status: 'loading' });
      const r = await getEventComments(event.id);
      setComments(r.ok && Array.isArray(r.data?.updates) ? { status: 'ready', items: r.data!.updates } : { status: 'error', message: errorCopy(r.message, "We couldn't load comments.") });
    }
  }, [event.id]);

  const current = tab === 'posts' ? posts : tab === 'photos' ? photos : comments;
  useEffect(() => { if (current.status === 'idle') loadTab(tab); }, [tab, current.status, loadTab]);

  function switchTab(next: Tab) { setTab(next); setDraft(''); setSendError(null); }

  async function send() {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setSendError(null);
    const r = tab === 'posts' ? await createEventPost(event.id, body) : await postEventComment(event.id, body);
    setSending(false);
    if (!r.ok) { setSendError(errorCopy(r.message, 'That did not post. Please try again.', UNCONFIRMED_CHANGE)); return; }
    setDraft('');
    loadTab(tab);
  }

  async function addPhoto() {
    if (sending) return;
    const assets = await pickMedia({ title: 'Add a photo to this event' });
    const asset = assets?.[0];
    if (!asset) return;
    setSending(true);
    setSendError(null);
    const up = await uploadMedia({
      uri: asset.uri, mimeType: asset.mimeType ?? 'image/jpeg', fileName: asset.fileName,
      fileSize: asset.fileSize, width: asset.width, height: asset.height, type: 'image',
    }, { surface: 'event' });
    if (!up.ok || !up.url) {
      setSending(false);
      setSendError(errorCopy(up.message, 'The photo did not upload. Please try again.'));
      return;
    }
    const r = await addEventMedia(event.id, up.url, 'image');
    setSending(false);
    if (!r.ok) { setSendError(errorCopy(r.message, 'The photo was not added. Please try again.', UNCONFIRMED_CHANGE)); return; }
    loadTab('photos');
  }

  const TABS: { key: Tab; label: string }[] = [
    { key: 'posts', label: 'Posts' },
    { key: 'photos', label: 'Photos' },
    { key: 'comments', label: 'Comments' },
  ];

  return (
    <Section title="From the group" testID="event-community">
      <View style={s.tabs}>
        {TABS.map(({ key, label }) => (
          <Pressable
            key={key}
            style={({ pressed }) => [s.tab, tab === key && s.tabOn, pressed && s.pressed]}
            onPress={() => switchTab(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === key }} {...webState({ selected: tab === key }, 'tab')}
            accessibilityLabel={label}
          >
            <Text style={[s.tabText, tab === key && s.tabTextOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {current.status === 'idle' || current.status === 'loading' ? (
        <View style={s.waiting} testID="event-community-loading">
          {tab === 'photos' ? <ShimmerBox height={230} borderRadius={corner.tile} /> : [0, 1].map(at => (
            <View key={at} style={s.item}>
              <ShimmerBox height={avatar.s44} width={avatar.s44} borderRadius={avatar.s44 / 2} />
              <View style={s.waitingLines}><ShimmerBox height={16} width="46%" borderRadius={7} /><ShimmerBox height={16} width="88%" borderRadius={7} /></View>
            </View>
          ))}
        </View>
      ) : current.status === 'error' ? (
        <View style={s.failed} testID="event-community-error">
          <Text style={s.failedText}>{current.message}</Text>
          <PillButton small tone="ink" label="Retry" accessibilityLabel="Retry" onPress={() => loadTab(tab)} />
        </View>
      ) : tab === 'photos' ? (
        (photos.status === 'ready' && photos.items.length === 0) ? (
          <Text style={s.empty} testID="event-community-empty">No photos yet.</Text>
        ) : (
          <View style={s.grid}>
            {/* The newest one is large, the others lie in pairs under it */}
            {(photos.status === 'ready' ? photos.items : []).map((m, at, all) => (
              <ContentMedia key={m.id} uri={m.media_url} mediaType={m.media_type} style={at === 0 || (at === all.length - 1 && at % 2 === 1) ? s.photoWide : s.photo} alt={m.caption ?? 'Event photo'}
                photos={photos.status === 'ready' ? photos.items.filter(photo => !refPlaysAsVideo(photo.media_url, { mediaType: photo.media_type })).map(photo => photo.media_url) : undefined} />
            ))}
          </View>
        )
      ) : (
        (() => {
          const items = (tab === 'posts' ? (posts.status === 'ready' ? posts.items : []) : (comments.status === 'ready' ? comments.items : [])) as Array<EventPost | EventComment>;
          if (items.length === 0) {
            return <Text style={s.empty} testID="event-community-empty">{tab === 'posts' ? 'No posts yet.' : 'No comments yet.'}</Text>;
          }
          return items.map((it) => {
            const createdAt = 'createdAt' in it ? it.createdAt : it.created_at;
            return (
              <View key={it.id} style={s.item}>
                <Avatar uri={it.author?.avatarUrl ?? ''} user={it.author} size={avatar.s44} />
                <View style={s.itemWords}>
                  <View style={s.itemHead}>
                    <Text style={s.author} numberOfLines={1}>{authorName(it.author)}</Text>
                    {it.pinned ? <Pin size={15} color={brand.ink} fill={brand.ink} strokeWidth={2.2} accessible accessibilityLabel="Pinned" /> : null}
                  </View>
                  <Text style={s.body}>{it.body}</Text>
                  <Text style={s.time}>{when(createdAt)}</Text>
                </View>
              </View>
            );
          });
        })()
      )}

      {canContribute && (
        tab === 'photos' ? (
          <PillButton
            tone="soft"
            icon={ImagePlus}
            label="Add a photo"
            onPress={addPhoto}
            disabled={sending}
            busy={sending}
            accessibilityLabel="Add a photo"
            testID="event-community-add-photo"
          />
        ) : (
          <View style={s.composer}>
            <TextInput
              style={s.input}
              placeholder={tab === 'posts' ? 'Share something with everyone going…' : 'Add a comment…'}
              placeholderTextColor={brand.secondary}
              value={draft}
              onChangeText={setDraft}
              maxLength={tab === 'posts' ? 2000 : 1000}
              multiline
              accessibilityLabel={tab === 'posts' ? 'New post' : 'New comment'}
            />
            <Pressable
              style={({ pressed }) => [s.send, (!draft.trim() || sending) && s.sendOff, pressed && s.pressed]} hitSlop={4}
              onPress={send}
              disabled={!draft.trim() || sending}
              accessibilityRole="button"
              accessibilityLabel={tab === 'posts' ? 'Post' : 'Send comment'} accessibilityState={{ busy: sending }}
              testID="event-community-send"
            >
              {sending ? <ActivityIndicator size="small" color={brand.paper} /> : <Send size={20} color={brand.paper} strokeWidth={2.3} />}
            </Pressable>
          </View>
        )
      )}
      {sendError ? <Text style={s.error} testID="event-community-send-error">{sendError}</Text> : null}
    </Section>
  );
}

const s = StyleSheet.create({
  pressed:   { transform: [{ scale: 0.975 }], opacity: 0.88 },
  tabs:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 },
  tab:       { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 22, backgroundColor: brand.soft },
  tabOn:     { backgroundColor: brand.ink },
  tabText:   { fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  tabTextOn: { color: brand.paper },
  waiting:   { gap: 20 },
  waitingLines: { flex: 1, gap: 10, paddingTop: 3 },
  failed:    { gap: 14, borderRadius: corner.ticket, padding: 20, backgroundColor: brand.soft },
  failedText:{ fontSize: 16, lineHeight: 22, letterSpacing: -0.25, color: brand.ink },
  empty:     { fontSize: 19, lineHeight: 26, fontWeight: '700', letterSpacing: -0.4, color: brand.secondary, paddingVertical: 8 },
  item:      { flexDirection: 'row', gap: 14, marginBottom: 6 },
  itemWords: { flex: 1, gap: 2 },
  itemHead:  { flexDirection: 'row', alignItems: 'center', gap: 7 },
  author:    { fontSize: 16, lineHeight: 21, fontWeight: '800', letterSpacing: -0.3, color: brand.ink, flexShrink: 1 },
  time:      { fontSize: 14, lineHeight: 19, letterSpacing: -0.15, color: brand.secondary, fontVariant: ['tabular-nums'] },
  body:      { fontSize: 17, lineHeight: 24, letterSpacing: -0.25, color: brand.ink },
  grid:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  photo:     { width: '48.7%', height: 160, borderRadius: corner.tile },
  photoWide: { width: '100%', height: 240, borderRadius: corner.tile },
  composer:  { flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginTop: 4 },
  input:     { flex: 1, minHeight: 52, maxHeight: 132, borderRadius: 26, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 14, fontSize: 17, lineHeight: 23, letterSpacing: -0.25, color: brand.ink, backgroundColor: brand.soft },
  send:      { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  sendOff:   { opacity: 0.4 },
  error:     { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.2, color: FAULT },
});
