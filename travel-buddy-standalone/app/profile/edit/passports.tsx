/**
 * PassportManagerScreen — manage passports stored in the user's Portava account.
 * Accessed via Profile → Edit → Passports.
 *
 * Visual language: document-styled cards with monospace stamp accents.
 * Passport numbers are NEVER stored — prominently noted on the add/edit form.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'; import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { useFocusEffect } from 'expo-router';
import { Plus, X, ShieldCheck } from 'lucide-react-native';
import {
  SettingsScreen,
  SaveButton,
  FieldLabel,
  TextField,
  type SaveState,
} from '../../../src/components/settings/SettingsUI.tsx';
import { DatePickerField } from '../../../src/components/DatePickerField'; import { formatISODay } from '../../../src/lib/dateTime/formatters.ts';
import { TravelEmptyState, TravelErrorState, TravelLoadingState } from '../../../src/components/primitives.tsx';
import {
  readMyPassports,
  addPassport,
  updatePassport,
  deletePassport,
  type TravelerPassport,
} from '../../../src/services/entryRequirements.ts';
import { PP } from '../../../src/theme/passportTokens.ts';
import { color, space, radius, type as t, avatar } from '../../../src/theme/tokens.ts'; import { appLocale, countryName, formatDate, tr } from '../../../src/i18n/index.ts'; import { trx } from '../../../src/i18n/rich.ts'; import { otherNamesOf } from '../../../src/lib/typedNames.ts'; import { LATIN_LETTER_FOLD, stripCombiningMarks } from '../../../src/lib/latinLetterFold.ts';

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

/** Convert ISO2 code to flag emoji via regional indicator symbols. */
function isoToFlag(code: string): string {
  if (!code || code.length !== 2) return '🌐';
  const offset = 0x1F1E6 - 65;
  return String.fromCodePoint(code.charCodeAt(0) + offset, code.charCodeAt(1) + offset);
}

/** Resolve display name for a passport's issuingCountry (ISO2 or name). */
function resolveCountryName(issuingCountry: string): { name: string; flag: string } {
  // Direct ISO2 match
  const byCode = COUNTRIES.find((c) => c.code === issuingCountry);
  if (byCode) return { name: countryName(byCode.name), flag: isoToFlag(byCode.code) };
  // Direct name match
  const byName = COUNTRIES.find((c) => c.name.toLowerCase() === issuingCountry.toLowerCase());
  if (byName) return { name: countryName(byName.name), flag: isoToFlag(byName.code) };
  // Fallback — show raw value
  return { name: countryName(issuingCountry), flag: issuingCountry.length === 2 ? isoToFlag(issuingCountry) : '🌐' };
}

/** Format expiry date string to human-readable short form. */
function fmtExpiry(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return formatISODay(iso, { month: 'short', year: 'numeric' });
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

interface CountrySelectorProps {
  visible: boolean;
  onSelect: (c: Country) => void;
  onClose: () => void;
}

function CountrySelectorModal({ visible, onSelect, onClose }: CountrySelectorProps) {
  const [query, setQuery] = useState('');

  const inOrder = countriesInOrder();
  const filtered = query.trim()
    ? inOrder.filter((c) =>
          [countryName(c.name), c.name, ...otherNamesOf(c.name)].some((name) => searchable(name).includes(searchable(query))) ||
          c.code.toLowerCase() === query.toLowerCase(),
      )
    : inOrder;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    ><ClockRoom sheet />
      <View style={cs.root}>
        {/* Header */}
        <View style={cs.header}>
          <Text style={cs.title}>{tr('passport.selectCountry')}</Text>
          <Pressable style={cs.closeBtn} onPress={onClose} hitSlop={10} accessibilityLabel={tr('common.close')}>
            <X size={20} color={PP.ink} />
          </Pressable>
        </View>

        {/* Search */}
        <View style={cs.searchRow}>
          <TextInput
            style={cs.searchInput}
            placeholder={tr('passport.countryNameIsoCode')}
            placeholderTextColor={PP.inkMuted + '99'}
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
              style={({ pressed }) => [cs.countryRow, pressed && { opacity: 0.7 }]}
              onPress={() => { onSelect(item); setQuery(''); }}
              testID={`country-option-${item.code}`}
            >
              <Text style={cs.countryFlag}>{isoToFlag(item.code)}</Text>
              <Text style={cs.countryName}>{countryName(item.name)}</Text>
              <Text style={cs.countryCode}>{item.code}</Text>
            </Pressable>
          )}
          ItemSeparatorComponent={() => <View style={cs.sep} />}
        />
      </View>
    </Modal>
  );
}

