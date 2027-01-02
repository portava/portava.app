/**
 * ContributorViewOptInToggle — Media v2 Phase 10 (§19) contributor opt-in.
 *
 * A clear, revocable setting to opt IN/OUT of being asked to contribute a live
 * view (PUT /api/v1/media/view-requests/opt-in). OFF BY DEFAULT framing: the
 * user is never a contributor until they choose to be, and can turn it off any
 * time.
 *
 * FLAG-GATED (§19 hard constraint): reads `media_request_a_view_enabled`;
 * renders NOTHING when off/unknown, so the settings screen is untouched until
 * the capability is enabled.
 *
 * The backend exposes only a WRITE (no read-back of the current opt-in), so this
 * shows the user's own last choice on this device, kept per account and only after
 * the server confirmed it, and says so. Where this device knows of no choice,
 * neither answer is marked: "off" would be a fact that nobody read, and somebody
 * who opted in on another phone could not have turned it off here.
 * The write is optimistic with revert-on-failure — the source of that rule is the
 * pure `resolveOptInAfterRequest` helper (unit-tested), so the UI can't drift.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFeatureFlags } from '../../../context/FeatureFlagsContext.tsx';
import { useSession } from '../../../context/SessionContext.tsx';
import { FieldHint, RadioMark, SettingsDivider, SettingsRow, SettingsSection } from '../../../components/settings/SettingsUI.tsx';
import { REQUEST_A_VIEW_FLAG } from './RequestAViewPrompt.tsx';
import { setContributorViewOptIn, resolveOptInAfterRequest } from '../services/viewRequest.ts';

/** On-device memory of one account's own last opt-in choice (no server read-back). */
export const optInStorageKey = (userId: string) => `@travel_buddy/view_contributor_opt_in:${userId}`;
/** Until 2026-12-30 one key for everybody on this device: whose choice it held is not known, so it is dropped unread. */
export const SHARED_OPT_IN_KEY = 'media.viewContributor.optedIn';

export interface ContributorViewOptInToggleProps {
  /** Optional city to scope the opt-in to (contributor availability is city-scoped). */
  city?: string | null;
}

export function ContributorViewOptInToggle({ city = null }: ContributorViewOptInToggleProps) {
  const { isEnabled } = useFeatureFlags();
  const { userId } = useSession();
  if (!isEnabled(REQUEST_A_VIEW_FLAG) || !userId) return null;
  // Another account starts over, and an answer still on its way for the last one lands nowhere.
  return <OptInChoice key={userId} userId={userId} city={city} />;
}

function OptInChoice({ userId, city }: { userId: string; city: string | null }) {
  /** null: this device knows of no choice. */
  const [optedIn, setOptedIn] = useState<boolean | null>(null);
  const [read, setRead] = useState(false), [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true), chosen = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Best-effort restore of this account's own last choice. Failure ⇒ stays unknown.
  useEffect(() => {
    void AsyncStorage.removeItem(SHARED_OPT_IN_KEY).catch(() => {});
    void AsyncStorage.getItem(optInStorageKey(userId))
      .then((v) => {
        if (mounted.current && !chosen.current && (v === 'true' || v === 'false')) setOptedIn(v === 'true');
      })
      .catch(() => {
        /* no-op: neither answer is marked */
      })
      .finally(() => { if (mounted.current) setRead(true); });
  }, [userId]);

  const choose = useCallback(
    (next: boolean) => {
      const prior = optedIn;
      chosen.current = true;
      setOptedIn(next); // optimistic
      setBusy(true);
      setFailed(false);
      void setContributorViewOptIn(next, city).then((res) => {
        // Persist only what the server confirmed, also when the page was left before it answered.
        if (res.ok) void AsyncStorage.setItem(optInStorageKey(userId), next ? 'true' : 'false').catch(() => {
          /* non-fatal */
        });
        if (!mounted.current) return;
        setOptedIn(prior === null && !res.ok ? null : resolveOptInAfterRequest(next, prior ?? next, res.ok));
        setBusy(false);
        setFailed(!res.ok);
      });
    },
    [optedIn, city, userId],
  );

  const answer = (value: boolean, title: string, subtitle?: string) => (
    <SettingsRow
      title={title}
      subtitle={subtitle}
      onPress={() => choose(value)}
      disabled={busy}
      accessibilityRole="radio"
      accessibilityState={{ checked: optedIn === value, selected: optedIn === value, disabled: busy }}
      right={<RadioMark on={optedIn === value} />}
      testID={`view-opt-in-${value ? 'yes' : 'no'}`}
    />
  );

  return (
    <SettingsSection
      title="Contributing live views"
      subtitle="When you’re at a place, you may occasionally be asked to share a current photo so others see what’s happening now. Off by default. Turn it off any time."
    >
      {answer(true, 'Ask me to share a live view', 'You may be asked when you’re near a place that needs a fresh view.')}
      <SettingsDivider />
      {answer(false, 'Do not ask me')}
      {failed ? <View accessibilityRole="alert"><FieldHint tone="error" inRow>We could not confirm that change. Please try again.</FieldHint></View> : null}
      {/* The device can have lost a choice that the server still has: it is never said that none was made. */}
      {busy ? <FieldHint inRow>Saving your choice…</FieldHint> : read || optedIn !== null ? <FieldHint inRow>
        {optedIn === null ? 'No choice is saved on this device. One you made before, or on another device, still counts. Choose here to change it.' : 'This is the last choice you saved on this device. A change you made on another device is not shown here.'}
      </FieldHint> : null}
    </SettingsSection>
  );
}
