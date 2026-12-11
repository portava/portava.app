import React, { useState } from "react";
import { Button, Modal, Text, TextInput, View } from "react-native";
export function WatchPlanningChoice({
  city,
  select,
}: {
  city?: string;
  select: (city: string | null) => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [value, setValue] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function apply(chosen: string | null) {
    setBusy(true);
    setError("");
    try {
      await select(chosen);
      setOpen(false);
    } catch {
      setError("The city preference could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        title={city ? `Planning · ${city}` : "Plan for a city"}
        onPress={() => {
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
      >
        <View style={{ padding: 24, gap: 16 }}>
          <Text>Choose the city for your For You feed</Text>
          <TextInput
            accessibilityLabel="Planning city"
            value={value}
            onChangeText={setValue}
            maxLength={120}
          />
          <Button
            title="Use this city for 15 minutes"
            disabled={busy || !value.trim()}
            onPress={() => void apply(value.trim())}
          />
          {!!city && (
            <Button
              title="Clear planning city"
              disabled={busy}
              onPress={() => void apply(null)}
            />
          )}
          <Button
            title="Close"
            disabled={busy}
            onPress={() => setOpen(false)}
          />
          {!!error && <Text accessibilityLiveRegion="polite">{error}</Text>}
        </View>
      </Modal>
    </>
  );
}
