/**
 * Stamp deep-link screen — /stamp/:stampId
 *
 * Opened when tapping a stamp-earned push notification or tapping "View" on
 * the StampEarnedToast. Fetches the stamp by ID and renders full details
 * with owner controls. The back button returns to the previous screen
 * (typically /(tabs)/passport).
 */
import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native'; import { SavingSwitch } from '../../src/components/ui/SavingSwitch.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Link, RotateCcw, Route, Stamp as StampMark } from 'lucide-react-native';
import { PortavaShareIcon } from '../../src/components/icons/PortavaShareIcon';
import * as Clipboard from 'expo-clipboard';
import { AudienceMark, audience, StampFront, StampRevoked, StampTicket, switchLook, useStampSize } from '../../src/components/stamps/StampPage.tsx';
import { StampPersonalizer } from '../../src/components/stamps/StampPersonalizer.tsx';
import { StampShareCard } from '../../src/components/StampShareCard';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { useStampSettings } from '../../src/hooks/useStampSettings.ts';
import { useStampShare } from '../../src/hooks/useStampShare';
import {
  getStampById,
} from '../../src/services/stamps';
import type { PassportStampNew, NewStampVisibility } from '../../src/services/stamps';
import { stampToLegacy, makeStampShareLinks } from '../../src/services/stampShareUtils';
import { brand, TILT, voice } from '../../src/theme/brand.ts';
import { BookBar, bookBarHeight, BookFoot, useRaisedBar } from '../../src/features/passport/book.tsx';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar.tsx';
import { PassportEmpty } from '../../src/components/passport/PassportEmpty.tsx';
import { SettingsButton } from '../../src/components/settings/SettingsUI.tsx';
import { StampAdmireBlock } from '../../src/components/stamps/StampAdmireBlock';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext';
import { clearPostAuthRedirect, setPostAuthRedirect } from '../../src/lib/postAuthRedirect.ts'; import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { BOTTOM_BREATHING_ROOM } from '../../src/hooks/useBottomInset.ts';

import { normalizeRarity } from '../../src/lib/stampRarity.ts';
import { deriveStampVerification, stampEarnedLabel } from '../../src/services/passportStampMappers.ts';
import { journeysHref } from '../../src/features/passport/passportNav.ts';

const VISIBILITY_OPTIONS: { value: NewStampVisibility; label: string }[] = [
  { value: 'public',       label: 'Public' },
  { value: 'friends_only', label: 'Friends only' },
  { value: 'private',      label: 'Private' },
];

