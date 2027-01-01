import { currentDiscoveryScope, isCurrentDiscoveryScope, viewerKeyForUser, onDiscoveryScopeChange } from '../../src/services/discoveryViewerScope.ts'; import { showAlert } from '../../src/lib/showAlert.ts';
import React, { useEffect, useState, useCallback, useRef, useSyncExternalStore } from 'react';
import {
  View, Text, Pressable, Platform,
  StyleSheet, ScrollView, useWindowDimensions,
} from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertTriangle, Link2Off, UserRound, X } from 'lucide-react-native';
import { useSession } from '../../src/context/SessionContext';
import {
  previewInviteLink, acceptInviteByToken,
  type InvitePreview,
} from '../../src/services/trips';
import {
  mapInvitePreviewToScreenState,
  type ScreenState,
} from '../../src/lib/invitePreviewMapper';
import { mapAcceptResultToAction } from '../../src/lib/acceptResultMapper';
import { brand, corner, displayWidth, fitDisplay, voice } from '../../src/theme/brand.ts';
import { avatar } from '../../src/theme/tokens';
import { cityCode, cityPhotoUri, type SceneName } from '../../src/lib/visuals/cityPhotos.ts';
import { sceneFor } from '../../src/components/trips/TripPass.tsx';
import { BigDay, daySize, nightsText } from '../../src/components/trip/TripFormParts.tsx';
import { PhotoShade } from '../../src/components/events/PhotoShade.tsx';
import { SettingsButton } from '../../src/components/settings/SettingsUI.tsx';
import { CityPhoto } from '../../src/components/ui/CityPhoto.tsx';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { ErrorState } from '../../src/components/ui/ErrorState';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx'; import { PhotoScroll, PhotoTop } from '../../src/components/ui/DarkPage.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox';
import { TicketTear } from '../../src/components/ui/Ticket.tsx';
import { TiltHeading } from '../../src/components/ui/TiltHeading.tsx';
import { clearPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts'; import { formatISODay } from '../../src/lib/dateTime/formatters.ts';

function formatDateRange(start: string | null, end: string | null): string {
  if (!start) return '';
  const fmt = (d: string) =>
    formatISODay(d, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return end ? `${fmt(start)} to ${fmt(end)}` : fmt(start);
}

export default function InviteLinkScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { configured, isAuthed, userId, loading } = useSession();
  const viewer = isAuthed ? userId : null;
  // Invalidate the old content even while SessionContext is clearing private
  // storage before publishing the next account.
  const activeViewer = useSyncExternalStore(onDiscoveryScopeChange, () => currentDiscoveryScope().viewer);
  const opened = useRef({ token, viewer });
  if (opened.current.token !== token) opened.current = { token, viewer };
  if (!opened.current.viewer && viewer) opened.current.viewer = viewer;
  // A token opened by a signed-in person must not be submitted to the next
  // account. Opening the invitation again starts a new review.
  if (opened.current.viewer && (opened.current.viewer !== viewer || activeViewer !== viewerKeyForUser(viewer))) {
    return (
      <View style={styles.notice}>
        <EmptyState icon={UserRound} title="Account changed" description="Open the invitation again to review it with this account."
          primaryAction={{ label: 'Go back', onPress: () => router.replace('/') }} />
      </View>
    );
  }
  return <InviteContent key={JSON.stringify([viewer, token])} token={token} userId={viewer} configured={configured} loading={loading} />;
}

function InviteContent({ token, userId, configured, loading }: {
  token?: string; userId: string | null; configured: boolean; loading: boolean;
}) {
  const insets = useSafeAreaInsets();
  const generation = useRef(0);
  const joinPending = useRef(false);
  const reader = useCallback(() => {
    const request = ++generation.current;
    const scope = currentDiscoveryScope();
    return {
      userId: userId ?? '',
      attached: () => generation.current === request,
      current: () => generation.current === request && scope.viewer === viewerKeyForUser(userId) && isCurrentDiscoveryScope(scope),
    };
  }, [userId]);
  const [screen, setScreen] = useState<ScreenState>({ kind: 'loading' });
  const [joining, setJoining] = useState(false);

  const load = useCallback(async () => {
    if (loading) return;
    if (!configured) { setScreen({ kind: 'error' }); return; }
    if (!userId) { setScreen({ kind: 'not_authed' }); return; }
    if (!token) { setScreen({ kind: 'gone', message: 'Invalid invite link.' }); return; }
    // Signed in and on the invite: the sign-in detour (if any) is finished.
    clearPostAuthRedirect();
    setScreen({ kind: 'loading' });
    const owner = reader();
    try {
      const result = await previewInviteLink(token, owner);
      if (owner.attached()) setScreen(owner.current() ? mapInvitePreviewToScreenState(result) : { kind: 'error' });
    } catch {
      if (owner.attached()) setScreen({ kind: 'error' });
    }
  }, [configured, userId, loading, token, reader]);

  useEffect(() => {
    void load();
    return () => { generation.current += 1; };
  }, [load]);

  const handleClose = useCallback(() => {
    generation.current += 1;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);

  async function handleAccept(preview: InvitePreview) {
    if (joinPending.current || !token || !userId) return;
    const owner = reader();
    if (!owner.current()) return;
    joinPending.current = true;
    setJoining(true);
    const result = await acceptInviteByToken(token, owner);
    if (!owner.attached()) return;
    joinPending.current = false;
    setJoining(false);
    if (!owner.current()) { setScreen({ kind: 'error' }); return; }
    const action = mapAcceptResultToAction(result, preview.tripId);
    switch (action.kind) {
      case 'navigate':
        router.replace(`/trip/${action.tripId}` as Parameters<typeof router.replace>[0]);
        break;
      case 'reload':
        // Trip filled up between preview and accept — re-fetch so the screen
        // transitions to the 'full' state instead of showing a generic error.
        load();
        break;
      case 'set_gone':
        setScreen({ kind: 'gone', message: action.message });
        break;
      case 'alert':
        showAlert(action.title, action.message);
        break;
    }
  }

  const close = <CloseButton onPress={handleClose} onPhoto={screen.kind !== 'gone' && screen.kind !== 'error' && screen.kind !== 'loading'} />;

  if (screen.kind === 'gone' || screen.kind === 'error') {
    return (
      <View style={styles.root}>
        {close}
        <View style={styles.notice}>
          {screen.kind === 'error'
            ? <ErrorState message="We couldn't load this invite. Try again." onRetry={load} />
            : <EmptyState icon={Link2Off} title="Link unavailable" description={screen.message} primaryAction={{ label: 'Go back', onPress: handleClose }} />}
        </View>
      </View>
    );
  }

  if (screen.kind === 'loading') {
    return (
      <View style={styles.root}>
        {close}
        <View style={styles.waiting}>
          <ShimmerBox height={260} borderRadius={corner.card} />
          <View style={styles.passWaiting}>
            <View style={styles.waitingWords}><ShimmerBox height={46} width={120} borderRadius={10} /><ShimmerBox height={16} width={170} /></View>
            <TicketTear ground={brand.paper} line="#A9A9B1" />
            <View style={styles.waitingWords}><ShimmerBox height={34} width={210} borderRadius={10} /></View>
          </View>
          <Text style={styles.hint}>Loading invite…</Text>
        </View>
      </View>
    );
  }

  if (screen.kind === 'not_authed' || screen.kind === 'already_member') {
    const member = screen.kind === 'already_member';
    return (
      <Welcome close={close} scene={member ? 'friends' : 'wing'} lead={member ? "You're already on this" : 'Sign in to'} accent={member ? 'trip!' : 'join'}
        body={member ? undefined : 'You need a Rumazi account to accept this invite.'}>
        {member ? (
          <SettingsButton tone="main" label="View Trip"
            onPress={() => router.replace(`/trip/${screen.tripId}` as Parameters<typeof router.replace>[0])} />
        ) : (
          <SettingsButton tone="main" label="Sign in"
            onPress={() => {
              // Bring them back to this invite once they have signed in.
              if (token) setPostAuthRedirect(`/invite/${encodeURIComponent(token)}`);
              router.replace('/(auth)/sign-in' as Parameters<typeof router.replace>[0]);
            }} />
        )}
      </Welcome>
    );
  }

  const ended = screen.kind === 'gone_inactive';
  const shown: PassFacts = screen.kind === 'gone_inactive'
    ? { id: null, title: screen.tombstone?.title, city: screen.tombstone?.destinationCity, country: screen.tombstone?.destinationCountry, start: screen.tombstone?.startDate, end: screen.tombstone?.endDate, cover: screen.tombstone?.coverUrl }
    : { id: screen.preview.tripId, title: screen.preview.tripTitle, city: screen.preview.destinationCity, country: screen.preview.destinationCountry, start: screen.preview.startDate, end: screen.preview.endDate, cover: screen.preview.coverUrl };
  // An ended trip that says nothing about itself has no pass to draw: only that it is over.
  const pass = screen.kind !== 'gone_inactive' || !!screen.tombstone;

  return (
    <View style={styles.root}>
      <PhotoScroll style={{ flex: 1 }} showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        <InviteHero facts={shown} intro={!pass ? null : ended ? 'This trip has ended' : "You've been invited to"} title={pass ? shown.title ?? shown.city ?? 'a trip' : 'This trip has ended'} close={close}
          tall={screen.kind === 'ready' && !shown.city && !shown.country && !shown.start} />
        <View style={styles.under}>
          {screen.kind !== 'ready' ? (
            <View style={styles.warning}>
              <AlertTriangle size={22} color={brand.ink} strokeWidth={2.3} />
              <Text style={styles.warningText}>{ended ? 'This trip is no longer active.' : 'This trip is full.'}</Text>
            </View>
          ) : null}
          {pass ? <InvitePass facts={shown} over={screen.kind !== 'ready'} /> : null}
        </View>
      </PhotoScroll>

      <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom, 14) }]}>
        <View style={styles.footColumn}>
          {screen.kind === 'ready' ? (
            <SettingsButton
              tone="main"
              label="Accept Invite"
              accessibilityLabel={joining ? 'Joining trip' : 'Accept Invite'}
              busy={joining}
              disabled={joining}
              onPress={() => handleAccept(screen.preview)}
            />
          ) : screen.kind === 'full' ? (
            <Pressable
              style={styles.fullBtn}
              disabled
              accessibilityRole="button"
              accessibilityState={{ disabled: true }}
              accessibilityHint="This trip has reached its maximum number of members"
            >
              <Text style={styles.fullText}>Trip Is Full</Text>
            </Pressable>
          ) : null}
          {ended ? <SettingsButton tone="ink" label="Go back" onPress={handleClose} /> : (
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.leave, pressed && styles.pressed]} onPress={handleClose}>
              <Text style={styles.leaveText}>{screen.kind === 'ready' ? 'Not now' : 'Go back'}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}

