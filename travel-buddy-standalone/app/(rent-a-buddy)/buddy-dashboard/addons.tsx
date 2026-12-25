import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, Alert, Modal,
  TextInput, Switch, ScrollView,
} from 'react-native'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { Plus, Edit2, Trash2, X, Save } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import {
  TravelButton, TravelCard, TravelLoadingState,
  TravelErrorState, TravelEmptyState,
} from '../../../src/components/primitives';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import { color, space, radius, type as t, avatar } from '../../../src/theme/tokens';
import { AmountInput } from '../../../src/components/ui/AmountInput';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyAddon } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, findLate, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { dollarsText } from '../../../src/lib/currencyDigits.ts'; import { formatUsd, numberNeeded, tr } from '../../../src/i18n/index.ts'; import { trx } from '../../../src/i18n/rich.ts'; import { addonStored, addonText } from '../../../src/lib/addonTexts';

const PRESET_ADDONS: Array<{ title: string; description: string; defaultPrice: number }> = [
  { title: 'Extra Hour', description: 'Extend the booking by one additional hour', defaultPrice: 25 }, // i18n-ignore: stored in English, addonText() shows it
  { title: 'Photo Package', description: 'Dedicated photo stops and guided photography', defaultPrice: 20 }, // i18n-ignore: the same
  { title: 'Translation Support', description: 'Real-time translation at restaurants, shops, and venues', defaultPrice: 15 }, // i18n-ignore: the same
  { title: 'Reservation Help', description: 'Restaurant or venue reservations made on your behalf', defaultPrice: 10 }, // i18n-ignore: the same
  { title: 'Arrival Setup', description: 'SIM card, transport card, and local cash exchange', defaultPrice: 15 }, // i18n-ignore: the same
  { title: 'Custom Itinerary', description: 'Personalised itinerary prepared before your arrival', defaultPrice: 30 }, // i18n-ignore: the same
  { title: 'Group Upgrade', description: 'Accommodate an additional 2 people beyond the standard group', defaultPrice: 35 }, // i18n-ignore: the same
];

interface AddonForm {
  title: string;
  description: string;
  /** null: what stands in the field is no amount. */ priceUsd: number | null;
  isActive: boolean;
  isCustom: boolean;
}

type PricedForm = AddonForm & { priceUsd: number }; function emptyForm(): AddonForm {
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
  onSave: (f: PricedForm) => void;
}) {
  const [form, setForm] = useState<AddonForm>(initial);
  const insets = useSafeAreaInsets();
  function update(patch: Partial<AddonForm>) { setForm((f) => ({ ...f, ...patch })); }
  function canSave() { return form.title.trim().length > 0 && (form.priceUsd ?? 0) > 0; }

  return (
    <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} visible><ClockRoom sheet />
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <View style={[sh.header, { paddingTop: space.md }]}>
          <Text style={sh.title}>{tr('buddyHost.addOnDetails')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>
        <KeyboardSafeView
          offset={insets.top}
          contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 120 }}
        >
          {/* Preset picker (only for new items) */}
          {!form.isCustom && (
            <View style={{ marginBottom: space.xl }}>
              <Text style={sh.presetLabel}>{tr('buddyHost.pickAPreset')}</Text>
              <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false}>
                <View style={{ flexDirection: 'row', gap: space.sm }}>
                  {PRESET_ADDONS.map((p) => (
                    <Pressable
                      key={p.title}
                      style={[preset.card, form.title === p.title && preset.cardActive]}
                      onPress={() => update({ title: p.title, description: p.description, priceUsd: p.defaultPrice })}
                    >
                      <Text style={[preset.text, form.title === p.title && preset.textActive]}>{addonText(p.title)}</Text>
                      <Text style={preset.price}>{formatUsd(p.defaultPrice)}</Text>
                    </Pressable>
                  ))}
                </View>
              </ScrollView>
              <Pressable style={addBtn.row} onPress={() => update({ isCustom: true, title: '', description: '' })}>
                <Plus size={13} color={color.signal} />
                <Text style={addBtn.text}>{tr('buddyHost.createCustomAddOn')}</Text>
              </Pressable>
            </View>
          )}

          {/* Title */}
          <Text style={sh.fieldLabel}>{tr('common.title')}</Text>
          <TextInput
            style={[fi.input, { marginBottom: space.lg }]}
            value={addonText(form.title)}
            onChangeText={(v) => update({ title: addonStored(v) })}
            placeholder={tr('buddyHost.eGVipClubAccess')}
            placeholderTextColor={color.mute}
          />

          {/* Description */}
          <Text style={sh.fieldLabel}>{trx('buddyHost.description', { text: <Text style={{ color: color.mute, fontWeight: '400' }}>{tr('buddyHost.optional')}</Text> })}</Text>
          <TextInput
            style={[fi.input, fi.multi, { marginBottom: space.lg }]}
            value={addonText(form.description)}
            onChangeText={(v) => update({ description: addonStored(v) })}
            placeholder={tr('buddyHost.whatDoesAddInclude')}
            placeholderTextColor={color.mute}
            multiline
          />

          {/* Price */}
          <Text style={sh.fieldLabel}>{tr('buddyHost.priceUsd')}</Text>
          <AmountInput
            style={[fi.input, { marginBottom: space.lg }]}
            value={form.priceUsd}
            onChange={(priceUsd) => update({ priceUsd })}
            placeholder={tr('buddyHost.forExample', { value: 20 })}
            placeholderTextColor={color.mute} keyboardType="decimal-pad"
          />
          {form.priceUsd === null ? <Text accessibilityLiveRegion="polite" style={sh.problem}>{numberNeeded(tr('buddyHost.priceUsd'), 2)}</Text> : null}
          {/* Active */}
          <View style={sh.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={sh.toggleLabel}>{tr('buddyHost.active')}</Text>
              <Text style={sh.toggleSub}>{tr('buddyHost.travellersCanAddTheirBooking')}</Text>
            </View>
            <Switch
              value={form.isActive}
              onValueChange={(v) => update({ isActive: v })}
              trackColor={{ false: color.haze, true: color.success }}
              thumbColor={color.onInk}
            />
          </View>
        </KeyboardSafeView>
        <View style={[sh.footer, { paddingBottom: insets.bottom + space.md }]}>
          <TravelButton
            label={busy ?? tr('buddyHost.saveAddOn')}
            onPress={busy ? undefined : () => { const { priceUsd } = form; if (priceUsd === null) Alert.alert(tr('common.notSaved'), numberNeeded(tr('buddyHost.priceUsd'), 2)); else onSave({ ...form, priceUsd }); }}
            variant={canSave() && !busy ? 'primary' : 'ghost'}
            full
            icon={<Save size={14} color={canSave() ? color.onInk : color.mute} />}
          />
        </View>
      </View>
    </Modal>
  );
}

