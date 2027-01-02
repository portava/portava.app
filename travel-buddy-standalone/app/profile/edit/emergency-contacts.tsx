/**
 * Settings → Emergency Contacts
 *
 * List, add, edit, and remove profile-level emergency contacts.
 * Saved contact details are separate from Safe Return in-app recipients.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, StyleSheet,
  Alert, ActivityIndicator,
} from 'react-native'; import { Modal } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { Phone, Mail, User, Plus, Trash2, Edit2, ShieldCheck } from 'lucide-react-native';
import {
  FieldLabel, SettingsButton, SettingsHeaderButton, SettingsNote, SettingsScreen, SettingsSheetHeader, SettingsState, TextField,
} from '../../../src/components/settings/SettingsUI.tsx';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { ErrorState } from '../../../src/components/ui/ErrorState';
import { space, avatar } from '../../../src/theme/tokens';
import { brand, corner } from '../../../src/theme/brand.ts';
import {
  listEmergencyContacts,
  addEmergencyContact,
  updateEmergencyContact,
  deleteEmergencyContact,
  type EmergencyContact,
  type EmergencyContactInput,
} from '../../../src/services/emergencyContacts';
import { useSession } from '../../../src/context/SessionContext';
import { useNavBarScrollHandler } from '../../../src/hooks/useNavBarCollapse';

// ── Contact row ───────────────────────────────────────────────────────────────

function ContactRow({
  contact,
  onEdit,
  onDelete,
}: {
  contact: EmergencyContact;
  onEdit: (c: EmergencyContact) => void;
  onDelete: (c: EmergencyContact) => void;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.person}>
        <View style={styles.rowIcon}>
          <User size={20} color={brand.ink} strokeWidth={2.2} />
        </View>
        <View style={styles.rowWords}>
          <Text style={styles.rowName}>{contact.name}</Text>
          {contact.label ? <Text style={styles.rowLabel}>{contact.label}</Text> : null}
          {contact.phone ? (
            <View style={styles.metaItem}>
              <View><Phone size={15} color={brand.secondary} strokeWidth={2.2} /></View>
              <Text style={styles.metaText}>{contact.phone}</Text>
            </View>
          ) : null}
          {contact.email ? (
            <View style={styles.metaItem}>
              <View><Mail size={15} color={brand.secondary} strokeWidth={2.2} /></View>
              <Text style={styles.metaText}>{contact.email}</Text>
            </View>
          ) : null}
        </View>
      </View>
      <View style={styles.rowActions}>
        <SettingsButton small tone="paper" icon={Edit2} label="Edit" onPress={() => onEdit(contact)} accessibilityLabel={`Edit ${contact.name}`} />
        <SettingsButton small tone="danger" icon={Trash2} label="Delete" onPress={() => onDelete(contact)} accessibilityLabel={`Delete ${contact.name}`} />
      </View>
    </View>
  );
}

// ── Add / Edit modal ──────────────────────────────────────────────────────────

interface FormState {
  name: string;
  label: string;
  phone: string;
  email: string;
  notifyMethod: 'in_app' | 'sms' | 'email';
}

const BLANK_FORM: FormState = {
  name: '', label: '', phone: '', email: '', notifyMethod: 'in_app',
};

function fromContact(c: EmergencyContact): FormState {
  return {
    name:          c.name,
    label:         c.label,
    phone:         c.phone ?? '',
    email:         c.email ?? '',
    notifyMethod:  c.notifyMethod,
  };
}

function EditModal({
  visible,
  editing,
  onSave,
  onClose,
  saving,
}: {
  visible: boolean;
  editing: EmergencyContact | null;
  onSave: (form: FormState) => void;
  onClose: () => void;
  saving: boolean;
}) {
  const insets = useSafeAreaInsets();
  const [form, setForm] = useState<FormState>(BLANK_FORM);

  useEffect(() => {
    setForm(editing ? fromContact(editing) : BLANK_FORM);
  }, [editing, visible]);

  function field<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function handleSave() {
    if (!form.name.trim()) {
      Alert.alert('Name required', 'Please enter a name for this contact.');
      return;
    }
    onSave(form);
  }

  return (
    <Modal visible={visible} draftFor={editing?.id ?? ''} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <KeyboardSafeScrollView offset={insets.top} style={{ backgroundColor: brand.paper }}>
        <SettingsSheetHeader title={editing ? 'Edit contact' : 'Add contact'} onClose={onClose} />

        <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
          <View style={styles.field}>
            <FieldLabel>Name *</FieldLabel>
            <TextField
              value={form.name}
              onChangeText={(v) => field('name', v)}
              placeholder="Full name" accessibilityLabel="Name"
              maxLength={200}
              autoCapitalize="words"
            />
          </View>

          <View style={styles.field}>
            <FieldLabel>Label (optional)</FieldLabel>
            <TextField
              value={form.label}
              onChangeText={(v) => field('label', v)}
              placeholder="e.g. Partner, Mum, Best friend" accessibilityLabel="Label (optional)"
              maxLength={100}
            />
          </View>

          <View style={styles.field}>
            <FieldLabel>Phone (optional)</FieldLabel>
            <TextField
              value={form.phone}
              onChangeText={(v) => field('phone', v)}
              placeholder="+1 555 000 0000" accessibilityLabel="Phone (optional)"
              keyboardType="phone-pad"
              maxLength={30}
            />
          </View>

          <View style={styles.field}>
            <FieldLabel>Email (optional)</FieldLabel>
            <TextField
              value={form.email}
              onChangeText={(v) => field('email', v)}
              placeholder="contact@example.com" accessibilityLabel="Email (optional)"
              keyboardType="email-address"
              autoCapitalize="none"
              maxLength={200}
            />
          </View>

          <SettingsNote icon={ShieldCheck}>Saving a number or email does not enable alerts. Choose in-app contacts in Safe Return setup.</SettingsNote>

          <SettingsButton tone="main" label="Save" accessibilityLabel="Save" onPress={handleSave} disabled={saving} busy={Boolean(saving)} />
        </ScrollView>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

/** Contacts, and what is typed about them, belong to one login. */
export default function EmergencyContactsScreen() {
  const { userId, sessionRevision } = useSession();
  return <EmergencyContacts key={JSON.stringify([userId, sessionRevision])} />;
}

