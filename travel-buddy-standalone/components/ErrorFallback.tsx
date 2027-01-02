import { reloadAppAsync } from "expo";
import { StatusBar } from "expo-status-bar";
import React from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ErrorDetails } from "@/components/ErrorDetails";
import { RumaziMark } from "@/src/components/ui/RumaziMark";
import { brand, displayText, fitDisplay, TILT_DEG, voice } from "@/src/theme/brand";

export type ErrorFallbackProps = {
  error: Error;
  resetError: () => void;
};

const COLUMN = 640;
const EDGE = 24;

/**
 * The page that stands in the place of the whole app after a crash. It draws with as little of the app as it can: what
 * broke may be one of the shared parts, and a second crash here would leave nothing on the screen. So the last word
 * hangs without TiltWord and without its motion.
 */
export function ErrorFallback({ error, resetError }: ErrorFallbackProps) {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const size = fitDisplay(["Something"], Math.min(width, COLUMN) - 2 * EDGE, 112) / Math.max(1, fontScale);

  const handleRestart = async () => {
    try {
      await reloadAppAsync();
    } catch (restartError) {
      console.error("Failed to restart app:", restartError);
      resetError();
    }
  };

  return (
    <View style={styles.page}>
      <StatusBar style="light" />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.column, { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 24 }]}
        bounces={false}
      >
        <View style={styles.top}>
          <RumaziMark size={38} inverse />
          <ErrorDetails error={error} onInk />
        </View>

        <View accessible accessibilityRole="header" accessibilityLabel="Something went wrong" style={{ paddingBottom: size * 0.5 }}>
          <Text style={[displayText(size), styles.still]}>{"Something\nwent"}</Text>
          <Text style={[displayText(size), styles.hanging]}>wrong</Text>
        </View>

        <Text style={styles.message}>Please reload the app to continue.</Text>

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            onPress={handleRestart}
            style={({ pressed }) => [styles.button, styles.main, pressed && styles.pressed]}
          >
            <Text style={[styles.buttonText, styles.mainText]}>Try again</Text>
          </Pressable>
          {/* A phone starts at the start page after a restart. A browser loads the same address again, and that page may be what broke. */}
          {Platform.OS === "web" ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => window.location.assign("/")}
              style={({ pressed }) => [styles.button, styles.home, pressed && styles.pressed]}
            >
              <Text style={[styles.buttonText, styles.homeText]}>Go to the start page</Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, width: "100%", height: "100%", backgroundColor: brand.ink },
  scroll: { flex: 1 },
  column: {
    flexGrow: 1,
    width: "100%",
    maxWidth: COLUMN,
    alignSelf: "center",
    paddingHorizontal: EDGE,
  },
  top: { flexGrow: 1, minHeight: 84, flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  still: { color: brand.paper },
  hanging: { color: brand.accent, alignSelf: "flex-start", transformOrigin: "left center", transform: [{ rotate: TILT_DEG }] },
  message: { color: brand.paper, fontSize: 19, lineHeight: 27, fontWeight: "500", letterSpacing: -0.35 },
  actions: { marginTop: 26, gap: 10 },
  button: { minHeight: 56, borderRadius: 30, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingVertical: 14 },
  main: { minHeight: 60, backgroundColor: brand.orange },
  home: { backgroundColor: brand.inkLine },
  buttonText: { ...voice.button, textAlign: "center" },
  mainText: { fontSize: 18, lineHeight: 23, fontWeight: "800", color: brand.ink },
  homeText: { color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
