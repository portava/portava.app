/**
 * PassportManagerScreen — manage passports stored in the user's Portava account.
 * Accessed via Profile → Edit → Passports.
 *
 * Visual language: the settings kit. One panel for each passport, with the flag and the country in the large print.
 * Passport numbers are NEVER stored — prominently noted on the add/edit form.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Modal, DraftChoices } from '../../../src/components/ui/Modal.tsx'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { notDone } from '../../../src/lib/notDone';
import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { useFocusEffect } from 'expo-router';
import { BookUser, ChevronDown, Globe, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react-native';
import {
  SettingsButton,
  SettingsHeaderButton,
  SettingsNote,
  SettingsScreen,
  SettingsSection,
  SettingsSheetHeader,
  SettingsState,
  SaveBar,
  FieldLabel,
  TextField,
  ToggleRow,
  fieldBox,
  type SaveState,
} from '../../../src/components/settings/SettingsUI.tsx';
import { DatePickerField } from '../../../src/components/DatePickerField'; import { formatISODay } from '../../../src/lib/dateTime/formatters.ts';
import { TravelErrorState, TravelLoadingState } from '../../../src/components/primitives.tsx';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import {
  readMyPassports,
  addPassport,
  updatePassport,
  deletePassport,
  type TravelerPassport,
} from '../../../src/services/entryRequirements.ts';
import { space, radius } from '../../../src/theme/tokens.ts';
import { brand, corner, voice } from '../../../src/theme/brand.ts';

// ── Country data ─────────────────────────────────────────────────────────────

interface Country {
  name: string;
  code: string;
}

const COUNTRIES: Country[] = [
  { name: 'Afghanistan', code: 'AF' },
  { name: 'Albania', code: 'AL' },
  { name: 'Algeria', code: 'DZ' },
  { name: 'Argentina', code: 'AR' },
  { name: 'Australia', code: 'AU' },
  { name: 'Austria', code: 'AT' },
  { name: 'Bangladesh', code: 'BD' },
  { name: 'Belgium', code: 'BE' },
  { name: 'Brazil', code: 'BR' },
  { name: 'Cambodia', code: 'KH' },
  { name: 'Canada', code: 'CA' },
  { name: 'Chile', code: 'CL' },
  { name: 'China', code: 'CN' },
  { name: 'Colombia', code: 'CO' },
  { name: 'Czech Republic', code: 'CZ' },
  { name: 'Denmark', code: 'DK' },
  { name: 'Egypt', code: 'EG' },
  { name: 'Ethiopia', code: 'ET' },
  { name: 'Finland', code: 'FI' },
  { name: 'France', code: 'FR' },
  { name: 'Germany', code: 'DE' },
  { name: 'Ghana', code: 'GH' },
  { name: 'Greece', code: 'GR' },
  { name: 'Hong Kong', code: 'HK' },
  { name: 'Hungary', code: 'HU' },
  { name: 'India', code: 'IN' },
  { name: 'Indonesia', code: 'ID' },
  { name: 'Iran', code: 'IR' },
  { name: 'Iraq', code: 'IQ' },
  { name: 'Ireland', code: 'IE' },
  { name: 'Israel', code: 'IL' },
  { name: 'Italy', code: 'IT' },
  { name: 'Japan', code: 'JP' },
  { name: 'Jordan', code: 'JO' },
  { name: 'Kenya', code: 'KE' },
  { name: 'Laos', code: 'LA' },
  { name: 'Malaysia', code: 'MY' },
  { name: 'Maldives', code: 'MV' },
  { name: 'Mexico', code: 'MX' },
  { name: 'Morocco', code: 'MA' },
  { name: 'Myanmar', code: 'MM' },
  { name: 'Nepal', code: 'NP' },
  { name: 'Netherlands', code: 'NL' },
  { name: 'New Zealand', code: 'NZ' },
  { name: 'Nigeria', code: 'NG' },
  { name: 'Norway', code: 'NO' },
  { name: 'Pakistan', code: 'PK' },
  { name: 'Peru', code: 'PE' },
  { name: 'Philippines', code: 'PH' },
  { name: 'Poland', code: 'PL' },
  { name: 'Portugal', code: 'PT' },
  { name: 'Romania', code: 'RO' },
  { name: 'Russia', code: 'RU' },
  { name: 'Saudi Arabia', code: 'SA' },
  { name: 'Singapore', code: 'SG' },
  { name: 'South Africa', code: 'ZA' },
  { name: 'South Korea', code: 'KR' },
  { name: 'Spain', code: 'ES' },
  { name: 'Sri Lanka', code: 'LK' },
  { name: 'Sweden', code: 'SE' },
  { name: 'Switzerland', code: 'CH' },
  { name: 'Taiwan', code: 'TW' },
  { name: 'Thailand', code: 'TH' },
  { name: 'Turkey', code: 'TR' },
  { name: 'Ukraine', code: 'UA' },
  { name: 'United Arab Emirates', code: 'AE' },
  { name: 'United Kingdom', code: 'GB' },
  { name: 'United States', code: 'US' },
  { name: 'Vietnam', code: 'VN' },
];

/** Convert ISO2 code to its flag via regional indicator symbols. Empty for a country without a known code. */
function isoToFlag(code: string): string {
  if (!code || code.length !== 2) return '';
  const offset = 0x1F1E6 - 65;
  return String.fromCodePoint(code.charCodeAt(0) + offset, code.charCodeAt(1) + offset);
}