// ── What the invitation is made of ──────────────────────────────────────────

/** Only what the server says about the trip to someone who is not on it yet. It names neither the host nor the crew. */
interface PassFacts {
  id: string | null; title?: string | null; city?: string | null; country?: string | null;
  start?: string | null; end?: string | null; cover?: string | null;
}

function CloseButton({ onPress, onPhoto }: { onPress: () => void; onPhoto: boolean }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.closeRow, { paddingTop: Platform.OS === 'web' ? insets.top + 12 : Math.max(insets.top + 4, 54) }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close invitation" hitSlop={12} onPress={onPress}
        style={({ pressed }) => [styles.close, onPhoto && styles.closeOnPhoto, pressed && styles.pressed]}>
        <X size={22} color={brand.ink} strokeWidth={2.3} />
      </Pressable>
    </View>
  );
}

/** A headline as large as its longest word allows. A trip has the name its owner gave it, of any length. */
function Headline({ words, most = 68 }: { words: string; most?: number }) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, COLUMN) - 48);
  const all = words.trim().split(/\s+/), accent = all[all.length - 1] ?? '', lead = all.slice(0, -1).join(' ');
  const longest = all.reduce((most, word) => (displayWidth(word) > displayWidth(most) ? word : most), '');
  // The longer the name, the more lines it takes: it may not push the pass off the screen.
  const max = words.length > 42 ? 34 : words.length > 24 ? 44 : most;
  const size = Math.max(22, Math.min(max, fitDisplay([longest, accent], width, max, 22), Math.floor(width / displayWidth(longest)))) / Math.max(1, Math.min(fontScale, 1.4));
  return (
    <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ alignSelf: 'stretch' }}>
      <TiltHeading key={accent} lead={lead || undefined} accent={accent} size={size} color={brand.paper} label={words} />
    </View>
  );
}

