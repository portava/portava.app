import React, { useRef, useState } from "react";
import { Stack, useLocalSearchParams } from "expo-router";
import { Text, View } from "react-native";
import {
  DeadlineButton,
  Button,
} from "../../../src/features/sharedMoments/RoamOutingsPanel.tsx";
import {
  assistance,
  type RecoveryCard,
} from "../../../src/services/roamOutings.ts";
import { useFeatureFlags } from "../../../src/context/FeatureFlagsContext.tsx";
import { useMediaSurfaceActivity } from "../../../src/hooks/useMediaSurfaceActivity.ts";
import { offerApplication } from "../../../src/features/roam/offerApplication.ts";
import { usePrivateSurfaceKey } from "../../../src/hooks/usePrivateSurfaceKey.ts";
import { useSession } from "../../../src/context/SessionContext.tsx";
import { dayTime } from "../../../src/lib/dateTime/dayTime.ts"; import { tr } from '../../../src/i18n/index.ts';

export default function NamedOffer() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { userId } = useSession();
  const scope = usePrivateSurfaceKey();
  const { isEnabled } = useFeatureFlags();
  const unavailable = !userId || typeof token !== "string" ? tr('gems.signReviewOffer')
    : isEnabled("roam_assisted_offers_enabled") ? null : tr('gems.outingOffersAreUnavailable');
  if (unavailable)
    return (
      <View style={{ padding: 20 }}>
        <Stack.Screen options={{ title: tr('gems.yourOutingOffer'), headerShown: true }} />
        <Text>{unavailable}</Text>
      </View>
    );
  return <Review key={scope + ":" + userId + ":" + token} token={token} />;
}
function Review({ token }: { token: string }) {
  const reviewedParty = useRef<number | undefined>(undefined);
  const lock = useRef(false),
    [busy, setBusy] = useState(false),
    [card, setCard] = useState<RecoveryCard | null>(null),
    [message, setMessage] = useState("");
  const { isCurrent } = useMediaSurfaceActivity(() => {
    setCard(null);
    setMessage("");
  });
  async function run(action: "file" | "inspect" | "status") {
    if (lock.current || !isCurrent() || (action === "file" && card?.token !== token)) return;
    lock.current = true;
    setBusy(true);
    setMessage(action === "status" ? tr('gems.checkingApplicationStatus') : action === "file" ? tr('gems.submittingApplication') : tr('gems.checkingOffer'));
    setCard(null);
    try {
      if (action !== "inspect") {
        const answer = await offerApplication(action, token, reviewedParty.current);
        if (isCurrent()) setMessage(answer);
      } else {
        const reviewed = await assistance<RecoveryCard>({ action: "inspect", token });
        if (reviewed.token !== token || !Number.isSafeInteger(reviewed.party) || reviewed.party < 1)
          throw new Error("Offer changed"); // i18n-ignore: caught below, the screen shows its own sentence
        if (isCurrent()) {
          reviewedParty.current = reviewed.party;
          setCard(reviewed);
          setMessage("");
        }
      }
    } catch {
      if (!isCurrent()) return;
      setMessage(
        tr('gems.thisOfferCouldNotConfirmedCheckApplication'),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={{ padding: 20, gap: 12 }}>
      <Stack.Screen
        options={{ title: tr('gems.yourOutingOffer'), headerShown: true }}
      />
      <Button
        label={tr('gems.reviewMyOffer')}
        run={() => void run("inspect")}
        disabled={busy}
      />
      <Button label={tr('gems.checkApplicationStatus')} run={() => void run("status")} disabled={busy} />
      {card && (
        <>
          <Text>
            {tr('gems.meetingOfferEnds', { meeting: card.meeting, dateTime: dayTime(card.expires) })
}
          </Text>
          <DeadlineButton
            label={tr('gems.applyForPlaces', { count: card.party })}
            closedLabel={tr('gems.offerExpired')}
            until={Date.parse(card.expires)}
            busy={busy}
            run={() => void run("file")}
          />
        </>
      )}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