/** Resolve display name for a passport's issuingCountry (ISO2 or name). */
function resolveCountryName(issuingCountry: string): { name: string; flag: string } {
  // Direct ISO2 match
  const byCode = COUNTRIES.find((c) => c.code === issuingCountry);
  if (byCode) return { name: byCode.name, flag: isoToFlag(byCode.code) };
  // Direct name match
  const byName = COUNTRIES.find((c) => c.name.toLowerCase() === issuingCountry.toLowerCase());
  if (byName) return { name: byName.name, flag: isoToFlag(byName.code) };
  // Fallback — show raw value
  return { name: issuingCountry, flag: isoToFlag(issuingCountry) };
}

/** Format expiry date string to human-readable short form. */
function fmtExpiry(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return formatISODay(iso, 'en-US', { month: 'short', year: 'numeric' });
  } catch {
    return iso;
  }
}

// ── Form state ────────────────────────────────────────────────────────────────

interface FormState {
  country: Country | null;
  label: string;
  expiryDate: string;
  isPrimary: boolean;
}

const EMPTY_FORM: FormState = { country: null, label: '', expiryDate: '', isPrimary: false };

// ── Country Selector Modal ────────────────────────────────────────────────────

/** The width of the forms, on a screen wider than a phone. */
const COLUMN = 720;

interface CountrySelectorProps {
  visible: boolean;
  onSelect: (c: Country) => void;
  onClose: () => void;
}

function CountrySelectorModal({ visible, onSelect, onClose }: CountrySelectorProps) {
  const [query, setQuery] = useState('');

  const filtered = query.trim()
    ? COUNTRIES.filter(
        (c) =>
          c.name.toLowerCase().includes(query.toLowerCase()) ||
          c.code.toLowerCase() === query.toLowerCase(),
      )
    : COUNTRIES;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    ><ClockRoom sheet />
      <View style={cs.root}>
        <SettingsSheetHeader title="Select Country" onClose={onClose} />

        {/* Search */}
        <View style={cs.searchRow}>
          <TextInput
            style={fieldBox}
            placeholder="Country name or ISO code…" accessibilityLabel="Country name or ISO code"
            placeholderTextColor={brand.secondary}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
            testID="country-search-input"
          />
        </View>

        {/* List */}
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.code}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={cs.listContent}
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [cs.countryRow, pressed && cs.countryRowPressed]}
              onPress={() => { onSelect(item); setQuery(''); }}
              testID={`country-option-${item.code}`} accessibilityRole="button"
            >
              <Text style={cs.countryFlag}>{isoToFlag(item.code)}</Text>
              <Text style={cs.countryName}>{item.name}</Text>
              <Text style={cs.countryCode}>{item.code}</Text>
            </Pressable>
          )}
        />
      </View>
    </Modal>
  );
}

const cs = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  searchRow: { paddingHorizontal: space.xl, paddingBottom: space.md, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  listContent: { paddingHorizontal: space.md, paddingBottom: 40, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  countryRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.md, paddingVertical: space.md, minHeight: 56, borderRadius: 16,
  },
  countryRowPressed: { backgroundColor: brand.soft },
  countryFlag: { fontSize: 24, minWidth: 34, textAlign: 'center' },
  countryName: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  countryCode: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.secondary },
});

// ── Add / Edit Form Modal ─────────────────────────────────────────────────────

