/**
 * Rent a Buddy — Admin launch controls editor (testing mode, lane tm-rab,
 * PLAT-F55).
 *
 * `rent_buddy_launch_controls` is the per country / city / category booking
 * policy enforceBookingCreationGates reads: whether bookings are open, whether
 * the location is waitlist-only, minimum ages, and whether a verified ID or
 * phone is required. The routes existed; the editor did not, so the policy was
 * API-only. It is DENY-BY-DEFAULT: once any control exists, a booking that no
 * enabled control covers is refused (`location_unavailable`). The screen says
 * so up front, because adding the first control closes every other location.
 *
 * Payment fields on the row (full_payment_required, min_deposit_pct) are not
 * edited here: no payment is taken through the app, and payment policy waits
 * on an owner decision.
 *
 * A failed read is an error with retry (the server now answers 5xx instead of
 * an empty list); every change is sent to the server and the list re-read —
 * nothing is shown as saved that the server did not confirm.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Info, Minus, Plus } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminField, AdminNotice, AdminRecord, AdminSheet, AdminSwitch, StatusWord, adminLook } from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { avatar, space } from '../../../src/theme/tokens';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import {
  getLaunchControls, createLaunchControl, updateLaunchControl,
  type LaunchControl, type LaunchControlInput,
} from '../../../src/services/rentABuddyAdmin';
import { staffErrorCopy } from '../../../src/lib/errorCopy.ts';
import { changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors';
import { RabAdminScaffold, RabAdminStale, adminListState } from '../../../src/components/rentabuddy/RabAdminScaffold'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

type BoolField = 'enabled' | 'waitlistOnly' | 'requireIdVerification' | 'requirePhoneVerification';
const BOOL_FIELDS: ReadonlyArray<{ field: BoolField; col: keyof LaunchControl; label: string }> = [
  { field: 'enabled', col: 'enabled', label: 'Bookings open' },
  { field: 'waitlistOnly', col: 'waitlist_only', label: 'Waitlist only' },
  { field: 'requireIdVerification', col: 'require_id_verification', label: 'Require verified ID' },
  { field: 'requirePhoneVerification', col: 'require_phone_verification', label: 'Require verified phone' },
];

function keyLabel(lc: LaunchControl): string {
  const parts = [lc.country_code ?? 'any country', lc.city ?? 'any city', lc.category ?? 'any category'];
  return parts.join(' · ');
}

/** `unanswered`: what was sent for the last control that got no answer and is not in the list. The sheet opens with it once. */
function NewControlSheet({ visible, unanswered, onClose, onCreate }: {
  visible: boolean;
  unanswered: React.RefObject<LaunchControlInput | null>;
  onClose: () => void;
  onCreate: (input: LaunchControlInput) => void;
}) {
  const [countryCode, setCountryCode] = useState('');
  const [city, setCity] = useState('');
  const [category, setCategory] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [requireId, setRequireId] = useState(true);
  const [requirePhone, setRequirePhone] = useState(true);
  useEffect(() => {
    if (!visible) return;
    const again = unanswered.current;
    unanswered.current = null;
    setCountryCode(again?.countryCode ?? ''); setCity(again?.city ?? ''); setCategory(again?.category ?? ''); setEnabled(again?.enabled ?? true); setRequireId(again?.requireIdVerification ?? true); setRequirePhone(again?.requirePhoneVerification ?? true);
  }, [visible, unanswered]);
  const hasKey = countryCode.trim() || city.trim() || category.trim();
  return (
    <AdminSheet visible={visible} title="New launch control" closeLabel="Close the form" onClose={onClose}
      foot={<AdminActions>
        <AdminButton dismiss large label="Cancel" onPress={onClose} style={{ flexGrow: 1 }} />
        <AdminButton large tone="main" label="Create" disabled={!hasKey} testID="lc-create" style={{ flexGrow: 1 }}
          onPress={() => onCreate({
            countryCode: countryCode.trim() || null,
            city: city.trim() || null,
            category: category.trim() || null,
            enabled,
            requireIdVerification: requireId,
            requirePhoneVerification: requirePhone,
          })} />
      </AdminActions>}
    >
      <Text style={adminLook.body}>A control applies to the country, city and category you give; leave one blank to mean "any". A city without its country can only be closed. To open a city, give the country too.</Text>
      <AdminField draft saved="" label="Country code" value={countryCode} onChangeText={(v) => setCountryCode(v.toUpperCase().slice(0, 2))} placeholder="Country code (e.g. PT)" autoCapitalize="characters" testID="lc-country" />
      <AdminField draft saved="" label="City" value={city} onChangeText={setCity} placeholder="City (e.g. Lisbon)" testID="lc-city" />
      <AdminField draft saved="" label="Category" value={category} onChangeText={setCategory} placeholder="Category (e.g. city, food, nightlife)" autoCapitalize="none" testID="lc-category" />
      <View>
        <AdminSwitch label="Bookings open" value={enabled} onValueChange={setEnabled} testID="lc-new-enabled" />
        <AdminSwitch label="Require verified ID" value={requireId} onValueChange={setRequireId} />
        <AdminSwitch label="Require verified phone" value={requirePhone} onValueChange={setRequirePhone} />
      </View>
    </AdminSheet>
  );
}

