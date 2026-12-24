import { currentDiscoveryScope, isCurrentDiscoveryScope, viewerKeyForUser, onDiscoveryScopeChange } from '../../src/services/discoveryViewerScope.ts'; import { showAlert } from '../../src/lib/showAlert.ts';
import React, { useEffect, useState, useCallback, useRef, useSyncExternalStore } from 'react';
import {
  View, Text, Pressable, ActivityIndicator,
  StyleSheet, ScrollView,
} from 'react-native';
import { CachedImage } from '../../src/components/CachedImage';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MapPin, Calendar, X, CheckCircle2, Plane, AlertTriangle } from 'lucide-react-native';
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
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { clearPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts'; import { formatISODay } from '../../src/lib/dateTime/formatters.ts'; import { placeWithCountry, tr } from '../../src/i18n/index.ts';

function formatDateRange(start: string | null, end: string | null): string {
  if (!start) return '';
  const fmt = (d: string) =>
    formatISODay(d, { month: 'short', day: 'numeric', year: 'numeric' });
  return end ? `${fmt(start)} – ${fmt(end)}` : fmt(start);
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
      <View style={styles.center}>
        <Text style={styles.heading}>{tr('ui.accountChanged')}</Text>
        <Text style={styles.bodyText}>{tr('ui.openInvitationAgainReviewAccount')}</Text>
        <Pressable accessibilityRole="button" style={styles.ghostBtn} onPress={() => router.replace('/')}>
          <Text style={styles.ghostBtnText}>{tr('common.goBack')}</Text>
        </Pressable>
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
    if (!token) { setScreen({ kind: 'gone', message: tr('ui.invalidInviteLink') }); return; }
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

  const pt = insets.top + space.sm;
  const pb = insets.bottom + space.xl;

  return (
    <View style={[styles.root, { paddingTop: pt, paddingBottom: pb }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('ui.closeInvitation')} style={styles.closeBtn} hitSlop={12} onPress={handleClose}>
        <X size={20} color={color.ink} />
      </Pressable>

      {screen.kind === 'loading' && (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={color.signal} />
          <Text style={styles.hint}>{tr('ui.loadingInvite')}</Text>
        </View>
      )}

      {screen.kind === 'not_authed' && (
        <View style={styles.center}>
          <Plane size={44} color={color.deep} />
          <Text style={styles.heading}>{tr('ui.signInToJoin')}</Text>
          <Text style={styles.bodyText}>
            {tr('ui.youNeedPortavaAccountAcceptInvite')}
          </Text>
          <Pressable
            style={styles.primaryBtn}
            onPress={() => {
              // Bring them back to this invite once they have signed in.
              if (token) setPostAuthRedirect(`/invite/${encodeURIComponent(token)}`);
              router.replace('/(auth)/sign-in' as Parameters<typeof router.replace>[0]);
            }}
          >
            <Text style={styles.primaryBtnText}>{tr('common.signIn')}</Text>
          </Pressable>
        </View>
      )}

      {screen.kind === 'gone' && (
        <View style={styles.center}>
          <Text style={styles.heading}>{tr('ui.linkUnavailable')}</Text>
          <Text style={styles.bodyText}>{screen.message}</Text>
          <Pressable style={styles.ghostBtn} onPress={handleClose}>
            <Text style={styles.ghostBtnText}>{tr('common.goBack')}</Text>
          </Pressable>
        </View>
      )}

      {screen.kind === 'gone_inactive' && (
        <ScrollView
          contentContainerStyle={styles.cardContent}
          showsVerticalScrollIndicator={false}
        >
          {screen.tombstone?.coverUrl ? (
            <CachedImage
              source={{ uri: screen.tombstone.coverUrl }}
              style={[styles.cover, styles.coverDimmed]}
              resizeMode="cover"
            />
          ) : (
            <View style={[styles.cover, styles.coverPlaceholder, styles.coverDimmed]}>
              <Plane size={36} color={color.mute} />
            </View>
          )}

          <View style={styles.warningBanner}>
            <AlertTriangle size={16} color={color.warn} />
            <Text style={styles.warningText}>{tr('ui.thisTripNoLongerActive')}</Text>
          </View>

          {screen.tombstone && (
            <View style={[styles.cardBody, styles.cardBodyDimmed]}>
              <Text style={styles.label}>{tr('ui.thisTripHasEnded')}</Text>
              <Text style={styles.tripTitle}>
                {screen.tombstone.title ?? screen.tombstone.destinationCity ?? tr('ui.aTrip')}
              </Text>

              {Boolean(screen.tombstone.destinationCity) && (
                <View style={styles.metaRow}>
                  <MapPin size={14} color={color.faint} />
                  <Text style={styles.metaText}>
                    {placeWithCountry(
                      screen.tombstone.destinationCity, screen.tombstone.destinationCountry,
                    )}
                  </Text>
                </View>
              )}

              {Boolean(screen.tombstone.startDate) && (
                <View style={styles.metaRow}>
                  <Calendar size={14} color={color.faint} />
                  <Text style={styles.metaText}>
                    {formatDateRange(screen.tombstone.startDate, screen.tombstone.endDate)}
                  </Text>
                </View>
              )}
            </View>
          )}

          <Pressable style={styles.ghostBtn} onPress={handleClose}>
            <Text style={styles.ghostBtnText}>{tr('common.goBack')}</Text>
          </Pressable>
        </ScrollView>
      )}

      {screen.kind === 'error' && (
        <View style={styles.center}>
          <Text style={styles.heading}>{tr('common.somethingWentWrong')}</Text>
          <Text style={styles.bodyText}>{tr('ui.weCouldntLoadInviteTryAgain')}</Text>
          <Pressable accessibilityRole="button" style={styles.primaryBtn} onPress={load}>
            <Text style={styles.primaryBtnText}>{tr('common.retry')}</Text>
          </Pressable>
        </View>
      )}

      {screen.kind === 'already_member' && (
        <View style={styles.center}>
          <CheckCircle2 size={44} color={color.success} />
          <Text style={styles.heading}>{tr('ui.youreAlreadyTrip')}</Text>
          <Pressable
            style={styles.primaryBtn}
            onPress={() =>
              router.replace(`/trip/${screen.tripId}` as Parameters<typeof router.replace>[0])
            }
          >
            <Text style={styles.primaryBtnText}>{tr('ui.viewTrip')}</Text>
          </Pressable>
        </View>
      )}

      {screen.kind === 'full' && (
        <ScrollView
          contentContainerStyle={styles.cardContent}
          showsVerticalScrollIndicator={false}
        >
          {screen.preview.coverUrl ? (
            <CachedImage
              source={{ uri: screen.preview.coverUrl }}
              style={[styles.cover, styles.coverDimmed]}
              resizeMode="cover"
            />
          ) : (
            <View style={[styles.cover, styles.coverPlaceholder, styles.coverDimmed]}>
              <Plane size={36} color={color.mute} />
            </View>
          )}

          <View style={styles.warningBanner}>
            <AlertTriangle size={16} color={color.warn} />
            <Text style={styles.warningText}>{tr('ui.thisTripIsFull')}</Text>
          </View>

          <View style={[styles.cardBody, styles.cardBodyDimmed]}>
            <Text style={styles.label}>{tr('ui.youveBeenInvitedTo')}</Text>
            <Text style={styles.tripTitle}>
              {screen.preview.tripTitle ?? screen.preview.destinationCity ?? tr('ui.aTrip')}
            </Text>

            {Boolean(screen.preview.destinationCity) && (
              <View style={styles.metaRow}>
                <MapPin size={14} color={color.faint} />
                <Text style={styles.metaText}>
                  {placeWithCountry(
                    screen.preview.destinationCity, screen.preview.destinationCountry,
                  )}
                </Text>
              </View>
            )}

            {Boolean(screen.preview.startDate) && (
              <View style={styles.metaRow}>
                <Calendar size={14} color={color.faint} />
                <Text style={styles.metaText}>
                  {formatDateRange(screen.preview.startDate, screen.preview.endDate)}
                </Text>
              </View>
            )}
          </View>

          <Pressable
            style={[styles.primaryBtn, styles.primaryBtnFull, styles.btnDisabled]}
            disabled
            accessibilityState={{ disabled: true }}
            accessibilityHint={tr('ui.thisTripHasReachedMaximumNumberMembers')}
          >
            <Text style={styles.primaryBtnText}>{tr('ui.tripIsFull')}</Text>
          </Pressable>

          <Pressable style={styles.ghostBtn} onPress={handleClose}>
            <Text style={styles.ghostBtnText}>{tr('common.goBack')}</Text>
          </Pressable>
        </ScrollView>
      )}

      {screen.kind === 'ready' && (
        <ScrollView
          contentContainerStyle={styles.cardContent}
          showsVerticalScrollIndicator={false}
        >
          {screen.preview.coverUrl ? (
            <CachedImage
              source={{ uri: screen.preview.coverUrl }}
              style={styles.cover}
              resizeMode="cover"
            />
          ) : (
            <View style={[styles.cover, styles.coverPlaceholder]}>
              <Plane size={36} color={color.mute} />
            </View>
          )}

          <View style={styles.cardBody}>
            <Text style={styles.label}>{tr('ui.youveBeenInvitedTo')}</Text>
            <Text style={styles.tripTitle}>
              {screen.preview.tripTitle ?? screen.preview.destinationCity ?? tr('ui.aTrip')}
            </Text>

            {Boolean(screen.preview.destinationCity) && (
              <View style={styles.metaRow}>
                <MapPin size={14} color={color.mute} />
                <Text style={styles.metaText}>
                  {placeWithCountry(
                    screen.preview.destinationCity, screen.preview.destinationCountry,
                  )}
                </Text>
              </View>
            )}

            {Boolean(screen.preview.startDate) && (
              <View style={styles.metaRow}>
                <Calendar size={14} color={color.mute} />
                <Text style={styles.metaText}>
                  {formatDateRange(screen.preview.startDate, screen.preview.endDate)}
                </Text>
              </View>
            )}
          </View>

          <Pressable
            style={[styles.primaryBtn, styles.primaryBtnFull, joining && styles.btnDisabled]}
            accessibilityRole="button"
            accessibilityLabel={joining ? tr('ui.joiningTrip') : tr('ui.acceptInvite')}
            accessibilityState={{ busy: joining, disabled: joining }}
            disabled={joining}
            onPress={() => handleAccept(screen.preview)}
          >
            {joining
              ? <ActivityIndicator size="small" color={color.onInk} />
              : <Text style={styles.primaryBtnText}>{tr('ui.acceptInvite')}</Text>}
          </Pressable>

          <Pressable style={styles.ghostBtn} onPress={handleClose}>
            <Text style={styles.ghostBtnText}>{tr('common.notNow')}</Text>
          </Pressable>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
    paddingHorizontal: space.xl,
  },
  closeBtn: {
    alignSelf: 'flex-end',
    padding: space.sm,
    marginBottom: space.sm,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
  },
  heading: {
    ...(t.title as object),
    color: color.ink,
    textAlign: 'center',
  },
  bodyText: {
    ...(t.body as object),
    color: color.mute,
    textAlign: 'center',
  },
  hint: {
    ...(t.small as object),
    color: color.mute,
    marginTop: space.sm,
  },
  cardContent: {
    gap: space.lg,
    paddingTop: space.md,
    paddingBottom: space.xl,
  },
  cover: {
    width: '100%',
    height: 200,
    borderRadius: radius.md,
    backgroundColor: color.haze,
  },
  coverPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: {
    gap: space.sm,
  },
  label: {
    ...(t.stamp as object),
    color: color.faint,
    letterSpacing: 1,
  },
  tripTitle: {
    ...(t.title as object),
    color: color.ink,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
  },
  metaText: {
    ...(t.body as object),
    color: color.mute,
  },
  primaryBtn: {
    backgroundColor: color.signal,
    borderRadius: radius.pill,
    paddingVertical: space.md,
    paddingHorizontal: space.xl,
    alignItems: 'center',
    alignSelf: 'center',
    minWidth: 200,
  },
  primaryBtnFull: {
    alignSelf: 'stretch',
  },
  primaryBtnText: {
    ...(t.bodyStrong as object),
    color: color.onInk,
  },
  ghostBtn: {
    paddingVertical: space.md,
    alignItems: 'center',
    alignSelf: 'center',
  },
  ghostBtnText: {
    ...(t.body as object),
    color: color.mute,
  },
  btnDisabled: {
    opacity: 0.5,
  },
  coverDimmed: {
    opacity: 0.4,
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    backgroundColor: color.haze,
    borderRadius: radius.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  warningText: {
    ...(t.bodyStrong as object),
    color: color.warn,
    flex: 1,
  },
  cardBodyDimmed: {
    opacity: 0.5,
  },
});
