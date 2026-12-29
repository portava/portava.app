/**
 * Settings → Emergency Contacts
 *
 * List, add, edit, and remove profile-level emergency contacts.
 * Saved contact details are separate from Safe Return in-app recipients.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, ScrollView, StyleSheet, Pressable,
  Alert, ActivityIndicator,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { Phone, Mail, User, Plus, Trash2, Edit2, ShieldCheck, X } from 'lucide-react-native';
import { AppHeader } from '../../../src/components/ui/AppHeader';
import { ErrorState } from '../../../src/components/ui/ErrorState';
import { color, space, radius, type as t, avatar } from '../../../src/theme/tokens';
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
import { NavBarFiller } from '../../../src/hooks/useNavBarCollapse';

// ── Empty state ───────────────────────────────────────────────────────────────

function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <View style={styles.empty}>
      <ShieldCheck size={36} color={color.mute} />
      <Text style={styles.emptyTitle}>No emergency contacts yet</Text>
      <Text style={styles.emptyBody}>
        Save contact details for your own reference. Safe Return cannot alert people from this list.
      </Text>
      <Pressable accessibilityRole="button" style={styles.emptyBtn} onPress={onAdd}>
        <Plus size={15} color={color.onInk} />
        <Text style={styles.emptyBtnText}>Add a contact</Text>
      </Pressable>
    </View>
  );
}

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
    <View style={styles.row}>
      <View style={styles.rowIcon}>
        <User size={18} color={color.deep} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowName}>{contact.name}</Text>
        {contact.label ? <Text style={styles.rowLabel}>{contact.label}</Text> : null}
        <View style={styles.rowMeta}>
          {contact.phone ? (
            <View style={styles.metaItem}>
              <Phone size={11} color={color.mute} />
              <Text style={styles.metaText}>{contact.phone}</Text>
            </View>
          ) : null}
          {contact.email ? (
            <View style={styles.metaItem}>
              <Mail size={11} color={color.mute} />
              <Text style={styles.metaText}>{contact.email}</Text>
            </View>
          ) : null}
        </View>
      </View>
      <View style={styles.rowActions}>
        <Pressable
          style={styles.actionBtn}
          onPress={() => onEdit(contact)}
          hitSlop={{ top: 17, right: 11, bottom: 4, left: 11 }}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${contact.name}`}
        >
          <Edit2 size={15} color={color.deep} />
        </Pressable>
        <Pressable
          style={styles.actionBtn}
          onPress={() => onDelete(contact)}
          hitSlop={{ top: 4, right: 11, bottom: 17, left: 11 }}
          accessibilityRole="button"
          accessibilityLabel={`Delete ${contact.name}`}
        >
          <Trash2 size={15} color={color.signal} />
        </Pressable>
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
      <KeyboardSafeScrollView offset={insets.top} style={{ backgroundColor: color.paper }}>
        <View style={styles.modalHeader}>
          <DraftDismiss onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
            <X size={20} color={color.ink} />
          </DraftDismiss>
          <Text style={styles.modalTitle}>{editing ? 'Edit contact' : 'Add contact'}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save"
            accessibilityState={{ busy: Boolean(saving) }}
            onPress={handleSave} disabled={saving} hitSlop={8}>
            {saving
              ? <ActivityIndicator size="small" color={color.deep} />
              : <Text style={styles.modalSave}>Save</Text>}
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Name *</Text>
            <DraftInput
              style={styles.input}
              value={form.name}
              onChangeText={(v) => field('name', v)}
              placeholder="Full name" accessibilityLabel="Name"
              placeholderTextColor={color.mute}
              maxLength={200}
              autoCapitalize="words"
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Label (optional)</Text>
            <DraftInput
              style={styles.input}
              value={form.label}
              onChangeText={(v) => field('label', v)}
              placeholder="e.g. Partner, Mum, Best friend" accessibilityLabel="Label (optional)"
              placeholderTextColor={color.mute}
              maxLength={100}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Phone (optional)</Text>
            <DraftInput
              style={styles.input}
              value={form.phone}
              onChangeText={(v) => field('phone', v)}
              placeholder="+1 555 000 0000" accessibilityLabel="Phone (optional)"
              placeholderTextColor={color.mute}
              keyboardType="phone-pad"
              maxLength={30}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Email (optional)</Text>
            <DraftInput
              style={styles.input}
              value={form.email}
              onChangeText={(v) => field('email', v)}
              placeholder="contact@example.com" accessibilityLabel="Email (optional)"
              placeholderTextColor={color.mute}
              keyboardType="email-address"
              autoCapitalize="none"
              maxLength={200}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.methodNote}>Saving a number or email does not enable alerts. Choose in-app contacts in Safe Return setup.</Text>
          </View>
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
              Alert.alert('Error', 'Could not remove contact. Try again.');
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
          Alert.alert('Error', 'Could not save contact. Check the details and your connection, then try again.');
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
          Alert.alert('Error', 'Could not add contact. Check the details and your connection, then try again.');
        }
      }
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  return (
    <View style={styles.root}>
      <AppHeader
        variant="detail"
        title="Emergency Contacts"
        onBack={() => returnToPreviousScreen('/settings')}
        rightActions={contacts.length > 0 && contacts.length < 10 ? [
          { icon: <Plus size={18} color={color.deep} />, onPress: openAdd, accessibilityLabel: 'Add emergency contact' },
        ] : []}
      />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={color.deep} />
        </View>
      ) : loadFailed ? (
        <View style={styles.center}>
          <ErrorState message="Your emergency contacts could not be loaded. Nothing you saved was changed." onRetry={() => { void load(); }} />
        </View>
      ) : contacts.length === 0 ? (
        <EmptyState onAdd={openAdd} />
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          onScroll={navBarScrollHandler}
          scrollEventThrottle={16}
        >
          <Text style={styles.hint}>
            Safe Return cannot alert people from this list. Choose in-app contacts when setting up your timer.
          </Text>

          {contacts.map((c) => (
            <ContactRow key={c.id} contact={c} onEdit={openEdit} onDelete={handleDelete} />
          ))}

          {contacts.length < 10 && (
            <Pressable accessibilityRole="button" style={styles.addRowBtn} onPress={openAdd}>
              <Plus size={15} color={color.deep} />
              <Text style={styles.addRowText}>Add another contact</Text>
            </Pressable>
          )}

          {contacts.length >= 10 && (
            <Text style={styles.limitNote}>Maximum 10 contacts reached.</Text>
          )}

          <NavBarFiller />
        </ScrollView>
      )}

      <EditModal
        visible={modalOpen}
        editing={editing}
        onSave={handleSave}
        onClose={() => setModalOpen(false)}
        saving={saving}
      />
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root:   { flex: 1, backgroundColor: color.paper },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list:   { padding: space.lg, gap: space.sm, paddingBottom: 40 },

  hint: {
    ...t.small, color: '#2D6A4F', fontSize: 11, lineHeight: 17,
    backgroundColor: '#F0F7F4', borderRadius: radius.md,
    padding: space.md, marginBottom: space.sm,
  },

  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  emptyTitle: { ...t.bodyStrong, color: color.ink, fontSize: 16, marginTop: space.md, textAlign: 'center' },
  emptyBody:  { ...t.small, color: color.mute, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: space.sm },
  emptyBtn: {
    marginTop: space.lg,
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: color.deep, borderRadius: radius.pill,
    paddingHorizontal: space.lg, paddingVertical: space.md,
  },
  emptyBtnText: { ...t.bodyStrong, color: color.onInk, fontSize: 14 },

  row: {
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
    backgroundColor: color.paperRaised,
    borderRadius: radius.md, borderWidth: 1, borderColor: color.haze,
    padding: space.md,
  },
  rowIcon: {
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: color.deep + '18',
    alignItems: 'center', justifyContent: 'center',
    marginTop: 1,
  },
  rowName:  { ...t.bodyStrong, color: color.ink, fontSize: 14 },
  rowLabel: { ...t.small, color: color.mute, fontSize: 11, marginTop: 1 },
  rowMeta:  { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  metaText: { ...t.small, color: color.mute, fontSize: 11 },
  methodBadge: {
    ...t.small, color: color.deep, fontSize: 11,
    marginTop: 4, fontWeight: '500',
  },
  rowActions: { flexDirection: 'column', gap: 8, paddingLeft: 4 },
  actionBtn: { padding: 4 },

  addRowBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderWidth: 1, borderColor: color.deep + '40', borderStyle: 'dashed',
    borderRadius: radius.md, padding: space.md, marginTop: space.xs,
  },
  addRowText: { ...t.bodyStrong, color: color.deep, fontSize: 13 },

  limitNote: { ...t.small, color: color.mute, fontSize: 11, textAlign: 'center', marginTop: space.sm },

  addBtn: { padding: 4 },

  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  modalTitle: { ...t.bodyStrong, color: color.ink, fontSize: 16 },
  modalSave:  { ...t.bodyStrong, color: color.deep, fontSize: 15 },
  modalBody:  { padding: space.lg, gap: space.md, paddingBottom: 60 },

  field:      { gap: 6 },
  fieldLabel: { ...t.small, color: color.mute, fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.5 },
  input: {
    backgroundColor: color.paperRaised,
    borderWidth: 1, borderColor: color.haze,
    borderRadius: radius.md, padding: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, fontSize: 15,
  },
  methodRow: { flexDirection: 'row', gap: space.sm },
  methodChip: {
    flex: 1, alignItems: 'center', paddingVertical: space.sm,
    borderWidth: 1, borderColor: color.haze, borderRadius: radius.md,
    backgroundColor: color.paperRaised,
  },
  methodChipActive: {
    borderColor: color.deep,
    backgroundColor: color.deep + '12',
  },
  methodChipText:       { ...t.small, color: color.mute, fontSize: 13 },
  methodChipTextActive: { ...t.bodyStrong, color: color.deep, fontSize: 13 },
  methodNote: { ...t.small, color: color.mute, fontSize: 12, lineHeight: 17, marginTop: 4 },
});
