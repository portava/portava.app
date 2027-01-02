/**
 * PassportEmpty: a page of the passport with nothing on it to read, and why. A photograph where it is an invitation;
 * ink, with the pattern of the passport, where something is closed or did not load.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { useWordGrowth } from '../../theme/textRoom.ts';
import type { SceneName } from '../../lib/visuals/cityPhotos.ts';
import { spokenValue } from '../../lib/spokenValue.ts';
import { CityPhoto } from '../ui/CityPhoto.tsx';
import { TicketShape } from '../ui/Ticket.tsx';
import { PassportSecurityPattern } from './PassportSecurityPattern.tsx';

interface Props {
  icon: LucideIcon;
  title: string;
  body?: string | null;
  scene?: SceneName;
  action?: { label: string; onPress: () => void; icon?: LucideIcon; testID?: string; accessibilityLabel?: string };
  testID?: string;
  /** For a page that a screen reader hears as one thing. */
  accessibilityRole?: 'text';
  accessibilityLabel?: string;
}

export function PassportEmpty({ icon: Icon, title, body, scene, action, testID, accessibilityRole, accessibilityLabel }: Props) {
  const ActionIcon = action?.icon, growth = useWordGrowth();
  // Heard as one thing only where nothing in it can be pressed.
  const whole = !!accessibilityLabel && !action;
  const inside = (
    <>
      <View style={s.mark}>
        <View style={StyleSheet.absoluteFill}><TicketShape width={78} height={56} tilted /></View>
        {/* On the web a drawing without a place in the order lies under the ticket. */}
        <View style={s.over}><Icon size={30} strokeWidth={2.1} color={brand.ink} /></View>
      </View>
      <Text style={s.title} maxFontSizeMultiplier={growth(title, 32, 76)}>{title}</Text>
      {body ? <Text style={s.body}>{body}</Text> : null}
      {action ? (
        <Pressable accessibilityRole="button" accessibilityLabel={action.accessibilityLabel ?? action.label} testID={action.testID} onPress={action.onPress} style={({ pressed }) => [s.action, pressed && s.pressed]}>
          {ActionIcon ? <ActionIcon size={20} strokeWidth={2.5} color={brand.ink} /> : null}
          <Text style={s.actionText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </>
  );
  return scene ? (
    <CityPhoto scene={scene} width={1000} height={1100} style={[s.page, s.photo]}>
      <View testID={testID} accessible={whole} accessibilityValue={spokenValue(whole && body)} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel}>{inside}</View>
    </CityPhoto>
  ) : (
    <View style={[s.page, s.ink]} testID={testID} accessible={whole} accessibilityValue={spokenValue(whole && body)} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel}>
      <PassportSecurityPattern color="#3C3C43" size={360} />
      {inside}
    </View>
  );
}

const s = StyleSheet.create({
  page: { marginHorizontal: 16, borderRadius: corner.card, overflow: 'hidden', padding: 22 },
  photo: { minHeight: 440, justifyContent: 'flex-end' },
  ink: { backgroundColor: brand.ink, paddingTop: 32, paddingBottom: 26 },
  mark: { width: 78, height: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 22 },
  over: { zIndex: 1 },
  title: { ...voice.section, fontSize: 32, lineHeight: 35, letterSpacing: -1.2, fontWeight: '900', color: brand.paper },
  body: { fontSize: 17, lineHeight: 24, fontWeight: '500', letterSpacing: -0.3, color: '#E4E4E8', marginTop: 8, maxWidth: 420 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, minHeight: 54, marginTop: 20, paddingHorizontal: 24, paddingVertical: 14, borderRadius: 27, backgroundColor: brand.orange, maxWidth: 420 },
  actionText: { ...voice.button, fontSize: 17, lineHeight: 21, color: brand.ink, flexShrink: 1 },
  pressed: { opacity: 0.92, transform: [{ scale: 0.975 }] },
});
