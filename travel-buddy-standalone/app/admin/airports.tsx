/**
 * Admin — Airport profiles and caution zones (testing-mode WP-21, LAY-F16).
 *
 * Every layover flow needs its test airport seeded first. This screen:
 *   - lists airport profiles (GET /api/admin/airport/profiles), searchable by
 *     IATA code, name or city;
 *   - adds or updates one (POST /api/admin/airport/profiles — an upsert on the
 *     IATA code, so saving an existing code edits it);
 *   - lists and adds the caution zones of the selected airport
 *     (GET/POST /api/admin/airport/caution-zones).
 * Verified landside places and curated dwell stay API-only
 * (docs/ops/testing-mode-flows.md).
 *
 * Admin-only on the server (requireAdmin in routes/airport.ts). The server
 * refuses rather than serving an empty list when profiles cannot be read, and
 * this screen shows that refusal as an error with a retry.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Check } from 'lucide-react-native';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin'; import { staffErrorCopy } from '../../src/lib/errorCopy';
import {
  buildAirportProfileBody,
  buildCautionZoneBody,
  createCautionZone,
  listAirportProfiles,
  listCautionZones,
  upsertAirportProfile,
  type AirportProfile,
  type AirportProfileForm,
  type CautionZone,
  type CautionZoneForm,
} from '../../src/services/adminConsole';
import { ConsolePage } from '../../src/components/admin/AdminConsoleParts';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminField, AdminFilters, AdminLoading, AdminNotice, AdminRow, AdminRowHead, AdminScroll, AdminSearch, AdminSection, StatusWord, adminLook, inWords,
} from '../../src/components/admin/AdminKit';

const SHOWN = 30;
const ZONE_TYPES: CautionZoneForm['zoneType'][] = ['caution_zone', 'safety_zone', 'no_go_zone'];

const ZONE_COLUMNS = [{ label: 'Kind' }, { label: 'Radius', share: 0.7 }, { label: 'Centre', share: 1.4 }];

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: T[] };

const EMPTY_PROFILE: AirportProfileForm = { iataCode: '', name: '', city: '', country: '', countryCode: '', timezone: '', lat: '', lng: '', verified: false };

function formOf(p: AirportProfile): AirportProfileForm {
  return {
    iataCode: p.iata_code, name: p.name ?? '', city: p.city ?? '', country: p.country ?? '',
    countryCode: p.country_code ?? '', timezone: p.timezone ?? '',
    lat: p.lat === null || p.lat === undefined ? '' : String(p.lat),
    lng: p.lng === null || p.lng === undefined ? '' : String(p.lng),
    verified: Boolean(p.verified),
  };
}

function Field({ label, value, onChange, testID, keyboard, hint }: { label: string; value: string; onChange: (v: string) => void; testID: string; keyboard?: 'decimal-pad' | 'number-pad'; hint?: string }) {
  return (
    <AdminField box={adminLook.fieldHalf} label={label} hint={hint} value={value} onChangeText={onChange} autoCapitalize="none" autoCorrect={false}
      keyboardType={keyboard ?? 'default'} accessibilityLabel={hint ? `${label} (${hint})` : label} testID={testID} />
  );
}

export default function AdminAirportsScreen() {
  const { isAuthed, loading: sessionLoading } = useSession();
  useRequireAdmin();

  useEffect(() => {
    if (!sessionLoading && !isAuthed) router.replace('/(auth)/sign-in' as any);
  }, [isAuthed, sessionLoading]);

  const [profiles, setProfiles] = useState<Load<AirportProfile>>({ state: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [zones, setZones] = useState<Load<CautionZone> | null>(null);

  const [form, setForm] = useState<AirportProfileForm>(EMPTY_PROFILE);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [zoneForm, setZoneForm] = useState<CautionZoneForm>({ iataCode: '', name: '', zoneType: 'caution_zone', centerLat: '', centerLng: '', radiusMeters: '1000', note: '' });
  const [zoneError, setZoneError] = useState<string | null>(null);
  const [zoneSaving, setZoneSaving] = useState(false);

  const load = useCallback(async () => {
    setProfiles({ state: 'loading' });
    const r = await listAirportProfiles();
    setProfiles(r.ok ? { state: 'ready', rows: r.data } : { state: 'error', message: staffErrorCopy(r.error, 'The airports could not be loaded.') });
  }, []);

  const loadZones = useCallback(async (iata: string) => {
    setZones({ state: 'loading' });
    const r = await listCautionZones(iata);
    setZones(r.ok ? { state: 'ready', rows: r.data } : { state: 'error', message: staffErrorCopy(r.error, 'The caution zones could not be loaded.') });
  }, []);

  useEffect(() => {
    if (!sessionLoading && isAuthed) void load();
  }, [load, isAuthed, sessionLoading]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    if (selected) await loadZones(selected);
    setRefreshing(false);
  }, [load, loadZones, selected]);

  const matches = useMemo(() => {
    if (profiles.state !== 'ready') return [];
    const q = search.trim().toLowerCase();
    const rows = q
      ? profiles.rows.filter((p) => [p.iata_code, p.name, p.city].some((v) => (v ?? '').toLowerCase().includes(q)))
      : profiles.rows;
    return rows;
  }, [profiles, search]);

  const select = useCallback((p: AirportProfile) => {
    setSelected(p.iata_code);
    setForm(formOf(p));
    setZoneForm((z) => ({ ...z, iataCode: p.iata_code, centerLat: p.lat == null ? '' : String(p.lat), centerLng: p.lng == null ? '' : String(p.lng) }));
    setNotice(null);
    void loadZones(p.iata_code);
  }, [loadZones]);

  const save = useCallback(async () => {
    setFormError(null);
    setNotice(null);
    const built = buildAirportProfileBody(form);
    if (!built.ok) { setFormError(built.error); return; }
    setSaving(true);
    const r = await upsertAirportProfile(built.body);
    setSaving(false);
    if (!r.ok) { setFormError(staffErrorCopy(r.error, 'The airport was not saved.')); return; }
    setNotice(`Saved ${built.body.iataCode}.`);
    setSelected(built.body.iataCode);
    setZoneForm((z) => ({ ...z, iataCode: built.body.iataCode }));
    void load();
    void loadZones(built.body.iataCode);
  }, [form, load, loadZones]);

  const addZone = useCallback(async () => {
    setZoneError(null);
    const built = buildCautionZoneBody(zoneForm);
    if (!built.ok) { setZoneError(built.error); return; }
    setZoneSaving(true);
    const r = await createCautionZone(built.body);
    setZoneSaving(false);
    if (!r.ok) { setZoneError(staffErrorCopy(r.error, 'The zone was not saved.')); return; }
    setZoneForm((z) => ({ ...z, name: '', note: '' }));
    void loadZones(built.body.iataCode);
  }, [zoneForm, loadZones]);

  const set = (k: keyof AirportProfileForm) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const setZ = (k: keyof CautionZoneForm) => (v: string) => setZoneForm((z) => ({ ...z, [k]: v }));

  return (
    <ConsolePage
      title="Airports" subtitle="Profiles and caution zones for layover testing"
      top={<AdminSearch value={search} onChangeText={setSearch} placeholder="Search by IATA, name or city" label="Search airports" testID="airports-search" />}
    >
      <AdminScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        {profiles.state === 'loading' && <AdminLoading testID="airports-loading" />}
        {profiles.state === 'error' && (
          <AdminError message={`Couldn't load airport profiles: ${profiles.message}`} onRetry={() => void load()} testID="airports-error" />
        )}
        {profiles.state === 'ready' && profiles.rows.length === 0 && (
          <AdminEmpty message="No airport profile exists yet. Add the test airport below." testID="airports-empty" />
        )}
        {profiles.state === 'ready' && profiles.rows.length > 0 && matches.length === 0 && (
          <AdminEmpty message={`No airport matches “${search.trim()}”.`} testID="airports-nomatch" />
        )}
        {profiles.state === 'ready' && matches.length > SHOWN && (
          <Text style={adminLook.meta}>Showing {SHOWN} of {matches.length}. Search to narrow.</Text>
        )}
        {matches.length > 0 && (
          <View>
            {matches.slice(0, SHOWN).map((p) => (
              <AdminRow
                key={p.id} testID={`airport-${p.iata_code}`} title={`${p.iata_code} · ${p.name}`} sub={[p.city, p.country].filter(Boolean).join(', ')}
                status={p.verified ? <StatusWord state="verified" label="Verified" /> : <StatusWord tone="off" label="Not verified" />}
                right={<AdminButton label={selected === p.iata_code ? 'Selected' : 'Select'} tone={selected === p.iata_code ? 'primary' : 'neutral'}
                  onPress={() => select(p)} testID={`airport-select-${p.iata_code}`} />}
              />
            ))}
          </View>
        )}

        <AdminSection title={selected ? `Edit ${selected}` : 'Add an airport'}>
          <View style={adminLook.fields}>
            <Field label="IATA code" value={form.iataCode} onChange={set('iataCode')} testID="airport-iata" />
            <Field label="Name" value={form.name} onChange={set('name')} testID="airport-name" />
            <Field label="City" value={form.city} onChange={set('city')} testID="airport-city" />
            <Field label="Country" value={form.country} onChange={set('country')} testID="airport-country" />
            <Field label="Country code" value={form.countryCode} onChange={set('countryCode')} testID="airport-cc" />
            <Field label="Timezone" hint="IANA, optional" value={form.timezone} onChange={set('timezone')} testID="airport-tz" />
            <Field label="Latitude" value={form.lat} onChange={set('lat')} keyboard="decimal-pad" testID="airport-lat" />
            <Field label="Longitude" value={form.lng} onChange={set('lng')} keyboard="decimal-pad" testID="airport-lng" />
          </View>
          <AdminActions>
            <AdminButton label={saving ? 'Saving…' : 'Save airport'} tone="primary" busy={saving} disabled={saving} onPress={() => void save()} testID="airport-save" />
            <AdminButton label={form.verified ? 'Verified: yes' : 'Verified: no'} icon={form.verified ? Check : undefined} onPress={() => setForm((f) => ({ ...f, verified: !f.verified }))} testID="airport-verified" />
            {!!selected && <AdminButton label="New airport" onPress={() => { setSelected(null); setForm(EMPTY_PROFILE); setZones(null); }} testID="airport-new" />}
          </AdminActions>
          {!!formError && <Text style={adminLook.error} accessibilityRole="alert" testID="airport-form-error">{formError}</Text>}
          {!!notice && <AdminNotice tone="good" polite testID="airport-notice">{notice}</AdminNotice>}
        </AdminSection>

        {!!selected && (
          <AdminSection title={`Caution zones at ${selected}`} count={zones?.state === 'ready' ? zones.rows.length : undefined}>
            {zones?.state === 'loading' && <AdminLoading testID="zones-loading" rows={2} />}
            {zones?.state === 'error' && (
              <AdminError message={`Couldn't load caution zones: ${zones.message}`} onRetry={() => void loadZones(selected)} testID="zones-error" />
            )}
            {zones?.state === 'ready' && zones.rows.length === 0 && <AdminEmpty message={`No caution zones at ${selected}.`} testID="zones-empty" />}
            {zones?.state === 'ready' && zones.rows.length > 0 && (
              <View>
                <AdminRowHead title="Zone" cells={ZONE_COLUMNS} />
                {zones.rows.map((z) => (
                  <AdminRow key={z.id} testID={`zone-${z.id}`} title={z.name} sub={z.metadata?.note} cells={[
                    { label: 'Kind', value: inWords(z.zone_type) }, { label: 'Radius', value: `${z.radius_meters} m`, share: 0.7 }, { label: 'Centre', value: `${z.center_lat}, ${z.center_lng}`, share: 1.4 },
                  ]} />
                ))}
              </View>
            )}
            <AdminFilters label="Kind of a new zone" wrap value={zoneForm.zoneType} onChange={(t) => setZoneForm((z) => ({ ...z, zoneType: t }))}
              choices={ZONE_TYPES.map((t) => ({ key: t, label: t.replace(/_/g, ' '), testID: `zone-type-${t}` }))} />
            <View style={adminLook.fields}>
              <Field label="Zone name" value={zoneForm.name} onChange={setZ('name')} testID="zone-name" />
              <Field label="Radius" hint="metres, 50 to 50000" value={zoneForm.radiusMeters} onChange={setZ('radiusMeters')} keyboard="number-pad" testID="zone-radius" />
              <Field label="Centre latitude" value={zoneForm.centerLat} onChange={setZ('centerLat')} keyboard="decimal-pad" testID="zone-lat" />
              <Field label="Centre longitude" value={zoneForm.centerLng} onChange={setZ('centerLng')} keyboard="decimal-pad" testID="zone-lng" />
              <Field label="Note" hint="Optional" value={zoneForm.note} onChange={setZ('note')} testID="zone-note" />
            </View>
            <AdminActions>
              <AdminButton label={zoneSaving ? 'Adding…' : 'Add zone'} tone="primary" busy={zoneSaving} disabled={zoneSaving} onPress={() => void addZone()} testID="zone-add" />
            </AdminActions>
            {!!zoneError && <Text style={adminLook.error} accessibilityRole="alert" testID="zone-error">{zoneError}</Text>}
          </AdminSection>
        )}
      </AdminScroll>
    </ConsolePage>
  );
}
