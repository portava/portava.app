import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, FlatList, StyleSheet, Alert } from 'react-native';
import { Modal, DraftChoices } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Package, Plus } from 'lucide-react-native';
import { TravelErrorState } from '../../../src/components/primitives';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import { brand } from '../../../src/theme/brand.ts';
import { FieldHint, SettingsButton, SettingsSheetHeader, ToggleRow, fieldBox } from '../../../src/components/settings/SettingsUI.tsx';
import { Choices, FootButton } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { PAD, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { OfferCard } from '../../../src/components/buddyWork/OfferCard.tsx';
import { Ask, AskLabel, ListField, SheetFoot, Stepper } from '../../../src/components/buddyWork/WorkForm.tsx';
import { Slab, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { countOf } from '../../../src/features/trips/shared/tripWords.ts';
import { PriceInput } from '../../../src/components/rentabuddy/PriceInput.tsx';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyPackage } from '../../../src/services/rentABuddy';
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
      <View style={s.page}>
        <SettingsSheetHeader title="Package details" onClose={onClose} />
        <KeyboardSafeView offset={insets.top} contentContainerStyle={[column, s.sheet]}>
          <Ask label="Package title" value={form.title} onChangeText={(v) => update({ title: v })} placeholder="e.g. Bangkok Night Market Tour" />
          <Ask label="Description" optional value={form.description} onChangeText={(v) => update({ description: v })} placeholder="What's special about this package?" multiline style={s.tall} />

          <View style={s.field}>
            <AskLabel>Category</AskLabel>
            <Choices options={CATEGORIES.map((c) => ({ key: c.value, label: c.label }))} chosen={form.category} onPick={(category) => update({ category })} />
          </View>
          {approvedAs && form.category !== approvedAs ? (
            <FieldHint>Our team checks a changed service again. Until then travelers cannot see or book this package.</FieldHint>
          ) : approvedSmall && form.maxGroup > 4 ? <FieldHint>Our team checks a package for more than 4 people first. Until then travelers cannot see or book it.</FieldHint> : null}

          <View style={s.field}>
            <AskLabel>Price (USD)</AskLabel>
            <PriceInput
              style={[fieldBox, s.price]}
              usd={form.priceUsd}
              onChange={(priceUsd) => update({ priceUsd })}
              placeholder="e.g. 60" accessibilityLabel="Price (USD)"
              placeholderTextColor={brand.secondary}
            />
          </View>

          <View style={s.pair}>
            <View style={[s.field, s.half]}>
              <AskLabel>Duration (hours)</AskLabel>
              <Stepper value={`${form.durationH}h`} less="Half an hour less" more="Half an hour more"
                onLess={() => update({ durationH: Math.max(0.5, form.durationH - 0.5) })} onMore={() => update({ durationH: Math.min(24, form.durationH + 0.5) })} />
            </View>
            <View style={[s.field, s.half]}>
              <AskLabel>Max group size</AskLabel>
              <Stepper value={String(form.maxGroup)} less="One person less" more="One person more"
                onLess={() => update({ maxGroup: Math.max(1, form.maxGroup - 1) })} onMore={() => update({ maxGroup: Math.min(20, form.maxGroup + 1) })} />
            </View>
          </View>

          <View style={s.field}>
            <AskLabel optional>Included stops</AskLabel>
            {form.stops.map((stop, i) => (
              <ListField
                key={i}
                value={stop}
                onChangeText={(v) => {
                  const next = [...form.stops];
                  next[i] = v;
                  update({ stops: next });
                }}
                placeholder={`Stop ${i + 1}`} accessibilityLabel={`Stop ${i + 1}`}
                remove={form.stops.length > 1 ? `Remove ${stop || `stop ${i + 1}`}` : null}
                onRemove={() => update({ stops: form.stops.filter((_, j) => j !== i) })}
              />
            ))}
            <SettingsButton icon={Plus} label="Add stop" onPress={() => update({ stops: [...form.stops, ''] })} />
          </View>

          <Ask label="Meetup rules" optional value={form.meetupRules} onChangeText={(v) => update({ meetupRules: v })} placeholder="e.g. Meet at BTS Asok exit 3. I'll hold a sign." multiline style={s.tall} />

          <Slab style={s.switch}>
            <ToggleRow title="Active" subtitle="Travelers can see and book this package" value={form.isActive} onValueChange={(v) => update({ isActive: v })} />
          </Slab>
        </KeyboardSafeView>
        <SheetFoot hint={canSave() || busy ? null : 'A title and a price are needed to save.'}>
          <FootButton label={busy ?? 'Save package'} ready={canSave() && !busy} busy={!!busy} onPress={() => onSave(form)} />
        </SheetFoot>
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
    <OfferCard service={pkg.category} title={pkg.title} price={dollarsText(pkg.priceUsd)} live={shown}
      facts={`${buddyServiceName(pkg.category)} · ${pkg.durationH}h · up to ${countOf(pkg.maxGroup, 'person', 'people')}`}
      status={pkg.adminReviewStatus === 'pending' ? 'Under review' : pkg.adminReviewStatus === 'disabled' ? 'Taken down' : pkg.isActive ? 'Active' : 'Inactive'}
      onEdit={onEdit} onDelete={onDelete}>
      {pkg.description || null}
      {pkg.adminReviewStatus === 'pending' ? 'Our team checks it first. Until then travelers cannot see or book it.' : null}
      {pkg.adminReviewStatus === 'disabled' ? 'Our team took this package down. Travelers cannot see or book it.' : null}
    </OfferCard>
  );
}

export default function BuddyPackages() {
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
        if (!res.ok) { Alert.alert(...changeNotice(res, 'There was a problem', undefined, REPEAT_IS_SAFE)); return; }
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
        if (!res.ok) { Alert.alert('There was a problem', bookingErrorCopy(res.error)); return; }
        if (!res.data.pkg) { Alert.alert('There was a problem', 'Could not create package'); return; }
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
          else { Alert.alert(...changeNotice(res, 'There was a problem')); if (noReply(res)) void load(); }
        },
      },
    ]);
  }

  return (
    <View style={s.page}>
      <BuddyPageHeader inColumn title="Packages" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />

      {loading ? <WorkLoading label="Loading packages…" tall={330} rows={1} />
        : error ? <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Couldn't load packages" sub={error} onRetry={load} /></View>
        : <>
      <FlatList
        style={{ flex: 1 }}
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
        contentContainerStyle={[column, s.list]}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={<EmptyState icon={Package} title="No packages yet" description="Create your first package to let travelers book a fixed experience." />}
      />
      <SheetFoot><SettingsButton tone="main" icon={Plus} label="Add a package" onPress={() => setEditing({ pkg: null, form: emptyForm() })} /></SheetFoot></>}

      {editing && (
        <EditSheet pkg={editing.form} approvedAs={editing.pkg?.adminReviewStatus === 'approved' ? editing.pkg.category : null} approvedSmall={editing.pkg?.adminReviewStatus === 'approved' && editing.pkg.maxGroup <= 4}
          busy={busy} onClose={() => setEditing(null)} onSave={(form) => { void handleSave(form); }} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  list: { flexGrow: 1, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 28, gap: 14 },
  sheet: { paddingHorizontal: PAD, paddingBottom: 32, gap: 26 },
  field: { gap: 9 },
  tall: { minHeight: 112, textAlignVertical: 'top' },
  price: { minHeight: 72, fontSize: 30, fontWeight: '900', letterSpacing: -1 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 22 },
  half: { flexGrow: 1, flexBasis: 190 },
  switch: { paddingVertical: 8, paddingHorizontal: 4 },
});