interface PassportFormProps {
  visible: boolean;
  initial: FormState;
  editingId: string | null;       // null = add, string = edit
  onSave: (form: FormState, id: string | null) => Promise<void>;
  onClose: () => void;
}

function PassportFormModal({ visible, initial, editingId, onSave, onClose }: PassportFormProps) {
  const insets = useSafeAreaInsets(); const [form, setForm] = useState<FormState>(initial);
  const [showCountrySelector, setShowCountrySelector] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle'); const opening = useRef(0);

  // Sync when the modal re-opens with new initial values
  useEffect(() => {
    if (visible) {
      setForm(initial);
      setSaveState('idle');
    }
    return () => { opening.current += 1; };
  }, [visible, initial]);

  const isAdd = editingId === null;
  // The form closes once it is saved. Until then nothing may open above it: on iOS its closing would leave the app without touches.
  const saving = saveState === 'saving' || saveState === 'saved';

  const handleSave = async () => {
    if (!form.country && isAdd) {
      Alert.alert('Select a country', 'Please choose the issuing country for this passport.');
      return;
    }
    setSaveState('saving'); const mine = opening.current; // a form opened after this one is not closed by it
    try {
      await onSave(form, editingId);
      if (mine !== opening.current) return;
      setSaveState('saved');
      setTimeout(() => { if (mine === opening.current) onClose(); }, 800);
    } catch {
      if (mine === opening.current) setSaveState('error');
    }
  };

  return (
    <>
      <Modal
        visible={visible} keepsText={saveState === 'saved'}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={onClose}
      ><ClockRoom sheet /><DraftChoices now={[form.country?.code, form.expiryDate, form.isPrimary]} saved={[initial.country?.code, initial.expiryDate, initial.isPrimary]} />
        <View style={fm.root}>
          <SettingsSheetHeader title={isAdd ? 'Add Passport' : 'Edit Passport'} onClose={onClose} />

          <FormScrollView sheetTop={insets.top} contentContainerStyle={fm.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            {/* Privacy note */}
            <SettingsNote icon={ShieldCheck} testID="privacy-note">We never store passport numbers</SettingsNote>

            {/* Country — only shown when adding; PATCH does not accept issuingCountry */}
            {isAdd ? (
              <View style={fm.field}>
                <FieldLabel>Issuing Country</FieldLabel>
                <Pressable
                  style={[fieldBox, fm.countryPicker]}
                  disabled={saving}
                  onPress={() => setShowCountrySelector(true)}
                  testID="country-picker-btn"
                  accessibilityRole="button"
                  accessibilityLabel={`Issuing country: ${form.country ? form.country.name : 'Select country'}`}
                >
                  {form.country ? (
                    <>
                      <Text style={fm.selectedFlag}>{isoToFlag(form.country.code)}</Text>
                      <Text style={fm.selectedName}>{form.country.name}</Text>
                      <Text style={fm.selectedCode}>{form.country.code}</Text>
                    </>
                  ) : (
                    <Text style={fm.pickerPlaceholder}>Select country…</Text>
                  )}
                  <ChevronDown size={20} color={brand.secondary} strokeWidth={2.2} />
                </Pressable>
              </View>
            ) : form.country ? (
              /* Edit mode: show country read-only */
              <View style={fm.field}>
                <FieldLabel>Issuing Country</FieldLabel>
                <View style={[fieldBox, fm.countryPicker, fm.countryPickerReadOnly]}>
                  {isoToFlag(form.country.code) ? <Text style={fm.selectedFlag}>{isoToFlag(form.country.code)}</Text> : null}
                  <Text style={fm.selectedName}>{form.country.name}</Text>
                  {form.country.code !== form.country.name ? <Text style={fm.selectedCode}>{form.country.code}</Text> : null}
                </View>
              </View>
            ) : null}

            {/* Label */}
            <View style={fm.field}>
              <FieldLabel>Label <Text style={fm.optional}>(optional)</Text></FieldLabel>
              <TextField
                placeholder="e.g. Main, Second, Old" accessibilityLabel="Label (optional)"
                value={form.label}
                onChangeText={(v) => setForm((s) => ({ ...s, label: v }))}
                testID="label-input"
              />
            </View>

            {/* Expiry date */}
            <View style={fm.field}>
              <FieldLabel>Expiry Date <Text style={fm.optional}>(optional)</Text></FieldLabel>
              <DatePickerField
                disabled={saving} style={fieldBox}
                value={form.expiryDate} label="Expiry date"
                onChange={(v) => setForm((s) => ({ ...s, expiryDate: v }))}
                placeholder="Select expiry date"
              />
            </View>

            <SettingsSection>
              <ToggleRow
                title="Set as primary"
                subtitle="Used by default for trip entry checks"
                value={form.isPrimary}
                onValueChange={(v) => setForm((s) => ({ ...s, isPrimary: v }))}
              />
            </SettingsSection>

            <SaveBar
              state={saveState}
              onPress={handleSave}
              label={isAdd ? 'Add passport' : 'Save changes'}
              testID="passport-form-save-btn"
            />
          </FormScrollView>
        </View>

        {/* Inside the form, and drawn only while open: iOS shows no sheet beside an open one. */}
        {visible && showCountrySelector && (
          <CountrySelectorModal
            visible
            onSelect={(c) => { setForm((s) => ({ ...s, country: c })); setShowCountrySelector(false); }}
            onClose={() => setShowCountrySelector(false)}
          />
        )}
      </Modal>
    </>
  );
}

const fm = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  body: { paddingHorizontal: space.xl, paddingTop: space.sm, gap: space.xl, paddingBottom: 48, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  field: { gap: space.sm },
  optional: { fontWeight: '400', color: brand.secondary },
  countryPicker: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  selectedFlag: { fontSize: 20 },
  selectedName: { flex: 1, fontSize: 16, lineHeight: 21, fontWeight: '600', color: brand.ink },
  selectedCode: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: brand.secondary },
  pickerPlaceholder: { flex: 1, fontSize: 16, lineHeight: 21, color: brand.secondary },
  // It cannot be changed here, so it does not look like a field.
  countryPickerReadOnly: { backgroundColor: brand.soft, borderColor: brand.soft },
});

