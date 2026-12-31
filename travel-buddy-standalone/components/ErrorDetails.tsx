import { AlertCircle, X } from "lucide-react-native";
import React, { useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { brand, corner, voice } from "@/src/theme/brand";
import { avatar } from "@/src/theme/tokens";

/** The button and the sheet with the message and the stack of a crash. Development builds only; nobody else sees either. */
export function ErrorDetails({ error, onInk = false }: { error: Error; onInk?: boolean }) {
  const insets = useSafeAreaInsets();
  const [isModalVisible, setIsModalVisible] = useState(false);
  if (!__DEV__) return null;

  const formatErrorDetails = (): string => {
    let details = `Error: ${error.message}\n\n`;
    if (error.stack) {
      details += `Stack Trace:\n${error.stack}`;
    }
    return details;
  };

  const monoFont = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "monospace",
  });

  return (
    <>
      <Pressable
        onPress={() => setIsModalVisible(true)}
        accessibilityLabel="View error details"
        accessibilityRole="button"
        style={({ pressed }) => [styles.round, { backgroundColor: onInk ? brand.inkLine : brand.soft }, pressed && styles.pressed]}
      >
        <AlertCircle size={21} color={onInk ? brand.paper : brand.ink} strokeWidth={2.3} />
      </Pressable>
      <Modal visible={isModalVisible} animationType="slide" transparent={true} onRequestClose={() => setIsModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContainer}>
            <View style={styles.modalHeader}>
              <Text accessibilityRole="header" style={styles.modalTitle}>Error details</Text>
              <Pressable
                onPress={() => setIsModalVisible(false)}
                accessibilityLabel="Close error details"
                accessibilityRole="button"
                style={({ pressed }) => [styles.round, { backgroundColor: brand.soft }, pressed && styles.pressed]}
              >
                <X size={21} color={brand.ink} strokeWidth={2.3} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={[styles.modalContent, { paddingBottom: insets.bottom + 20 }]} showsVerticalScrollIndicator>
              <Text style={[styles.errorText, { fontFamily: monoFont }]} selectable>{formatErrorDetails()}</Text>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  modalOverlay: { flex: 1, backgroundColor: "rgba(20,20,22,0.56)", justifyContent: "flex-end" },
  modalContainer: {
    width: "100%",
    maxWidth: 720,
    height: "90%",
    alignSelf: "center",
    backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card,
    borderTopRightRadius: corner.card,
  },
  modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, padding: 20 },
  modalTitle: { ...voice.section, flex: 1, color: brand.ink },
  modalContent: { paddingHorizontal: 20 },
  errorText: { fontSize: 13, lineHeight: 20, color: brand.ink },
});