function AddonCard({ addon, onEdit, onDelete }: { addon: BuddyAddon; onEdit: () => void; onDelete: () => void }) {
  return (
    <TravelCard style={{ padding: space.lg }}>
      <View style={ac.row}>
        <View style={{ flex: 1 }}>
          <Text style={ac.title}>{addonText(addon.title)}</Text>
          {addon.description ? <Text style={ac.desc}>{addonText(addon.description)}</Text> : null}
        </View>
        <Text style={ac.price}>{dollarsText(addon.priceUsd)}</Text>
      </View>
      <View style={ac.footer}>
        <View style={[ac.status, { backgroundColor: addon.isActive ? '#E6F4ED' : color.haze }]}>
          <Text style={[ac.statusText, { color: addon.isActive ? color.success : color.mute }]}>
            {addon.isActive ? tr('buddyHost.active2') : tr('buddyHost.inactive')}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.edit', { name: addonText(addon.title) })} onPress={onEdit} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Edit2 size={15} color={color.deep} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.delete', { name: addonText(addon.title) })} onPress={onDelete} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Trash2 size={15} color={color.signal} />
          </Pressable>
        </View>
      </View>
    </TravelCard>
  );
}

export default function BuddyAddons() {
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addons, setAddons] = useState<BuddyAddon[]>([]);
  const [editing, setEditing] = useState<{ addon: BuddyAddon | null; form: AddonForm } | null>(null);
  const saveLockRef = useRef(false), [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await rentABuddy.getDashboardAddons();
    setLoading(false);
    setError(res.ok ? null : bookingErrorCopy(res.error, tr('common.pleaseTryAgain')));
    if (res.ok) setAddons(res.data.addons);
  }, []);

  useEffect(() => { load(); }, [load]);

  /** One save at a time. `mine`: what comes back closes only the form it was sent from. */
  async function handleSave(form: PricedForm) {
    if (!editing || saveLockRef.current) return;
    saveLockRef.current = true;
    setBusy(tr('common.saving'));
    try { await save(form, editing); } finally { saveLockRef.current = false; setBusy(null); }
  }

  async function save(form: PricedForm, mine: NonNullable<typeof editing>) {
    const done = () => setEditing((shown) => (shown === mine ? null : shown));
    const payload = { title: form.title, description: form.description || null, priceUsd: form.priceUsd, isActive: form.isActive };
    if (mine.addon) {
      const res = await rentABuddy.updateAddon(mine.addon.id, payload);
      if (!res.ok) { Alert.alert(...changeNotice(res, tr('common.error'), undefined, REPEAT_IS_SAFE)); return; }
      setAddons((prev) => prev.map((a) => a.id === mine.addon!.id ? { ...a, ...payload } : a));
    } else {
      const res = await rentABuddy.createAddon({ title: form.title, description: form.description || null, priceUsd: form.priceUsd });
      if (noReply(res)) {
        // The server adds one each time: look for it before it can be saved again.
        setBusy(tr('buddyHost.checkingWhetherSaved'));
        const added = await findLate(async () => {
          const now = await rentABuddy.getDashboardAddons();
          if (!now.ok) return undefined;
          setAddons(now.data.addons);
          return now.data.addons.find((a) => a.title === form.title && !addons.some((was) => was.id === a.id)) ?? null;
        }, Date.now());
        if (!added) { Alert.alert(tr('buddyHost.noReplyYet'), added === null ? tr('buddyHost.portavaDoesNotHaveAddCanSave') : tr('buddyHost.thisAddMayMayNotHaveBeen')); return; }
        done();
        return;
      }
      if (!res.ok) { Alert.alert(tr('common.error'), bookingErrorCopy(res.error)); return; }
      if (!res.data.addon) { Alert.alert(tr('common.error'), tr('buddyHost.couldNotCreateAdd')); return; }
      setAddons((prev) => [...prev, res.data.addon!]);
    }
    done();
  }

  async function handleDelete(id: string) {
    Alert.alert(tr('buddyHost.deleteAddOn'), tr('buddyHost.thisCannotBeUndone'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('common.delete'), style: 'destructive',
        onPress: async () => {
          const res = await rentABuddy.deleteAddon(id);
          if (res.ok) setAddons((prev) => prev.filter((a) => a.id !== id));
          else { Alert.alert(...changeNotice(res, tr('common.error'))); if (noReply(res)) void load(); }
        },
      },
    ]);
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('buddyHost.addOns')}</Text>
        {!loading && !error && <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyHost.addAnAddOn')} style={s.addBtn} onPress={() => setEditing({ addon: null, form: emptyForm() })}>
          <Plus size={18} color={color.onInk} />
        </Pressable>}
      </View>

      {loading ? <TravelLoadingState label={tr('buddyHost.loadingAddOns')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.couldntLoadAddOns')} sub={error} onRetry={load} /></View>
        :
      <FlatList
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
        contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 48, gap: space.md }}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <TravelEmptyState
            title={tr('buddyHost.noAddOnsYet')}
            sub={tr('buddyHost.addExtrasTravellersCanIncludeAnyBooking')}
            action={tr('buddyHost.addFirstAddOn')}
            onAction={() => setEditing({ addon: null, form: emptyForm() })}
          />
        }
      />}

      {editing && (
        <EditSheet form={editing.form} busy={busy} onClose={() => setEditing(null)} onSave={(form) => { void handleSave(form); }} />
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

const ac = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, marginBottom: space.xs },
  title: { ...t.bodyStrong, color: color.ink },
  desc: { ...t.small, color: color.mute, marginTop: 2, lineHeight: 17 },
  price: { ...t.heading, color: color.success, fontSize: 18 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.sm },
  status: { paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.pill },
  statusText: { fontFamily: 'Courier', fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
});

