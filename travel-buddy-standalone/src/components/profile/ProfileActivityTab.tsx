/**
 * ProfileActivityTab — a person's posts, trips, events and trusted circles on
 * their profile. TM-social, PLAT-F14.
 *
 * Every row comes from GET /api/users/:username/{posts,trips,events,circles}
 * (routes/profileTabs.ts), and every visibility decision is the server's:
 *   - a blocked pair → "not available" (never the rows);
 *   - a deactivated account → "not available";
 *   - a private profile the viewer does not follow, or a show_* opt-out → an
 *     empty page, rendered as "nothing to show" — it never claims the person
 *     has no posts, because the viewer cannot know that;
 *   - a post is only served at a visibility tier the viewer may read.
 * The client additionally hides circle owners in its own blocks context, so a
 * block made a moment ago takes effect without a refetch.
 *
 * Stamps are NOT a sub-tab here: the profile's Stamps tab already renders the
 * v2 stamp inventory, and the legacy /users/:username/stamps route reads a
 * different table (see services/profileTabs.ts).
 *
 * A failed read is "couldn't load" with a retry, never an empty tab (DV-83);
 * a failed "load more" keeps the rows already shown and says so.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { router } from 'expo-router';
import {
  getProfileTabPage,
  type ProfileTabKind, type ProfileTabItemMap,
  type ProfilePostItem, type ProfileTripItem, type ProfileEventItem, type ProfileCircleItem,
} from '../../services/profileTabs.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { PostTakeover } from '../PostTakeover.tsx';
import { PostSharePreview, postShareTarget } from '../PostReferenceCard.tsx';
import { Avatar } from '../ui/Avatar.tsx';
import { formatISODay } from '../../lib/dateTime/formatters.ts';
import { webState } from '../../lib/spokenOnWeb.ts';
import { brand, corner, displayText, voice } from '../../theme/brand.ts'; import { spokenValue } from '../../lib/spokenValue.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { ShimmerBox } from '../ui/ShimmerBox.tsx';
import { TicketTear } from '../ui/Ticket.tsx';
import { FACE, RoundAction } from './PersonRow.tsx';

const SEGMENTS: { key: ProfileTabKind; label: string; empty: string }[] = [
  { key: 'posts',   label: 'Posts',   empty: 'No posts to show.' },
  { key: 'trips',   label: 'Trips',   empty: 'No trips to show.' },
  { key: 'events',  label: 'Events',  empty: 'No events to show.' },
  { key: 'circles', label: 'Circles', empty: 'No circles to show.' },
];

type SegState<K extends ProfileTabKind> =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'blocked' }
  | { state: 'unavailable' }
  | { state: 'ok'; items: ProfileTabItemMap[K][]; nextCursor: string | null; moreState: 'idle' | 'loading' | 'error' };

function fmtDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function place(city: string | null, country: string | null): string | null {
  return [city, country].filter(Boolean).join(', ') || null;
}

function PostRow({ item }: { item: ProfilePostItem }) {
  const where = place(item.locationCity, item.locationCountry);
  const when = fmtDate(item.createdAt);
  const media = Array.isArray(item.mediaUrls) ? item.mediaUrls.length : 0;
  const share = postShareTarget(item.postReferenceId, item.content);
  const [open, setOpen] = useState(false);
  return <View style={s.post}>
    <Pressable onPress={() => setOpen(true)} style={({ pressed }) => [s.postWords, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="Open post" accessibilityValue={spokenValue([item.content && !share?.legacyPostId && item.content, when, where, media > 0 && `${media} media`].filter(Boolean).join(', '))} testID={`profile-post-${item.id}`}>
      {item.content && !share?.legacyPostId ? <Text style={s.body} numberOfLines={5}>{item.content}</Text> : null}
      <Text style={s.meta}>{[when, where, media > 0 ? `${media} media` : null].filter(Boolean).join(' · ')}</Text>
    </Pressable>
    {share && <PostSharePreview target={share} />}
    {open && <PostTakeover postId={item.id} onClose={() => setOpen(false)} />}
  </View>;
}

function TripRow({ item }: { item: ProfileTripItem }) {
  const where = place(item.destinationCity, item.destinationCountry);
  const dates = [item.startDate, item.endDate].filter((day): day is string => !!day).map((day) => formatISODay(day, undefined, { month: 'short', day: 'numeric', year: 'numeric' })).join(' to ');
  return (
    <Pressable
      style={({ pressed }) => [s.trip, pressed && s.pressed]}
      onPress={() => router.push(`/trip/${item.id}` as never)}
      accessibilityRole="button"
      testID={`profile-trip-${item.id}`}
    >
      <CityPhoto city={item.destinationCity} width={720} height={420} style={StyleSheet.absoluteFill} />
      <Text style={s.tripTitle} numberOfLines={2}>{item.title ?? where ?? 'Trip'}</Text>
      <Text style={s.tripMeta}>{[where, dates || null].filter(Boolean).join(' · ')}</Text>
    </Pressable>
  );
}

function EventRow({ item }: { item: ProfileEventItem }) {
  const where = place(item.locationCity, item.locationCountry);
  const starts = item.startTime ? new Date(item.startTime) : null;
  const day = starts && !Number.isNaN(starts.getTime()) ? starts : null;
  return (
    <Pressable
      style={({ pressed }) => [s.event, pressed && s.pressed]}
      onPress={() => router.push(`/event/${item.eventId}` as never)}
      accessibilityRole="button"
      testID={`profile-event-${item.eventId}`}
    >
      {day ? (
        <>
          <View style={s.stub} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text style={s.stubDay} maxFontSizeMultiplier={1.25}>{day.getDate()}</Text>
            <Text style={s.stubMonth} maxFontSizeMultiplier={1.25}>{day.toLocaleDateString(undefined, { month: 'short' })}</Text>
          </View>
          <TicketTear vertical size={20} ground={brand.paper} line={brand.onInk} />
        </>
      ) : null}
      <View style={s.eventWords}>
        <Text style={s.eventTitle} numberOfLines={2}>{item.title ?? 'Event'}</Text>
        <Text style={s.eventMeta}>
          {[fmtDate(item.startTime), where, item.isHosted ? 'Hosting' : 'Going'].filter(Boolean).join(' · ')}
        </Text>
      </View>
    </Pressable>
  );
}

function CircleRow({ item }: { item: ProfileCircleItem }) {
  const label = item.ownerDisplayName ?? (item.ownerHandle ? `@${item.ownerHandle}` : 'Traveler');
  return (
    <Pressable
      style={({ pressed }) => [s.circle, pressed && s.pressed]}
      onPress={() => { if (item.ownerHandle) router.push(`/u/${encodeURIComponent(item.ownerHandle)}` as never); }}
      disabled={!item.ownerHandle}
      accessibilityRole="button"
      testID={`profile-circle-${item.circleOwnerId}`}
    >
      <Avatar uri={item.ownerAvatarUrl} name={label.replace(/^@/, '')} size={FACE} style={s.face} />
      <View style={s.circleWords}>
        <Text style={s.title} numberOfLines={2}>{label}'s circle</Text>
        {fmtDate(item.joinedAt) ? <Text style={s.meta}>Member since {fmtDate(item.joinedAt)}</Text> : null}
      </View>
    </Pressable>
  );
}

export function ProfileActivityTab({ username }: { username: string }) {
  const { blockedIds, blockerIds } = useBlockedIds();
  const [seg, setSeg] = useState<ProfileTabKind>('posts');
  const [data, setData] = useState<SegState<ProfileTabKind>>({ state: 'loading' });
  // Guards against a slow response for the previous segment/user landing last.
  const reqId = useRef(0);

  const loadFirst = useCallback(async (kind: ProfileTabKind) => {
    const id = ++reqId.current;
    setData({ state: 'loading' });
    const page = await getProfileTabPage(kind, username);
    if (id !== reqId.current) return;
    if (page.status === 'ok') setData({ state: 'ok', items: page.items, nextCursor: page.nextCursor, moreState: 'idle' });
    else if (page.status === 'blocked') setData({ state: 'blocked' });
    else if (page.status === 'unavailable') setData({ state: 'unavailable' });
    else setData({ state: 'error' });
  }, [username]);

  useEffect(() => { void loadFirst(seg); }, [seg, loadFirst]);

  async function loadMore() {
    if (data.state !== 'ok' || !data.nextCursor || data.moreState === 'loading') return;
    const id = reqId.current;
    const cursor = data.nextCursor;
    setData({ ...data, moreState: 'loading' });
    const page = await getProfileTabPage(seg, username, cursor);
    if (id !== reqId.current) return;
    setData((prev) => {
      if (prev.state !== 'ok') return prev;
      if (page.status !== 'ok') return { ...prev, moreState: 'error' };
      return { state: 'ok', items: [...prev.items, ...page.items], nextCursor: page.nextCursor, moreState: 'idle' };
    });
  }

  const meta = SEGMENTS.find((x) => x.key === seg)!;
  const visible = data.state === 'ok'
    ? (seg === 'circles'
      ? (data.items as ProfileCircleItem[]).filter((c) => !blockedIds.has(c.circleOwnerId) && !blockerIds.has(c.circleOwnerId))
      : data.items)
    : [];

  return (
    <View style={s.wrap} testID="profile-activity-tab">
      <View style={s.segRow} accessibilityRole="tablist">
        {SEGMENTS.map((x) => {
          const active = x.key === seg;
          return (
            <Pressable
              key={x.key}
              style={({ pressed }) => [s.seg, pressed && s.pressed]}
              onPress={() => setSeg(x.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }} {...webState({ selected: active }, 'tab')}
              accessibilityLabel={x.label}
              testID={`profile-activity-seg-${x.key}`}
            >
              <Text style={[s.segText, active && s.segTextActive]}>{x.label}</Text>
              <View style={[s.segMark, active && s.segMarkActive]} />
            </Pressable>
          );
        })}
      </View>

      {data.state === 'loading' ? (
        <View testID="profile-activity-loading" accessible accessibilityLabel={`Loading ${meta.label.toLowerCase()}`} style={s.rows}>
          {seg === 'posts' ? [0, 1, 2].map((i) => (
            <View key={i} style={s.bars}>
              <ShimmerBox width={i === 1 ? '74%' : '94%'} height={19} borderRadius={9} />
              <ShimmerBox width={i === 1 ? '40%' : '62%'} height={19} borderRadius={9} />
              <ShimmerBox width="34%" height={13} borderRadius={6} />
            </View>
          )) : seg === 'circles' ? [0, 1, 2].map((i) => (
            <View key={i} style={s.circle}>
              <ShimmerBox width={FACE} height={FACE} borderRadius={FACE / 2} />
              <View style={[s.circleWords, s.barsGap]}><ShimmerBox width="66%" height={18} borderRadius={9} /><ShimmerBox width="42%" height={13} borderRadius={6} /></View>
            </View>
          )) : [0, 1].map((i) => <ShimmerBox key={i} width="100%" height={seg === 'trips' ? TRIP_HEIGHT : EVENT_HEIGHT} borderRadius={corner.tile} />)}
        </View>
      ) : data.state === 'error' ? (
        <View style={s.stateBox}>
          <Text style={s.stateText}>Couldn't load {meta.label.toLowerCase()}.</Text>
          <RoundAction tone="ink" label="Try again" onPress={() => { void loadFirst(seg); }} testID="profile-activity-retry" />
        </View>
      ) : data.state === 'blocked' || data.state === 'unavailable' ? (
        <View style={s.stateBox}><Text style={s.stateText}>This profile isn't available.</Text></View>
      ) : visible.length === 0 ? (
        <View style={s.stateBox}><Text style={s.stateText}>{meta.empty}</Text></View>
      ) : (
        <View style={s.rows}>
          {seg === 'posts' && (visible as ProfilePostItem[]).map((it) => <PostRow key={it.id} item={it} />)}
          {seg === 'trips' && (visible as ProfileTripItem[]).map((it) => <TripRow key={it.id} item={it} />)}
          {seg === 'events' && (visible as ProfileEventItem[]).map((it) => <EventRow key={it.eventId} item={it} />)}
          {seg === 'circles' && (visible as ProfileCircleItem[]).map((it) => <CircleRow key={it.circleOwnerId} item={it} />)}
          {data.nextCursor ? (
            <Pressable
              accessibilityLabel={data.moreState === 'error' ? "Couldn't load more. Try again" : 'Show more'}
              accessibilityState={{ busy: Boolean(data.moreState === 'loading') }}
              style={({ pressed }) => [s.more, pressed && s.pressed]} onPress={() => { void loadMore(); }} accessibilityRole="button" testID="profile-activity-more">
              {data.moreState === 'loading'
                ? <ActivityIndicator size="small" color={brand.ink} />
                : <Text style={s.moreText}>{data.moreState === 'error' ? "Couldn't load more. Try again" : 'Show more'}</Text>}
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}

const TRIP_HEIGHT = 190;
const EVENT_HEIGHT = 108;

const s = StyleSheet.create({
  wrap: { paddingHorizontal: 20, gap: 18 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  segRow: { flexDirection: 'row', columnGap: 20, flexWrap: 'wrap' },
  seg: { minHeight: 46, minWidth: 44, justifyContent: 'center', gap: 4 },
  segText: { ...voice.card, color: brand.secondary },
  segTextActive: { color: brand.ink },
  segMark: { height: 4, borderRadius: 2 },
  segMarkActive: { backgroundColor: brand.orange },

  rows: { gap: 12 },
  bars: { gap: 9, paddingVertical: 10 },
  barsGap: { gap: 9 },

  post: { gap: 10, paddingVertical: 8 },
  postWords: { minHeight: 44, justifyContent: 'center', gap: 5 },
  body: { fontSize: 20, lineHeight: 27, letterSpacing: -0.45, fontWeight: '600', color: brand.ink },
  meta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },

  trip: { minHeight: TRIP_HEIGHT, borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', padding: 18, gap: 3, backgroundColor: brand.ink },
  tripTitle: { ...voice.section, color: brand.paper },
  tripMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, fontWeight: '600', color: brand.paper },

  event: { minHeight: EVENT_HEIGHT, flexDirection: 'row', alignItems: 'center', borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  stub: { width: 80, alignItems: 'center', paddingVertical: 14, paddingLeft: 6 },
  stubDay: { ...displayText(40), color: brand.paper, fontVariant: ['tabular-nums'] },
  stubMonth: { ...voice.button, color: brand.accent },
  eventWords: { flex: 1, minWidth: 0, paddingVertical: 16, paddingLeft: 10, paddingRight: 18, gap: 4 },
  eventTitle: { ...voice.card, color: brand.paper },
  eventMeta: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.onInk },

  circle: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 84 },
  face: { flexShrink: 0, backgroundColor: brand.tint },
  circleWords: { flex: 1, minWidth: 0, gap: 1 },
  title: { ...voice.card, fontSize: 19, lineHeight: 23, color: brand.ink },

  stateBox: { alignItems: 'flex-start', gap: 16, paddingVertical: 14 },
  stateText: { ...voice.section, color: brand.ink },
  more: { minHeight: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 13, marginTop: 6, backgroundColor: brand.soft },
  moreText: { ...voice.button, color: brand.ink },
});
