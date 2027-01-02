import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ChevronDown, ChevronUp, PenLine } from 'lucide-react-native';
import { brand, voice } from '../../theme/brand.ts';
import { avatar } from '../../theme/tokens.ts';

export function PassportEditButton({ onPress, paired = false }: { onPress: () => void; paired?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Edit Profile"
      onPress={onPress}
      style={({ pressed }) => [styles.action, styles.main, paired && styles.paired, pressed && styles.pressed]}
    >
      <PenLine size={18} color={brand.paper} strokeWidth={2.2} />
      <Text style={[styles.actionLabel, styles.mainLabel]}>Edit Profile</Text>
    </Pressable>
  );
}

/** On the owner's profile the tools toggle sits beside Edit Profile.
 * The content panel still opens below the full width of the row.
 * Elsewhere it is a section of the page: large type and a round toggle. `open` is how it starts. */
export function PassportDisclosure({ title, summary, children, testID, onEditProfile, open = false }: {
  title: string; summary?: string; children: React.ReactNode; testID: string;
  onEditProfile?: () => void; open?: boolean;
}) {
  const [expanded, setExpanded] = useState(open);
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <View style={onEditProfile ? styles.tools : styles.section} testID={testID}>
      <View style={onEditProfile ? styles.actions : undefined}>
        {onEditProfile ? <PassportEditButton paired onPress={onEditProfile} /> : null}
        <Pressable
          testID={`${testID}-toggle`}
          onPress={() => setExpanded((was) => !was)}
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityHint={summary}
          accessibilityState={{ expanded }} aria-expanded={expanded}
          style={({ pressed }) => [onEditProfile ? [styles.action, styles.paired] : styles.heading, pressed && styles.pressed]}
        >
          {onEditProfile ? <Text style={styles.actionLabel}>{title}</Text> : (
            <View style={styles.labels}>
              <Text style={styles.title}>{title}</Text>
              {summary ? <Text style={styles.summary}>{summary}</Text> : null}
            </View>
          )}
          {onEditProfile ? <Chevron size={18} color={brand.ink} strokeWidth={2.4} />
            : <View style={styles.toggle}><Chevron size={20} color={brand.paper} strokeWidth={2.4} /></View>}
        </Pressable>
      </View>
      {expanded ? <View testID={`${testID}-content`} style={onEditProfile ? styles.toolsContent : styles.content}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tools: { marginTop: 18 },
  section: { marginTop: 36 },
  actions: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', marginHorizontal: 16 },
  paired: { flexGrow: 1, flexBasis: 140 },
  action: {
    flexDirection: 'row', gap: 9, minHeight: 52,
    alignItems: 'center', justifyContent: 'center', paddingVertical: 12, paddingHorizontal: 16,
    borderRadius: 26, borderWidth: 2, borderColor: brand.ink,
  },
  main: { backgroundColor: brand.ink },
  actionLabel: { ...voice.button, color: brand.ink, flexShrink: 1 },
  mainLabel: { color: brand.paper },
  heading: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 16, marginHorizontal: 20 },
  labels: { flex: 1, gap: 4 },
  title: { ...voice.section, color: brand.ink },
  summary: { color: brand.secondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.2 },
  toggle: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.ink, alignItems: 'center', justifyContent: 'center' },
  // What is inside has the margins of the page itself.
  toolsContent: { paddingTop: 8 },
  content: { paddingTop: 16 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
});
