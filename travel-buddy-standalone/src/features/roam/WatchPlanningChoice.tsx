import { watchTrips } from "../../services/roamOutings.ts";
import React, { useState } from "react";
import { Text } from "react-native"; import { Modal, useDraftDismiss } from "../../components/ui/Modal.tsx"; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../../components/ui/ClockRoom.tsx'; import { FormScrollView } from '../../components/ui/FormScrollView.tsx';
import { TextBox } from "../../components/ui/TextBox.tsx";
import { SmallButton } from '../../components/ui/SmallButton.tsx';
export function WatchPlanningChoice({
  city,
  select,
}: {
  city?: string;
  select: (city: string | null, trip?: string) => Promise<void>;
}) {
  const insets = useSafeAreaInsets(); const [open, setOpen] = useState(false),
    [value, setValue] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [trips, setTrips] = useState<
    Awaited<ReturnType<typeof watchTrips>>["trips"]
  >([]);
  async function apply(chosen: string | null, trip?: string) {
    setBusy(true);
    setError("");
    try {
      await select(chosen, trip);
      setOpen(false);
    } catch {
      setError("The city preference could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SmallButton
        label={city ? `Planning · ${city}` : "Plan for a city"}
        onPress={() => {
          setTrips([]);
          setValue(city ?? "");
          setError("");
          setOpen(true);
        }}
      />
      <Modal
        visible={open}
        onRequestClose={() => setOpen(false)}
        animationType="slide"
        presentationStyle="pageSheet"
      ><ClockRoom sheet ground="#fff" />
        <FormScrollView sheetTop={insets.top} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 24, gap: 16 }}>
          <Text>Choose the city for your For You feed</Text>
          <SmallButton
            label="Choose one of my trips"
            onPress={() => {
              void watchTrips()
                .then((v) => setTrips(v.trips))
                .catch(() => setError("Trips unavailable."));
            }}
          />
          {trips.map((t) => (
            <SmallButton
              key={t.id}
              disabled={busy}
              label={t.title + " · " + t.city}
              onPress={() => void apply(t.city, t.id)}
            />
          ))}
          <TextBox
            label="Planning city"
            value={value}
            onChangeText={setValue}
            maxLength={120}
          />
          <SmallButton
            label="Use this city for 15 minutes"
            disabled={busy || !value.trim()}
            onPress={() => void apply(value.trim())}
          />
          {!!city && (
            <SmallButton
              label="Clear planning city"
              disabled={busy}
              onPress={() => void apply(null)}
            />
          )}
          <CloseChoice disabled={busy} onClose={() => setOpen(false)} />
          {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
        </FormScrollView>
      </Modal>
    </>
  );
}

function CloseChoice({ disabled, onClose }: { disabled: boolean; onClose: () => void }) {
  const dismiss = useDraftDismiss();
  return <SmallButton label="Close" disabled={disabled} onPress={() => dismiss(onClose)} />;
}