// ── Passport card ─────────────────────────────────────────────────────────────

interface PassportCardProps {
  passport: TravelerPassport;
  onEdit: () => void;
  onDelete: () => void;
}

function PassportCard({ passport, onEdit, onDelete }: PassportCardProps) {
  const { name, flag } = resolveCountryName(passport.issuingCountry);
  const expiry = fmtExpiry(passport.expiryDate);

  return (
    <View style={pc.card} testID={`passport-card-${passport.id}`}>
      {/* Top row: flag + country + badge */}
      <View style={pc.topRow}>
        <View style={pc.flagTile}>
          {flag ? <Text style={pc.flag}>{flag}</Text> : <Globe size={24} color={brand.ink} strokeWidth={2.1} />}
        </View>
        <View style={pc.words}>
          <Text style={pc.country}>{name}</Text>
          {passport.label ? <Text style={pc.label}>{passport.label}</Text> : null}
        </View>
        {passport.isPrimary ? (
          <View style={pc.primaryBadge}>
            <Text style={pc.primaryText}>Primary</Text>
          </View>
        ) : null}
      </View>

      {/* Expiry */}
      {expiry ? (
        <View style={pc.metaRow}>
          <Text style={pc.metaLabel}>Expires</Text>
          <Text style={pc.metaValue}>{expiry}</Text>
        </View>
      ) : null}

      {/* Actions */}
      <View style={pc.actions}>
        <SettingsButton
          small
          tone="paper"
          icon={Pencil}
          label="Edit"
          onPress={onEdit}
          testID={`edit-passport-${passport.id}`}
          accessibilityLabel={`Edit ${name} passport`}
        />
        <SettingsButton
          small
          tone="danger"
          icon={Trash2}
          label="Delete"
          onPress={onDelete}
          testID={`delete-passport-${passport.id}`}
          accessibilityLabel={`Delete ${name} passport`}
        />
      </View>
    </View>
  );
}

