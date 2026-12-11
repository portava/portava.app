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
import { useSession } from "../../../src/context/SessionContext.tsx";

export default function NamedOffer() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { userId } = useSession();
  if (!userId || typeof token !== "string")
    return <Text>Sign in to review your offer.</Text>;
  return <Review key={userId + token} token={token} />;
}
function Review({ token }: { token: string }) {
  const lock = useRef(false),
    [busy, setBusy] = useState(false),
    [card, setCard] = useState<RecoveryCard | null>(null),
    [message, setMessage] = useState("");
  async function run(file: boolean) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    setCard(null);
    try {
      if (file) {
        const result = await assistance<{ outcome: string; party: number }>({
          action: "file",
          token,
        });
        setMessage(`Application ${result.outcome} for ${result.party}.`);
      } else
        setCard(await assistance<RecoveryCard>({ action: "inspect", token }));
    } catch {
      setMessage(
        "This offer could not be confirmed. Review it again to check its status.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={{ padding: 20, gap: 12 }}>
      <Stack.Screen
        options={{ title: "Your outing offer", headerShown: true }}
      />
      <Button
        label="Review my offer"
        run={() => void run(false)}
        disabled={busy}
      />
      {card && (
        <>
          <Text>
            {card.meeting} · revision {card.checkpoint} · expires{" "}
            {new Date(card.expires).toLocaleString()}
          </Text>
          <DeadlineButton
            label={`Apply for ${card.party} places`}
            closedLabel="Offer expired"
            until={Date.parse(card.expires)}
            busy={busy}
            run={() => void run(true)}
          />
        </>
      )}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
