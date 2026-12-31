import { router } from "expo-router";
import { AlertTriangle } from "lucide-react-native";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ErrorDetails } from "@/components/ErrorDetails";
import type { ErrorFallbackProps } from "@/components/ErrorFallback";
import { TicketShape } from "@/src/components/ui/Ticket";
import { brand, displayText, voice } from "@/src/theme/brand";

/**
 * Per-screen error fallback — shown when a single screen's ErrorBoundary
 * catches a crash. Unlike the root ErrorFallback, this does NOT reload the
 * whole app. The tab bar and navigation remain functional; the user can tap
 * "Try again" to remount only this screen or "Go back" to navigate away.
 * It looks like ErrorState, which says the same of a list.
 */
export function ScreenErrorFallback({ error, resetError }: ErrorFallbackProps) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={[styles.column, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 120 }]}
    >
      <View style={styles.top}>
        <View style={styles.mark}>
          <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} fill={brand.ink} tilted /></View>
          <View><AlertTriangle size={28} color={brand.accent} strokeWidth={2.1} /></View>
        </View>
        <ErrorDetails error={error} />
      </View>

      <Text accessibilityRole="header" style={styles.title}>This screen ran into a problem</Text>
      <Text style={styles.message}>You can try again or go back. The rest of the app is still working.</Text>

      <Pressable
        accessibilityRole="button"
        onPress={resetError}
        style={({ pressed }) => [styles.button, styles.main, pressed && styles.pressed]}
      >
        <Text style={[styles.buttonText, styles.mainText]}>Try again</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} // a page that a link or a refresh opened has none below it
        style={({ pressed }) => [styles.button, styles.back, pressed && styles.pressed]}
      >
        <Text style={styles.buttonText}>Go back</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, width: "100%", backgroundColor: brand.paper },
  column: { flexGrow: 1, justifyContent: "center", width: "100%", maxWidth: 480, alignSelf: "center", paddingHorizontal: 24, gap: 10 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 16 },
  mark: { width: 78, height: 56, alignItems: "center", justifyContent: "center" },
  title: { ...displayText(40), lineHeight: 42, color: brand.ink },
  message: { fontSize: 18, lineHeight: 26, letterSpacing: -0.3, color: brand.secondary, marginBottom: 14 },
  button: { minHeight: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingVertical: 14 },
  main: { backgroundColor: brand.ink },
  back: { backgroundColor: brand.soft },
  buttonText: { ...voice.button, color: brand.ink, textAlign: "center" },
  mainText: { color: brand.paper },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
