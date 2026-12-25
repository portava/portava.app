/**
 * SuggestedMemoryModal
 *
 * Surfaces a pending passport memory suggestion to the user.
 * Shows: proposed title, city/country, why it was suggested, verification badge,
 * a visibility selector, and Save / Edit / Skip actions.
 * Nothing goes public until the user explicitly saves it.
 */
import React, { useState } from 'react';
import {
  View, Text, Modal, Pressable, StyleSheet,
  TextInput, ActivityIndicator,
} from 'react-native'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from './ui/ClockRoom.tsx';
import { KeyboardSafeView } from './ui/KeyboardSafeView.tsx';
import { X, MapPin, Globe, Users, Eye, Lock, Shield } from 'lucide-react-native';
import type { PassportMemory, MemoryVisibility } from '../services/passportStamps.ts';
import { acceptPassportSuggestion, dismissPassportSuggestion } from '../services/passportStamps.ts';
import { color, space, radius, type as t } from '../theme/tokens.ts'; import { errorCopy, UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { placeWithCountry, tr } from '../i18n/index.ts';

function verificationLabel(level: string): string {
  if (level === 'gps') return tr('memories.gpsVerified');
  if (level === 'checkin') return tr('memories.checkInVerified');
  if (level === 'safe_return') return tr('memories.safeReturnVerified');
  if (level === 'crew') return tr('memories.tripCrewVerified');
  if (level === 'admin') return tr('memories.adminVerified');
  return '';
}

function verificationBadgeEmoji(level: string): string {
  if (level === 'gps') return '📍';
  if (level === 'checkin') return '✅';
  if (level === 'safe_return') return '🛡';
  if (level === 'crew') return '👥';
  if (level === 'admin') return '⭐';
  return '';
}

const VISIBILITY_OPTIONS: { value: MemoryVisibility; label: string; icon: React.ReactNode; desc: string }[] = [
  { value: 'private', label: tr('common.private'), icon: <Lock size={14} color={color.mute} />, desc: tr('memories.onlyYou') },
  { value: 'trip_crew', label: tr('memories.crewOnly'), icon: <Eye size={14} color={color.signal} />, desc: tr('memories.tripMembers') },
  { value: 'circle_only', label: tr('memories.circle'), icon: <Users size={14} color={color.signal} />, desc: tr('memories.trustedCircle') },
  { value: 'public', label: tr('common.public'), icon: <Globe size={14} color={color.success} />, desc: tr('memories.everyone') },
];

interface Props {
  suggestion: PassportMemory | null;
  visible: boolean;
  onClose: () => void;
  onAccepted: (id: string) => void;
  onDismissed: (id: string) => void;
}

export function SuggestedMemoryModal({ suggestion, visible, onClose, onAccepted, onDismissed }: Props) {
  const insets = useSafeAreaInsets(); const [editing, setEditing] = useState(false);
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

  const badge = verificationBadgeEmoji(suggestion.verificationLevel);
  const verLabel = verificationLabel(suggestion.verificationLevel);

  const handleSave = async () => {
    if (!suggestion) return;
    setSaving(true);
    setError('');
    const res = await acceptPassportSuggestion(suggestion.id, {
      title: title.trim() || undefined,
      visibility,
    });
    setSaving(false);
    if (!res.ok) { setError(errorCopy(res.message, tr('events.theMemoryNotSavedPleaseTryAgain'), UNCONFIRMED_CHANGE)); return; }
    onAccepted(suggestion.id);
    onClose();
  };

  const handleDismiss = async () => {
    if (!suggestion) return;
    setDismissing(true);
    setError('');
    const res = await dismissPassportSuggestion(suggestion.id);
    setDismissing(false);
    if (!res.ok) { setError(errorCopy(res.message, tr('passport.suggestionNotDismissed'), UNCONFIRMED_CHANGE)); return; }
    onDismissed(suggestion.id);
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <KeyboardSafeView offset={insets.top}>
        <View style={s.header}>
          <View style={s.headerLeft}>
            <Shield size={18} color={color.signal} />
            <Text style={s.headerTitle}>{tr('memories.memorySuggestion')}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('memories.closeSuggestedMemory')} onPress={onClose} hitSlop={8}><X size={22} color={color.ink} /></Pressable>
        </View>

        <View style={s.body}>

          {/* Why suggested */}
          {suggestion.suggestionReason && (
            <View style={s.reasonBox}>
              <Text style={s.reasonLabel}>{tr('memories.whyWereSuggestingThis')}</Text>
              <Text style={s.reasonText}>{suggestion.suggestionReason}</Text>
              {badge && verLabel ? (
                <View style={s.verRow}>
                  <Text style={s.verBadge}>{badge}</Text>
                  <Text style={s.verText}>{verLabel}</Text>
                </View>
              ) : null}
            </View>
          )}

          {/* Location */}
          {(suggestion.city || suggestion.country) && (
            <View style={s.locationRow}>
              <MapPin size={14} color={color.mute} />
              <Text style={s.locationText}>
                {placeWithCountry(suggestion.city, suggestion.country)}
              </Text>
            </View>
          )}

          {/* Title */}
          <Text style={s.fieldLabel}>{tr('memories.memoryTitle')}</Text>
          {editing ? (
            <TextInput
              style={s.input}
              value={title}
              onChangeText={setTitle}
              placeholder={tr('memories.whatWouldCallMoment')}
              placeholderTextColor={color.faint}
              maxLength={200}
              autoFocus
            />
          ) : (
            <Pressable style={s.titleDisplay} onPress={() => setEditing(true)}>
              <Text style={s.titleText}>{title || suggestion.title || tr('memories.untitledMemory')}</Text>
              <Text style={s.editHint}>{tr('memories.tapToEdit')}</Text>
            </Pressable>
          )}

          {/* Visibility picker */}
          <Text style={s.fieldLabel}>{tr('memories.whoCanSeeThis')}</Text>
          <Text style={s.fieldSub}>{tr('memories.nothingGoesPublicUntilChooseSave')}</Text>
          <View style={s.visGrid}>
            {VISIBILITY_OPTIONS.map((opt) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: Boolean(visibility === opt.value) }}
                key={opt.value}
                style={[s.visOption, visibility === opt.value && s.visOptionActive]}
                onPress={() => setVisibility(opt.value)}
              >
                {opt.icon}
                <Text style={[s.visLabel, visibility === opt.value && s.visLabelActive]}>{opt.label}</Text>
                <Text style={s.visDesc}>{opt.desc}</Text>
              </Pressable>
            ))}
          </View>

          {error ? <Text style={s.error}>{error}</Text> : null}

          {/* Actions */}
          <View style={s.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('memories.saveMemory2')}
              accessibilityState={{ busy: Boolean(saving) }}
              style={[s.saveBtn, saving && s.btnDisabled]}
              onPress={handleSave}
              disabled={saving || dismissing}
            >
              {saving
                ? <ActivityIndicator color="#fff" size="small" />
                : <Text style={s.saveBtnText}>{tr('memories.saveMemory2')}</Text>}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tr('memories.skipThisOne')}
              accessibilityState={{ busy: Boolean(dismissing) }}
              style={[s.skipBtn, dismissing && s.btnDisabled]}
              onPress={handleDismiss}
              disabled={saving || dismissing}
            >
              {dismissing
                ? <ActivityIndicator color={color.mute} size="small" />
                : <Text style={s.skipBtnText}>{tr('memories.skipThisOne')}</Text>}
            </Pressable>
          </View>

          <Text style={s.note}>
            {tr('memories.savedMemoriesAppearPassportSkippedSuggestions')}
          </Text>
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    padding: space.lg, borderBottomWidth: 1, borderColor: color.haze,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexShrink: 1 },
  headerTitle: { ...t.bodyStrong, color: color.ink },
  body: { padding: space.lg, paddingBottom: 48 },

  reasonBox: {
    backgroundColor: '#FFF8F0', borderRadius: radius.lg,
    borderWidth: 1, borderColor: '#FCDEA8',
    padding: space.md, marginBottom: space.lg, gap: 6,
  },
  reasonLabel: { fontFamily: 'Courier', fontSize: 9, color: '#B08020', fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase' },
  reasonText: { ...t.body, color: color.ink },
  verRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  verBadge: { fontSize: 12 },
  verText: { ...t.small, color: color.mute },

  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: space.md },
  locationText: { ...t.small, color: color.mute },

  fieldLabel: { ...t.bodyStrong, color: color.ink, marginBottom: 4, marginTop: space.md },
  fieldSub: { ...t.small, color: color.mute, marginBottom: space.sm },
  input: {
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised,
  },
  titleDisplay: {
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, backgroundColor: color.paperRaised, gap: 2,
  },
  titleText: { ...t.bodyStrong, color: color.ink },
  editHint: { ...t.small, color: color.mute },

  visGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  visOption: {
    flexDirection: 'column', alignItems: 'center', gap: 4,
    padding: space.md, borderRadius: radius.lg, borderWidth: 1,
    borderColor: color.haze, backgroundColor: color.paperRaised,
    minWidth: '45%', flex: 1,
  },
  visOptionActive: { borderColor: color.signal, backgroundColor: '#FFF0F3' },
  visLabel: { ...t.small, color: color.ink, fontWeight: '700' },
  visLabelActive: { color: color.signal },
  visDesc: { fontSize: 10, color: color.mute },

  error: { ...t.small, color: color.signal, marginTop: space.sm },

  actions: { gap: space.sm, marginTop: space.xl },
  saveBtn: {
    backgroundColor: color.signal, borderRadius: radius.pill,
    paddingVertical: space.md + 2, alignItems: 'center',
  },
  saveBtnText: { ...t.bodyStrong, color: '#fff' },
  skipBtn: {
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill,
    paddingVertical: space.md, alignItems: 'center',
  },
  skipBtnText: { ...t.body, color: color.mute },
  btnDisabled: { opacity: 0.5 },
  note: { ...t.small, color: color.faint, textAlign: 'center', marginTop: space.md },
});