const pc = StyleSheet.create({
  card: { backgroundColor: brand.soft, borderRadius: corner.tile, padding: space.lg, gap: space.lg },
  topRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.md },
  flagTile: { width: 52, height: 52, borderRadius: 16, backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  flag: { fontSize: 28, lineHeight: 34 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 120 },
  country: { ...voice.card, color: brand.ink },
  label: { fontSize: 14, lineHeight: 19, color: brand.secondary, marginTop: 2 },
  primaryBadge: { backgroundColor: brand.ink, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
  primaryText: { fontSize: 13, lineHeight: 17, fontWeight: '700', letterSpacing: -0.1, color: brand.paper },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 },
  metaLabel: { fontSize: 15, lineHeight: 20, color: brand.secondary },
  metaValue: { fontSize: 15, lineHeight: 20, fontWeight: '700', color: brand.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});

// ── Main screen ───────────────────────────────────────────────────────────────

export default function PassportManagerScreen() {
  const [passports, setPassports] = useState<TravelerPassport[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  // Form / modal state
  const [formVisible, setFormVisible] = useState(false);
  const [formInitial, setFormInitial] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await readMyPassports();
    setPassports(result.data);
    setLoadFailed(!result.ok);
    setLoading(false);
  }, []);

  // Refetch on every focus (returning from a sub-screen or after edits)
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // ── Handlers ────────────────────────────────────────────────────────────────

  const openAdd = () => {
    setEditingId(null);
    setFormInitial(EMPTY_FORM);
    setFormVisible(true);
  };

  const openEdit = (passport: TravelerPassport) => {
    const byCode = COUNTRIES.find((c) => c.code === passport.issuingCountry);
    const byName = COUNTRIES.find((c) => c.name.toLowerCase() === passport.issuingCountry.toLowerCase());
    const country = byCode ?? byName ?? { name: passport.issuingCountry, code: passport.issuingCountry };
    setEditingId(passport.id);
    setFormInitial({
      country,
      label: passport.label ?? '',
      expiryDate: passport.expiryDate ?? '',
      isPrimary: passport.isPrimary,
    });
    setFormVisible(true);
  };

  const handleSave = async (form: FormState, id: string | null) => {
    if (id === null) {
      // Add
      const result = await addPassport({
        issuingCountry: form.country!.code,
        label: form.label || undefined,
        expiryDate: form.expiryDate || null,
        isPrimary: form.isPrimary,
      });
      if (!result) throw new Error('Failed to add passport');
      await load();
    } else {
      // Update
      const result = await updatePassport(id, {
        label: form.label || undefined,
        expiryDate: form.expiryDate || null,
        isPrimary: form.isPrimary,
      });
      if (!result) throw new Error('Failed to update passport');
      await load();
    }
  };

  const handleDelete = (passport: TravelerPassport) => {
    if (passport.isPrimary) {
      Alert.alert(
        'Cannot delete primary passport',
        'Set another passport as primary first, then delete this one.',
        [{ text: 'OK' }],
      );
      return;
    }
    const { name } = resolveCountryName(passport.issuingCountry);
    Alert.alert(
      'Delete passport?',
      `Remove your ${name} passport? This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            if (!(await deletePassport(passport.id))) notDone('delete this passport');
            await load();
          },
        },
      ],
    );
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <>
      <SettingsScreen
        title="Passports"
        subtitle="Saved for trip entry checks"
        right={<SettingsHeaderButton icon={Plus} label="Add passport" onPress={openAdd} testID="add-passport-btn" />}
      >
        {loading ? (
          <TravelLoadingState label="Loading passports…" />
        ) : loadFailed && passports.length === 0 ? (
          // Not "No passports yet": its one action, Add passport, would make a duplicate.
          <SettingsState>
            <View testID="passports-load-error">
              <TravelErrorState
                title="Your passports could not be loaded"
                sub="They are still saved."
                onRetry={() => void load()}
              />
            </View>
          </SettingsState>
        ) : passports.length === 0 ? (
          <>
            <SettingsState>
              <EmptyState
                icon={BookUser}
                title="No passports yet"
                description="Add a passport so Rumazi can show visa requirements for your trips."
                primaryAction={{ label: 'Add passport', onPress: openAdd }}
              />
            </SettingsState>
            <SettingsNote icon={ShieldCheck}>We never store passport numbers</SettingsNote>
          </>
        ) : (
          <FlatList
            data={passports}
            keyExtractor={(item) => item.id}
            contentContainerStyle={scr.listContent}
            scrollEnabled={false}
            renderItem={({ item }) => (
              <PassportCard
                passport={item}
                onEdit={() => openEdit(item)}
                onDelete={() => handleDelete(item)}
              />
            )}
          />
        )}
      </SettingsScreen>

      <PassportFormModal
        visible={formVisible}
        initial={formInitial}
        editingId={editingId}
        onSave={handleSave}
        onClose={() => setFormVisible(false)}
      />
    </>
  );
}

const scr = StyleSheet.create({
  listContent: { gap: space.md },
});
