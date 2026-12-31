import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, Alert,
  TextInput, ScrollView, Switch,
} from 'react-native'; import { Modal, DraftChoices, DraftDismiss, DraftInput } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { ArrowLeft, Plus, Edit2, Trash2, X, Save, Minus } from 'lucide-react-native';
import {
  TravelButton, TravelCard, TravelChip, TravelLoadingState,
  TravelErrorState, TravelEmptyState,
} from '../../../src/components/primitives';
import { Stamp } from '../../../src/components/ui';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import { color, space, radius, type as t, avatar } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { PriceInput } from '../../../src/components/rentabuddy/PriceInput.tsx';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyPackage, BuddyCategory } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, findLate, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';

const CATEGORIES: { value: string; label: string }[] = [
  { value: 'arrival', label: 'Arrival Support' },
  { value: 'city', label: 'City Tour' },
  { value: 'nightlife', label: 'Nightlife' },
  { value: 'food', label: 'Food & Markets' },
  { value: 'content', label: 'Content & Photo' },
  { value: 'nature', label: 'Nature & Adventure' },
  { value: 'culture', label: 'Culture & Arts' },
  { value: 'shopping', label: 'Shopping' },
];

interface PackageForm {
  title: string;
  description: string;
  category: string;
  durationH: number;
  priceUsd: number;
  maxGroup: number;
  stops: string[];
  meetupRules: string;
  isActive: boolean;
}

function emptyForm(): PackageForm {
  return {
    title: '',
    description: '',
    category: 'city',
    durationH: 2,
    priceUsd: 0,
    maxGroup: 4,
    stops: [''],
    meetupRules: '',
    isActive: true,
  };
}

