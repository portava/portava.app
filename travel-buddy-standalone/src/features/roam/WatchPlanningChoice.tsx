import { watchTrips } from "../../services/roamOutings.ts";
import React, { useState } from "react";
import { Text, View } from "react-native"; import { Modal, useDraftDismiss } from "../../components/ui/Modal.tsx"; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../../components/ui/ClockRoom.tsx'; import { FormScrollView } from '../../components/ui/FormScrollView.tsx';
import { MapPin } from "lucide-react-native";
import { FieldInput, field } from "../../components/ui/formKit.tsx"; import { RoamButton, RoamNotice, roam } from "./roamLook.tsx"; import { displayText, brand } from "../../theme/brand.ts";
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
      setError(chosen ? "We could not confirm this city. Please try again." : "We could not confirm that planning has stopped. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <RoamButton
        tone="ink"
        wide={false}
        icon={MapPin}
        style={{ alignSelf: "auto", minHeight: 44, marginTop: 4 }}
        label={city ? `Planning · ${city}` : "Plan for a city"}
        run={() => {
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
        <FormScrollView sheetTop={insets.top} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[roam.body, { paddingHorizontal: 20, paddingTop: 30 }]}>
          <Text accessibilityRole="header" style={{ ...displayText(32), color: brand.ink, marginBottom: 6 }}>Choose the city for your For You feed</Text>
          <RoamButton
            wide
            label="Choose one of my trips"
            run={() => {
              void watchTrips()
                .then((v) => setTrips(v.trips))
                .catch(() => setError("Your trips could not be loaded. Please try again."));
            }}
          />
          {trips.map((t) => (
            <RoamButton
              key={t.id}
              tone="ink"
              disabled={busy}
              label={t.title + " · " + t.city}
              run={() => void apply(t.city, t.id)}
            />
          ))}
          <View style={{ gap: 8 }}>
            <Text style={field.label}>Planning city</Text>
            <FieldInput draft accessibilityLabel="Planning city"
              value={value}
              onChangeText={setValue}
              maxLength={120}
            />
          </View>
          <RoamButton
            tone="main"
            label="Use this city for 15 minutes"
            disabled={busy || !value.trim()}
            run={() => void apply(value.trim())}
          />
          {!!city && (
            <RoamButton
              wide
              label="Stop planning for this city"
              disabled={busy}
              run={() => void apply(null)}
            />
          )}
          <CloseChoice disabled={busy} onClose={() => setOpen(false)} />
          {!!error && <RoamNotice><Text style={roam.strong} accessibilityLiveRegion="polite">{error}</Text></RoamNotice>}
        </FormScrollView>
      </Modal>
    </>
  );
}

function CloseChoice({ disabled, onClose }: { disabled: boolean; onClose: () => void }) {
  const dismiss = useDraftDismiss();
  return <RoamButton wide label="Close" disabled={disabled} run={() => dismiss(onClose)} />;
}
