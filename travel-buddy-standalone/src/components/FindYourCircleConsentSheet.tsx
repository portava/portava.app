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
  View, Text, Pressable, Modal, ScrollView, StyleSheet,
} from 'react-native'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Users, Eye, EyeOff } from 'lucide-react-native'; import { ToggleLeft } from './icons/directional.tsx';
import { color, space, radius, type as t } from '../theme/tokens.ts'; import { tr } from '../i18n/index.ts';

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
          <View style={s.icon}>
            <Users size={36} color={color.deep} />
          </View>

          <Text style={s.title}>{tr('circle.findYourCircle')}</Text>
          <Text style={s.subtitle}>
            {tr('circle.coordinatePeopleYoureAlreadyTraveling')}
          </Text>

          <View style={s.bullets}>
            <Bullet
              icon={<Users size={20} color={color.deep} />}
              title={tr('circle.coTravelersOnly')}
              body={tr('circle.onlyPeopleSameTripEventCanEver')}
            />
            <Bullet
              icon={<Eye size={20} color={color.deep} />}
              title={tr('circle.youChooseWhatsShared')}
              body={tr('circle.statusOnlyEGActiveApproximateArea')}
            />
            <Bullet
              icon={<EyeOff size={20} color={color.deep} />}
              title={tr('circle.youCanStopAnytime')}
              body={tr('circle.pauseSharingInstantlyTurnOffSpecific')}
            />
            <Bullet
              icon={<ToggleLeft size={20} color={color.deep} />}
              title={tr('circle.offDefaultPerTrip')}
              body={tr('circle.sharingOffUntilActivelyPublishStatus')}
            />
          </View>

          <View style={s.privacyNote}>
            <Text style={s.privacyText}>
              {tr('circle.yourExactGpsCoordinatesNeverSharedAll')}
            </Text>
          </View>
        </ScrollView>

        <View style={s.actions}>
          <Pressable
            style={({ pressed }) => [s.btnPrimary, pressed && { opacity: 0.85 }]}
            onPress={() => onAccept(consentVersion)}
          >
            <Text style={s.btnPrimaryText}>{tr('circle.enableFindYourCircle')}</Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [s.btnSecondary, pressed && { opacity: 0.7 }]}
            onPress={onDismiss}
          >
            <Text style={s.btnSecondaryText}>{tr('common.notNow')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.paper,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: color.haze,
    marginTop: space.md,
    marginBottom: space.lg,
  },
  scroll: {
    paddingHorizontal: space.xl,
    paddingBottom: space.lg,
  },
  icon: {
    width: 64,
    height: 64,
    borderRadius: radius.lg,
    backgroundColor: '#EAF2F4',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.lg,
  },
  title: {
    ...t.title,
    color: color.ink,
    marginBottom: space.sm,
  },
  subtitle: {
    ...t.body,
    color: color.mute,
    marginBottom: space.xl,
    lineHeight: 22,
  },
  bullets: {
    gap: space.lg,
    marginBottom: space.xl,
  },
  bullet: {
    flexDirection: 'row',
    gap: space.md,
  },
  bulletIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: '#EAF2F4',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  bulletTitle: {
    ...t.bodyStrong,
    color: color.ink,
    marginBottom: 2,
  },
  bulletBody: {
    ...t.small,
    color: color.mute,
    lineHeight: 18,
  },
  privacyNote: {
    backgroundColor: color.paperRaised,
    borderRadius: radius.md,
    padding: space.md,
    borderWidth: 1,
    borderColor: color.haze,
  },
  privacyText: {
    ...t.small,
    color: color.faint,
    textAlign: 'center',
    lineHeight: 17,
  },
  actions: {
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    gap: space.sm,
  },
  btnPrimary: {
    backgroundColor: color.deep,
    borderRadius: radius.md,
    paddingVertical: space.md + 2,
    alignItems: 'center',
  },
  btnPrimaryText: {
    ...t.bodyStrong,
    color: color.onInk,
    fontSize: 16,
  },
  btnSecondary: {
    paddingVertical: space.md,
    alignItems: 'center',
  },
  btnSecondaryText: {
    ...t.body,
    color: color.mute,
  },
});
