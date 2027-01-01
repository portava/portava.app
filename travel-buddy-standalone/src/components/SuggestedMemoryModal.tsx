/**
 * SuggestedMemoryModal
 *
 * Surfaces a pending passport memory suggestion to the user.
 * Shows: proposed title, city/country, why it was suggested, verification badge,
 * a visibility selector, and Save / Edit / Skip actions.
 * Nothing goes public until the user explicitly saves it.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { Modal, DraftChoices } from './ui/Modal.tsx'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { CalendarCheck, Eye, Globe, Lock, MapPin, Pencil, ShieldCheck, Star, Users, type LucideIcon } from 'lucide-react-native';
import type { PassportMemory, MemoryVisibility } from '../services/passportStamps.ts';
import { acceptPassportSuggestion, dismissPassportSuggestion } from '../services/passportStamps.ts';
import { brand, displayText } from '../theme/brand.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts';
import { AudienceTiles, FormPart, type Audience } from '../features/memories/albumForm.tsx';
import { album } from '../features/memories/albumLook.ts';
import { field, FieldInput } from './ui/formKit.tsx';
import { SHEET_PAD, SHEET_WIDTH, SheetButton, SheetEnd, SheetHeader, sizeThatFits } from './ui/SheetParts.tsx';

/** What the suggestion rests on, as a word with its own sign. A level without one has nothing to say. */
const VERIFIED: Record<string, { label: string; Icon: LucideIcon }> = {
  gps: { label: 'GPS verified', Icon: MapPin },
  checkin: { label: 'Check-in verified', Icon: CalendarCheck },
  safe_return: { label: 'Safe Return verified', Icon: ShieldCheck },
  crew: { label: 'Trip Crew verified', Icon: Users },
  admin: { label: 'Admin verified', Icon: Star },
};

const VISIBILITY_OPTIONS: readonly Audience<MemoryVisibility>[] = [
  { value: 'private', label: 'Private', icon: Lock, desc: 'Only you' },
  { value: 'trip_crew', label: 'Crew only', icon: Eye, desc: 'Trip members' },
  { value: 'circle_only', label: 'Circle', icon: Users, desc: 'Trusted circle' },
  { value: 'public', label: 'Public', icon: Globe, desc: 'Everyone' },
];

interface Props {
  suggestion: PassportMemory | null;
  visible: boolean;
  onClose: () => void;
  onAccepted: (id: string) => void;
  onDismissed: (id: string) => void;
}

