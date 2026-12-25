import { watchTrips } from "../../services/roamOutings.ts";
import React, { useState } from "react";
import { Modal, Text } from "react-native"; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../../components/ui/ClockRoom.tsx'; import { FormScrollView } from '../../components/ui/FormScrollView.tsx';
import { TextBox } from "../../components/ui/TextBox.tsx";
import { SmallButton } from '../../components/ui/SmallButton.tsx'; import { isolate, tr } from '../../i18n/index.ts';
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
      setError(tr('gems.theCityPreferenceCouldNotConfirmed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SmallButton
        label={city ? tr('gems.planning', { city }) : tr('gems.planForACity')}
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
          <Text>{tr('gems.chooseCityFeed')}</Text>
          <SmallButton
            label={tr('gems.chooseOneMyTrips')}
            onPress={() => {
              void watchTrips()
                .then((v) => setTrips(v.trips))
                .catch(() => setError(tr('gems.tripsUnavailable')));
            }}
          />
          {trips.map((t) => (
            <SmallButton
              key={t.id}
              disabled={busy}
              label={isolate(t.title) + " · " + isolate(t.city)}
              onPress={() => void apply(t.city, t.id)}
            />
          ))}
          <TextBox
            label={tr('gems.planningCity')}
            value={value}
            onChangeText={setValue}
            maxLength={120}
          />
          <SmallButton
            label={tr('gems.useCity15Minutes')}
            disabled={busy || !value.trim()}
            onPress={() => void apply(value.trim())}
          />
          {!!city && (
            <SmallButton
              label={tr('gems.clearPlanningCity')}
              disabled={busy}
              onPress={() => void apply(null)}
            />
          )}
          <SmallButton
            label={tr('common.close')}
            disabled={busy}
            onPress={() => setOpen(false)}
          />
          {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
        </FormScrollView>
      </Modal>
    </>
  );
}