function StampDetailContent({
  stamp, isOwner, onStampUpdated, onBack,
}: {
  stamp: PassportStampNew;
  isOwner: boolean;
  onStampUpdated: (updated: PassportStampNew) => void;
  onBack: () => void;
}) {
  const { pending, change, locked, notice, retry } = useStampSettings(stamp, isOwner, onStampUpdated);
  const [copied, setCopied] = useState(false);
  const insets = useSafeAreaInsets();
  const { raised, onScroll } = useRaisedBar(useNavBarScrollHandler());
  const size = useStampSize();
  const { cardRef, share, sharing, onArtworkPending, onArtworkSettled } = useStampShare(stamp, null);
  const { isEnabled: isFlagEnabled } = useFeatureFlags();

  const legacy = stampToLegacy(stamp);
  const rarity = stamp.definition?.rarity ? normalizeRarity(stamp.definition.rarity) : null;

  /** Only what everybody may see has something to hand on. */
  const canShare = !locked && stamp.visibility === 'public' && !stamp.isRevoked;

  const copyLink = useCallback(async () => {
    const { webUrl } = makeStampShareLinks(stamp, null);
    await Clipboard.setStringAsync(webUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [stamp]);

  return (
    <>
      <FormScrollView automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.body}
        bounces={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <StampFront
          top={bookBarHeight(insets.top)}
          name={stamp.titleOverride ?? stamp.definition?.name ?? legacy.label}
          rarity={rarity}
          story={stamp.definition?.description}
          foot={
            <StampTicket style={styles.ticket} city={stamp.city} country={stamp.country} earnedAt={stamp.earnedAt} how={stampEarnedLabel(stamp)}
              verification={deriveStampVerification(stamp.sourceType, stamp.verificationLevel)} />
          }
        >
          <StampPersonalizer isOwner={isOwner} neighborhood={stamp.neighborhood} stamp={legacy} size={size} rotate={TILT} />
        </StampFront>

        <View style={styles.page}>
        {isOwner && !stamp.isRevoked && stamp.tripId && (
          <SettingsButton tone="ink" icon={Route} label="View Journey" onPress={() => router.push(journeysHref(null, stamp.tripId) as never)} />
        )}

        {/* Admire block — hidden when stamp_admire_enabled flag is off */}
        {isFlagEnabled('stamp_admire_enabled') && (
          <StampAdmireBlock userStampId={stamp.id} isOwner={isOwner} />
        )}

        {stamp.isRevoked && (
          <StampRevoked />
        )}

        {isOwner && !stamp.isRevoked && (
          <>
            <Text accessibilityRole="header" style={styles.sectionLabel}>Visibility</Text>
            <View style={audience.row}>
              {VISIBILITY_OPTIONS.map((opt) => (
                <Pressable
                  key={opt.value}
                  style={({ pressed }) => [
                    audience.button,
                    stamp.visibility === opt.value && audience.on,
                    locked && audience.off,
                    pressed && audience.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={opt.label}
                  accessibilityState={{ selected: stamp.visibility === opt.value, busy: !!pending }} aria-pressed={stamp.visibility === opt.value}
                  onPress={() => change({key:'visibility',value:opt.value})}
                  disabled={locked}
                >
                  <AudienceMark value={opt.value} label={opt.label} on={stamp.visibility === opt.value} pending={pending?.key === 'visibility' && pending.value === opt.value} />
                </Pressable>
              ))}
            </View>

            <View style={styles.toggleRow}>
              <View style={styles.toggleWords}>
                <Text style={styles.toggleLabel}>Show on Passport</Text>
                <Text style={styles.toggleSub}>Display this stamp on your public profile</Text>
              </View>
              {pending?.key === 'displayOnPassport' && (
                <ActivityIndicator size="small" color={brand.ink} />
              )}
              <SavingSwitch
                accessibilityLabel="Show on Passport"
                busy={pending?.key === 'displayOnPassport'}
                value={stamp.displayOnPassport}
                disabled={locked}
                onValueChange={value => change({key:'displayOnPassport',value})}
                {...switchLook}
              />
            </View>
          </>
        )}

        {notice && <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>}
        {retry && <SettingsButton icon={RotateCcw} label="Check settings again" onPress={retry} />}
        </View>
        <View style={{ height: BOTTOM_BREATHING_ROOM + (canShare ? 0 : insets.bottom) }} />
      </FormScrollView>
      {canShare && (
        <BookFoot>
        <View style={styles.shareRow}>
          <Pressable accessibilityRole="button" accessibilityLabel={sharing ? 'Sharing…' : 'Share'} accessibilityState={{ busy: sharing }}
            style={({ pressed }) => [styles.shareBtn, styles.shareMain, sharing && styles.shareBtnDisabled, pressed && styles.pressed]}
            onPress={share}
            disabled={sharing}
          >
            {sharing ? (
              <ActivityIndicator size="small" color={brand.ink} />
            ) : (
              <PortavaShareIcon size={19} color={brand.ink} />
            )}
            <Text style={styles.shareBtnText}>
              {sharing ? 'Sharing…' : 'Share'}
            </Text>
          </Pressable>

          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.shareBtn, pressed && styles.pressed]}
            onPress={copyLink}
          >
            {copied ? <Check size={19} color={brand.ink} strokeWidth={2.6} /> : <Link size={19} color={brand.ink} strokeWidth={2.3} />}
            <Text style={styles.shareBtnText}>
              {copied ? 'Copied!' : 'Copy link'}
            </Text>
          </Pressable>
        </View>
        </BookFoot>
      )}
      <BookBar name="Stamp" onBack={onBack} backLabel="Back" raised={raised} />

      <View ref={cardRef} style={styles.offscreen} collapsable={false}>
        <StampShareCard key={stamp.id} isOwner={isOwner} stamp={legacy} visibility={stamp.visibility === 'public' && !stamp.isRevoked ? 'public' : 'private'} onArtworkPending={onArtworkPending} onArtworkSettled={onArtworkSettled} />
      </View>
    </>
  );
}

export default function StampDeepLinkScreen() {
  const { stampId } = useLocalSearchParams<{ stampId: string }>();
  const scope = usePrivateSurfaceKey();
  return <StampDocument key={JSON.stringify([scope, stampId])} stampId={stampId} />;
}

function StampDocument({ stampId }: { stampId: string }) {
  const [owner] = useState(captureMessagingOwnerRequest);
  const [stamp, setStamp] = useState<PassportStampNew | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null); const [signedOut, setSignedOut] = useState(false);
  const sequence = useRef(0);
  const active = useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; sequence.current++; };
  }, []);

  const load = useCallback(async () => {
    const ticket = ++sequence.current;
    setStamp(null);
    setIsOwner(false);
    setError(null); setSignedOut(!!stampId && !owner?.isCurrent());
    if (!stampId || !owner?.isCurrent()) {
      setError(!stampId ? 'No stamp ID provided' : 'Sign in to view this stamp.');
      setLoading(false);
      return;
    }
    setLoading(true); clearPostAuthRedirect(); // signed in and on the stamp: any sign-in detour is finished
    const current = () => active.current && ticket === sequence.current && owner.isCurrent();
    const result = await getStampById(stampId, {owner, isCurrent: current});
    if (!current()) return;
    setLoading(false);
    if (!result.ok) { setError(result.message); return; }
    const { stamp: verified, isOwner: mine } = result.data;
    setStamp(verified);
    setIsOwner(mine);
  }, [stampId, owner]);

  useEffect(() => { void load(); }, [load]);

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/passport' as any);
  }

  return (
    <View style={[styles.screen, !(stamp && !loading) && styles.dark]}>
      <FrontStatusBar style="light" />
      {loading && (
        <View style={styles.centered}>
          {/* The place of the stamp, while it is on its way. */}
          <View style={styles.waiting}><ActivityIndicator size="large" color={brand.accent} accessible accessibilityLabel="Loading stamp" /></View>
        </View>
      )}

      {!loading && error && (
        <View style={styles.centered}>
          <PassportEmpty icon={StampMark} title={signedOut ? 'Sign in to see it' : 'This stamp did not open'} body={error} />
          <View style={styles.ways}>
            <SettingsButton tone="main" label={signedOut ? 'Sign in' : 'Try again'} onPress={() => (signedOut ? signInForStamp(stampId) : load())} />
            <SettingsButton tone="paper" label="Go back" onPress={goBack} />
          </View>
        </View>
      )}

      {!loading && stamp ? (
        <StampDetailContent
          stamp={stamp}
          isOwner={isOwner}
          onStampUpdated={setStamp}
          onBack={goBack}
        />
      ) : <BookBar name="Stamp" onBack={goBack} backLabel="Back" raised={false} />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: brand.paper },
  dark: { backgroundColor: brand.ink },
  centered: { flex: 1, justifyContent: 'center', width: '100%', maxWidth: 560, alignSelf: 'center' },
  waiting: {
    width: 220, height: 220, alignSelf: 'center', borderRadius: 30, borderWidth: 2, borderStyle: 'dashed', borderColor: '#5A5A63',
    alignItems: 'center', justifyContent: 'center', transform: [{ rotate: `${TILT}deg` }],
  },
  ways: { gap: 10, paddingHorizontal: 38 },
  body: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  ticket: { marginTop: 28 },
  page: { paddingHorizontal: 20, paddingTop: 24, gap: 14 },
  sectionLabel: { ...voice.section, color: brand.ink, marginTop: 18 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, marginTop: 4 },
  toggleWords: { flex: 1 },
  toggleLabel: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  toggleSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary, marginTop: 2 },
  notice: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  shareRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  shareBtn: {
    flexGrow: 1, flexBasis: 138, minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9,
    borderRadius: 28, backgroundColor: brand.soft, paddingHorizontal: 20, paddingVertical: 14,
  },
  shareMain: { backgroundColor: brand.orange },
  shareBtnDisabled: { opacity: 0.6 },
  shareBtnText: { ...voice.button, color: brand.ink },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  offscreen: { position: 'absolute', left: -2000, top: 0 },
});

/** Signing in returns to this stamp instead of the start tab. */
function signInForStamp(stampId: string) {
  setPostAuthRedirect(`/stamp/${encodeURIComponent(stampId)}`);
  router.replace('/(auth)/sign-in' as Parameters<typeof router.replace>[0]);
}