export function SuggestedMemoryModal({ suggestion, visible, onClose, onAccepted, onDismissed }: Props) {
  const insets = useSafeAreaInsets(); const { width, fontScale } = useWindowDimensions(); const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<MemoryVisibility>('private');
  const [saving, setSaving] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [error, setError] = useState('');

  React.useEffect(() => {
    if (suggestion) {
      setTitle(suggestion.title ?? '');
      setVisibility('private');
      setEditing(false);
      setError('');
    }
  }, [suggestion]);

  if (!suggestion) return null;

  const verified = Object.hasOwn(VERIFIED, suggestion.verificationLevel) ? VERIFIED[suggestion.verificationLevel] : null;
  const name = title || suggestion.title || 'Untitled memory';
  const place = [suggestion.city, suggestion.country].filter(Boolean).join(', ');

  const handleSave = async () => {
    if (!suggestion) return;
    setSaving(true);
    setError('');
    const res = await acceptPassportSuggestion(suggestion.id, {
      title: title.trim() || undefined,
      visibility,
    });
    setSaving(false);
    if (!res.ok) { setError(errorCopy(res.message, 'The memory was not saved. Please try again.', UNCONFIRMED_CHANGE)); return; }
    onAccepted(suggestion.id);
    onClose();
  };

  const handleDismiss = async () => {
    if (!suggestion) return;
    setDismissing(true);
    setError('');
    const res = await dismissPassportSuggestion(suggestion.id);
    setDismissing(false);
    if (!res.ok) { setError(errorCopy(res.message, 'The suggestion was not dismissed. Please try again.', UNCONFIRMED_CHANGE)); return; }
    onDismissed(suggestion.id);
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet /><DraftChoices now={[visibility]} saved={['private']} />
      <KeyboardSafeView offset={insets.top}>
        <View style={s.page}>
          <SheetHeader title="Memory suggestion" onClose={onClose} closeLabel="Close suggested memory" style={s.header} />

          <View style={s.body}>
            {/* Title and location: what the page of the album will say */}
            <View style={s.memory}>
              {editing ? (
                <FormPart label="Memory title">
                  <FieldInput
                    draft
                    value={title}
                    onChangeText={setTitle}
                    placeholder="What would you call this moment?" accessibilityLabel="Memory title"
                    maxLength={200}
                    autoFocus
                  />
                </FormPart>
              ) : (
                <Pressable accessibilityRole="button" accessibilityLabel={`Memory title, ${name}`} accessibilityHint="Tap to edit" style={({ pressed }) => pressed && album.pressed} onPress={() => setEditing(true)}>
                  <Text style={[displayText(sizeThatFits(name, Math.min(width, SHEET_WIDTH) - SHEET_PAD * 2, fontScale, 44, 26)), s.name]}>{name}</Text>
                  <View style={s.edit}><Pencil size={17} color={brand.ink} strokeWidth={2.4} /><Text style={album.buttonText}>Tap to edit</Text></View>
                </Pressable>
              )}
              {place ? (
                <View style={s.line}>
                  <MapPin size={19} color={brand.strong} strokeWidth={2.4} />
                  <Text style={[album.text, s.words]}>{place}</Text>
                </View>
              ) : null}
            </View>

            {/* Why suggested */}
            {suggestion.suggestionReason ? (
              <View style={album.ask}>
                <Text style={album.strong}>Why we're suggesting this</Text>
                <Text style={album.text}>{suggestion.suggestionReason}</Text>
                {verified ? (
                  <View style={s.line}>
                    <verified.Icon size={19} color={brand.ink} strokeWidth={2.4} />
                    <Text style={[album.text, s.words, s.verified]}>{verified.label}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Visibility picker */}
            <FormPart label="Who can see this?">
              <Text style={album.quiet}>Nothing goes public until you choose and save.</Text>
              <AudienceTiles options={VISIBILITY_OPTIONS} value={visibility} onChange={setVisibility} role="button" />
            </FormPart>

            {error ? <Text style={field.error} accessibilityLiveRegion="polite">{error}</Text> : null}

            {/* Actions */}
            <View style={s.actions}>
              <SheetButton label="Save memory" accessibilityLabel="Save memory" onPress={handleSave} busy={saving} disabled={saving || dismissing} accessibilityState={{ busy: saving }} />
              <SheetButton tone="quiet" label="Skip this one" accessibilityLabel="Skip this one" onPress={handleDismiss} busy={dismissing} disabled={saving || dismissing} accessibilityState={{ busy: dismissing }} />
              <Text style={[album.quiet, s.note]}>Saved memories appear in your Passport. Skipped suggestions are discarded.</Text>
            </View>
          </View>
          <SheetEnd min={28} />
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const s = StyleSheet.create({
  page: { width: '100%', maxWidth: SHEET_WIDTH, alignSelf: 'center' },
  header: { paddingTop: 20 },
  body: { paddingHorizontal: SHEET_PAD, paddingTop: 6, gap: 26 },
  memory: { gap: 14 },
  name: { color: brand.ink },
  edit: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 44, marginTop: 12, paddingHorizontal: 17, borderRadius: 22, backgroundColor: brand.soft },
  line: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  words: { flexShrink: 1 },
  verified: { fontWeight: '700' },
  actions: { gap: 10 },
  note: { marginTop: 6 },
});
