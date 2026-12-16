import React, { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useSession } from '../../../context/SessionContext.tsx';
import { useMediaPicker } from '../../../hooks/useMediaPicker.ts';
import { LandmarkPhoto } from './LandmarkPhoto.tsx';
import { getHostTour, saveHostTour, uploadTourPhoto } from '../../../services/rentABuddy.ts';
import { color, radius, space } from '../../../theme/tokens.ts';
import { landmarkKinds, type TourStop } from './types.ts';
import { TourRoute } from './TourRoute.tsx';
import { TourDraftAssistant } from './TourDraftAssistant.tsx';

interface Props { packageId: string; title: string; durationH: number; onClose: () => void }
type StopDraft = TourStop & { key: number };
const blank = (): TourStop => ({ landmark: '', kind: 'landmark', teaser: '', details: '', preview: false });

export function HostTourEditor(props: Props) {
  const scope = usePrivateSurfaceKey();
  const { userId } = useSession();
  return userId ? <Editor key={JSON.stringify([scope, userId, props.packageId])} {...props} /> : null;
}

function Editor({ packageId, title, durationH, onClose }: Props) {
  const [stops, setStops] = useState<StopDraft[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmClose, setConfirmClose] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const saveLock = useRef(false);
  const alive = useRef(true);
  const seq = useRef(0);
  const insets = useSafeAreaInsets();
  const { pickMedia } = useMediaPicker();
  const [uploadKey, setUploadKey] = useState<number | null>(null);
  const upload = useRef<AbortController | null>(null);
  const busy = saving || uploadKey !== null;
  useEffect(() => () => { upload.current?.abort(); }, []);
  const rows = (items: TourStop[]) => items.map(stop => ({ ...stop, key: seq.current++ }));
  useEffect(() => {
    alive.current = true;
    let stale = false;
    setLoading(true); setError('');
    getHostTour(packageId).then(r => {
      if (stale) return;
      setLoading(false);
      if (r.ok) { setStops(rows(r.data.stops)); setRevision(r.data.revision); }
      else setError('Could not load the itinerary.');
    });
    return () => { stale = true; alive.current = false; };
  }, [packageId, attempt]);

  function change(next: StopDraft[]) {
    setStops(next); setDirty(true); setConfirmClose(false); setError('');
  }
  function patch(index: number, fields: Partial<TourStop>) { change(stops.map((s, i) => i === index ? { ...s, ...fields } : s)); }
  function move(i: number, delta: number) {
    const next = [...stops];
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    change(next);
  }
  function close() { if (!busy) dirty ? setConfirmClose(true) : onClose(); }

  async function choosePhoto(key: number) {
    if (saveLock.current || upload.current) return;
    const controller = new AbortController();
    upload.current = controller;
    setUploadKey(key); setError('');
    let uri: string | undefined;
    try {
      const [asset] = await pickMedia({ title: 'Choose landmark photo', mediaTypes: ['images'] }) ?? [];
      uri = asset?.uri;
      if (!asset || controller.signal.aborted) return;
      const result = await uploadTourPhoto(packageId, asset, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) { setError('Could not upload the landmark photo. Try a smaller photo or try again.'); return; }
      setStops(current => current.map(stop => stop.key === key ? { ...stop, photoId: result.data.photoId } : stop));
      setDirty(true); setConfirmClose(false);
    } catch { if (!controller.signal.aborted) setError('Could not open or upload the photo. Please try again.'); }
    finally {
      if (uri?.startsWith('blob:')) URL.revokeObjectURL(uri);
      upload.current = null;
      if (!controller.signal.aborted) setUploadKey(null);
    }
  }

  async function save() {
    if (revision === null || saveLock.current || upload.current) return;
    if (stops.some(s => !s.landmark.trim() || (s.minutes != null && (!Number.isInteger(s.minutes) || s.minutes < 1 || s.minutes > 1440)))) {
      setError('Name each landmark and enter a visit time between 1 and 1,440 minutes, or leave the time empty.'); return;
    }
    saveLock.current = true; setSaving(true); setError('');
    try {
      const clean = stops.map(({ key: _key, ...stop }) => stop);
      const r = await saveHostTour(packageId, { revision, stops: clean });
      if (!alive.current) return;
      if (r.ok) { onClose(); return; }
      setError(r.error === 'conflict' ? 'Someone updated this itinerary. Close and reopen it to see the latest version.' : 'Could not save the itinerary. Your edits are still here.');
    } finally { saveLock.current = false; if (alive.current) setSaving(false); }
  }

  const selected = stops.filter(s => s.preview);
  const minutesLeft = Math.max(0, Math.round(durationH * 60) - stops.reduce((total, stop) => total + (stop.minutes || 0), 0));
  return <Modal visible animationType="slide" onRequestClose={close} presentationStyle="pageSheet">
    <View style={[s.page, { paddingTop: insets.top + space.md, paddingBottom: insets.bottom }]}>
      <View style={s.toolbar}><Text style={s.title}>Tour itinerary</Text><Action label="Close" onPress={close} disabled={busy}/></View>
      <Text style={s.packageTitle}>{title}</Text>
      <View style={s.toolbar}><Action label="Edit stops" onPress={() => setTab('edit')} selected={tab === 'edit'}/><Action label="Customer preview" onPress={() => setTab('preview')} selected={tab === 'preview'}/></View>
      {loading ? <Text style={s.copy}>Loading itinerary…</Text> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        {revision !== null && tab === 'preview' && (selected.length
          ? <TourRoute stops={selected} totalStops={stops.length} photoFor={index => {
              const photoId = selected[index]?.photoId;
              return photoId ? { surface: 'host', id: packageId, photoId } : undefined;
            }} />
          : <Text style={s.copy}>Select a landmark to show a preview before booking.</Text>)}
        {revision !== null && tab === 'edit' && <View pointerEvents={busy ? 'none' : 'auto'} style={{ gap: space.md }}>
          <Text style={s.copy}>Choose up to three landmarks to preview. Guests with a confirmed booking can see every stop and its guest notes.</Text>
          <TourDraftAssistant durationMinutes={minutesLeft} remainingStops={20 - stops.length} onApply={draft => change([...stops, ...rows(draft.slice(0, 20 - stops.length))])} />
          {stops.map((stop, i) => <View key={stop.key} style={s.card}>
            <View style={s.toolbar}><Text style={s.heading}>Stop {i + 1}</Text><Action label="Remove" onPress={() => change(stops.filter(s => s.key !== stop.key))} /></View>
            <Text style={s.label}>Landmark name</Text><TextInput style={s.input} accessibilityLabel={`Landmark name for stop ${i + 1}`} value={stop.landmark} maxLength={100} onChangeText={landmark => patch(i, { landmark })} placeholder="Landmark or place name" />
            {stop.photoId && <LandmarkPhoto source={{ surface: 'host', id: packageId, photoId: stop.photoId }} landmark={stop.landmark} />}
            <View style={s.wrap}>
              <Action label={uploadKey === stop.key ? 'Uploading photo…' : stop.photoId ? 'Replace photo' : 'Add landmark photo'} onPress={() => void choosePhoto(stop.key)} disabled={busy} />
              {stop.photoId && <Action label="Remove photo" disabled={busy} onPress={() => patch(i, { photoId: undefined })} />}
            </View>
            <Text style={s.label}>Landmark type</Text>
            <View style={s.wrap}>{landmarkKinds.map(kind => <Action key={kind} label={kind} selected={kind === stop.kind} onPress={() => patch(i, { kind })}/>)}</View>
            <View style={s.toolbar}><Text style={s.label}>Feature in preview</Text><Switch accessibilityLabel={`Feature stop ${i + 1} in preview`} value={stop.preview} disabled={!stop.preview && selected.length >= 3} onValueChange={preview => patch(i, { preview })}/></View>
            <Text style={s.label}>Landmark highlight</Text><TextInput style={s.input} accessibilityLabel={`Landmark highlight for stop ${i + 1}`} value={stop.teaser} maxLength={180} multiline placeholder="What will guests see?" onChangeText={teaser => patch(i, { teaser })}/>
            <Text style={s.label}>Guest notes · after booking</Text><TextInput style={s.input} accessibilityLabel={`Guest notes for stop ${i + 1}`} value={stop.details} maxLength={1200} multiline placeholder="Meeting instructions or details for booked guests" onChangeText={details => patch(i, { details })}/>
            <Text style={s.label}>Visit time in minutes (optional)</Text><TextInput style={s.input} accessibilityLabel={`Visit time for stop ${i + 1}`} value={stop.minutes == null ? '' : String(stop.minutes)} keyboardType="number-pad" maxLength={4} onChangeText={value => { if (/^\d*$/.test(value)) patch(i, { minutes: value ? Number(value) : undefined }); }} />
            <View style={s.wrap}><Action label="Move earlier" disabled={i === 0} onPress={() => move(i, -1)} /><Action label="Move later" disabled={i === stops.length - 1} onPress={() => move(i, 1)} /></View>
          </View>)}
          {stops.length < 20 && <Action label="Add landmark" onPress={() => change([...stops, ...rows([blank()])])}/>}
        </View>}
        {!!error && <Text accessibilityRole="alert" style={s.copy}>{error}</Text>}
        {!loading && revision === null && <Action label="Retry" onPress={() => setAttempt(n => n + 1)} />}
      </ScrollView>}
      {confirmClose ? <View style={s.toolbar}><Action label="Keep editing" onPress={() => setConfirmClose(false)} /><Action label="Discard edits" onPress={onClose} /></View>
        : <Action label={saving ? 'Saving…' : 'Save itinerary'} onPress={save} disabled={!dirty || busy || revision === null} selected />}
    </View>
  </Modal>;
}

function Action({ label, onPress, selected, disabled }: { label: string; onPress: () => void; selected?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress} style={[s.action, selected && s.active, disabled && s.disabled]}>
    <Text style={[s.label, selected && { color: color.onInk }]}>{label}</Text>
  </Pressable>;
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper, paddingHorizontal: space.lg, gap: space.sm },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  title: { fontSize: 23, fontWeight: '700', color: color.ink }, packageTitle: { color: color.mute, fontSize: 16 },
  content: { paddingVertical: space.md, gap: space.sm }, copy: { color: color.mute, lineHeight: 21 }, card: { padding: space.md, borderRadius: radius.md, backgroundColor: color.paperRaised, gap: space.sm },
  heading: { fontWeight: '700', fontSize: 18, color: color.ink }, label: { fontWeight: '600', color: color.deep },
  input: { color: color.ink, padding: space.sm, borderColor: color.haze, borderWidth: 1, minHeight: 44, borderRadius: radius.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  action: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.sm, borderRadius: radius.sm, borderColor: color.haze, borderWidth: 1 },
  active: { backgroundColor: color.deep, borderColor: color.deep }, disabled: { opacity: 0.4 },
});
