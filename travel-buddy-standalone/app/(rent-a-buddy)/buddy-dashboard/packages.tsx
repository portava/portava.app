import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, Pressable, Alert, Modal,
  TextInput, ScrollView, Switch,
} from 'react-native'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import { Plus, Edit2, Trash2, X, Save, Minus } from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import {
  TravelButton, TravelCard, TravelChip, TravelLoadingState,
  TravelErrorState, TravelEmptyState,
} from '../../../src/components/primitives';
import { Stamp } from '../../../src/components/ui';
import { KeyboardSafeView } from '../../../src/components/ui/KeyboardSafeView';
import { color, space, radius, type as t, avatar } from '../../../src/theme/tokens';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts';
import { formatSpan, numberNeeded, tr } from '../../../src/i18n/index.ts';
import { AmountInput } from '../../../src/components/ui/AmountInput';
import * as rentABuddy from '../../../src/services/rentABuddy';
import type { BuddyPackage, BuddyCategory } from '../../../src/services/rentABuddy';
import { bookingErrorCopy, changeNotice, findLate, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { dollarsText } from '../../../src/lib/currencyDigits.ts';

const CATEGORIES: { value: string; label: string }[] = [
  { value: 'arrival', label: tr('buddyHost.arrivalSupport') },
  { value: 'city', label: tr('buddyHost.cityTour') },
  { value: 'nightlife', label: tr('buddyHost.nightlife') },
  { value: 'food', label: tr('buddyHost.foodMarkets') },
  { value: 'content', label: tr('buddyHost.contentPhoto') },
  { value: 'nature', label: tr('buddyHost.natureAdventure') },
  { value: 'culture', label: tr('buddyHost.cultureArts') },
  { value: 'shopping', label: tr('buddyHost.shopping') },
];

interface PackageForm {
  title: string;
  description: string;
  category: string;
  durationH: number;
  /** null: what stands in the field is no amount. */ priceUsd: number | null;
  maxGroup: number;
  stops: string[];
  meetupRules: string;
  isActive: boolean;
}

type PricedForm = PackageForm & { priceUsd: number }; function emptyForm(): PackageForm {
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
  approvedAs,
  busy,
  onClose,
  onSave,
}: {
  pkg: PackageForm;
  /** The service our team approved it for, or null. */
  approvedAs: string | null;
  /** What is happening to the last save, or null. */
  busy: string | null;
  onClose: () => void;
  onSave: (form: PricedForm) => void;
}) {
  const [form, setForm] = useState<PackageForm>(pkg);
  const insets = useSafeAreaInsets();

  function update(patch: Partial<PackageForm>) {
    setForm((f) => ({ ...f, ...patch }));
  }

  function canSave() {
    return form.title.trim().length > 0 && (form.priceUsd ?? 0) > 0 && form.durationH > 0;
  }

  return (
    <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} visible><ClockRoom sheet />
      <View style={{ flex: 1, backgroundColor: color.paper }}>
        <View style={[sh.header, { paddingTop: space.md }]}>
          <Text style={sh.title}>{tr('buddyHost.packageDetails')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>
        <KeyboardSafeView
          offset={insets.top}
          contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 120 }}
        >
          {/* Title */}
          <FieldLabel label={tr('buddyHost.packageTitle')} />
          <TextInput style={[fi.input, { marginBottom: space.lg }]} value={form.title} onChangeText={(v) => update({ title: v })} placeholder={tr('buddyHost.eGBangkokNightMarketTour')} placeholderTextColor={color.mute} />

          {/* Description */}
          <FieldLabel label={tr('common.description')} optional />
          <TextInput style={[fi.input, fi.multi, { marginBottom: space.lg }]} value={form.description} onChangeText={(v) => update({ description: v })} placeholder={tr('buddyHost.whatsSpecialAboutPackage')} placeholderTextColor={color.mute} multiline />

          {/* Category */}
          <FieldLabel label={tr('buddyHost.category')} />
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: space.lg }}>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              {CATEGORIES.map((c) => (
                <TravelChip key={c.value} label={c.label} active={form.category === c.value} onPress={() => update({ category: c.value })} />
              ))}
            </View>
          </ScrollView>
          {approvedAs && form.category !== approvedAs ? (
            <Text style={[pc.desc, { marginTop: -space.sm, marginBottom: space.lg }]}>{tr('buddyHost.ourTeamChecksChangedServiceAgain')}</Text>
          ) : null}

          {/* Duration + Price */}
          <View style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.lg }}>
            <View style={{ flex: 1 }}>
              <FieldLabel label={tr('buddyHost.durationHours')} />
              <View style={num.row}>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyHost.halfAnHourLess')} style={num.btn} onPress={() => update({ durationH: Math.max(0.5, form.durationH - 0.5) })}>
                  <Minus size={14} color={color.ink} />
                </Pressable>
                <Text style={num.val}>{formatSpan(form.durationH, 'hour')}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyHost.halfAnHourMore')} style={num.btn} onPress={() => update({ durationH: Math.min(24, form.durationH + 0.5) })}>
                  <Plus size={14} color={color.ink} />
                </Pressable>
              </View>
            </View>
            <View style={{ flex: 1 }}>
              <FieldLabel label={tr('buddyHost.priceUsd')} />
              <AmountInput
                style={fi.input}
                value={form.priceUsd}
                onChange={(priceUsd) => update({ priceUsd })}
                placeholder={tr('buddyHost.forExample', { value: 60 })}
                placeholderTextColor={color.mute} keyboardType="decimal-pad"
              />{form.priceUsd === null ? <Text accessibilityLiveRegion="polite" style={sh.problem}>{numberNeeded(tr('buddyHost.priceUsd'), 2)}</Text> : null}
            </View>
          </View>

          {/* Max group */}
          <FieldLabel label={tr('buddyHost.maxGroupSize')} />
          <View style={[num.row, { marginBottom: space.lg, alignSelf: 'flex-start' }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.onePersonLess')} style={num.btn} onPress={() => update({ maxGroup: Math.max(1, form.maxGroup - 1) })}>
              <Minus size={14} color={color.ink} />
            </Pressable>
            <Text style={num.val}>{form.maxGroup}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyBooking.onePersonMore')} style={num.btn} onPress={() => update({ maxGroup: Math.min(20, form.maxGroup + 1) })}>
              <Plus size={14} color={color.ink} />
            </Pressable>
          </View>

          {/* Stops */}
          <FieldLabel label={tr('buddyHost.includedStops')} optional />
          {form.stops.map((stop, i) => (
            <View key={i} style={stop_.row}>
              <TextInput
                style={[fi.input, { flex: 1 }]}
                value={stop}
                onChangeText={(v) => {
                  const next = [...form.stops];
                  next[i] = v;
                  update({ stops: next });
                }}
                placeholder={tr('buddyHost.stop', { i: i + 1 })}
                placeholderTextColor={color.mute}
              />
              {form.stops.length > 1 && (
                <Pressable accessibilityRole="button" accessibilityLabel={stop ? tr('circle.remove', { name: stop }) : tr('gems.removeStop', { i: i + 1 })} onPress={() => update({ stops: form.stops.filter((_, j) => j !== i) })} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <X size={14} color={color.mute} />
                </Pressable>
              )}
            </View>
          ))}
          <Pressable style={addBtn.row} onPress={() => update({ stops: [...form.stops, ''] })}>
            <Plus size={13} color={color.signal} />
            <Text style={addBtn.text}>{tr('buddyHost.addStop')}</Text>
          </Pressable>

          {/* Meetup rules */}
          <FieldLabel label={tr('buddyHost.meetupRules')} optional />
          <TextInput style={[fi.input, fi.multi, { marginBottom: space.lg }]} value={form.meetupRules} onChangeText={(v) => update({ meetupRules: v })} placeholder={tr('buddyHost.eGMeetBtsAsokExit3')} placeholderTextColor={color.mute} multiline />

          {/* Active */}
          <View style={sh.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={sh.toggleLabel}>{tr('buddyHost.active')}</Text>
              <Text style={sh.toggleSub}>{tr('buddyHost.travellersCanSeeBookPackage')}</Text>
            </View>
            <Switch value={form.isActive} onValueChange={(v) => update({ isActive: v })} trackColor={{ false: color.haze, true: color.success }} thumbColor={color.onInk} />
          </View>
        </KeyboardSafeView>

        <View style={[sh.footer, { paddingBottom: insets.bottom + space.md }]}>
          <TravelButton
            label={busy ?? tr('buddyHost.savePackage')}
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
          <Text style={pc.meta}>{tr('buddyHost.upToPax', { category: buddyServiceName(pkg.category), span: formatSpan(pkg.durationH, 'hour'), count: pkg.maxGroup })}</Text>
        </View>
        <Text style={pc.price}>{dollarsText(pkg.priceUsd)}</Text>
      </View>
      {pkg.description ? <Text style={pc.desc} numberOfLines={2}>{pkg.description}</Text> : null}
      {pkg.adminReviewStatus === 'pending' ? <Text style={pc.desc}>{tr('buddyHost.ourTeamChecksPackageFirst')}</Text> : null}
      {pkg.adminReviewStatus === 'disabled' ? <Text style={pc.desc}>{tr('buddyHost.ourTeamTookPackageDown')}</Text> : null}
      <View style={pc.footer}>
        <View style={[pc.status, { backgroundColor: shown ? '#E6F4ED' : color.haze }]}>
          <Text style={[pc.statusText, { color: shown ? color.success : color.mute }]}>
            {pkg.adminReviewStatus === 'pending' ? tr('buddyHost.packageUnderReview') : pkg.adminReviewStatus === 'disabled' ? tr('buddyHost.packageTakenDown') : pkg.isActive ? tr('buddyHost.active2') : tr('buddyHost.inactive')}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.edit', { name: pkg.title })} style={pc.actionBtn} onPress={onEdit} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Edit2 size={15} color={color.deep} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('safety.delete', { name: pkg.title })} style={pc.actionBtn} onPress={onDelete} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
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
    setError(res.ok ? null : bookingErrorCopy(res.error, tr('common.pleaseTryAgain')));
    if (res.ok) setPackages(res.data.packages);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleSave(form: PricedForm) {
    if (!editing) return;
    if (saveLockRef.current) return;
    saveLockRef.current = true;
    setBusy(tr('common.saving'));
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
        if (!res.ok) { Alert.alert(...changeNotice(res, tr('common.error'), undefined, REPEAT_IS_SAFE)); return; }
        const review = res.data.adminReviewStatus ? { adminReviewStatus: res.data.adminReviewStatus } : {};
        setPackages((prev) => prev.map((p) => p.id === editing.pkg!.id ? { ...p, ...payload, ...review } : p));
      } else {
        const res = await rentABuddy.createPackage(payload as any);
        if (noReply(res)) {
          // The server adds one each time: look for it before it can be saved again.
          setBusy(tr('buddyHost.checkingWhetherSaved'));
          const added = await findLate(async () => {
            const now = await rentABuddy.getDashboardPackages();
            if (!now.ok) return undefined;
            setPackages(now.data.packages);
            return now.data.packages.find((p) => p.title === payload.title && !packages.some((was) => was.id === p.id)) ?? null;
          }, Date.now());
          if (!added) { Alert.alert(tr('buddyHost.noReplyYet'), added === null ? tr('buddyHost.portavaDoesNotHavePackageCanSave') : tr('buddyHost.thisPackageMayMayNotHaveBeen')); return; }
          done();
          return;
        }
        if (!res.ok) { Alert.alert(tr('common.error'), bookingErrorCopy(res.error)); return; }
        if (!res.data.pkg) { Alert.alert(tr('common.error'), tr('buddyHost.couldNotCreatePackage')); return; }
        setPackages((prev) => [...prev, res.data.pkg!]);
      }
      done();
    } finally {
      saveLockRef.current = false;
      setBusy(null);
    }
  }

  async function handleDelete(id: string) {
    Alert.alert(tr('buddyHost.deletePackage'), tr('buddyHost.thisCannotBeUndone'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('common.delete'), style: 'destructive',
        onPress: async () => {
          const res = await rentABuddy.deletePackage(id);
          if (res.ok) setPackages((prev) => prev.filter((p) => p.id !== id));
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
        <Text style={s.headerTitle}>{tr('buddyHost.packages')}</Text>
        {!loading && !error && <Pressable accessibilityRole="button" accessibilityLabel={tr('buddyHost.addAPackage')} style={s.addBtn} onPress={() => setEditing({ pkg: null, form: emptyForm() })}>
          <Plus size={18} color={color.onInk} />
        </Pressable>}
      </View>

      {loading ? <TravelLoadingState label={tr('buddyHost.loadingPackages')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.couldntLoadPackages')} sub={error} onRetry={load} /></View>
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
            title={tr('buddyHost.noPackagesYet')}
            sub={tr('buddyHost.createFirstPackageLetTravellersBook')}
            action={tr('buddyHost.addPackage')}
            onAction={() => setEditing({ pkg: null, form: emptyForm() })}
          />
        }
      />}

      {editing && (
        <EditSheet pkg={editing.form} approvedAs={editing.pkg?.adminReviewStatus === 'approved' ? editing.pkg.category : null}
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

const sh = StyleSheet.create({ problem: { ...t.small, color: color.signal, marginTop: space.xs },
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
      {optional && <Text style={{ ...t.small, color: color.mute }}>{tr('buddyHost.optional')}</Text>}
    </View>
  );
}
