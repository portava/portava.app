/**
 * PeopleSheet: a list of people who did one thing (saw a highlight, saved a post, opened a profile), to read and not to
 * press. Large faces, the name in bold, when it was at the end of the line. What it reads and when stays with the sheet
 * that uses it.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { WifiOff, type LucideIcon } from 'lucide-react-native';
import { avatar } from '../../theme/tokens.ts';
import { Avatar } from './Avatar.tsx';
import { Modal } from './Modal.tsx';
import { SheetEnd, SheetHandle, SheetHeader, SheetMessage, SheetRow, SheetSkeleton, sheetLook } from './SheetParts.tsx';
import { useSheetMotion } from './useSheetMotion.ts';

export interface PersonLine {
  id: string;
  name: string;
  handle?: string | null;
  avatarUrl: string | null | undefined;
  /** When it was. */
  time: string;
  mark?: React.ReactNode;
}

export function PeopleSheet({ visible, onClose, title, subtitle, closeLabel, loading, people, empty, failure }: {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  closeLabel: string;
  loading: boolean;
  people: PersonLine[];
  empty: { icon: LucideIcon; title: string };
  /** Set while the list could not be read. */
  failure?: { title: string; onRetry: () => void; testID?: string; retryTestID?: string } | null;
}) {
  const motion = useSheetMotion();
  return (
    <Modal visible={visible} transparent animationType={motion} onRequestClose={onClose}>
      <Pressable accessible={false} importantForAccessibility="no" tabIndex={-1} style={sheetLook.scrim} onPress={onClose} />
      <View style={[sheetLook.page, sheetLook.pageAtFoot, s.sheet]}>
        <SheetHandle />
        <SheetHeader title={title} subtitle={subtitle} onClose={onClose} closeLabel={closeLabel} />
        {loading ? <SheetSkeleton rows={4} face={avatar.s56} /> : failure ? (
          <SheetMessage icon={WifiOff} failed title={failure.title} testID={failure.testID} action={{ label: 'Try again', onPress: failure.onRetry, testID: failure.retryTestID }} />
        ) : people.length === 0 ? <SheetMessage icon={empty.icon} title={empty.title} /> : (
          <ScrollView style={s.list} showsVerticalScrollIndicator={false}>
            {people.map(person => (
              <SheetRow
                key={person.id}
                mark={<Avatar uri={person.avatarUrl} name={person.name} size={avatar.s56} />}
                label={person.name} sub={person.handle} value={person.time} trailing={person.mark}
              />
            ))}
          </ScrollView>
        )}
        <SheetEnd />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  sheet: { maxHeight: '80%' },
  list: { flexGrow: 0, flexShrink: 1 },
});