function EmergencyContacts() {
  const { isAuthed, configured } = useSession();
  const [contacts, setContacts] = useState<EmergencyContact[]>([]);
  const [loading, setLoading]   = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing]   = useState<EmergencyContact | null>(null);
  const [saving, setSaving]     = useState(false);
  const saveLock = useRef(false);
  const opening = useRef(0); // a save that ends late must not close the form opened after it
  const navBarScrollHandler = useNavBarScrollHandler();

  const load = useCallback(async () => {
    setLoading(true);
    const result = await listEmergencyContacts();
    // A failed read used to say "No emergency contacts yet", as if they were gone.
    if (!result.error) setContacts(result.contacts);
    setLoadFailed(Boolean(result.error));
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!(configured && isAuthed)) { setLoading(false); return; }
    void load();
  }, [configured, isAuthed, load]);

  function openAdd() {
    opening.current += 1;
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(c: EmergencyContact) {
    opening.current += 1;
    setEditing(c);
    setModalOpen(true);
  }

  function handleDelete(c: EmergencyContact) {
    Alert.alert(
      `Remove ${c.name}?`,
      'This removes their saved details. It does not change any Safe Return timer.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove', style: 'destructive',
          onPress: async () => {
            const res = await deleteEmergencyContact(c.id);
            if (res.ok) {
              setContacts((prev) => prev.filter((x) => x.id !== c.id));
            } else {
              Alert.alert('There was a problem', 'Could not remove contact. Try again.');
            }
          },
        },
      ],
    );
  }

  async function handleSave(form: FormState) {
    if (saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    const mine = opening.current;
    const close = () => { if (mine === opening.current) setModalOpen(false); };
    try {
      if (editing) {
        const res = await updateEmergencyContact(editing.id, {
          name:          form.name.trim(),
          label:         form.label.trim(),
          phone:         form.phone.trim() || null,
          email:         form.email.trim() || null,
          notifyMethod:  form.notifyMethod,
        });
        if (res.ok && res.contact) {
          setContacts((prev) => prev.map((c) => c.id === editing.id ? res.contact! : c));
          close();
        } else {
          Alert.alert('There was a problem', 'Could not save contact. Check the details and your connection, then try again.');
        }
      } else {
        const res = await addEmergencyContact({
          name:          form.name.trim(),
          label:         form.label.trim(),
          phone:         form.phone.trim() || null,
          email:         form.email.trim() || null,
          notifyMethod:  form.notifyMethod,
          sortOrder:     contacts.length,
        });
        if (res.ok && res.contact) {
          setContacts((prev) => [...prev, res.contact!]);
          close();
        } else {
          Alert.alert('There was a problem', 'Could not add contact. Check the details and your connection, then try again.');
        }
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  const room = contacts.length < 10;

  return (
    <SettingsScreen
      title="Emergency Contacts"
      onBack={() => returnToPreviousScreen('/settings')}
      backLabel="Back"
      onScroll={navBarScrollHandler}
      right={contacts.length > 0 && room
        ? <SettingsHeaderButton icon={Plus} label="Add emergency contact" onPress={openAdd} />
        : undefined}
    >
      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={brand.ink} size="large" />
        </View>
      ) : loadFailed ? (
        <SettingsState>
          <ErrorState message="Your emergency contacts could not be loaded. Nothing you saved was changed." onRetry={() => { void load(); }} />
        </SettingsState>
      ) : contacts.length === 0 ? (
        <SettingsState>
          <EmptyState
            icon={ShieldCheck}
            title="No emergency contacts yet"
            description="Save contact details for your own reference. Safe Return cannot alert people from this list."
            primaryAction={{ label: 'Add a contact', onPress: openAdd }}
          />
        </SettingsState>
      ) : (
        <>
          <SettingsNote icon={ShieldCheck}>
            Safe Return cannot alert people from this list. Choose in-app contacts when setting up your timer.
          </SettingsNote>

          <View style={styles.list}>
            {contacts.map((c) => (
              <ContactRow key={c.id} contact={c} onEdit={openEdit} onDelete={handleDelete} />
            ))}
          </View>

          {room
            ? <SettingsButton tone="ink" icon={Plus} label="Add another contact" onPress={openAdd} />
            : <Text style={styles.limitNote}>Maximum 10 contacts reached.</Text>}
        </>
      )}

      <EditModal
        visible={modalOpen}
        editing={editing}
        onSave={handleSave}
        onClose={() => setModalOpen(false)}
        saving={saving}
      />
    </SettingsScreen>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  loading: { paddingVertical: 80, alignItems: 'center' },
  list: { gap: space.md },

  card: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: space.lg, gap: space.lg },
  person: { flexDirection: 'row', gap: space.md },
  rowIcon: {
    width: avatar.s40, height: avatar.s40, borderRadius: 13, backgroundColor: brand.paper,
    alignItems: 'center', justifyContent: 'center',
  },
  rowWords: { flex: 1, gap: 2 },
  rowName:  { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  rowLabel: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  /** A long address breaks inside its card. */
  metaText: { flexShrink: 1, minWidth: 0, fontSize: 14, lineHeight: 19, color: brand.secondary },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },

  limitNote: { fontSize: 14, lineHeight: 19, color: brand.secondary },

  modalBody: { padding: space.xl, paddingTop: space.sm, gap: space.xl, paddingBottom: 60, width: '100%', maxWidth: 720, alignSelf: 'center' },
  field: { gap: space.sm },
});