const cs = StyleSheet.create({
  root: { flex: 1, backgroundColor: PP.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.lg, paddingVertical: space.lg,
    borderBottomWidth: 1, borderBottomColor: PP.borderLight,
  },
  title: { ...t.heading, color: PP.ink, flex: 1, textAlign: 'center' },
  closeBtn: {
    position: 'absolute', end: space.lg,
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: PP.paperDeep, alignItems: 'center', justifyContent: 'center',
  },
  searchRow: { paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: PP.borderLight },
  searchInput: {
    ...t.body, color: PP.ink,
    backgroundColor: PP.paperDeep,
    borderWidth: 1, borderColor: PP.border,
    borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.md,
    minHeight: 44,
  },
  listContent: { paddingBottom: 40 },
  countryRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 52,
  },
  countryFlag: { fontSize: 24, width: 34, textAlign: 'center' },
  countryName: { ...t.body, color: PP.ink, flex: 1, fontWeight: '500' },
  countryCode: { fontFamily: 'Courier', fontSize: 11, fontWeight: '700', color: PP.inkMuted, letterSpacing: 1 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: PP.borderLight, marginStart: space.lg + 34 + space.md },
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
  const [saveState, setSaveState] = useState<SaveState>('idle');

  // Sync when the modal re-opens with new initial values
  useEffect(() => {
    if (visible) {
      setForm(initial);
      setSaveState('idle');
    }
  }, [visible, initial]);

  const isAdd = editingId === null;
  // The form closes once it is saved. Until then nothing may open above it: on iOS its closing would leave the app without touches.
  const saving = saveState === 'saving' || saveState === 'saved';

  const handleSave = async () => {
    if (!form.country && isAdd) {
      Alert.alert(tr('passport.selectACountry'), tr('passport.pleaseChooseIssuingCountryPassport'));
      return;
    }
    setSaveState('saving');
    try {
      await onSave(form, editingId);
      setSaveState('saved');
      setTimeout(onClose, 800);
    } catch {
      setSaveState('error');
    }
  };

  return (
    <>
      <Modal
        visible={visible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={onClose}
      ><ClockRoom sheet />
        <View style={fm.root}>
          {/* Header */}
          <View style={fm.header}>
            <Text style={fm.title}>{isAdd ? tr('passport.addPassport') : tr('passport.editPassport')}</Text>
            <Pressable style={fm.closeBtn} onPress={onClose} hitSlop={10} accessibilityLabel={tr('common.close')}>
              <X size={20} color={PP.ink} />
            </Pressable>
          </View>

          <FormScrollView sheetTop={insets.top} contentContainerStyle={fm.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            {/* Privacy note */}
            <View style={fm.privacyNote} testID="privacy-note">
              <ShieldCheck size={16} color={color.success} />
              <Text style={fm.privacyText}>{tr('passport.weNeverStorePassportNumbers')}</Text>
            </View>

            {/* Country — only shown when adding; PATCH does not accept issuingCountry */}
            {isAdd ? (
              <View style={fm.field}>
                <FieldLabel>{tr('passport.issuingCountry')}</FieldLabel>
                <Pressable
                  style={fm.countryPicker}
                  disabled={saving}
                  onPress={() => setShowCountrySelector(true)}
                  testID="country-picker-btn"
                  accessibilityRole="button"
                  accessibilityLabel={form.country ? countryName(form.country.name) : tr('passport.selectCountry2')}
                >
                  {form.country ? (
                    <>
                      <Text style={fm.selectedFlag}>{isoToFlag(form.country.code)}</Text>
                      <Text style={fm.selectedName}>{countryName(form.country.name)}</Text>
                      <Text style={fm.selectedCode}>{form.country.code}</Text>
                    </>
                  ) : (
                    <Text style={fm.pickerPlaceholder}>{tr('passport.selectCountry3')}</Text>
                  )}
                </Pressable>
              </View>
            ) : form.country ? (
              /* Edit mode: show country read-only */
              <View style={fm.field}>
                <FieldLabel>{tr('passport.issuingCountry')}</FieldLabel>
                <View style={[fm.countryPicker, fm.countryPickerReadOnly]}>
                  <Text style={fm.selectedFlag}>{isoToFlag(form.country.code)}</Text>
                  <Text style={fm.selectedName}>{countryName(form.country.name)}</Text>
                  <Text style={fm.selectedCode}>{form.country.code}</Text>
                </View>
              </View>
            ) : null}

            {/* Label */}
            <View style={fm.field}>
              <FieldLabel>{trx('passport.label', { text: <Text style={fm.optional}>{tr('passport.optional')}</Text> })}</FieldLabel>
              <TextField
                placeholder={tr('passport.eGMainSecondOld')}
                value={form.label}
                onChangeText={(v) => setForm((s) => ({ ...s, label: v }))}
                testID="label-input"
              />
            </View>

            {/* Expiry date */}
            <View style={fm.field}>
              <FieldLabel>{trx('passport.expiryDate', { text: <Text style={fm.optional}>{tr('passport.optional')}</Text> })}</FieldLabel>
              <DatePickerField
                disabled={saving}
                value={form.expiryDate}
                onChange={(v) => setForm((s) => ({ ...s, expiryDate: v }))}
                placeholder={tr('passport.selectExpiryDate')}
              />
            </View>

            {/* Set as primary */}
            <View style={fm.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={fm.toggleLabel}>{tr('passport.setAsPrimary')}</Text>
                <Text style={fm.toggleSub}>{tr('passport.usedDefaultTripEntryChecks')}</Text>
              </View>
              <Switch
                accessibilityLabel={tr('passport.setAsPrimary')}
                value={form.isPrimary}
                onValueChange={(v) => setForm((s) => ({ ...s, isPrimary: v }))}
                trackColor={{ true: PP.inkLight, false: PP.paperShadow }}
                thumbColor="#FFFFFF"
              />
            </View>

            {/* Save */}
            <View style={fm.saveRow}>
              <SaveButton
                state={saveState}
                onPress={handleSave}
                label={isAdd ? tr('passport.addPassport2') : tr('passport.saveChanges')}
                testID="passport-form-save-btn"
              />
            </View>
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
  root: { flex: 1, backgroundColor: PP.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.lg, paddingVertical: space.lg,
    borderBottomWidth: 1, borderBottomColor: PP.borderLight,
  },
  title: { ...t.heading, color: PP.ink, flex: 1, textAlign: 'center' },
  closeBtn: {
    position: 'absolute', end: space.lg,
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: PP.paperDeep, alignItems: 'center', justifyContent: 'center',
  },
  body: { padding: space.lg, gap: space.xl, paddingBottom: 48 },
  privacyNote: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: '#F0FBF4',
    borderWidth: 1, borderColor: '#C4E8D4',
    borderRadius: radius.md, padding: space.md,
  },
  privacyText: { ...t.small, color: color.success, fontWeight: '600', flex: 1 },
  field: { gap: space.xs },
  optional: { fontWeight: '400', color: PP.inkMuted },
  countryPicker: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    borderWidth: 1, borderColor: PP.border, borderRadius: radius.sm,
    paddingHorizontal: space.md, paddingVertical: space.md,
    minHeight: 44, backgroundColor: '#FFFDF7',
  },
  selectedFlag: { fontSize: 20 },
  selectedName: { ...t.body, color: PP.ink, fontWeight: '500', flex: 1 },
  selectedCode: { fontFamily: 'Courier', fontSize: 11, fontWeight: '700', color: PP.inkMuted, letterSpacing: 1 },
  pickerPlaceholder: { ...t.body, color: PP.inkMuted + '99' },
  countryPickerReadOnly: { opacity: 0.6, backgroundColor: PP.paperShadow },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.sm,
  },
  toggleLabel: { ...t.body, color: PP.ink, fontWeight: '600' },
  toggleSub: { ...t.small, color: PP.inkMuted, marginTop: 2 },
  saveRow: { alignItems: 'flex-start', paddingTop: space.sm },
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
        <Text style={pc.flag}>{flag}</Text>
        <View style={{ flex: 1 }}>
          <Text style={pc.country}>{name}</Text>
          {passport.label ? <Text style={pc.label}>{passport.label}</Text> : null}
        </View>
        {passport.isPrimary ? (
          <View style={pc.primaryBadge}>
            <Text style={pc.primaryText}>{tr('passport.primary')}</Text>
          </View>
        ) : null}
      </View>

      {/* Expiry */}
      {expiry ? (
        <View style={pc.metaRow}>
          <Text style={pc.metaLabel}>{tr('passport.expires')}</Text>
          <Text style={pc.metaValue}>{expiry}</Text>
        </View>
      ) : null}

      {/* Actions */}
      <View style={pc.actions}>
        <Pressable
          style={({ pressed }) => [pc.actionBtn, pressed && { opacity: 0.7 }]}
          onPress={onEdit}
          testID={`edit-passport-${passport.id}`}
          accessibilityRole="button"
          accessibilityLabel={tr('passport.editPassport2', { name })}
        >
          <Text style={pc.actionText}>{tr('common.edit')}</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [pc.actionBtn, pc.actionBtnDelete, pressed && { opacity: 0.7 }]}
          onPress={onDelete}
          testID={`delete-passport-${passport.id}`}
          accessibilityRole="button"
          accessibilityLabel={tr('passport.deletePassport', { name })}
        >
          <Text style={[pc.actionText, pc.actionTextDelete]}>{tr('common.delete')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const pc = StyleSheet.create({
  card: {
    backgroundColor: PP.paper,
    borderRadius: radius.md,
    borderWidth: 1, borderColor: PP.border,
    padding: space.lg, gap: space.md,
    shadowColor: '#11110F', shadowOpacity: 0.06, shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 }, elevation: 2,
  },
  topRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  flag: { fontSize: 28, lineHeight: 34 },
  country: { ...t.bodyStrong, color: PP.ink },
  label: { ...t.small, color: PP.inkMuted, marginTop: 2 },
  primaryBadge: {
    backgroundColor: PP.goldLight, borderRadius: radius.pill,
    borderWidth: 1, borderColor: PP.gold + '80',
    paddingHorizontal: space.md, paddingVertical: 4,
  },
  primaryText: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: '#8A6800', letterSpacing: 1, textTransform: 'uppercase' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  metaLabel: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: PP.inkMuted, letterSpacing: 1.2, textTransform: 'uppercase' },
  metaValue: { fontFamily: 'Courier', fontSize: 12, fontWeight: '500', color: PP.ink },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  actionBtn: {
    paddingHorizontal: space.md, paddingVertical: 7,
    borderRadius: radius.sm, borderWidth: 1, borderColor: PP.border,
    backgroundColor: PP.paperDeep,
  },
  actionBtnDelete: { borderColor: PP.seal + '60', backgroundColor: PP.sealLight },
  actionText: { ...t.small, color: PP.ink, fontWeight: '600' },
  actionTextDelete: { color: PP.seal },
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
      if (!result) throw new Error('Failed to add passport'); // i18n-ignore: caught by the form, which says it in its own words
      await load();
    } else {
      // Update
      const result = await updatePassport(id, {
        label: form.label || undefined,
        expiryDate: form.expiryDate || null,
        isPrimary: form.isPrimary,
      });
      if (!result) throw new Error('Failed to update passport'); // i18n-ignore: caught by the form
      await load();
    }
  };

  const handleDelete = (passport: TravelerPassport) => {
    if (passport.isPrimary) {
      Alert.alert(
        tr('passport.cannotDeletePrimaryPassport'),
        tr('passport.setAnotherPassportPrimaryFirstThenDelete'),
        [{ text: tr('common.ok') }],
      );
      return;
    }
    const { name } = resolveCountryName(passport.issuingCountry);
    Alert.alert(
      tr('passport.deletePassport2'),
      tr('passport.removePassportCannotUndone', { name }),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.delete'),
          style: 'destructive',
          onPress: async () => {
            await deletePassport(passport.id);
            await load();
          },
        },
      ],
    );
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  const addButton = (
    <Pressable
      style={({ pressed }) => [scr.addBtn, pressed && { opacity: 0.7 }]}
      onPress={openAdd}
      accessibilityRole="button"
      accessibilityLabel={tr('passport.addPassport2')}
      testID="add-passport-btn"
    >
      <Plus size={18} color={PP.ink} />
    </Pressable>
  );

  return (
    <>
      <SettingsScreen
        title={tr('passport.passports')}
        subtitle={tr('passport.savedTripEntryChecks')}
        right={addButton}
        contentStyle={{ padding: 0 }}
      >
        {loading ? (
          <TravelLoadingState label={tr('passport.loadingPassports')} />
        ) : loadFailed && passports.length === 0 ? (
          // Not "No passports yet": its one action, Add passport, would make a duplicate.
          <View style={scr.emptyWrap} testID="passports-load-error">
            <TravelErrorState
              title={tr('passport.yourPassportsCouldNotLoaded')}
              sub={tr('passport.theyAreStillSaved')}
              onRetry={() => void load()}
            />
          </View>
        ) : passports.length === 0 ? (
          <View style={scr.emptyWrap}>
            <TravelEmptyState
              title={tr('passport.noPassportsYet')}
              sub={tr('passport.addPassportSoPortavaCanShowVisa')}
              action={tr('passport.addPassport2')}
              onAction={openAdd}
            />
            <View style={scr.privacyFooter}>
              <ShieldCheck size={14} color={color.success} />
              <Text style={scr.privacyFooterText}>{tr('passport.weNeverStorePassportNumbers')}</Text>
            </View>
          </View>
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
            ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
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
  addBtn: {
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: PP.paperDeep, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: PP.border,
  },
  emptyWrap: { padding: space.lg, gap: space.lg },
  privacyFooter: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: space.sm, paddingVertical: space.sm,
  },
  privacyFooterText: { ...t.small, color: color.success, fontWeight: '600' },
  listContent: { padding: space.lg, paddingTop: space.xl },
});

/** The list stands in the order of the names that are shown. */
function countriesInOrder(): Country[] {
  return appLocale() === 'en' ? COUNTRIES : [...COUNTRIES].sort((a, b) => countryName(a.name).localeCompare(countryName(b.name), appLocale()));
}

/** A name without its marks, so that "viet nam" and "الاردن" find what is written "Việt Nam" and "الأردن". */
function searchable(name: string): string {
  const letters = stripCombiningMarks(name.normalize('NFD')).replace(/[\u064b-\u065f\u0670]/g, '');
  return [...letters].map((letter) => LATIN_LETTER_FOLD[letter] ?? letter).join('').toLowerCase();
}
