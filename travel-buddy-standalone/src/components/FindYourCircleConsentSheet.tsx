/**
 * FindYourCircleConsentSheet
 *
 * Modal bottom sheet shown the first time a user tries to enable
 * Find Your Circle (no prior consentedAt).
 *
 * Props:
 *   visible       — controls visibility
 *   consentVersion — current consent version string from the backend
 *   onAccept(consentVersion) — user accepted; caller should PATCH settings
 *   onDismiss     — user tapped "Not now"; caller should revert toggle
 */
import React from 'react';
import {
  View, Text, Pressable, ScrollView, StyleSheet,
} from 'react-native'; import { Modal } from './ui/Modal.tsx'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Users, Eye, EyeOff, ToggleLeft } from 'lucide-react-native';
import { icon as iconSize, space } from '../theme/tokens.ts';
import { brand, corner, displayText } from '../theme/brand.ts';

interface Props {
  visible: boolean;
  consentVersion: string;
  onAccept: (consentVersion: string) => void;
  onDismiss: () => void;
}

interface BulletProps {
  icon: React.ReactNode;
  title: string;
  body: string;
}

function Bullet({ icon, title, body }: BulletProps) {
  return (
    <View style={s.bullet}>
      <View style={s.bulletIcon}>{icon}</View>
      <View style={{ flex: 1 }}>
        <Text style={s.bulletTitle}>{title}</Text>
        <Text style={s.bulletBody}>{body}</Text>
      </View>
    </View>
  );
}

export function FindYourCircleConsentSheet({ visible, consentVersion, onAccept, onDismiss }: Props) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onDismiss}
    ><ClockRoom sheet />
      <View style={[s.root, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={s.handle} />

        <ScrollView
          contentContainerStyle={s.scroll}
          showsVerticalScrollIndicator={false}
        >
          <Text style={s.title} accessibilityRole="header">Find Your Circle</Text>
          <Text style={s.subtitle}>
            Coordinate with the people you're already traveling with: no strangers, no public tracking.
          </Text>

          <View style={s.bullets}>
            <Bullet
              icon={<Users size={iconSize.s26} strokeWidth={2} color={brand.ink} />}
              title="Co-travelers only"
              body="Only people in the same trip or event as you can ever see your status. Followers and strangers cannot."
            />
            <Bullet
              icon={<Eye size={iconSize.s26} strokeWidth={2} color={brand.ink} />}
              title="You choose what's shared"
              body="Status only (e.g. Active), approximate area (e.g. Makati CBD), or venue check-in, never live GPS by default."
            />
            <Bullet
              icon={<EyeOff size={iconSize.s26} strokeWidth={2} color={brand.ink} />}
              title="You can stop anytime"
              body="Pause sharing instantly, turn off for a specific trip or event, or disable Find Your Circle entirely from Settings."
            />
            <Bullet
              icon={<ToggleLeft size={iconSize.s26} strokeWidth={2} color={brand.ink} />}
              title="Off by default per trip"
              body="Sharing is off until you actively publish your status for a trip or event. Opening settings does not start sharing."
            />
          </View>

          <View style={s.privacyNote}>
            <Text style={s.privacyText}>
              Your exact GPS coordinates are never shared. All location labels are set by you.
            </Text>
          </View>
        </ScrollView>

        <View style={s.actions}>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [s.btnPrimary, pressed && s.pressed]}
            onPress={() => onAccept(consentVersion)}
          >
            <Text style={s.btnPrimaryText}>Enable Find Your Circle</Text>
          </Pressable>

          <Pressable accessibilityRole="button"
            style={({ pressed }) => [s.btnSecondary, pressed && s.pressed]}
            onPress={onDismiss}
          >
            <Text style={s.btnSecondaryText}>Not now</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: brand.line, marginTop: space.md, marginBottom: space.lg },
  scroll: { width: '100%', maxWidth: 600, alignSelf: 'center', paddingHorizontal: 24, paddingBottom: space.lg },
  title: { ...displayText(40), color: brand.ink, marginBottom: 12 },
  subtitle: { fontSize: 17, lineHeight: 24, letterSpacing: -0.2, color: brand.secondary, marginBottom: 30 },
  bullets: { gap: 24, marginBottom: 28 },
  bullet: { flexDirection: 'row', gap: 16 },
  bulletIcon: { width: iconSize.s26, paddingTop: 1, flexShrink: 0 },
  bulletTitle: { fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink, marginBottom: 3 },
  bulletBody: { fontSize: 15, lineHeight: 21, letterSpacing: -0.1, color: brand.secondary },
  privacyNote: { backgroundColor: brand.soft, borderRadius: corner.ticket, padding: 18 },
  privacyText: { fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: -0.1, color: brand.ink },
  actions: { width: '100%', maxWidth: 600, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 12, gap: 6 },
  btnPrimary: { minHeight: 56, borderRadius: 28, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  btnPrimaryText: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.paper, textAlign: 'center' },
  btnSecondary: { minHeight: 50, alignItems: 'center', justifyContent: 'center' },
  btnSecondaryText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  pressed: { opacity: 0.82, transform: [{ scale: 0.975 }] },
});
