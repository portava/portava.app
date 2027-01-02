/**
 * Telegraph §6.1 — the composer's `+` menu.
 *
 * "The composer remains visually calm; rich actions live behind the + menu."
 *
 * The menu renders §6.1's EIGHT entries from `composerMenu.ts`. An entry that
 * cannot complete in this tree is rendered DISABLED with its reason, not
 * hidden: hiding it would make the menu look finished, and a traveler who taps
 * Voice deserves to be told why it is greyed out rather than to discover it
 * after recording.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'; import { Modal } from '../../../components/ui/Modal.tsx';
import { Camera, Clapperboard, Images, MapPin, Mic, NotebookPen, Smile, Ticket, type LucideIcon } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import { makeSheetLook, pressedLook, say } from '../ui/look.ts';
import { composerEntriesFor, type ComposerEntry, type ComposerEntryId } from './composerMenu.ts';

/** One mark per entry; its name stands under it. */
const ENTRY_ICON: Readonly<Record<ComposerEntryId, LucideIcon>> = {
  CAMERA: Camera, PHOTOS: Images, VIDEO: Clapperboard, GIF: Smile, VOICE: Mic, MEMORY_NOTE: NotebookPen, LOCATION: MapPin, PORTAVA: Ticket,
};

export interface ComposerPlusMenuProps {
  visible: boolean;
  onClose: () => void;
  onSelect: (id: ComposerEntryId) => void;
  /** Shown when a disabled entry is tapped; defaults to the entry's reason. */
  onUnavailable?: (entry: ComposerEntry) => void;
  /** §15.2: the conversation's safety mode is raised — entertainment entries are put away (composerEntriesFor). */
  deprioritizeEntertainment?: boolean;
  gifsAvailable?: boolean; /** The chat is known to be encrypted: nothing here can be sent there. */ encrypted?: boolean;
  portavaTrips?: { available: boolean; onSelect: () => void };
}

export function ComposerPlusMenu({ visible, onClose, onSelect, onUnavailable, deprioritizeEntertainment = false, portavaTrips, gifsAvailable=false, encrypted=false }: ComposerPlusMenuProps) {
  const { palette, styles } = useTelegraphTheme(makeStyles), insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={styles.overlay} accessibilityRole="button" accessibilityLabel="Close menu" onPress={onClose} onAccessibilityTap={onClose} />
        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 10 }]} testID="telegraph-composer-plus-menu">
          <View style={styles.handle} />
          <Text style={styles.heading} accessibilityRole="header">Add to this message</Text>
          {/* Scrolls, so that on a short screen or with large type every entry can be reached. */}
          <ScrollView showsVerticalScrollIndicator={false} style={styles.scroll}><View style={styles.grid}>
            {composerEntriesFor({ deprioritizeEntertainment, gifsAvailable, encrypted, portavaTripsAvailable: portavaTrips?.available === true && typeof portavaTrips.onSelect === 'function' }).map((entry) => {
              const Icon = ENTRY_ICON[entry.id];
              return (
              <Pressable
                key={entry.id}
                testID={`telegraph-composer-entry-${entry.id}`}
                accessibilityRole="button"
                accessibilityLabel={entry.label}
                // NOT accessibilityState.disabled: the entry is deliberately
                // still pressable, because pressing it is how the traveler
                // learns WHY it cannot complete. The hint carries the reason.
                accessibilityHint={entry.unavailableReason ?? undefined}
                style={({ pressed }) => [styles.cell, entry.available ? null : styles.cellDisabled, pressed && pressedLook]}
                onPress={() => {
                  if (!entry.available) {
                    onUnavailable?.(entry);
                    return;
                  }
                  if (entry.id === 'PORTAVA') portavaTrips?.onSelect();
                  else onSelect(entry.id);
                }}
              >
                <Icon size={24} strokeWidth={2} color={entry.available ? palette.recvText : palette.mute} />
                <Text style={[styles.cellText, entry.available ? null : styles.cellTextDisabled]}>
                  {entry.label}
                </Text>
                {/* The reason is rendered INLINE, not behind a tap. An entry a
                    traveler cannot use should say why before they try it. */}
                {entry.unavailableReason ? (
                  <Text
                    style={styles.notice}
                    testID={`telegraph-composer-reason-${entry.id}`}
                  >
                    {entry.unavailableReason}
                  </Text>
                ) : null}
              </Pressable>
              );
            })}
          </View></ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (p: TelegraphPalette) => {
  const look = makeSheetLook(p);
  return StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end' },
    overlay: look.overlay, sheet: look.sheet, handle: look.handle,
    heading: { ...say.sheet, color: p.recvText, marginBottom: 14 },
    scroll: { flexGrow: 0 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    cell: { minWidth: '46%', flexGrow: 1, flexBasis: '46%', minHeight: 92, borderRadius: 22, backgroundColor: p.soft, padding: 16, gap: 10, justifyContent: 'space-between' },
    // The word stays at its picture and the reason at the word, also beside a neighbour with a longer reason.
    cellDisabled: { justifyContent: 'flex-start', backgroundColor: 'transparent', borderWidth: 1.5, borderStyle: 'dashed', borderColor: p.hairline },
    cellText: { ...say.label, color: p.recvText, fontWeight: '700' },
    cellTextDisabled: { color: p.mute },
    notice: { ...say.small, color: p.mute },
  });
};

export default ComposerPlusMenu;