export default function AdminLaunchControls() {
  useRequireAdmin();
  const [rows, setRows] = useState<LaunchControl[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const lock = useRef(false), unanswered = useRef<LaunchControlInput | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    const res = await getLaunchControls();
    if (!silent) setLoading(false);
    const kept = silent && !res.ok && res.temporary === true; // the rows on screen stay
    setStale(kept);
    if (kept) return null;
    if (!res.ok) { setError(res.error); return null; }
    setRows(res.data);
    return res.data;
  }, []);

  useEffect(() => { void load(); }, [load]);

  const patch = useCallback(async (lc: LaunchControl, change: Partial<LaunchControlInput>) => {
    if (lock.current) return;
    lock.current = true;
    setSaving(lc.id);
    try {
      const r = await updateLaunchControl(lc.id, change);
      if (!r.ok) {
        if (noReply(r)) await load(true); // it may have been saved: the list shows what the server holds
        Alert.alert(...changeNotice(r, "That didn't save", 'Please try again.'));
        return;
      }
      if (r.note) Alert.alert('Saved', staffErrorCopy(r.note, 'The control is saved.'));
      await load(true);
    } finally {
      lock.current = false;
      setSaving(null);
    }
  }, [load]);

  const create = useCallback(async (input: LaunchControlInput) => {
    setCreating(false);
    const r = await createLaunchControl(input);
    if (!r.ok) {
      if (noReply(r)) {
        const same = (lc: LaunchControl) => ([['country_code', 'countryCode'], ['city', 'city'], ['category', 'category']] as const).every(([col, key]) => (lc[col] ?? '') === (input[key] ?? ''));
        if (!(await load(true))?.some(same)) unanswered.current = input;
      }
      Alert.alert(...changeNotice(r, "Couldn't create the control", 'Please try again.', 'Rumazi did not answer, so the control may or may not have been created. Look for it in this list before you create it again.'));
      return;
    }
    if (r.note) Alert.alert('Saved', staffErrorCopy(r.note, 'The control is saved.'));
    await load(true);
  }, [load]);

  const confirmCreate = (input: LaunchControlInput) => {
    if (rows.length === 0) {
      Alert.alert(
        'Create the first launch control?',
        'Launch controls are deny-by-default: once this exists, bookings in every location it does not cover are refused until you add controls for them.',
        [{ text: 'Cancel', style: 'cancel' }, { text: 'Create', onPress: () => { void create(input); } }],
      );
      return;
    }
    void create(input);
  };

  const state = adminListState({
    loading, error, count: rows.length, onRetry: () => { void load(); },
    loadingLabel: 'Loading launch controls…',
    emptyTitle: 'No launch controls yet',
    emptySub: 'With none configured, launch controls refuse nothing: the city rollout and the other gates still apply. Adding the first control makes this deny-by-default.',
  });

  return (
    <RabAdminScaffold title="Launch controls" subtitle="Per-location booking policy (rent_buddy_launch_controls)"
      top={<>
        <AdminNotice icon={Info}>
          Deny-by-default: when any control exists, a booking no enabled control covers is refused. Age and ID/phone rules apply only where a control matches.
        </AdminNotice>
        <AdminActions style={{ marginTop: 0 }}>
          <AdminButton tone="main" icon={Plus} label="New control" onPress={() => setCreating(true)} testID="lc-new" />
        </AdminActions>
      </>}
    >
      <RabAdminStale inPage show={stale} onRetry={() => { void load(true); }} />
      {state ?? (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          contentContainerStyle={adminLook.list}
          refreshControl={<RefreshControl refreshing={refreshing} tintColor={brand.orange} onRefresh={async () => { setRefreshing(true); await load(true); setRefreshing(false); }} />}
          renderItem={({ item }) => {
            const busy = saving === item.id;
            return (
              <AdminRecord testID={`lc-${item.id}`} title={keyLabel(item)} meta={`Updated ${dayTime(item.updated_at)}`} style={busy && { opacity: 0.6 }}
                status={<StatusWord tone={item.enabled ? 'good' : 'off'} label={item.enabled ? item.waitlist_only ? 'Waitlist' : 'Open' : 'Closed'} />}
                side={<View>
                  {([['minAge', 'min_age', 'Minimum age'], ['nightlifeMinAge', 'nightlife_min_age', 'Nightlife minimum age']] as const).map(([field, col, label]) => (
                    <View key={field} style={s.ageRow}>
                      <Text style={[adminLook.bodyStrong, s.ageLabel]}>{label}</Text>
                      <Pressable accessibilityRole="button" accessibilityLabel={`${label}, one year less`} accessibilityState={{ disabled: busy || item[col] <= 18 }} style={({ pressed }) => [s.step, (busy || item[col] <= 18) && s.off, pressed && s.pressed]} disabled={busy || item[col] <= 18} onPress={() => { void patch(item, { [field]: item[col] - 1 }); }} testID={`lc-${item.id}-${field}-down`}>
                        <Minus size={18} color={brand.ink} strokeWidth={2.4} />
                      </Pressable>
                      <Text style={s.age}>{item[col]}</Text>
                      <Pressable accessibilityRole="button" accessibilityLabel={`${label}, one year more`} accessibilityState={{ disabled: busy }} style={({ pressed }) => [s.step, busy && s.off, pressed && s.pressed]} disabled={busy} onPress={() => { void patch(item, { [field]: item[col] + 1 }); }} testID={`lc-${item.id}-${field}-up`}>
                        <Plus size={18} color={brand.ink} strokeWidth={2.4} />
                      </Pressable>
                    </View>
                  ))}
                </View>}
              >
                <View>
                  {BOOL_FIELDS.map(({ field, col, label }) => (
                    <AdminSwitch key={field} label={label}
                      value={Boolean(item[col])}
                      disabled={busy}
                      onValueChange={(v) => { void patch(item, { [field]: v }); }}
                      testID={`lc-${item.id}-${field}`}
                    />
                  ))}
                </View>
                {item.notes ? <Text style={adminLook.body}>Notes: {item.notes}</Text> : null}
              </AdminRecord>
            );
          }}
        />
      )}
      <NewControlSheet visible={creating} unanswered={unanswered} onClose={() => setCreating(false)} onCreate={confirmCreate} />
    </RabAdminScaffold>
  );
}

const s = StyleSheet.create({
  ageRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 52 },
  ageLabel: { flex: 1, minWidth: 0 },
  step: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.paper },
  age: { minWidth: 34, textAlign: 'center', fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.6, color: brand.ink, fontVariant: ['tabular-nums'] },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
});
