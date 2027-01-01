import React, { useRef, useState } from "react";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { Clock, RefreshCw, Ticket } from "lucide-react-native";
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
import { dayTime } from "../../../src/lib/dateTime/dayTime.ts";
import { OutingTicket, RoamAnswer, RoamHeadline, places, roam } from "../../../src/features/roam/roamLook.tsx";
import { EmptyState } from "../../../src/components/ui/EmptyState.tsx";
import { brand } from "../../../src/theme/brand.ts";

export default function NamedOffer() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { userId } = useSession();
  const scope = usePrivateSurfaceKey();
  const { isEnabled } = useFeatureFlags();
  const unavailable = !userId || typeof token !== "string" ? "Sign in to review your offer."
    : isEnabled("roam_assisted_offers_enabled") ? null : "Outing offers are unavailable.";
  if (unavailable)
    return (
      <View style={roam.page}>
        <Stack.Screen options={{ title: "Your outing offer", headerShown: true }} />
        <EmptyState icon={Ticket} title={unavailable} />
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
    setMessage(action === "status" ? "Checking application status…" : action === "file" ? "Submitting application…" : "Checking offer…");
    setCard(null);
    try {
      if (action !== "inspect") {
        const answer = await offerApplication(action, token, reviewedParty.current);
        if (isCurrent()) setMessage(answer);
      } else {
        const reviewed = await assistance<RecoveryCard>({ action: "inspect", token });
        if (reviewed.token !== token || !Number.isSafeInteger(reviewed.party) || reviewed.party < 1)
          throw new Error("Offer changed");
        if (isCurrent()) {
          reviewedParty.current = reviewed.party;
          setCard(reviewed);
          setMessage("");
        }
      }
    } catch {
      if (!isCurrent()) return;
      setMessage(
        "This offer could not be confirmed. Check application status before applying again.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={roam.page}>
      <Stack.Screen
        options={{ title: "Your outing offer", headerShown: true }}
      />
      <ScrollView contentContainerStyle={roam.body}>
        <View style={roam.words}><RoamHeadline lead="Your" accent="offer" /></View>
        {card ? (
          <OutingTicket
            paper="ahead"
            over="Meet at"
            title={card.meeting}
            facts={[{ icon: Clock, strong: true, text: `Offer ends ${dayTime(card.expires)}` }]}
          >
            <DeadlineButton
              tone="main"
              label={`Apply for ${places(card.party)}`}
              closedLabel="Offer expired"
              closedStyle={{ color: brand.paper }}
              until={Date.parse(card.expires)}
              busy={busy}
              run={() => void run("file")}
            />
          </OutingTicket>
        ) : (
          <Text style={[roam.text, roam.words]}>Open the offer to see where you meet and until when it stands. Nothing is sent before you apply.</Text>
        )}
        <Button
          tone={card ? "soft" : "main"}
          wide
          icon={Ticket}
          label="Review my offer"
          run={() => void run("inspect")}
          disabled={busy}
        />
        <Button wide icon={RefreshCw} label="Check application status" run={() => void run("status")} disabled={busy} />
      </ScrollView>
      {!!message && <RoamAnswer>{message}</RoamAnswer>}
    </View>
  );
}
