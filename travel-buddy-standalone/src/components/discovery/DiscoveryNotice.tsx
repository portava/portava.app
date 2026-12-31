import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { TicketShape } from '../ui/Ticket.tsx';

interface DiscoveryNoticeProps {
  Icon: LucideIcon;
  title: string;
  /** Plain sentences. */
  body?: string;
  action?: { label: string; onPress: () => void };
  testID?: string;
}

/** Nothing here, or nothing could be read: said on ink, at the size of the content it stands for, with the way on. */
export function DiscoveryNotice({ Icon, title, body, action, testID }: DiscoveryNoticeProps) {
  return (
    <View style={s.panel} testID={testID}>
      <View style={s.mark}>
        <TicketShape width={62} height={44} tilted />
        <View style={s.icon}><Icon size={22} strokeWidth={2.2} color={brand.ink} /></View>
      </View>
      <Text style={s.title}>{title}</Text>
      {body ? <Text style={s.body}>{body}</Text> : null}
      {action && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [s.button, pressed && s.pressed]} onPress={action.onPress}>
          <Text style={s.buttonText}>{action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  panel: { alignSelf: 'stretch', alignItems: 'flex-start', marginHorizontal: 16, padding: 24, paddingTop: 28, borderRadius: corner.card, backgroundColor: brand.ink },
  mark: { width: 62, height: 44, marginBottom: 22 },
  icon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  title: { ...voice.section, color: brand.paper },
  body: { marginTop: 8, fontSize: 16, lineHeight: 23, letterSpacing: -0.25, color: brand.onInk },
  button: { marginTop: 20, minHeight: 50, borderRadius: 25, paddingHorizontal: 24, paddingVertical: 13, justifyContent: 'center', backgroundColor: brand.orange },
  buttonText: { ...voice.button, color: brand.ink },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