function EditSheet({
  pkg,
  approvedAs, approvedSmall,
  busy,
  onClose,
  onSave,
}: {
  pkg: PackageForm;
  /** The service our team approved it for, or null. */
  approvedAs: string | null; /** Our team approved it for four people or fewer (lib/buddyPackageEdit.ts of the server). */ approvedSmall: boolean;
  /** What is happening to the last save, or null. */
  busy: string | null;
  onClose: () => void;
  onSave: (form: PackageForm) => void;
}) {
  const [form, setForm] = useState<PackageForm>(pkg);
  const insets = useSafeAreaInsets();

  function update(patch: Partial<PackageForm>) {
    setForm((f) => ({ ...f, ...patch }));
  }

  function canSave() {
    return form.title.trim().length > 0 && form.priceUsd > 0 && form.durationH > 0;
  }

  return (
    <Modal dirty={busy ? false : undefined} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} visible><ClockRoom sheet /><DraftChoices now={[form]} />
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <View style={[sh.header, { paddingTop: space.md }]}>
          <Text style={sh.title}>Package details</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={12}>
            <X size={20} color={color.mute} />
          </DraftDismiss>
        </View>
        <KeyboardSafeView
          offset={insets.top}
          contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 120 }}
        >
          {/* Title */}
          <FieldLabel label="Package title" />
          <DraftInput style={[fi.input, { marginBottom: space.lg }]} value={form.title} onChangeText={(v) => update({ title: v })} accessibilityLabel="Package title" placeholder="e.g. Bangkok Night Market Tour" placeholderTextColor={color.mute} />

          {/* Description */}
          <FieldLabel label="Description" optional />
          <DraftInput style={[fi.input, fi.multi, { marginBottom: space.lg }]} value={form.description} onChangeText={(v) => update({ description: v })} accessibilityLabel="Description" placeholder="What's special about this package?" placeholderTextColor={color.mute} multiline />

          {/* Category */}
          <FieldLabel label="Category" />
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: space.lg }}>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              {CATEGORIES.map((c) => (
                <TravelChip key={c.value} label={c.label} active={form.category === c.value} onPress={() => update({ category: c.value })} />
              ))}
            </View>
          </ScrollView>
          {approvedAs && form.category !== approvedAs ? (
            <Text style={[pc.desc, { marginTop: -space.sm, marginBottom: space.lg }]}>Our team checks a changed service again. Until then travellers cannot see or book this package.</Text>
          ) : approvedSmall && form.maxGroup > 4 ? <Text style={[pc.desc, { marginTop: -space.sm, marginBottom: space.lg }]}>Our team checks a package for more than 4 people first. Until then travellers cannot see or book it.</Text> : null}

          {/* Duration + Price */}
          <View style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.lg }}>
            <View style={{ flex: 1 }}>
              <FieldLabel label="Duration (hours)" />
              <View style={num.row}>
                <Pressable accessibilityRole="button" accessibilityLabel="Half an hour less" style={num.btn} hitSlop={4} onPress={() => update({ durationH: Math.max(0.5, form.durationH - 0.5) })}>
                  <Minus size={14} color={color.ink} />
                </Pressable>
                <Text style={num.val}>{form.durationH}h</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Half an hour more" style={num.btn} hitSlop={4} onPress={() => update({ durationH: Math.min(24, form.durationH + 0.5) })}>
                  <Plus size={14} color={color.ink} />
                </Pressable>
              </View>
            </View>
            <View style={{ flex: 1 }}>
              <FieldLabel label="Price (USD)" />
              <PriceInput
                style={fi.input}
                usd={form.priceUsd}
                onChange={(priceUsd) => update({ priceUsd })}
                placeholder="e.g. 60" accessibilityLabel="Price (USD)"
                placeholderTextColor={color.mute}
              />
            </View>
          </View>

          {/* Max group */}
          <FieldLabel label="Max group size" />
          <View style={[num.row, { marginBottom: space.lg, alignSelf: 'flex-start' }]}>
            <Pressable accessibilityRole="button" accessibilityLabel="One person less" style={num.btn} hitSlop={4} onPress={() => update({ maxGroup: Math.max(1, form.maxGroup - 1) })}>
              <Minus size={14} color={color.ink} />
            </Pressable>
            <Text style={num.val}>{form.maxGroup}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="One person more" style={num.btn} hitSlop={4} onPress={() => update({ maxGroup: Math.min(20, form.maxGroup + 1) })}>
              <Plus size={14} color={color.ink} />
            </Pressable>
          </View>

          {/* Stops */}
          <FieldLabel label="Included stops" optional />
          {form.stops.map((stop, i) => (
            <View key={i} style={stop_.row}>
              <DraftInput
                style={[fi.input, { flex: 1 }]}
                value={stop}
                onChangeText={(v) => {
                  const next = [...form.stops];
                  next[i] = v;
                  update({ stops: next });
                }}
                placeholder={`Stop ${i + 1}`} accessibilityLabel={`Stop ${i + 1}`}
                placeholderTextColor={color.mute}
              />
              {form.stops.length > 1 && (
                <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${stop || `stop ${i + 1}`}`} onPress={() => update({ stops: form.stops.filter((_, j) => j !== i) })} style={{ padding: 5 }} hitSlop={{ top: 10, bottom: 10, left: 8, right: 12 }}>
                  <X size={14} color={color.mute} />
                </Pressable>
              )}
            </View>
          ))}
          <Pressable accessibilityRole="button" style={addBtn.row} onPress={() => update({ stops: [...form.stops, ''] })}>
            <Plus size={13} color={color.signal} />
            <Text style={addBtn.text}>Add stop</Text>
          </Pressable>

          {/* Meetup rules */}
          <FieldLabel label="Meetup rules" optional />
          <DraftInput style={[fi.input, fi.multi, { marginBottom: space.lg }]} value={form.meetupRules} onChangeText={(v) => update({ meetupRules: v })} accessibilityLabel="Meetup rules" placeholder="e.g. Meet at BTS Asok exit 3. I'll hold a sign." placeholderTextColor={color.mute} multiline />

          {/* Active */}
          <View style={sh.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={sh.toggleLabel}>Active</Text>
              <Text style={sh.toggleSub}>Travellers can see and book this package</Text>
            </View>
            <Switch accessibilityLabel="Active" value={form.isActive} onValueChange={(v) => update({ isActive: v })} trackColor={{ false: color.haze, true: color.success }} thumbColor={color.onInk} />
          </View>
        </KeyboardSafeView>

        <View style={[sh.footer, { paddingBottom: insets.bottom + space.md }]}>
          <TravelButton
            label={busy ?? 'Save package'}
            onPress={busy ? undefined : () => onSave(form)}
            variant={canSave() && !busy ? 'primary' : 'ghost'}
            full
            icon={<Save size={14} color={canSave() ? color.onInk : color.mute} />}
          />
        </View>
      </View>
    </Modal>
  );
}

function PackageCard({
  pkg,
  onEdit,
  onDelete,
}: {
  pkg: BuddyPackage;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const shown = pkg.isActive && pkg.adminReviewStatus !== 'pending' && pkg.adminReviewStatus !== 'disabled';
  return (
    <TravelCard style={{ padding: space.lg }}>
      <View style={pc.row}>
        <View style={{ flex: 1 }}>
          <Text style={pc.title}>{pkg.title}</Text>
          <Text style={pc.meta}>{buddyServiceName(pkg.category)} · {pkg.durationH}h · up to {countOf(pkg.maxGroup, 'person', 'people')}</Text>
        </View>
        <Text style={pc.price}>{dollarsText(pkg.priceUsd)}</Text>
      </View>
      {pkg.description ? <Text style={pc.desc} numberOfLines={2}>{pkg.description}</Text> : null}
      {pkg.adminReviewStatus === 'pending' ? <Text style={pc.desc}>Our team checks it first. Until then travellers cannot see or book it.</Text> : null}
      {pkg.adminReviewStatus === 'disabled' ? <Text style={pc.desc}>Our team took this package down. Travellers cannot see or book it.</Text> : null}
      <View style={pc.footer}>
        <View style={[pc.status, { backgroundColor: shown ? '#E6F4ED' : color.haze }]}>
          <Text style={[pc.statusText, { color: shown ? color.success : color.mute }]}>
            {pkg.adminReviewStatus === 'pending' ? 'UNDER REVIEW' : pkg.adminReviewStatus === 'disabled' ? 'TAKEN DOWN' : pkg.isActive ? 'ACTIVE' : 'INACTIVE'}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${pkg.title}`} style={pc.actionBtn} onPress={onEdit} hitSlop={{ top: 10, bottom: 11, left: 15, right: 6 }}>
            <Edit2 size={15} color={color.deep} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${pkg.title}`} style={pc.actionBtn} onPress={onDelete} hitSlop={{ top: 10, bottom: 11, left: 6, right: 15 }}>
            <Trash2 size={15} color={color.signal} />
          </Pressable>
        </View>
      </View>
    </TravelCard>
  );
}

export default function BuddyPackages() {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [packages, setPackages] = useState<BuddyPackage[]>([]);
  const [editing, setEditing] = useState<{ pkg: BuddyPackage | null; form: PackageForm } | null>(null);
  const saveLockRef = useRef(false), [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await rentABuddy.getDashboardPackages();
    setLoading(false);
    setError(res.ok ? null : bookingErrorCopy(res.error, 'Please try again.'));
    if (res.ok) setPackages(res.data.packages);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleSave(form: PackageForm) {
    if (!editing) return;
    if (saveLockRef.current) return;
    saveLockRef.current = true;
    setBusy('Saving…');
    const mine = editing, done = () => setEditing((shown) => (shown === mine ? null : shown)); // what comes back closes only the form it was sent from
    const payload = {
      title: form.title,
      description: form.description || null,
      category: form.category,
      durationH: form.durationH,
      priceUsd: form.priceUsd,
      maxGroup: form.maxGroup,
      isActive: form.isActive,
      stops: form.stops.map((s) => s.trim()).filter(Boolean),
      meetupRules: form.meetupRules.trim() || null,
    };
    try {
      if (editing.pkg) {
        const res = await rentABuddy.updatePackage(editing.pkg.id, payload);
        if (!res.ok) { Alert.alert(...changeNotice(res, 'Error', undefined, REPEAT_IS_SAFE)); return; }
        const review = res.data.adminReviewStatus ? { adminReviewStatus: res.data.adminReviewStatus } : {};
        setPackages((prev) => prev.map((p) => p.id === editing.pkg!.id ? { ...p, ...payload, ...review } : p));
      } else {
        const res = await rentABuddy.createPackage(payload as any);
        if (noReply(res)) {
          // The server adds one each time: look for it before it can be saved again.
          setBusy('Checking whether it was saved…');
          const added = await findLate(async () => {
            const now = await rentABuddy.getDashboardPackages();
            if (!now.ok) return undefined;
            setPackages(now.data.packages);
            return now.data.packages.find((p) => p.title === payload.title && !packages.some((was) => was.id === p.id)) ?? null;
          }, Date.now());
          if (!added) { Alert.alert('No reply yet', added === null ? 'Rumazi does not have this package. You can save it again.' : 'This package may or may not have been saved, and that could not be checked. Close this and look at your list before you save it again.'); return; }
          done();
          return;
        }
        if (!res.ok) { Alert.alert('Package not saved', bookingErrorCopy(res.error)); return; }
        if (!res.data.pkg) { Alert.alert('Error', 'Could not create package'); return; }
        setPackages((prev) => [...prev, res.data.pkg!]);
      }
      done();
    } finally {
      saveLockRef.current = false;
      setBusy(null);
    }
  }

  async function handleDelete(id: string) {
    Alert.alert('Delete package?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          const res = await rentABuddy.deletePackage(id);
          if (res.ok) setPackages((prev) => prev.filter((p) => p.id !== id));
          else { Alert.alert(...changeNotice(res, 'Error')); if (noReply(res)) void load(); }
        },
      },
    ]);
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} hitSlop={12}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>Packages</Text>
        {!loading && !error && <Pressable accessibilityRole="button" accessibilityLabel="Add a package" style={s.addBtn} hitSlop={4} onPress={() => setEditing({ pkg: null, form: emptyForm() })}>
          <Plus size={18} color={color.onInk} />
        </Pressable>}
      </View>

      {loading ? <TravelLoadingState label="Loading packages…" />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title="Couldn't load packages" sub={error} onRetry={load} /></View>
        :
      <FlatList
        data={packages}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <PackageCard
            pkg={item}
            onEdit={() => setEditing({
              pkg: item,
              form: {
                title: item.title,
                description: item.description ?? '',
                category: item.category,
                durationH: item.durationH,
                priceUsd: item.priceUsd,
                maxGroup: item.maxGroup,
                stops: item.stops?.length ? item.stops : [''],
                meetupRules: item.meetupRules ?? '',
                isActive: item.isActive,
              },
            })}
            onDelete={() => handleDelete(item.id)}
          />
        )}
        contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 48, gap: space.md }}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <TravelEmptyState
            title="No packages yet"
            sub="Create your first package to let travellers book a fixed experience."
            action="Add package"
            onAction={() => setEditing({ pkg: null, form: emptyForm() })}
          />
        }
      />}

      {editing && (
        <EditSheet pkg={editing.form} approvedAs={editing.pkg?.adminReviewStatus === 'approved' ? editing.pkg.category : null} approvedSmall={editing.pkg?.adminReviewStatus === 'approved' && editing.pkg.maxGroup <= 4}
          busy={busy} onClose={() => setEditing(null)} onSave={(form) => { void handleSave(form); }} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    backgroundColor: color.ink, flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.lg,
  },
  headerTitle: { ...t.heading, color: color.onInk, flex: 1 },
  addBtn: {
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2,
    backgroundColor: color.signal, alignItems: 'center', justifyContent: 'center',
  },
});

const pc = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, marginBottom: space.xs },
  title: { ...t.bodyStrong, color: color.ink },
  meta: { ...t.small, color: color.mute, marginTop: 2 },
  price: { ...t.heading, color: color.success },
  desc: { ...t.small, color: color.mute, lineHeight: 17, marginBottom: space.sm },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.sm },
  status: { paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill },
  statusText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  actionBtn: { padding: 4 },
});

const sh = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingBottom: space.lg,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  title: { ...t.heading, color: color.ink },
  footer: {
    paddingHorizontal: space.lg, paddingTop: space.md,
    borderTopWidth: 1, borderTopColor: color.haze, backgroundColor: color.paper,
  },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
  toggleLabel: { ...t.bodyStrong, color: color.ink },
  toggleSub: { ...t.small, color: color.mute, marginTop: 2 },
});

const fi = StyleSheet.create({
  input: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised,
  },
  multi: { height: 90, textAlignVertical: 'top' },
});

const num = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  btn: {
    width: avatar.s36, height: avatar.s36, borderRadius: avatar.s36 / 2, borderWidth: 1.5, borderColor: color.haze,
    alignItems: 'center', justifyContent: 'center', backgroundColor: color.paperRaised,
  },
  val: { ...t.heading, color: color.ink, minWidth: 48, textAlign: 'center', fontSize: 18 },
});

const stop_ = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
});

const addBtn = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: space.lg },
  text: { ...t.small, color: color.signal, fontWeight: '700' },
});

function FieldLabel({ label, optional }: { label: string; optional?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: space.xs }}>
      <Text style={{ ...t.bodyStrong, color: color.ink, fontSize: 13 }}>{label}</Text>
      {optional && <Text style={{ ...t.small, color: color.mute }}>(optional)</Text>}
    </View>
  );
}