function InviteHero({ facts, intro, title, close, tall }: {
  facts: PassFacts; intro: string | null; title: string; close: React.ReactNode; /** There is no pass to stand below it. */ tall: boolean;
}) {
  const { height } = useWindowDimensions();
  const [broken, setBroken] = useState<string | null>(null);
  const cover = facts.cover && broken !== facts.cover ? facts.cover : null;
  const known = cityPhotoUri(facts.city) ? facts.city : null;
  return (
    <CityPhoto city={known} scene={known ? undefined : sceneFor(facts.id ?? facts.title)} shade={cover ? 'none' : 'hero'} width={1000} height={1200}
      style={[styles.hero, { minHeight: tall ? height - 170 : Math.max(400, Math.min(600, height * 0.56)) }]}>
      <PhotoTop />
      {cover ? (
        <>
          <CachedImage source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setBroken(cover)} />
          <PhotoShade shade="hero" />
        </>
      ) : null}
      {close}
      <View style={styles.heroWords}>
        {intro ? <Text style={styles.intro}>{intro}</Text> : null}
        <Headline words={title} />
      </View>
    </CityPhoto>
  );
}

function InvitePass({ facts, over }: { facts: PassFacts; /** It takes nobody any more. */ over: boolean }) {
  const { width, fontScale } = useWindowDimensions();
  const place = [facts.city, facts.country].filter(Boolean).join(', ');
  const size = facts.start ? daySize(facts.end ? [facts.start, facts.end] : [facts.start], Math.min(width, COLUMN) - 84, fontScale, 44, 'en-US') : 44;
  if (!place && !facts.start) return null;
  // A pass that is no longer good has lost its ink.
  const words = over ? brand.secondary : brand.paper, quiet = over ? brand.secondary : brand.onInk;
  return (
    <View style={[styles.pass, over && styles.passOver]}>
      {place ? (
        <View style={styles.passWhere}>
          {facts.city ? <Text style={[styles.code, { color: words }]} aria-hidden>{cityCode(facts.city)}</Text> : null}
          <Text style={[styles.place, { color: quiet }]}>{place}</Text>
        </View>
      ) : null}
      {place && facts.start ? <TicketTear ground={brand.paper} line={over ? '#A9A9B1' : '#5A5A62'} /> : null}
      {facts.start ? (
        <View style={[styles.passWhen, !place && styles.passWhenAlone]}>
          <View style={styles.passDays} accessible accessibilityLabel={formatDateRange(facts.start, facts.end ?? null)}>
            <BigDay word={facts.end ? 'First day' : 'Starts'} date={facts.start} size={size} locale="en-US" color={words} quiet={quiet} />
            {facts.end ? <BigDay word="Last day" date={facts.end} size={size} locale="en-US" color={words} quiet={quiet} /> : null}
          </View>
          {facts.end ? <Text style={[styles.nights, over && { color: quiet }]}>{nightsText(facts.start, facts.end)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** A photograph with one sentence and one thing to do. */
function Welcome({ close, scene, lead, accent, body, children }: {
  close: React.ReactNode; scene: SceneName; lead: string; accent: string; body?: string; children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <CityPhoto scene={scene} shade="hero" width={1000} height={1800} style={styles.welcome}>
      <FrontStatusBar style="light" />
      {close}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.welcomeWords, { paddingBottom: Math.max(insets.bottom, 14) + 10 }]} showsVerticalScrollIndicator={false}>
        <Headline words={`${lead} ${accent}`} />
        {body ? <Text style={styles.welcomeBody}>{body}</Text> : null}
        <View style={styles.welcomeAction}>{children}</View>
      </ScrollView>
    </CityPhoto>
  );
}

const COLUMN = 620;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  notice: { flex: 1, justifyContent: 'center', backgroundColor: brand.paper },
  hint: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: brand.secondary },

  closeRow: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 20 },
  close: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  closeOnPhoto: { backgroundColor: brand.paper },

  waiting: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 16, gap: 16 },
  passWaiting: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.soft, paddingVertical: 20, gap: 10 },
  waitingWords: { paddingHorizontal: 20, gap: 10 },

  scroll: { paddingBottom: 28 },
  hero: { justifyContent: 'space-between' },
  heroWords: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 40, paddingBottom: 56, gap: 8 },
  intro: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.paper },

  // The pass lies over the lower edge of the photograph, like a ticket on a table.
  under: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: 20, marginTop: -36, gap: 16 },
  pass: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink },
  passOver: { backgroundColor: brand.line },
  passWhere: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 2, paddingHorizontal: 22, paddingTop: 20, paddingBottom: 6 },
  code: { fontSize: 54, lineHeight: 56, fontWeight: '900', letterSpacing: -2.3, color: brand.paper },
  place: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.onInk, flexGrow: 1, flexShrink: 1, flexBasis: 130 },
  passWhen: { paddingHorizontal: 22, paddingTop: 2, paddingBottom: 20, gap: 14 },
  passWhenAlone: { paddingTop: 20 },
  passDays: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 12 },
  nights: { ...voice.button, color: brand.accent },

  warning: {
    flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: brand.tint, borderRadius: corner.ticket, paddingHorizontal: 20, paddingVertical: 18,
  },
  warningText: { ...voice.card, fontSize: 18, lineHeight: 23, flex: 1, color: brand.ink },

  foot: { backgroundColor: brand.paper, borderTopWidth: 1, borderTopColor: brand.line, paddingHorizontal: 20, paddingTop: 12 },
  footColumn: { width: '100%', maxWidth: COLUMN - 40, alignSelf: 'center', gap: 4 },
  fullBtn: { minHeight: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft, paddingHorizontal: 20 },
  leave: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  leaveText: { ...voice.button, color: brand.ink },
  fullText: { ...voice.button, color: brand.secondary },

  welcome: { flex: 1 },
  welcomeWords: { flexGrow: 1, justifyContent: 'flex-end', width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 24, gap: 12 },
  welcomeBody: { fontSize: 18, lineHeight: 25, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  welcomeAction: { marginTop: 10 },
});
