import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, StyleSheet, Pressable, Alert } from 'react-native';
import { Modal, DraftChoices } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plus, Sparkles } from 'lucide-react-native';
import { TravelErrorState } from '../../../src/components/primitives';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import { brand } from '../../../src/theme/brand.ts';
import { SettingsButton, SettingsSheetHeader, ToggleRow, fieldBox } from '../../../src/components/settings/SettingsUI.tsx';
import { FootButton } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { PAD, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { OfferCard } from '../../../src/components/buddyWork/OfferCard.tsx';
import { Ask, AskLabel, SheetFoot } from '../../../src/components/buddyWork/WorkForm.tsx';
import { Slab, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { PriceInput } from '../../../src/components/rentabuddy/PriceInput.tsx';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyAddon } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, findLate, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';
import { webState } from '../../../src/lib/spokenOnWeb.ts';

const PRESET_ADDONS: Array<{ title: string; description: string; defaultPrice: number }> = [
  { title: 'Extra Hour', description: 'Extend the booking by one additional hour', defaultPrice: 25 },
  { title: 'Photo Package', description: 'Dedicated photo stops and guided photography', defaultPrice: 20 },
  { title: 'Translation Support', description: 'Real-time translation at restaurants, shops, and venues', defaultPrice: 15 },
  { title: 'Reservation Help', description: 'Restaurant or venue reservations made on your behalf', defaultPrice: 10 },
  { title: 'Arrival Setup', description: 'SIM card, transport card, and local cash exchange', defaultPrice: 15 },
  { title: 'Custom Itinerary', description: 'Personalised itinerary prepared before your arrival', defaultPrice: 30 },
  { title: 'Group Upgrade', description: 'Accommodate an additional 2 people beyond the standard group', defaultPrice: 35 },
];

interface AddonForm {
  title: string;
  description: string;
  priceUsd: number;
  isActive: boolean;
  isCustom: boolean;
}

function emptyForm(): AddonForm {
  return { title: '', description: '', priceUsd: 0, isActive: true, isCustom: false };
}

function EditSheet({
  form: initial,
  busy,
  onClose,
  onSave,
}: {
  form: AddonForm;
  /** What is happening to the last save, or null. */
  busy: string | null;
  onClose: () => void;
  onSave: (f: AddonForm) => void;
}) {
  const [form, setForm] = useState<AddonForm>(initial);
  const insets = useSafeAreaInsets();
  function update(patch: Partial<AddonForm>) { setForm((f) => ({ ...f, ...patch })); }
  function canSave() { return form.title.trim().length > 0 && form.priceUsd > 0; }

  return (
    <Modal dirty={busy ? false : undefined} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} visible><ClockRoom sheet /><DraftChoices now={[form]} />
      <View style={s.page}>
        <SettingsSheetHeader title="Add-on details" onClose={onClose} />
        <KeyboardSafeView offset={insets.top} contentContainerStyle={[column, s.sheet]}>
          {/* Preset picker (only for new items) */}
          {!form.isCustom && (
            <View style={s.field}>
              <AskLabel>Pick a preset</AskLabel>
              <View style={s.presets}>
                {PRESET_ADDONS.map((p) => {
                  const on = form.title === p.title;
                  return (
                    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} {...webState({ selected: on })}
                      key={p.title}
                      style={({ pressed }) => [s.preset, on && s.presetOn, pressed && s.pressed]}
                      onPress={() => update({ title: p.title, description: p.description, priceUsd: p.defaultPrice })}
                    >
                      <Text style={[s.presetPrice, on && { color: brand.paper }]}>${p.defaultPrice}</Text>
                      <Text style={[s.presetText, on && { color: brand.paper }]}>{p.title}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <SettingsButton icon={Plus} label="Create custom add-on" onPress={() => update({ isCustom: true, title: '', description: '' })} />
            </View>
          )}

          <Ask label="Title" value={form.title} onChangeText={(v) => update({ title: v })} placeholder="e.g. VIP Club Access" />
          <View style={s.field}>
            <AskLabel>Price (USD)</AskLabel>
            <PriceInput
              style={[fieldBox, s.price]}
              usd={form.priceUsd}
              onChange={(priceUsd) => update({ priceUsd })}
              placeholder="e.g. 20" accessibilityLabel="Price (USD)"
              placeholderTextColor={brand.secondary}
            />
          </View>
          <Ask label="Description" optional value={form.description} onChangeText={(v) => update({ description: v })} accessibilityLabel="Description (optional)" placeholder="What does this add-on include?" multiline style={s.tall} />

          <Slab style={s.switch}>
            <ToggleRow title="Active" subtitle="Travelers can add this to their booking" value={form.isActive} onValueChange={(v) => update({ isActive: v })} />
          </Slab>
        </KeyboardSafeView>
        <SheetFoot hint={canSave() || busy ? null : 'A title and a price are needed to save.'}>
          <FootButton label={busy ?? 'Save add-on'} ready={canSave() && !busy} busy={!!busy} onPress={() => onSave(form)} />
        </SheetFoot>
      </View>
    </Modal>
  );
}

function AddonCard({ addon, onEdit, onDelete }: { addon: BuddyAddon; onEdit: () => void; onDelete: () => void }) {
  return (
    <OfferCard title={addon.title} price={dollarsText(addon.priceUsd)} live={addon.isActive} status={addon.isActive ? 'Active' : 'Inactive'} onEdit={onEdit} onDelete={onDelete}>
      {addon.description || null}
    </OfferCard>
  );
}

export default function BuddyAddons() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addons, setAddons] = useState<BuddyAddon[]>([]);
  const [editing, setEditing] = useState<{ addon: BuddyAddon | null; form: AddonForm } | null>(null);
  const saveLockRef = useRef(false), [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await rentABuddy.getDashboardAddons();
    setLoading(false);
    setError(res.ok ? null : bookingErrorCopy(res.error, 'Please try again.'));
    if (res.ok) setAddons(res.data.addons);
  }, []);

  useEffect(() => { load(); }, [load]);

  /** One save at a time. `mine`: what comes back closes only the form it was sent from. */
  async function handleSave(form: AddonForm) {
    if (!editing || saveLockRef.current) return;
    saveLockRef.current = true;
    setBusy('Saving…');
    try { await save(form, editing); } finally { saveLockRef.current = false; setBusy(null); }
  }

  async function save(form: AddonForm, mine: NonNullable<typeof editing>) {
    const done = () => setEditing((shown) => (shown === mine ? null : shown));
    const payload = { title: form.title, description: form.description || null, priceUsd: form.priceUsd, isActive: form.isActive };
    if (mine.addon) {
      const res = await rentABuddy.updateAddon(mine.addon.id, payload);
      if (!res.ok) { Alert.alert(...changeNotice(res, 'There was a problem', undefined, REPEAT_IS_SAFE)); return; }
      setAddons((prev) => prev.map((a) => a.id === mine.addon!.id ? { ...a, ...payload } : a));
    } else {
      const res = await rentABuddy.createAddon({ title: form.title, description: form.description || null, priceUsd: form.priceUsd });
      if (noReply(res)) {
        // The server adds one each time: look for it before it can be saved again.
        setBusy('Checking whether it was saved…');
        const added = await findLate(async () => {
          const now = await rentABuddy.getDashboardAddons();
          if (!now.ok) return undefined;
          setAddons(now.data.addons);
          return now.data.addons.find((a) => a.title === form.title && !addons.some((was) => was.id === a.id)) ?? null;
        }, Date.now());
        if (!added) { Alert.alert('No reply yet', added === null ? 'Rumazi does not have this add-on. You can save it again.' : 'This add-on may or may not have been saved, and that could not be checked. Close this and look at your list before you save it again.'); return; }
        done();
        return;
      }
      if (!res.ok) { Alert.alert('There was a problem', bookingErrorCopy(res.error)); return; }
      if (!res.data.addon) { Alert.alert('There was a problem', 'Could not create add-on'); return; }
      setAddons((prev) => [...prev, res.data.addon!]);
    }
    done();
  }

  async function handleDelete(id: string) {
    Alert.alert('Delete add-on?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          const res = await rentABuddy.deleteAddon(id);
          if (res.ok) setAddons((prev) => prev.filter((a) => a.id !== id));
          else { Alert.alert(...changeNotice(res, 'There was a problem')); if (noReply(res)) void load(); }
        },
      },
    ]);
  }

  return (
    <View style={s.page}>
      <BuddyPageHeader inColumn title="Add-ons" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} />

      {loading ? <WorkLoading label="Loading add-ons…" tall={200} rows={2} />
        : error ? <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Couldn't load add-ons" sub={error} onRetry={load} /></View>
        : <>
      <FlatList
        style={{ flex: 1 }}
        data={addons}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <AddonCard
            addon={item}
            onEdit={() => setEditing({
              addon: item,
              form: {
                title: item.title,
                description: item.description ?? '',
                priceUsd: item.priceUsd,
                isActive: item.isActive,
                isCustom: true,
              },
            })}
            onDelete={() => handleDelete(item.id)}
          />
        )}
        contentContainerStyle={[column, s.list]}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={<EmptyState icon={Sparkles} title="No add-ons yet" description="Add extras that travelers can include in any booking, like extra hours or a photo package." />}
      />
      <SheetFoot><SettingsButton tone="main" icon={Plus} label="Add an add-on" onPress={() => setEditing({ addon: null, form: emptyForm() })} /></SheetFoot></>}

      {editing && (
        <EditSheet form={editing.form} busy={busy} onClose={() => setEditing(null)} onSave={(form) => { void handleSave(form); }} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  list: { flexGrow: 1, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 28, gap: 14 },
  sheet: { paddingHorizontal: PAD, paddingBottom: 32, gap: 26 },
  field: { gap: 9 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.88 },
  presets: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  preset: { flexGrow: 1, flexBasis: '45%', minHeight: 92, borderRadius: 20, padding: 15, justifyContent: 'space-between', gap: 8, backgroundColor: brand.soft },
  presetOn: { backgroundColor: brand.ink },
  presetPrice: { fontSize: 25, lineHeight: 29, fontWeight: '900', letterSpacing: -1, fontVariant: ['tabular-nums'], color: brand.ink },
  presetText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink },
  tall: { minHeight: 112, textAlignVertical: 'top' },
  price: { minHeight: 72, fontSize: 30, fontWeight: '900', letterSpacing: -1 },
  switch: { paddingVertical: 8, paddingHorizontal: 4 },
});