const sh = StyleSheet.create({ problem: { ...t.small, color: color.signal, marginBottom: space.md },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: space.lg, paddingBottom: space.lg,
    borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  title: { ...t.heading, color: color.ink },
  presetLabel: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  fieldLabel: { ...t.bodyStrong, color: color.ink, fontSize: 13, marginBottom: space.xs },
  footer: {
    paddingHorizontal: space.lg, paddingTop: space.md,
    borderTopWidth: 1, borderTopColor: color.haze, backgroundColor: color.paper,
  },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
  toggleLabel: { ...t.bodyStrong, color: color.ink },
  toggleSub: { ...t.small, color: color.mute, marginTop: 2 },
});

const preset = StyleSheet.create({
  card: {
    padding: space.md, borderRadius: radius.md, borderWidth: 1.5,
    borderColor: color.haze, backgroundColor: color.paperRaised,
    minWidth: 130, gap: 4,
  },
  cardActive: { borderColor: color.signal, backgroundColor: '#FFF3F0' },
  text: { ...t.bodyStrong, color: color.ink, fontSize: 13 },
  textActive: { color: color.signal },
  price: { ...t.small, color: color.mute },
});

const fi = StyleSheet.create({
  input: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.md,
    ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.paperRaised,
  },
  multi: { height: 80, textAlignVertical: 'top' },
});

const addBtn = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.md },
  text: { ...t.small, color: color.signal, fontWeight: '700', flexShrink: 1 },
});
